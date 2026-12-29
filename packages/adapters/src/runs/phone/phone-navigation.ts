import type { PhoneDecision, PhoneDevice, PhoneObservation } from "@rakazo/adapter-kit";
import { TransientModelError } from "@rakazo/adapter-kit";
import { ClientError, deadlineSignal, isTimeoutError, retry } from "@rakazo/core";
import { UserDeviceOfflineError } from "../../devices/transport/desktop-forwarding.js";
import { runPhoneLoop } from "./phone-loop.js";
import type { PhoneNavigationProgress } from "./phone-navigation-checkpoint.js";
import { initialPhoneNavigationProgress } from "./phone-navigation-checkpoint.js";

export type PhoneNavigationTarget = { packageName: string } & (
  | { name?: string; scroll?: never; text?: never; field?: never }
  | { name?: never; scroll: "up" | "down"; text?: never; field?: never }
  // The test fixture has its field focused already; in any other app the phone model finds it.
  | { name?: never; scroll?: never; text: string; field?: never }
  | { name: string; scroll?: never; text: string; field: true }
);

export function verifiedPhoneNavigation(
  targets: readonly PhoneNavigationTarget[],
  verified: number,
) {
  const completed = targets.slice(0, verified);
  const visited = completed.flatMap(({ name }) => (name === undefined ? [] : [name]));
  return {
    visited,
    ...(targets.some(({ scroll }) => scroll) && {
      scrolled: completed.filter(({ scroll }) => scroll).length,
    }),
    ...(targets.some(({ text }) => text !== undefined) && {
      textVerified: completed.some(({ text }) => text !== undefined),
    }),
  };
}

class PhoneNavigationRefusal extends ClientError {}
class PhoneNavigationUncertain extends Error {}
export class PhoneNavigationStopped extends ClientError {}

const OBSERVATION_TIMEOUT_MS = 8_000;
/** Taps the phone model may spend looking for a text field before one is focused. */
const MAX_FIELD_TAPS = 3;
const isRetryableObservation = (error: unknown) =>
  error instanceof UserDeviceOfflineError || isTimeoutError(error);

export async function drivePhoneNavigation({
  device,
  targets,
  approvedPackages,
  decide,
  signal,
  checkpoint,
}: {
  device: PhoneDevice;
  targets: readonly PhoneNavigationTarget[];
  approvedPackages: ReadonlySet<string>;
  decide(
    app: string | undefined,
    frame: PhoneObservation,
    signal: AbortSignal,
    /** Ask for a text field to be focused, rather than for the app to be opened. */
    field?: true,
  ): Promise<PhoneDecision>;
  signal: AbortSignal;
  checkpoint?: {
    progress: PhoneNavigationProgress;
    save(progress: PhoneNavigationProgress): Promise<void>;
  };
}) {
  let progress = checkpoint?.progress ?? initialPhoneNavigationProgress();
  const finalTarget = targets.at(-1);
  if (!finalTarget) throw new Error("Phone navigation needs a target");
  const scrolling = targets.some(({ scroll }) => scroll !== undefined);
  const replacing = targets.some(({ text }) => text !== undefined);
  const completed = () => verifiedPhoneNavigation(targets, progress.verified);
  let swipeFrame: PhoneObservation | undefined;
  let taps: { text: string; count: number } | undefined;
  const save = async (patch: Partial<PhoneNavigationProgress>) => {
    const next = { ...progress, ...patch };
    await checkpoint?.save(next);
    progress = next;
  };
  const observe = (signal: AbortSignal) =>
    retry(() => device.observe(deadlineSignal(OBSERVATION_TIMEOUT_MS, signal)), {
      attempts: 3,
      delayMs: [1_000, 2_000],
      signal,
      retryable: isRetryableObservation,
    });
  try {
    const outcome = await runPhoneLoop({
      device: {
        async observe(signal) {
          try {
            return await observe(signal);
          } catch (error) {
            signal.throwIfAborted();
            if (progress.pending !== null && !(error instanceof PhoneNavigationStopped))
              throw new PhoneNavigationUncertain();
            if (isRetryableObservation(error))
              throw new PhoneNavigationRefusal(
                "CONFLICT",
                "The phone could not be reached. Check that the emulator and its gateway are running, then try again.",
              );
            throw error;
          }
        },
        async act(frameId, action, signal) {
          await save({ pending: "dispatching" });
          const result = await device.act(frameId, action, signal).catch(async (error: unknown) => {
            if (error instanceof PhoneNavigationStopped) await save({ pending: null });
            throw error;
          });
          if (result.status === "applied") {
            if (action.kind === "tap" && targets[progress.verified]?.field === true) {
              const text = targets[progress.verified]?.text;
              taps ??= { text: text ?? "", count: 0 };
              if (taps.text !== text) taps = { text: text ?? "", count: 0 };
              taps.count++;
            }
            await save(
              action.kind === "replaceText"
                ? { pending: null, verified: progress.verified + 1, applied: progress.applied + 1 }
                : { pending: "acknowledged", applied: progress.applied + 1 },
            );
          } else if (result.status === "not_applied") {
            await save({ pending: null });
          } else if (action.kind !== "swipe" && action.kind !== "replaceText") {
            let observed: PhoneObservation;
            try {
              observed = await observe(signal);
            } catch (error) {
              signal.throwIfAborted();
              if (error instanceof PhoneNavigationStopped) throw error;
              return result;
            }
            // A tap looking for a text field changes the screen inside its app; that target is
            // reached only once its text is in.
            const target = targets[progress.verified];
            if (target?.text !== undefined || observed.foregroundApp !== target?.packageName)
              return result;
            await save({ pending: null, verified: progress.verified + 1 });
            return { status: "applied" };
          }
          return result;
        },
      },
      signal,
      async decide(frame) {
        const current = targets[progress.verified];
        // A tap that was looking for a text field leaves its app on screen to keep looking in.
        const finding =
          progress.pending === "acknowledged" &&
          current?.field === true &&
          current.packageName === frame.foregroundApp;
        if (
          progress.pending &&
          !finding &&
          (current?.text !== undefined || current?.packageName !== frame.foregroundApp)
        )
          throw new PhoneNavigationUncertain();
        if (finding) await save({ pending: null });
        if (!approvedPackages.has(frame.foregroundApp))
          throw new PhoneNavigationRefusal(
            "FORBIDDEN",
            "The current phone app is outside this binding.",
          );
        if (current?.scroll && progress.pending) {
          if (!swipeFrame || frame.width !== swipeFrame.width || frame.height !== swipeFrame.height)
            throw new PhoneNavigationUncertain();
          const screenChanged = !Buffer.from(swipeFrame.image).equals(frame.image);
          swipeFrame = undefined;
          if (!screenChanged) {
            await save({ pending: null });
            throw new PhoneNavigationStopped(
              "CONFLICT",
              "The phone screen stayed the same after a swipe.",
            );
          }
          await save({ pending: null, verified: progress.verified + 1 });
        } else if (
          current &&
          !current.scroll &&
          current.text === undefined &&
          current.packageName === frame.foregroundApp
        ) {
          await save({ pending: null, verified: progress.verified + 1 });
        }
        const target = targets[progress.verified];
        if (!target) return { kind: "proposeCompletion", summary: "Phone navigation verified" };
        if (progress.remaining === 0)
          throw new PhoneNavigationStopped(
            "CONFLICT",
            "The phone navigation step limit was reached.",
          );
        await save({ remaining: progress.remaining - 1 });
        if (target.text !== undefined) {
          if (target.packageName !== frame.foregroundApp)
            throw new PhoneNavigationStopped("CONFLICT", "The app changed before text entry.");
          if (target.field !== true) return { kind: "replaceText", text: target.text };
          const decision = await decide(target.name, frame, signal, true);
          // The phone model finds the field; the text is the one asked for, never its own.
          if (decision.kind === "replaceText") return { kind: "replaceText", text: target.text };
          if (decision.kind === "tap" && decision.reviewHint === undefined) {
            taps ??= { text: target.text, count: 0 };
            if (taps.text !== target.text) taps = { text: target.text, count: 0 };
            if (taps.count >= MAX_FIELD_TAPS)
              throw new PhoneNavigationStopped(
                "CONFLICT",
                "The phone model did not find a text field.",
              );
            return decision;
          }
          if (
            decision.kind === "wait" ||
            decision.kind === "swipe" ||
            decision.kind === "back" ||
            decision.kind === "requestTakeover" ||
            decision.kind === "requestChoice" ||
            (decision.kind === "launchApp" && decision.app === target.name)
          )
            return decision;
          throw new PhoneNavigationRefusal(
            "FORBIDDEN",
            "The phone model proposed an action outside this task.",
          );
        }
        if (target.scroll) {
          if (target.packageName !== frame.foregroundApp)
            throw new PhoneNavigationStopped("CONFLICT", "The app changed before the next scroll.");
          swipeFrame = frame;
          const down = target.scroll === "down";
          return {
            kind: "swipe",
            start: { x: 500, y: down ? 750 : 250 },
            end: { x: 500, y: down ? 250 : 750 },
          };
        }
        if ((scrolling || replacing) && target.name === undefined) return { kind: "home" };
        const decision = await decide(target.name, frame, signal);
        if (
          decision.kind === "wait" ||
          decision.kind === "requestTakeover" ||
          decision.kind === "requestChoice" ||
          (target.name === undefined && decision.kind === "home") ||
          (decision.kind === "launchApp" && target.name === decision.app)
        )
          return decision;
        throw new PhoneNavigationRefusal(
          "FORBIDDEN",
          "The phone model proposed an action outside this task.",
        );
      },
      verifyCompletion: (frame) => frame.foregroundApp === finalTarget.packageName,
    });
    if (outcome.status === "completed") {
      return {
        status: "completed",
        ...completed(),
        returnedHome:
          finalTarget.name === undefined && !finalTarget.scroll && finalTarget.text === undefined,
        applied: progress.applied,
      };
    }
    return {
      status:
        progress.pending && outcome.status === "budget_exhausted" ? "uncertain" : outcome.status,
      ...completed(),
      applied: progress.applied,
      ...(outcome.status === "blocked" && { reason: outcome.reason }),
    };
  } catch (error) {
    if (
      error instanceof PhoneNavigationUncertain ||
      (error instanceof PhoneNavigationStopped && progress.pending !== null)
    )
      return { status: "uncertain", ...completed(), applied: progress.applied };
    if (error instanceof PhoneNavigationStopped)
      return {
        status: "stopped",
        ...completed(),
        ...((scrolling || replacing) && { applied: progress.applied }),
        reason: error.message,
      };
    if (error instanceof TransientModelError)
      return {
        status: "blocked",
        ...completed(),
        applied: progress.applied,
        reason: "The phone model is temporarily unavailable. Try again in a moment.",
      };
    if (!(error instanceof PhoneNavigationRefusal)) throw error;
    return { status: "blocked", ...completed(), reason: error.message };
  }
}

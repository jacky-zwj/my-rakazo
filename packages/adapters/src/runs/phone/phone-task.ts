import type { PhoneDecision, PhoneDevice, PhoneObservation } from "@rakazo/adapter-kit";
import { runPhoneLoop } from "./phone-loop.js";
import { PhoneNavigationStopped } from "./phone-navigation.js";
import type { PhoneNavigationProgress } from "./phone-navigation-checkpoint.js";

type BoundPhoneApp = { name: string; packageName: string };

const UNBOUND_APP =
  "The phone couldn't match that app to its binding. Choose an app configured for this phone.";

class RetryPhoneAppName extends PhoneNavigationStopped {
  constructor() {
    super("FORBIDDEN", UNBOUND_APP);
  }
}

function boundAppName(value: string, apps: readonly BoundPhoneApp[]) {
  const label = (name: string) => name.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
  const exact = apps.find((app) => app.name === value);
  if (exact) return exact.name;
  const normalized = label(value);
  const matches = apps.filter(
    (app) => app.packageName === value.trim() || label(app.name) === normalized,
  );
  if (matches.length === 1) return matches[0]!.name;
}

/**
 * How a phone task ended, the steps it confirmed, and when completed, the frame judged done.
 * A task resumed with a step still unconfirmed ends uncertain without naming that step.
 */
type PhoneTaskOutcome =
  | (Awaited<ReturnType<typeof runPhoneLoop>> & {
      applied: number;
      completionFrame?: PhoneObservation;
    })
  | { status: "uncertain"; applied: number };

export async function drivePhoneTask({
  device,
  signal,
  apps,
  allowedPackages,
  decide,
  retryDecisionError,
  checkpoint,
}: {
  device: PhoneDevice;
  signal: AbortSignal;
  apps: readonly BoundPhoneApp[];
  allowedPackages: ReadonlySet<string>;
  decide(
    frame: PhoneObservation,
    signal: AbortSignal,
    progress: readonly string[],
    options?: { summary?: string; retryApp?: true },
  ): Promise<PhoneDecision>;
  retryDecisionError(error: unknown): boolean;
  checkpoint: {
    progress: PhoneNavigationProgress;
    save(progress: PhoneNavigationProgress): Promise<void>;
  };
}): Promise<PhoneTaskOutcome> {
  let progress = checkpoint.progress;
  if (progress.pending) return { status: "uncertain", applied: progress.applied };
  const save = async (patch: Partial<PhoneNavigationProgress>) => {
    const next = { ...progress, ...patch };
    await checkpoint.save(next);
    progress = next;
  };
  let proposedSummary = "";
  let completionFrame: PhoneObservation | undefined;
  let retryApp = false;
  const result = await runPhoneLoop({
    signal,
    stepLimit: progress.remaining,
    retryDecisionError: (error) => error instanceof RetryPhoneAppName || retryDecisionError(error),
    device: {
      async observe(signal) {
        const frame = await device.observe(signal);
        if (!allowedPackages.has(frame.foregroundApp))
          throw new PhoneNavigationStopped(
            "FORBIDDEN",
            "The current app is outside the phone binding.",
          );
        return frame;
      },
      async act(frameId, action, signal) {
        await save({ pending: "dispatching" });
        const receipt = await device.act(frameId, action, signal).catch(async (error: unknown) => {
          if (error instanceof PhoneNavigationStopped) await save({ pending: null });
          throw error;
        });
        if (receipt.status !== "unknown")
          await save({
            pending: null,
            applied: progress.applied + (receipt.status === "applied" ? 1 : 0),
          });
        return receipt;
      },
    },
    async decide(frame, recent, signal) {
      if (progress.remaining === 0)
        throw new PhoneNavigationStopped("CONFLICT", "The phone task reached its step limit.");
      await save({ remaining: progress.remaining - 1 });
      const consumed = recent.map(({ kind, foregroundApp }) => `${kind} in ${foregroundApp}`);
      const decision = await decide(
        frame,
        signal,
        consumed,
        retryApp ? { retryApp: true } : undefined,
      );
      if (decision.kind === "launchApp") {
        const app = boundAppName(decision.app, apps);
        if (app) {
          retryApp = false;
          return { ...decision, app };
        }
        if (retryApp) throw new PhoneNavigationStopped("FORBIDDEN", UNBOUND_APP);
        retryApp = true;
        throw new RetryPhoneAppName();
      }
      if (retryApp && decision.kind === "requestChoice")
        throw new PhoneNavigationStopped("FORBIDDEN", UNBOUND_APP);
      retryApp = false;
      if (decision.kind === "tap" && decision.reviewHint)
        return { kind: "requestTakeover", reason: decision.reviewHint };
      if (decision.kind === "proposeCompletion") proposedSummary = decision.summary;
      return decision;
    },
    async verifyCompletion(frame, signal) {
      try {
        const checked = await decide(frame, signal, [], { summary: proposedSummary });
        if (checked.kind !== "proposeCompletion") return false;
        completionFrame = frame;
        return true;
      } catch (error) {
        if (retryDecisionError(error)) return false;
        throw error;
      }
    },
  });
  if (result.status === "completed" && completionFrame)
    return { ...result, applied: progress.applied, completionFrame };
  return { ...result, applied: progress.applied };
}

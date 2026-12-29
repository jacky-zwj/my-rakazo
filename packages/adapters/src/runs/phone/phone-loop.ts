import { createHash } from "node:crypto";
import type {
  PhoneAction,
  PhoneActionResult,
  PhoneDecision,
  PhoneDevice,
  PhoneObservation,
} from "@rakazo/adapter-kit";
import { TransientModelError } from "@rakazo/adapter-kit";
import { abortableDelay, retry } from "@rakazo/core";
import { PHONE_NAVIGATION_STEP_LIMIT } from "./phone-navigation-checkpoint.js";

const MAX_REVISITS = 3;
const RECENT_STEPS = 6;
const MAX_WAIT_MS = 5_000;
const MAX_PROGRESS = 8;
const MAX_MODEL_RETRY_WAIT_MS = 5_000;

type AppliedAction = { kind: PhoneAction["kind"]; foregroundApp: string };
type PhoneLoopResult = { applied: number } & (
  | { status: "completed"; summary: string }
  | { status: "takeover"; reason: string }
  | { status: "choice" | "unverified" | "stuck" | "budget_exhausted" }
  | { status: "uncertain"; action: PhoneAction["kind"] }
  | { status: "blocked"; reason: Extract<PhoneActionResult, { status: "not_applied" }>["reason"] }
);

interface PhoneLoopRequest {
  /** The caller owns the per-action permission check, device lease and durable effect record. */
  device: PhoneDevice;
  signal: AbortSignal;
  stepLimit?: number;
  decide(
    observation: PhoneObservation,
    progress: readonly AppliedAction[],
    signal: AbortSignal,
  ): Promise<PhoneDecision>;
  verifyCompletion(observation: PhoneObservation, signal: AbortSignal): boolean | Promise<boolean>;
  retryDecisionError?(error: unknown): boolean;
}

export async function runPhoneLoop({
  device,
  decide,
  verifyCompletion,
  retryDecisionError,
  signal,
  stepLimit = PHONE_NAVIGATION_STEP_LIMIT,
}: PhoneLoopRequest): Promise<PhoneLoopResult> {
  let applied = 0;
  const progress: AppliedAction[] = [];
  const recent: string[] = [];

  for (let step = 0; step < stepLimit; step++) {
    const { observed, decision } = await retry(
      async () => {
        signal.throwIfAborted();
        const observed = await device.observe(signal);
        signal.throwIfAborted();
        return { observed, decision: await decide(observed, [...progress], signal) };
      },
      {
        attempts: 3,
        signal,
        retryable: (error) =>
          retryDecisionError?.(error) === true ||
          (error instanceof TransientModelError &&
            (!("retryAfterMs" in error) ||
              typeof error.retryAfterMs !== "number" ||
              error.retryAfterMs <= MAX_MODEL_RETRY_WAIT_MS)),
      },
    );
    signal.throwIfAborted();

    if (decision.kind === "proposeCompletion") {
      const verified = await verifyCompletion(observed, signal);
      signal.throwIfAborted();
      return verified
        ? { status: "completed", summary: decision.summary, applied }
        : { status: "unverified", applied };
    }
    if (decision.kind === "requestTakeover")
      return { status: "takeover", reason: decision.reason, applied };
    if (decision.kind === "requestChoice") return { status: "choice", applied };

    // The same action on the same pixels counts across brief animation cycles and fresh frame IDs.
    const action = decision.kind === "tap" ? { kind: "tap", point: decision.point } : decision;
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([observed.foregroundApp, action]))
      .update(observed.image)
      .digest("hex");
    if (recent.filter((prior) => prior === fingerprint).length >= MAX_REVISITS)
      return { status: "stuck", applied };
    recent.push(fingerprint);
    if (recent.length > RECENT_STEPS) recent.shift();

    if (decision.kind === "wait") {
      if (!Number.isFinite(decision.ms) || decision.ms < 0)
        return { status: "blocked", reason: "unsupported_action", applied };
      await abortableDelay(Math.min(MAX_WAIT_MS, decision.ms), signal);
      continue;
    }

    const result = await device.act(observed.frameId, decision, signal);
    if (result.status === "unknown") return { status: "uncertain", action: decision.kind, applied };
    if (result.status === "not_applied") {
      if (result.reason === "stale_frame") continue;
      return { status: "blocked", reason: result.reason, applied };
    }

    applied++;
    progress.push({ kind: decision.kind, foregroundApp: observed.foregroundApp });
    if (progress.length > MAX_PROGRESS) progress.shift();
  }

  return { status: "budget_exhausted", applied };
}

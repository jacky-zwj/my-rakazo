import { randomUUID } from "node:crypto";
import { PHONE_TAKEOVER_EFFECT, phoneTakeoverEffectRequest } from "@rakazo/contracts";
import { displayName } from "@rakazo/core";
import type { PhoneControlTarget } from "@rakazo/db";
import { readPhoneTakeover, releasePhoneTakeover, reservePhoneTakeover } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { scheduleRunSecretsExpiry } from "../../secrets/run-secrets-expiry.js";
import type { RunContext } from "../assembly/run-context.js";
import { persistTurnCheckpoint } from "../assembly/run-context.js";
import { enqueueSteeringContinuation } from "../lifecycle/run-lifecycle.js";
import { notifyRun } from "../lifecycle/run-notifications.js";
import { publishNarrationBeforeAsk } from "../lifecycle/run-progress.js";
import type { ToolCall } from "../tools/run-tool-gate.js";

const message = "Take over the Android emulator, then resume the phone task.";

type TakeoverResult = { status: "paused" | "resume" } | { status: "stopped"; reason: string };

export async function phoneTakeover(
  ctx: RunContext,
  call: ToolCall,
  effectId: string,
  step: number,
  target: PhoneControlTarget,
  signal: AbortSignal,
): Promise<TakeoverResult> {
  const { deps, run, runId, workerId, fence } = ctx;
  const { prisma, userDevices } = deps;
  const unavailable = {
    status: "stopped",
    reason: "Phone control is unavailable. Check that the emulator gateway is connected.",
  } as const;
  if (!userDevices?.setPhoneManualControl) return unavailable;

  const idempotencyKey = `${PHONE_TAKEOVER_EFFECT}:${effectId}:${step}`;
  const previous = await prisma.externalEffect.findFirst({
    where: { idempotencyKey, runId, spaceId: run.spaceId, kind: PHONE_TAKEOVER_EFFECT },
    select: { status: true, request: true },
  });
  if (previous) {
    const { data } = phoneTakeoverEffectRequest.safeParse(previous.request);
    if (!data || (previous.status !== "approved" && previous.status !== "denied"))
      return { status: "stopped", reason: "The phone takeover was not answered." };
    const { generation } = data;
    const current = await readPhoneTakeover(prisma, target, runId, generation);
    if (!current) return unavailable;
    if (current.holder === "takeover") {
      const released = await bestEffort(
        "confirm the emulator returned phone control",
        userDevices.setPhoneManualControl({ ...target, generation }, "release", signal),
      );
      signal.throwIfAborted();
      if (!released) return unavailable;
      if (
        (await releasePhoneTakeover(prisma, target, runId, generation)).count !== 1 &&
        (await readPhoneTakeover(prisma, target, runId, generation))?.holder !== "idle"
      )
        return unavailable;
    }
    return previous.status === "denied"
      ? { status: "stopped", reason: "You ended the phone task during takeover." }
      : { status: "resume" };
  }

  const generation = await reservePhoneTakeover(prisma, target, { id: runId, workerId, fence });
  if (generation === undefined) return unavailable;
  const held = await bestEffort(
    "confirm the emulator handed over phone control",
    userDevices.setPhoneManualControl({ ...target, generation }, "hold", signal),
  );
  signal.throwIfAborted();
  if (!held) return unavailable;

  if (ctx.replyMode === "chat") await publishNarrationBeforeAsk(ctx);
  await ctx.computer.checkpoint.flush();
  await persistTurnCheckpoint(ctx, call.executionId);
  await ctx.settleRunningHelpers();
  const id = randomUUID();
  const paused = await deps.events.pauseRunForInput({
    spaceId: run.spaceId,
    threadId: run.threadId,
    botId: run.botId,
    runId,
    attemptId: ctx.attempt.id,
    leaseOwner: workerId,
    leaseFence: fence,
    onPaused: async (tx) => {
      await scheduleRunSecretsExpiry(deps.jobs, runId)(tx);
      await tx.externalEffect.create({
        data: {
          id,
          runId,
          spaceId: run.spaceId,
          idempotencyKey,
          kind: PHONE_TAKEOVER_EFFECT,
          status: "intended",
          request: { generation },
        },
      });
    },
    blocks: [
      {
        kind: "ask",
        text: message,
        phoneTakeover: true,
        approvalEffectId: id,
        status: "pending",
        actions: [
          { id: "allow", label: "Resume phone task" },
          { id: "deny", label: "End phone task" },
        ],
      },
    ],
  });
  if (!paused) return unavailable;
  await enqueueSteeringContinuation(deps, paused.continuationRunId);
  await notifyRun(deps, run, {
    kind: "takeover",
    title: `${displayName(ctx.bot.name, "Bot")} needs you on the phone`,
    body: message,
    botId: run.botId,
    threadId: run.threadId,
  });
  return { status: "paused" };
}

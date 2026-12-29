import type { PhoneObservation } from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import { CATALOG_APPROVAL_TOOL, PHONE_NAVIGATION_TOOL } from "@rakazo/contracts";
import { messageBlockForArtifact } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { Prisma, releaseStoppedPhoneControls } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import {
  approvalRoutesMatch,
  boundDirectApprovalDetails,
  boundDirectApprovalRequest,
  completeExternalEffect,
} from "../../approvals/approval-effect.js";
import { attachWorkspaceFileToThread } from "../../storage/thread-artifacts.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall } from "../tools/run-tool-gate.js";
import type { PhoneNavigationCheckpoint } from "./phone-navigation-checkpoint.js";
import { phoneNavigationCheckpoint } from "./phone-navigation-checkpoint.js";

function phoneApprovalRoute(bindingId: string) {
  return {
    connectorId: "phone",
    resourceId: bindingId,
    toolName: PHONE_NAVIGATION_TOOL,
  };
}

export function phoneNavigationEffectRequest(bindingId: string, args: Record<string, unknown>) {
  return boundDirectApprovalRequest(phoneApprovalRoute(bindingId), args, CATALOG_APPROVAL_TOOL);
}

export function phoneNavigationApprovalMatches(request: unknown, bindingId: string) {
  const approved = boundDirectApprovalDetails(request, CATALOG_APPROVAL_TOOL);
  return approvalRoutesMatch(approved?.route, phoneApprovalRoute(bindingId));
}

export function phoneRunLeaseWhere(ctx: Pick<RunContext, "runId" | "workerId" | "fence">) {
  return {
    id: ctx.runId,
    status: "running",
    leaseOwner: ctx.workerId,
    leaseFence: ctx.fence,
    leaseExpiresAt: { gt: new Date() },
  };
}

function withPhoneRunLease<T>(
  prisma: PrismaClient,
  ctx: Pick<RunContext, "runId" | "workerId" | "fence">,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await lockPhoneRunLease(tx, ctx);
    return write(tx);
  });
}

async function lockPhoneRunLease(
  tx: Prisma.TransactionClient,
  ctx: Pick<RunContext, "runId" | "workerId" | "fence">,
) {
  await tx.$queryRaw`SELECT id FROM runs WHERE id = ${ctx.runId} FOR SHARE`;
  const live = await tx.run.findFirst({ where: phoneRunLeaseWhere(ctx), select: { id: true } });
  if (!live) throw new Error("Run lease expired during phone navigation");
}

export function writePhoneNavigationCheckpoint(
  ctx: RunContext,
  effectId: string,
  previous: PhoneNavigationCheckpoint | undefined,
  checkpoint: PhoneNavigationCheckpoint,
) {
  return withPhoneRunLease(ctx.deps.prisma, ctx, async (tx) => {
    const saved = await tx.externalEffect.updateMany({
      where: {
        id: effectId,
        runId: ctx.runId,
        spaceId: ctx.run.spaceId,
        kind: PHONE_NAVIGATION_TOOL,
        status: "executing",
        result: { equals: previous ?? Prisma.DbNull },
      },
      data: { result: checkpoint },
    });
    if (saved.count !== 1) throw new Error("Phone navigation checkpoint changed");
  });
}

export function finishPhoneNavigationEffect(ctx: RunContext, call: ToolCall, result: unknown) {
  return withPhoneRunLease(ctx.deps.prisma, ctx, async (tx) => {
    if (!(await call.persistEffectResult(result, tx)))
      throw new Error("Phone navigation result could not be saved");
    return result;
  });
}

export async function finishPhoneTaskWithScreenshot(
  ctx: RunContext,
  call: ToolCall,
  result: { status: "completed"; summary: string; applied: number },
  frame: PhoneObservation,
) {
  const { deps, run } = ctx;
  if (deps.artifacts) {
    try {
      ctx.context.signal.throwIfAborted();
      const extension = frame.mimeType === "image/jpeg" ? "jpg" : "png";
      const stamp = frame.capturedAt.replaceAll(":", "-");
      const { block } = await attachWorkspaceFileToThread(
        { ...deps, artifacts: deps.artifacts },
        {
          spaceId: run.spaceId,
          userId: run.userId,
          botId: run.botId,
          runId: run.id,
          filePath: `phone-screenshot-${stamp}.${extension}`,
          bytes: frame.image,
          operationId: run.id,
          ownerOnly: true,
          // Save the image reference with the result so replay can reply without another capture.
          async onAttached(tx, artifact) {
            ctx.context.signal.throwIfAborted();
            await lockPhoneRunLease(tx, ctx);
            const screenshot = messageBlockForArtifact(artifact);
            if (!(await call.persistEffectResult({ ...result, screenshot }, tx)))
              throw new Error("Phone navigation result could not be saved");
          },
        },
      );
      return { ...result, screenshot: block };
    } catch (error) {
      ctx.context.signal.throwIfAborted();
      const effect = await deps.prisma.externalEffect.findUnique({
        where: { id: call.applied!.effect.id },
        select: { status: true, result: true },
      });
      if (effect?.status === "completed") return effect.result;
      getLogger().warn("phone screenshot could not be attached", { error });
    }
  }
  return finishPhoneNavigationEffect(ctx, call, { ...result, screenshotUnavailable: true });
}

/** Stop holds the cancelled run rows, so a worker can no longer change these checkpoints. */
export async function finishStoppedPhoneNavigation(
  tx: Prisma.TransactionClient,
  runIds: readonly string[],
) {
  const notes = new Map<string, Omit<Extract<MessageBlock, { kind: "meta" }>, "kind">>();
  if (runIds.length === 0) return notes;
  const effects = await tx.externalEffect.findMany({
    where: {
      runId: { in: [...runIds] },
      run: { status: "cancelled" },
      kind: PHONE_NAVIGATION_TOOL,
      status: "executing",
    },
    select: { id: true, runId: true, result: true },
  });
  for (const effect of effects) {
    const progress = phoneNavigationCheckpoint.safeParse(effect.result).data?.progress;
    const unrecognized = effect.result !== null && !progress;
    const pending = progress?.pending ?? null;
    const applied = progress?.applied ?? 0;
    const uncertain = Boolean(pending || unrecognized);
    const result = {
      status: uncertain ? "uncertain" : "stopped",
      ...(!unrecognized && { applied, verified: progress?.verified ?? 0 }),
    };
    if (!(await completeExternalEffect(tx, effect.id, "executing", result))) continue;
    const confirmed = unrecognized
      ? "The device outcome is uncertain."
      : applied === 0
        ? "No device actions were confirmed."
        : `The device acknowledged ${applied} ${applied === 1 ? "action" : "actions"}.`;
    const incomplete = pending ? " The outcome of the last action is uncertain." : "";
    notes.set(effect.runId, {
      text: `Phone task stopped. ${confirmed}${incomplete}`,
      phoneStop: { ...(unrecognized ? {} : { applied }), uncertain },
    });
  }
  await releaseStoppedPhoneControls(tx, [...notes.keys()]);
  return notes;
}

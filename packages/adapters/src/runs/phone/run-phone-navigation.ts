import { PHONE_TAKEOVER_EFFECT } from "@rakazo/contracts";
import { deadlineSignal, resolveActionApproval } from "@rakazo/core";
import type { PhoneRunControl } from "@rakazo/db";
import {
  acquirePhoneRunControl,
  freshUserLocation,
  phoneRunControlsDevice,
  releasePhoneRunControl,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { RunContext } from "../assembly/run-context.js";
import { pauseForApproval, persistTurnCheckpoint } from "../assembly/run-context.js";
import type { ToolCall, ToolHandler } from "../tools/run-tool-gate.js";
import { refusal } from "../turn/tool-refusal.js";
import type { PhoneNavigationTarget } from "./phone-navigation.js";
import {
  drivePhoneNavigation,
  PhoneNavigationStopped,
  verifiedPhoneNavigation,
} from "./phone-navigation.js";
import { phoneFieldGoal, phoneNavigationGoal } from "./phone-navigation.prompt.js";
import { PHONE_NAVIGATION_TOOL, phoneNavigationArgs } from "./phone-navigation.tool-definition.js";
import type { PhoneNavigationCheckpoint } from "./phone-navigation-checkpoint.js";
import {
  initialPhoneNavigationProgress,
  phoneNavigationCheckpoint,
} from "./phone-navigation-checkpoint.js";
import {
  finishPhoneNavigationEffect,
  phoneNavigationApprovalMatches,
  phoneRunLeaseWhere,
  writePhoneNavigationCheckpoint,
} from "./phone-navigation-record.js";
import { activePhoneBinding } from "./phone-run-binding.js";
import { phoneTakeover } from "./run-phone-takeover.js";

export const runPhoneNavigation: ToolHandler = (ctx, call) => navigate(ctx, call);

export async function phoneNavigationBeforeApproval(ctx: RunContext, request: unknown) {
  const binding = ctx.tools.phoneNavigation;
  // The approval pause itself resumes the run as a later attempt from a saved turn
  // checkpoint, which the generic taint heuristics (earlier attempt, any checkpoint)
  // always count — so those cannot gate this call. The binding-routed request, the
  // per-step lease checks, steering interruption, and Block rules re-read before each
  // input are the protections that matter here.
  if (!binding || !phoneNavigationApprovalMatches(request, binding.id))
    return refusal(
      "phone_navigation_unavailable",
      "Phone navigation needs a new request in the owner's chat.",
    );
  const ended = await ctx.deps.prisma.externalEffect.findFirst({
    where: { runId: ctx.runId, kind: PHONE_TAKEOVER_EFFECT, status: "denied" },
    select: { id: true },
  });
  if (ended) return refusal("phone_takeover_ended", "The user ended phone navigation in this run.");
}

export async function recoverPhoneNavigation(
  ctx: RunContext,
  call: ToolCall,
  needsApproval: boolean,
) {
  if (call.name !== PHONE_NAVIGATION_TOOL || call.applied?.effect.status !== "executing") return;
  const stored = phoneNavigationCheckpoint.safeParse(call.applied.effect.result);
  if (!stored.success) return;
  const saved = stored.data;
  if (needsApproval && !saved.approved) return;
  if (saved.fence >= ctx.fence) return { status: "uncertain" };
  const binding = ctx.tools.phoneNavigation;
  if (!binding || saved.bindingId !== binding.id || !ctx.deps.userDevices?.phoneDevice) return;
  return navigate(ctx, call, saved);
}

async function navigate(ctx: RunContext, call: ToolCall, saved?: PhoneNavigationCheckpoint) {
  const { phoneNavigation: binding } = ctx.tools;
  const { prisma, userDevices } = ctx.deps;
  if (!binding || !userDevices?.phoneDevice || !call.applied)
    return call.finish({ error: "Phone navigation is unavailable for this turn." });
  const { effect } = call.applied;
  const effectId = effect.id;
  const approved = saved?.approved || effect.status === "approved";
  if (!saved && !phoneNavigationApprovalMatches(effect.request, binding.id))
    return call.finish({ error: "The phone binding changed. Send a new request to use it." });
  const input = phoneNavigationArgs.safeParse(call.args);
  if (!input.success)
    return call.finish({
      error: "Choose up to four configured phone apps, or one app when scrolling.",
    });
  const targets = input.data.apps.flatMap((name) => {
    const target = binding.apps.find((app) => app.name === name);
    return target ? [target] : [];
  });
  if (targets.length !== input.data.apps.length)
    return call.finish({ error: "Choose only configured phone apps." });
  const { scroll, replace_text: text, enter_text: entered } = input.data;
  const destinations: PhoneNavigationTarget[] = [...targets];
  if (scroll) {
    for (let step = 0; step < scroll.count; step++)
      destinations.push({ packageName: targets[0]!.packageName, scroll: scroll.direction });
  }
  if (text !== undefined) {
    const [target] = targets;
    if (!target?.textInput)
      return call.finish({ error: "The selected app does not support phone text replacement." });
    destinations.push({ packageName: target.packageName, text });
  }
  if (entered !== undefined) {
    const [target] = targets;
    destinations.push({
      name: target!.name,
      packageName: target!.packageName,
      text: entered,
      field: true,
    });
  }
  if (input.data.return_home) destinations.push({ packageName: binding.launcherPackage });
  if (
    saved &&
    (saved.progress.verified > destinations.length ||
      (saved.progress.pending !== null && saved.progress.verified === destinations.length))
  )
    return;
  // No taint heuristic here either: an always-allow rule is the owner's standing decision, and
  // the generic heuristics (a kept tool result earlier in the chat, a resumed attempt) would
  // make navigation permanently unavailable for it. The binding-routed request, the per-step
  // lease checks, steering interruption and Block rules are the protections that apply.

  const { run, runId } = ctx;
  const target = {
    botId: run.botId,
    spaceId: run.spaceId,
    userId: run.userId,
    deviceId: binding.deviceId,
    bindingId: binding.id,
  };
  let control: PhoneRunControl | undefined;
  const signal = deadlineSignal(90_000, ctx.context.signal);
  const startedAt = saved ? new Date(saved.startedAt) : call.applied.effect.createdAt;
  let checkpoint = saved;
  let ownsCheckpoint = false;
  const save = async (
    progress: PhoneNavigationCheckpoint["progress"],
    takeover = checkpoint?.takeover,
  ) => {
    const next: PhoneNavigationCheckpoint = {
      type: "phone_navigation",
      version: 1,
      bindingId: binding.id,
      ...(approved && { approved: true as const }),
      ...(takeover && { takeover }),
      fence: ctx.fence,
      startedAt: startedAt.toISOString(),
      progress,
    };
    await writePhoneNavigationCheckpoint(ctx, effectId, checkpoint, next);
    checkpoint = next;
  };
  const stop = (reason: string) => {
    const progress = checkpoint?.progress;
    return {
      status: progress?.pending ? "uncertain" : "stopped",
      ...verifiedPhoneNavigation(destinations, progress?.verified ?? 0),
      ...(progress && { applied: progress.applied }),
      reason,
    };
  };
  const ensureCurrent = async () => {
    signal.throwIfAborted();
    const [active, steering] = await Promise.all([
      control
        ? phoneRunControlsDevice(prisma, target, control)
        : prisma.run.findFirst({
            where: {
              ...phoneRunLeaseWhere(ctx),
              bot: { phoneBinding: { id: binding.id, ...activePhoneBinding(run) } },
            },
            select: { id: true },
          }),
      prisma.steeringMessage.findFirst({
        where: {
          botId: run.botId,
          userId: run.userId,
          message: { threadId: run.threadId },
          AND: [
            { OR: [{ runId }, { runId: null, originTrigger: null }] },
            { OR: [{ claimedAt: null }, { createdAt: { gte: startedAt } }] },
          ],
        },
        select: { id: true },
      }),
    ]);
    signal.throwIfAborted();
    if (!active) throw new PhoneNavigationStopped("CONFLICT", "The run or phone control changed.");
    if (steering)
      throw new PhoneNavigationStopped("CONFLICT", "A new message paused phone navigation.");
  };
  const modelForStep = async () => {
    const adapter = await import("../../providers/model/autoglm/phone-completion.js");
    const model = await bestEffort(
      "resolve the configured phone navigation model",
      binding.resolveModel(),
    );
    return model &&
      model.connectionId === binding.credentialId &&
      model.id === binding.modelId &&
      adapter.supportsAutoGlmPhoneModel(model)
      ? { model, request: adapter.requestAutoGlmPhoneDecision }
      : undefined;
  };
  let model: ReturnType<typeof modelForStep> | undefined;

  let result: unknown;
  try {
    if (!saved && !call.claimedEffect) {
      await ensureCurrent();
      const replay = await call.claimOrReturn("intended");
      if (replay !== undefined) return replay;
    }
    const progress = saved?.progress ?? initialPhoneNavigationProgress();
    await save(progress);
    ownsCheckpoint = true;
    call.claimedEffect = true;
    // Pin the original Pi call before the first observation or effect on the device.
    if (!saved) await persistTurnCheckpoint(ctx, call.executionId);
    if (saved?.takeover?.status === "requested") {
      await ensureCurrent();
      const { step } = saved.takeover;
      const handoff = await phoneTakeover(ctx, call, effectId, step, target, signal);
      if (handoff.status === "paused") return pauseForApproval(ctx);
      if (handoff.status === "stopped")
        return await finishPhoneNavigationEffect(ctx, call, stop(handoff.reason));
      await save(progress, { step, status: "returned" });
    }
    control = await acquirePhoneRunControl(prisma, target, {
      id: runId,
      workerId: ctx.workerId,
      fence: ctx.fence,
    });
    if (!control)
      throw new PhoneNavigationStopped("CONFLICT", "The phone is busy or its binding changed.");
    // The place the person reported goes on the phone before the run's first look at it.
    const location = await freshUserLocation(prisma, run.userId);
    const device = userDevices.phoneDevice({ ...target, control, ...(location && { location }) });
    const outcome = await drivePhoneNavigation({
      device: {
        async observe(signal) {
          await ensureCurrent();
          return device.observe(signal);
        },
        async act(frameId, action, signal) {
          ctx.trust.forgetApprovalRules();
          const rules = await ctx.trust.loadApprovalRules();
          if (resolveActionApproval({ toolName: PHONE_NAVIGATION_TOOL, rules }) === "deny")
            throw new PhoneNavigationStopped(
              "FORBIDDEN",
              "Phone navigation is blocked in this space.",
            );
          await ensureCurrent();
          return device.act(frameId, action, signal);
        },
      },
      targets: destinations,
      approvedPackages: new Set([
        binding.launcherPackage,
        ...binding.apps.map((app) => app.packageName),
      ]),
      async decide(app, observation, signal, field) {
        await ensureCurrent();
        model ??= modelForStep();
        const step = await model;
        if (!step)
          throw new PhoneNavigationStopped(
            "CONFLICT",
            "The phone navigation model is unavailable.",
          );
        await ensureCurrent();
        return step.request(
          step.model,
          {
            goal: field ? phoneFieldGoal(app!) : phoneNavigationGoal(app),
            apps: app === undefined ? [] : [app],
            observation,
          },
          { runId, signal },
        );
      },
      signal,
      checkpoint: { progress, save },
    });
    result = outcome;
    if (outcome.status === "takeover") {
      const current = checkpoint!;
      const step = current.progress.verified;
      if (current.takeover?.status === "returned" && current.takeover.step === step) {
        result = stop("The phone still needs manual input after takeover.");
      } else {
        await ensureCurrent();
        await save(current.progress, { step, status: "requested" });
        const handoff = await phoneTakeover(ctx, call, effectId, step, target, signal);
        if (handoff.status === "paused") return pauseForApproval(ctx);
        if (handoff.status === "stopped") result = stop(handoff.reason);
      }
    }
  } catch (error) {
    ctx.context.signal.throwIfAborted();
    if (!(error instanceof PhoneNavigationStopped) && !signal.aborted) throw error;
    result = stop(
      error instanceof PhoneNavigationStopped ? error.message : "Phone navigation timed out.",
    );
  } finally {
    if (control)
      await bestEffort("release phone control", releasePhoneRunControl(prisma, target, control));
  }
  return ownsCheckpoint ? finishPhoneNavigationEffect(ctx, call, result) : call.finish(result);
}

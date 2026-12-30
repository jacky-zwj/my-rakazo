import type { PhoneObservation } from "@rakazo/adapter-kit";
import { ModelAccountError, ModelOutputError, TransientModelError } from "@rakazo/adapter-kit";
import { PHONE_TAKEOVER_EFFECT } from "@rakazo/contracts";
import { deadlineSignal, redactSecrets, resolveActionApproval } from "@rakazo/core";
import type { PhoneRunControl } from "@rakazo/db";
import {
  acquirePhoneRunControl,
  freshUserLocation,
  phoneRunControlsDevice,
  releasePhoneRunControl,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { PhoneDecisionFormatError } from "../../providers/model/autoglm/phone-decision-error.js";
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
import {
  PHONE_ACTION_FORMAT_RETRY,
  PHONE_APP_NAME_RETRY,
  PHONE_TASK_CONSTRAINTS,
  phoneFieldGoal,
  phoneNavigationGoal,
  VERIFY_PHONE_TASK,
} from "./phone-navigation.prompt.js";
import { PHONE_NAVIGATION_TOOL, phoneNavigationArgs } from "./phone-navigation.tool-definition.js";
import type { PhoneNavigationCheckpoint } from "./phone-navigation-checkpoint.js";
import {
  initialPhoneNavigationProgress,
  phoneNavigationCheckpoint,
} from "./phone-navigation-checkpoint.js";
import {
  finishPhoneNavigationEffect,
  finishPhoneTaskWithScreenshot,
  phoneNavigationApprovalMatches,
  phoneRunLeaseWhere,
  writePhoneNavigationCheckpoint,
} from "./phone-navigation-record.js";
import { activePhoneBinding } from "./phone-run-binding.js";
import { drivePhoneTask } from "./phone-task.js";
import { phoneTakeover } from "./run-phone-takeover.js";

const PHONE_TASK_TIMEOUT_MS = 8 * 60_000;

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

function phoneDestinations(
  binding: NonNullable<RunContext["tools"]["phoneNavigation"]>,
  args: unknown,
) {
  const input = phoneNavigationArgs.safeParse(args);
  if (!input.success)
    return { error: "Choose up to four configured phone apps, or one app when scrolling." };
  const targets = input.data.apps.flatMap((name) => {
    const target = binding.apps.find((app) => app.name === name);
    return target ? [target] : [];
  });
  if (targets.length !== input.data.apps.length)
    return { error: "Choose only configured phone apps." };
  const { scroll, replace_text: text, enter_text: entered } = input.data;
  const destinations: PhoneNavigationTarget[] = [...targets];
  if (scroll) {
    for (let step = 0; step < scroll.count; step++)
      destinations.push({ packageName: targets[0]!.packageName, scroll: scroll.direction });
  }
  if (text !== undefined) {
    const [target] = targets;
    if (!target?.textInput)
      return { error: "The selected app does not support phone text replacement." };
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
  return { destinations };
}

async function navigate(ctx: RunContext, call: ToolCall, saved?: PhoneNavigationCheckpoint) {
  const { phoneNavigation: binding, directPhone } = ctx.tools;
  const { prisma, userDevices } = ctx.deps;
  if (!binding || !userDevices?.phoneDevice || !call.applied)
    return call.finish({ error: "Phone navigation is unavailable for this turn." });
  const { effect } = call.applied;
  const effectId = effect.id;
  const approved = saved?.approved || effect.status === "approved";
  if (!saved && !phoneNavigationApprovalMatches(effect.request, binding.id))
    return call.finish({ error: "The phone binding changed. Send a new request to use it." });
  const parsed = directPhone ? { destinations: [] } : phoneDestinations(binding, call.args);
  if (!parsed.destinations) return call.finish({ error: parsed.error });
  const destinations = parsed.destinations;
  const goal = directPhone ? redactSecrets(ctx.task.prompt, ctx.secrets) : undefined;
  if (directPhone && !goal?.trim()) return call.finish({ error: "Send the phone task as text." });
  if (
    !directPhone &&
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
  const timeoutMs = directPhone ? PHONE_TASK_TIMEOUT_MS : 90_000;
  const signal = deadlineSignal(timeoutMs, ctx.context.signal);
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
      ...(!directPhone && verifiedPhoneNavigation(destinations, progress?.verified ?? 0)),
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
  let modelIndex = 0;
  let model: ReturnType<typeof binding.resolveModel> | undefined;
  let repair: PhoneDecisionFormatError | undefined;

  let result: unknown;
  let completedTask:
    | { result: { status: "completed"; summary: string; applied: number }; frame: PhoneObservation }
    | undefined;
  try {
    if (!saved && !call.claimedEffect) {
      await ensureCurrent();
      const replay = await call.claimOrReturn("intended");
      if (replay !== undefined) return replay;
    }
    const progress = saved?.progress ?? initialPhoneNavigationProgress(directPhone);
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
    control = await acquirePhoneRunControl(
      prisma,
      target,
      {
        id: runId,
        workerId: ctx.workerId,
        fence: ctx.fence,
      },
      timeoutMs,
    );
    if (!control)
      throw new PhoneNavigationStopped("CONFLICT", "The phone is busy or its binding changed.");
    // The place the person reported goes on the phone before the run's first look at it.
    const location = await freshUserLocation(prisma, run.userId);
    const device = userDevices.phoneDevice({ ...target, control, ...(location && { location }) });
    const taskDevice = {
      async observe(signal: AbortSignal) {
        await ensureCurrent();
        return device.observe(signal);
      },
      async act(...[frameId, action, signal]: Parameters<typeof device.act>) {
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
    };
    const approvedPackages = new Set([
      binding.launcherPackage,
      ...binding.apps.map((app) => app.packageName),
    ]);
    type StepRequest = Parameters<
      typeof import("../../providers/model/autoglm/phone-completion.js").requestAutoGlmPhoneDecision
    >[1];
    const requestDecision = async (request: StepRequest, signal: AbortSignal) => {
      const adapter = await import("../../providers/model/autoglm/phone-completion.js");
      for (;;) {
        await ensureCurrent();
        const choice = binding.choices[modelIndex];
        if (!choice) throw new ModelAccountError("Choose a phone model in model settings.");
        const verifying = request.doneWhen !== undefined;
        try {
          model ??= binding.resolveModel(choice);
          const active = await model;
          if (
            active.connectionId !== choice.credentialId ||
            active.id !== choice.modelId ||
            !adapter.supportsAutoGlmPhoneModel(active)
          )
            throw new ModelAccountError("The selected phone model is unavailable.");
          const send = async (correction?: PhoneDecisionFormatError) => {
            await ensureCurrent();
            return adapter.requestAutoGlmPhoneDecision(
              active,
              correction
                ? {
                    ...request,
                    constraints: [...(request.constraints ?? []), PHONE_ACTION_FORMAT_RETRY],
                    ...(correction.truncated && { retryTruncatedOutput: true }),
                  }
                : request,
              { runId, signal },
            );
          };
          const decision = await send(repair).catch((error) => {
            if (
              !directPhone ||
              !verifying ||
              !(error instanceof PhoneDecisionFormatError) ||
              repair
            )
              throw error;
            return send(error);
          });
          repair = undefined;
          return decision;
        } catch (error) {
          signal.throwIfAborted();
          if (!directPhone) throw error;
          const freshRetry = error instanceof PhoneDecisionFormatError && !repair && !verifying;
          if (error instanceof PhoneDecisionFormatError) repair = error;
          // Failed decisions never reached the phone. A fresh observation can safely retry them.
          if (
            freshRetry ||
            modelIndex + 1 === binding.choices.length ||
            !(
              error instanceof ModelOutputError ||
              error instanceof ModelAccountError ||
              error instanceof TransientModelError
            )
          )
            throw error;
          modelIndex++;
          model = undefined;
          repair = undefined;
        }
      }
    };
    const apps = binding.apps.map(({ name }) => name);
    const taskCheckpoint = { progress, save };
    const outcome =
      goal !== undefined
        ? await drivePhoneTask({
            device: taskDevice,
            signal,
            apps: binding.apps,
            allowedPackages: approvedPackages,
            checkpoint: taskCheckpoint,
            retryDecisionError: (error) => error instanceof PhoneDecisionFormatError,
            // Destructured in the body: a pattern in the parameter loses its contextual type here.
            decide: (observation, signal, confirmed, options = {}) => {
              const { summary, retryApp } = options;
              return requestDecision(
                {
                  goal,
                  apps,
                  observation,
                  confirmed,
                  constraints: [
                    ...PHONE_TASK_CONSTRAINTS,
                    ...(retryApp ? [PHONE_APP_NAME_RETRY] : []),
                    ...(summary === undefined ? [] : [VERIFY_PHONE_TASK]),
                  ],
                  ...(summary !== undefined && { doneWhen: summary }),
                },
                signal,
              );
            },
          })
        : await drivePhoneNavigation({
            device: taskDevice,
            signal,
            targets: destinations,
            approvedPackages,
            checkpoint: taskCheckpoint,
            decide: (app, observation, signal, field) =>
              requestDecision(
                {
                  goal: field ? phoneFieldGoal(app!) : phoneNavigationGoal(app),
                  apps: app === undefined ? [] : [app],
                  observation,
                },
                signal,
              ),
          });
    if (outcome.status === "completed" && "completionFrame" in outcome && outcome.completionFrame) {
      const completed = {
        status: "completed" as const,
        summary: outcome.summary,
        applied: outcome.applied,
      };
      completedTask = { result: completed, frame: outcome.completionFrame };
      result = completed;
    } else {
      result = outcome;
    }
    if (outcome.status === "takeover") {
      const current = checkpoint!;
      const step = directPhone ? current.progress.applied : current.progress.verified;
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
    const controlledStop =
      error instanceof PhoneNavigationStopped || (directPhone && error instanceof ModelOutputError);
    if (!controlledStop && !signal.aborted) throw error;
    result = {
      ...stop(controlledStop ? error.message : "Phone navigation timed out."),
      ...(directPhone && error instanceof PhoneDecisionFormatError && { invalidModelAction: true }),
    };
  } finally {
    if (control)
      await bestEffort("release phone control", releasePhoneRunControl(prisma, target, control));
  }
  if (completedTask)
    return finishPhoneTaskWithScreenshot(ctx, call, completedTask.result, completedTask.frame);
  return ownsCheckpoint ? finishPhoneNavigationEffect(ctx, call, result) : call.finish(result);
}

import {
  claimDeviceWork,
  pairedPhone,
  phoneBindingModel,
  phoneState,
  setPhoneGrant,
  submitDeviceResult,
} from "@rakazo/adapters";
import type { Actor, EmulatorBindingEdit, EmulatorBindingView } from "@rakazo/contracts";
import { phoneNavigationApps } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import {
  pairedDeviceChangesScope,
  readEmulatorBindingSettings,
  setEmulatorBinding,
} from "@rakazo/db";
import type { RouterContext } from "./context.js";

class EmulatorSetupRefusal extends ClientError {}

export function devicesRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  // A paired phone proves itself with its credential, under the sign-in that paired it.
  const phone = (context: { actor: { userId: string }; sessionId?: string }, token: string) =>
    pairedPhone(deps.prisma, token, {
      userId: context.actor.userId,
      sessionId: context.sessionId,
    });
  const catalogFor = (actor: Actor, deviceId: string, signal = new AbortController().signal) =>
    deps.userDevices?.emulatorCatalog?.(actor.userId, deviceId, signal);
  async function bindingTarget(actor: Actor, input: EmulatorBindingEdit, signal?: AbortSignal) {
    if (input.botId === null) return null;
    const [catalog, model] = await Promise.all([
      catalogFor(actor, input.deviceId, signal),
      phoneBindingModel(deps.prisma, deps.secrets, actor),
    ]);
    if (!catalog)
      throw new EmulatorSetupRefusal("CONFLICT", "Connect a gateway configured for in-app binding");
    if (!model || model.key !== input.modelKey) {
      throw new EmulatorSetupRefusal("CONFLICT", "The phone model changed. Open the binding again");
    }
    return { catalog, model };
  }
  return {
    devices: {
      emulatorBinding: authed.devices.emulatorBinding.handler(
        async ({ context, input, signal }) => {
          const { actor } = context;
          const { binding, bots, otherSpace } = await readEmulatorBindingSettings(
            deps.prisma,
            actor,
            input.deviceId,
          );
          const view: EmulatorBindingView = {
            state: otherSpace ? "other_space" : "gateway_unavailable",
            bindingId: binding?.id ?? null,
            botId: binding?.botId ?? null,
            bots,
            model: null,
            deviceId: input.deviceId,
          };
          if (otherSpace) return view;
          const catalog = await catalogFor(actor, input.deviceId, signal);
          if (!catalog) return view;
          const selected = await phoneBindingModel(deps.prisma, deps.secrets, actor);
          if (!selected) return { ...view, state: "needs_model" };
          return { ...view, state: "ready", model: { key: selected.key, label: selected.label } };
        },
      ),
      emulatorBindingForBot: authed.devices.emulatorBindingForBot.handler(
        async ({ context, input, signal }) => {
          const { actor } = context;
          // The bot panel asks for the emulator bound to one of the owner's bots; a bot in
          // another space or owned by someone else simply has no emulator here.
          const bound = await deps.prisma.phoneBinding.findFirst({
            where: {
              botId: input.botId,
              bot: { userId: actor.userId, spaceId: actor.spaceId, archivedAt: null },
              device: { userId: actor.userId, kind: "emulator", revokedAt: null },
            },
            select: { deviceId: true, id: true, apps: true },
          });
          if (!bound) return null;
          const { binding, bots, otherSpace } = await readEmulatorBindingSettings(
            deps.prisma,
            actor,
            bound.deviceId,
          );
          if (otherSpace || binding?.id !== bound.id || binding.botId !== input.botId) return null;
          const apps = phoneNavigationApps.safeParse(bound.apps);
          const view: EmulatorBindingView = {
            state: "gateway_unavailable",
            bindingId: bound.id,
            botId: input.botId,
            appNames: apps.data?.map(({ name }) => name),
            bots,
            model: null,
            deviceId: bound.deviceId,
          };
          const catalog = await catalogFor(actor, bound.deviceId, signal);
          if (!catalog) return view;
          const selected = await phoneBindingModel(deps.prisma, deps.secrets, actor);
          if (!selected) return { ...view, state: "needs_model" };
          return { ...view, state: "ready", model: { key: selected.key, label: selected.label } };
        },
      ),
      setEmulatorBinding: authed.devices.setEmulatorBinding.handler(
        async ({ context, input, signal }) => {
          const { actor } = context;
          const target = await bindingTarget(actor, input, signal);
          signal?.throwIfAborted();
          if (context.stillAuthorized && !(await context.stillAuthorized())) {
            throw new EmulatorSetupRefusal("UNAUTHORIZED", "Your session ended");
          }
          const changed = await setEmulatorBinding(deps.prisma, actor, input, target);
          if (changed)
            await deps.events.publishSpaceChange?.(
              pairedDeviceChangesScope(actor.userId),
              "pairedDevices",
            );
          return { ok: true as const };
        },
      ),
      phone: authed.devices.phone.handler(async ({ context, input }) =>
        phoneState(deps.prisma, await phone(context, input.deviceToken)),
      ),
      grant: authed.devices.grant.handler(async ({ context, input }) =>
        setPhoneGrant(
          deps.prisma,
          await phone(context, input.deviceToken),
          input.action,
          input.granted,
        ),
      ),
      claim: authed.devices.claim.handler(async ({ context, input }) => {
        const paired = await phone(context, input.deviceToken);
        return { work: paired ? await claimDeviceWork(deps.prisma, paired) : [] };
      }),
      result: authed.devices.result.handler(async ({ context, input }) => {
        const paired = await phone(context, input.deviceToken);
        return {
          accepted: paired
            ? await submitDeviceResult(deps, paired, input.invocationId, input.result)
            : false,
        };
      }),
    },
  };
}

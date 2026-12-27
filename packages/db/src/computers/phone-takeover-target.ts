import type { Actor, PhoneTakeoverPreviewInput } from "@rakazo/contracts";
import {
  PAIRED_DEVICE_KIND,
  PHONE_TAKEOVER_EFFECT,
  phoneTakeoverEffectRequest,
} from "@rakazo/contracts";
import type { PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";

export type PhoneTakeoverScope = Pick<Actor, "spaceId" | "userId"> &
  Pick<PhoneTakeoverPreviewInput, "runId" | "approvalEffectId">;

export async function readPhoneTakeoverTarget(
  prisma: PrismaClient,
  { spaceId, userId, runId, approvalEffectId }: PhoneTakeoverScope,
) {
  const effect = await runAsSystem("authorize access to an active phone takeover", () =>
    prisma.externalEffect.findFirst({
      where: {
        id: approvalEffectId,
        spaceId,
        runId,
        kind: PHONE_TAKEOVER_EFFECT,
        status: "intended",
        run: {
          spaceId,
          userId,
          status: "waiting_input",
          bot: {
            spaceId,
            userId,
            archivedAt: null,
            phoneBinding: {
              spaceId,
              userId,
              device: {
                userId,
                kind: PAIRED_DEVICE_KIND.emulator,
                revokedAt: null,
                phoneControl: { holder: "takeover", runId },
              },
            },
          },
        },
      },
      select: {
        request: true,
        run: {
          select: {
            botId: true,
            bot: {
              select: {
                phoneBinding: {
                  select: {
                    id: true,
                    deviceId: true,
                    device: {
                      select: { phoneControl: { select: { bindingId: true, generation: true } } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    }),
  );
  const { data } = phoneTakeoverEffectRequest.safeParse(effect?.request);
  const binding = effect?.run.bot.phoneBinding;
  const control = binding?.device.phoneControl;
  if (
    !effect ||
    !data ||
    !binding ||
    control?.bindingId !== binding.id ||
    control.generation !== data.generation
  )
    return;
  return {
    userId,
    spaceId,
    botId: effect.run.botId,
    bindingId: binding.id,
    deviceId: binding.deviceId,
    runId,
    approvalEffectId,
    generation: data.generation,
  };
}

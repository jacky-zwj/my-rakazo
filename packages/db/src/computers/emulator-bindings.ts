import { randomUUID } from "node:crypto";
import type { Actor, EmulatorBindingEdit, PhoneGatewayCatalog } from "@rakazo/contracts";
import {
  botAllowsUserComputer,
  disabledBuiltinToolSet,
  mergeDisabledBuiltinTools,
  modelRoleChoiceKey,
  PAIRED_DEVICE_KIND,
  PHONE_NAVIGATION_TOOL,
  withBotUserComputer,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import { appliedModelRole } from "../models/model-roles.js";
import { lockOwner } from "../spaces/name-claims.js";
import { lockPhonePairing, phoneHasManualControl } from "./phone-control-leases.js";

type Owner = Pick<Actor, "userId" | "spaceId">;
type BindingModel = { credentialId: string; modelId: string; key: string };

class EmulatorBindingRefusal extends ClientError {}

function ownedBots({ userId, spaceId }: Owner) {
  return {
    userId,
    spaceId,
    archivedAt: null,
    space: { deletingAt: null, pausedAt: null, memberships: { some: { userId } } },
  };
}

export function readEmulatorBindingSettings(prisma: PrismaClient, actor: Owner, deviceId: string) {
  return runAsSystem("read binding settings for an owned emulator", async () => {
    const device = await prisma.userDevice.findFirst({
      where: {
        id: deviceId,
        userId: actor.userId,
        kind: PAIRED_DEVICE_KIND.emulator,
        revokedAt: null,
      },
      select: { phoneBinding: { select: { id: true, botId: true, userId: true, spaceId: true } } },
    });
    if (!device) throw new EmulatorBindingRefusal("NOT_FOUND", "Emulator not found");
    const binding = device.phoneBinding;
    if (binding && (binding.userId !== actor.userId || binding.spaceId !== actor.spaceId)) {
      return { otherSpace: true, binding: null, bots: [] };
    }
    const bots = await prisma.bot.findMany({
      where: {
        ...ownedBots(actor),
        OR: [{ phoneBinding: null }, { phoneBinding: { deviceId } }],
      },
      orderBy: [{ position: "asc" }, { id: "asc" }],
      select: { id: true, name: true, disabledBuiltinTools: true },
    });
    return {
      otherSpace: false,
      binding,
      bots: bots
        .filter(
          ({ disabledBuiltinTools }) =>
            !disabledBuiltinToolSet(disabledBuiltinTools).has(PHONE_NAVIGATION_TOOL),
        )
        .map(({ id, name }) => ({ id, name })),
    };
  });
}

export function setEmulatorBinding(
  prisma: PrismaClient,
  actor: Owner,
  input: EmulatorBindingEdit,
  target: { catalog: PhoneGatewayCatalog; model: BindingModel } | null,
) {
  const { userId, spaceId } = actor;
  const { deviceId, botId } = input;
  return runAsSystem("change an owned emulator binding", () =>
    prisma.$transaction(async (tx) => {
      await lockOwner(tx, userId, "phone-bindings");
      if (!(await lockPhonePairing(tx, deviceId, userId))) {
        throw new EmulatorBindingRefusal("CONFLICT", "The emulator is busy or its pairing ended");
      }
      const existing = await tx.phoneBinding.findUnique({ where: { deviceId } });
      if (existing && (existing.userId !== userId || existing.spaceId !== spaceId)) {
        throw new EmulatorBindingRefusal("FORBIDDEN", "Open the space that owns this binding");
      }
      // The actor's membership may have changed while the gateway was responding.
      const member = await tx.spaceMember.findFirst({
        where: { userId, spaceId, space: { deletingAt: null, pausedAt: null } },
        select: { userId: true },
      });
      if (!member) throw new EmulatorBindingRefusal("FORBIDDEN", "This space is unavailable");
      if (botId === null && !existing) return false;
      if (botId !== null) {
        if (!target)
          throw new EmulatorBindingRefusal("CONFLICT", "The gateway or model is unavailable");
        const bot = await tx.bot.findFirst({
          where: { id: botId, ...ownedBots(actor) },
          select: {
            disabledBuiltinTools: true,
            phoneBinding: { select: { deviceId: true } },
          },
        });
        if (!bot || disabledBuiltinToolSet(bot.disabledBuiltinTools).has(PHONE_NAVIGATION_TOOL)) {
          throw new EmulatorBindingRefusal(
            "FORBIDDEN",
            "Choose one of your bots that can use phone navigation",
          );
        }
        if (bot.phoneBinding && bot.phoneBinding.deviceId !== deviceId) {
          throw new EmulatorBindingRefusal("CONFLICT", "That bot already has an emulator");
        }
        const { primary, backups } = await appliedModelRole(tx, actor, "computer");
        if (
          ![primary, ...backups].some(
            (choice) => choice && modelRoleChoiceKey(choice) === target.model.key,
          )
        ) {
          throw new EmulatorBindingRefusal(
            "CONFLICT",
            "The Computer model changed. Open the binding again",
          );
        }
        if (
          existing?.botId === botId &&
          existing.credentialId === target.model.credentialId &&
          existing.modelId === target.model.modelId &&
          existing.launcherPackage === target.catalog.launcherPackage &&
          stableJsonValue(existing.apps) === stableJsonValue(target.catalog.apps)
        )
          return false;
      }
      if ((existing?.id ?? null) !== input.expectedBindingId) {
        throw new EmulatorBindingRefusal("CONFLICT", "The binding changed. Open it again");
      }
      const control = await tx.phoneControlLease.findUnique({ where: { deviceId } });
      if (
        (control?.holder === "run" && control.expiresAt && control.expiresAt > new Date()) ||
        (await phoneHasManualControl(tx, control))
      ) {
        throw new EmulatorBindingRefusal(
          "CONFLICT",
          "Finish the phone task or return control before changing the binding",
        );
      }
      if (botId === null) {
        await tx.phoneBinding.delete({ where: { deviceId } });
      } else if (target) {
        const data = {
          id: randomUUID(),
          userId,
          spaceId,
          botId,
          deviceId,
          credentialId: target.model.credentialId,
          modelId: target.model.modelId,
          ...target.catalog,
        };
        await tx.phoneBinding.upsert({ where: { deviceId }, create: data, update: data });
        // A bot works its phone or its owner's computer, never both at once.
        const tools = (
          await tx.bot.findUniqueOrThrow({
            where: { id: botId },
            select: { disabledBuiltinTools: true },
          })
        ).disabledBuiltinTools;
        if (botAllowsUserComputer(tools))
          await tx.bot.update({
            where: { id: botId },
            data: { disabledBuiltinTools: withBotUserComputer(tools, false) },
          });
      }
      return true;
    }),
  );
}

/**
 * The tools a bot keeps once its settings are saved: the client's list merged with what is
 * stored, minus its owner's computer while a phone is bound. A bot works one or the other.
 */
export async function savedBotTools(
  prisma: PrismaClient,
  bot: { id: string; disabledBuiltinTools: string[] },
  next: readonly string[],
  expected: readonly string[] | undefined,
) {
  const merged = mergeDisabledBuiltinTools(next, bot.disabledBuiltinTools, expected);
  const onPhone = await prisma.phoneBinding.findUnique({
    where: { botId: bot.id },
    select: { id: true },
  });
  return onPhone ? withBotUserComputer(merged, false) : merged;
}

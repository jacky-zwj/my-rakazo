import { randomUUID } from "node:crypto";
import type { PhoneNavigationBindingInput } from "@rakazo/contracts";
import { modelRoleConnectionId, PAIRED_DEVICE_KIND } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import { appliedModelRole } from "../models/model-roles.js";
import { lockOwner } from "../spaces/name-claims.js";
import { phoneHasManualControl } from "./phone-control-leases.js";

/** Provisioning is operator-only. The run separately checks the binding and its owner. */
export async function configurePhoneBinding(
  prisma: PrismaClient,
  input: PhoneNavigationBindingInput,
  onChanged?: (userId: string) => Promise<unknown>,
) {
  const { botId, deviceId, credentialId, ...setting } = input;
  const { userId, changed, ...binding } = await prisma.$transaction(async (tx) => {
    const bot = await tx.bot.findFirst({
      where: { id: botId, archivedAt: null },
      select: { spaceId: true, userId: true },
    });
    if (!bot) throw new ClientError("NOT_FOUND", "Active bot required");
    await lockOwner(tx, bot.userId, "phone-bindings");
    const [device, role] = await Promise.all([
      tx.userDevice.findFirst({
        where: {
          id: deviceId,
          userId: bot.userId,
          kind: PAIRED_DEVICE_KIND.emulator,
          revokedAt: null,
        },
        select: { id: true },
      }),
      appliedModelRole(tx, bot, "computer"),
    ]);
    if (!device) throw new ClientError("FORBIDDEN", "The bot owner must own the emulator pairing");
    if (
      ![role.primary, ...role.backups].some(
        (choice) =>
          choice?.modelId === setting.modelId && modelRoleConnectionId(choice) === credentialId,
      )
    )
      throw new ClientError("BAD_REQUEST", "Select this connected model for the Computer role");
    const existing = await tx.phoneBinding.findUnique({ where: { botId } });
    if (
      existing?.spaceId === bot.spaceId &&
      existing.userId === bot.userId &&
      existing.deviceId === deviceId &&
      existing.credentialId === credentialId &&
      existing.modelId === setting.modelId &&
      existing.launcherPackage === setting.launcherPackage &&
      stableJsonValue(existing.apps) === stableJsonValue(setting.apps)
    )
      return { ...bot, botId, bindingId: existing.id, changed: false };
    const devices = [...new Set([deviceId, ...(existing ? [existing.deviceId] : [])])];
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM user_devices WHERE id IN (${Prisma.join(devices)})
      ORDER BY id FOR UPDATE SKIP LOCKED`;
    if (locked.length !== devices.length)
      throw new ClientError("CONFLICT", "The phone binding is busy or under manual control");
    const controls = await tx.phoneControlLease.findMany({
      where: { deviceId: { in: devices }, holder: { in: ["manual", "takeover"] } },
      select: { holder: true, runId: true, expiresAt: true },
    });
    for (const control of controls) {
      if (await phoneHasManualControl(tx, control))
        throw new ClientError("CONFLICT", "The phone binding is busy or under manual control");
    }
    const data = { ...bot, ...setting, id: randomUUID(), deviceId, credentialId };
    await tx.phoneBinding.upsert({ where: { botId }, create: { ...data, botId }, update: data });
    return { ...bot, botId, bindingId: data.id, changed: true };
  });
  if (changed) await onChanged?.(userId);
  return binding;
}

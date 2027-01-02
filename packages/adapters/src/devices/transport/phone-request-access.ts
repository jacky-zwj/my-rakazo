import { PAIRED_DEVICE_KIND } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  phoneRunControlsDevice,
  readManualPhoneControl,
  readPhoneTakeoverTarget,
  runAsSystem,
} from "@rakazo/db";
import type { UserDeviceRoute } from "./desktop-forwarding.js";
import type { PhoneDeviceRequest } from "./phone-device-protocol.js";
export function ownedEmulator(userId: string) {
  return { userId, revokedAt: null, kind: PAIRED_DEVICE_KIND.emulator };
}

export function visibleEmulatorBinding(userId: string) {
  return {
    where: {
      userId,
      bot: { userId, archivedAt: null },
      space: { deletingAt: null, memberships: { some: { userId } } },
    },
    select: {
      id: true,
      spaceId: true,
      bot: { select: { id: true, name: true, spaceId: true } },
    },
  } as const;
}

export async function readEmulatorCheckBinding(
  prisma: PrismaClient,
  userId: string,
  deviceId: string,
) {
  const device = await runAsSystem("find the binding of an owned emulator", () =>
    prisma.userDevice.findFirst({
      where: { id: deviceId, ...ownedEmulator(userId) },
      select: { phoneBinding: visibleEmulatorBinding(userId) },
    }),
  );
  if (!device) return undefined;
  const { phoneBinding } = device;
  if (!phoneBinding || phoneBinding.spaceId !== phoneBinding.bot.spaceId) return null;
  return {
    bindingId: phoneBinding.id,
    botId: phoneBinding.bot.id,
    spaceId: phoneBinding.spaceId,
  };
}

export async function phoneRequestAllowed(
  prisma: PrismaClient,
  route: UserDeviceRoute,
  request: PhoneDeviceRequest,
) {
  const { deviceId, userId } = route;
  if (request.method === "phoneCatalog") {
    const device = await runAsSystem("authorize the owner to read a gateway catalog", () =>
      prisma.userDevice.findFirst({
        where: { id: deviceId, ...ownedEmulator(userId) },
        select: { id: true },
      }),
    );
    return Boolean(device);
  }
  const { bindingId, botId, spaceId } = request;
  const live = request.method === "phoneLive" || request.method === "phoneDisplayStream";
  if (live && request.generation !== undefined) {
    const target = await readManualPhoneControl(prisma, deviceId, userId, request.generation);
    return target?.bindingId === bindingId && target.botId === botId && target.spaceId === spaceId;
  }
  if (request.method === "phoneCheck" || live) {
    const binding = await readEmulatorCheckBinding(prisma, userId, deviceId);
    return (
      binding?.bindingId === bindingId && binding.botId === botId && binding.spaceId === spaceId
    );
  }
  if (request.method === "phonePreview" || request.method === "phoneManualApply") {
    if (request.runId && request.approvalEffectId) {
      const target = await readPhoneTakeoverTarget(prisma, {
        spaceId,
        userId,
        runId: request.runId,
        approvalEffectId: request.approvalEffectId,
      });
      if (
        target?.deviceId === deviceId &&
        target.bindingId === bindingId &&
        target.botId === botId &&
        target.generation === request.generation
      )
        return true;
    }
    // The owner's projection panel drives an explicit manual hold without a run.
    const manual = await readManualPhoneControl(prisma, deviceId, userId, request.generation);
    return Boolean(
      manual &&
        manual.botId === botId &&
        manual.spaceId === spaceId &&
        manual.bindingId === bindingId,
    );
  }
  if (request.method === "phoneControl") {
    const manual = await readManualPhoneControl(prisma, deviceId, userId, request.generation, true);
    return manual?.bindingId === bindingId && manual.botId === botId && manual.spaceId === spaceId;
  }
  return phoneRunControlsDevice(
    prisma,
    { deviceId, userId, bindingId, botId, spaceId },
    {
      ...request.control,
      runId: request.runId,
    },
  );
}

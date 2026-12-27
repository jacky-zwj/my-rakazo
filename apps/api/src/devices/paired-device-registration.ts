import { USER_DEVICE_LIMIT } from "@rakazo/adapters";
import type { PAIRED_DEVICE_KIND, UserDevicePairRequest } from "@rakazo/contracts";
import type { Prisma } from "@rakazo/db";

type DeviceKind = (typeof PAIRED_DEVICE_KIND)[keyof typeof PAIRED_DEVICE_KIND];

/** The caller holds the owner's user-devices lock across session validation and pairing. */
export async function registerPairedDevice(
  tx: Prisma.TransactionClient,
  { userId, sessionId }: { userId: string; sessionId: string },
  device: Pick<UserDevicePairRequest, "name" | "platform"> & {
    kind: DeviceKind;
    tokenHash: string;
  },
) {
  const liveSession = await tx.session.findFirst({
    where: { id: sessionId, userId, expiresAt: { gt: new Date() }, user: { deactivatedAt: null } },
    select: { id: true },
  });
  if (!liveSession) return { sessionMismatch: true } as const;
  const existing = await tx.userDevice.findUnique({ where: { tokenHash: device.tokenHash } });
  if (existing) {
    if (existing.revokedAt !== null || existing.kind !== device.kind) return null;
    if (existing.userId !== userId || existing.sessionId !== sessionId)
      return { keyTaken: true } as const;
    return { id: existing.id, reused: true } as const;
  }
  const active = await tx.userDevice.count({
    where: { userId, revokedAt: null, kind: device.kind },
  });
  if (active >= USER_DEVICE_LIMIT) return null;
  return tx.userDevice.create({ data: { ...device, userId, sessionId }, select: { id: true } });
}

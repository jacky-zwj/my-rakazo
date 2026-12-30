import { PAIRED_DEVICE_KIND } from "@rakazo/contracts";
import { ACTIVE_RUN_STATUSES } from "@rakazo/core";
import type { Prisma, PrismaClient } from "../database/client.js";
import { runAsSystem, runAsSystemInTransaction } from "../database/row-security.js";

export interface PhoneControlTarget {
  userId: string;
  spaceId: string;
  botId: string;
  deviceId: string;
  bindingId: string;
}

export interface PhoneRunControl {
  runId: string;
  runFence: number;
  generation: number;
  expiresAt: string;
}

type PhoneRunOwner = { id: string; workerId: string; fence: number };

const PHONE_CONTROL_RELEASE_GRACE_MS = 10_000;
const cleared = { runId: null, runFence: null, expiresAt: null };
const activePairing = { kind: PAIRED_DEVICE_KIND.emulator, revokedAt: null };

function scopedBinding({ userId, spaceId, botId, deviceId, bindingId }: PhoneControlTarget) {
  return {
    id: bindingId,
    userId,
    spaceId,
    botId,
    deviceId,
    bot: { userId, spaceId, archivedAt: null },
    device: { userId, ...activePairing },
  };
}

export async function lockPhonePairing(
  tx: Prisma.TransactionClient,
  deviceId: string,
  userId: string,
) {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM user_devices
    WHERE id = ${deviceId} AND "userId" = ${userId}
      AND kind = ${PAIRED_DEVICE_KIND.emulator} AND "revokedAt" IS NULL
    FOR UPDATE SKIP LOCKED`;
  return locked.length === 1;
}

async function lockActivePhoneRun(
  tx: Prisma.TransactionClient,
  target: PhoneControlTarget,
  run: PhoneRunOwner,
) {
  if (!(await lockPhonePairing(tx, target.deviceId, target.userId))) return;
  await tx.$queryRaw`SELECT id FROM runs WHERE id = ${run.id} FOR SHARE`;
  return tx.run.findFirst({
    where: {
      id: run.id,
      userId: target.userId,
      spaceId: target.spaceId,
      botId: target.botId,
      status: "running",
      leaseOwner: run.workerId,
      leaseFence: run.fence,
      leaseExpiresAt: { gt: new Date() },
      bot: { phoneBinding: scopedBinding(target) },
    },
    select: { id: true },
  });
}

export async function phoneHasManualControl(
  tx: Prisma.TransactionClient,
  control: { holder: string; runId: string | null; expiresAt?: Date | null } | null,
) {
  return (
    (control?.holder === "manual" && (!control.expiresAt || control.expiresAt > new Date())) ||
    (control?.holder === "takeover" &&
      control.runId !== null &&
      Boolean(
        await tx.run.findFirst({
          where: { id: control.runId, status: { in: [...ACTIVE_RUN_STATUSES] } },
          select: { id: true },
        }),
      ))
  );
}

export function acquirePhoneRunControl(
  prisma: PrismaClient,
  target: PhoneControlTarget,
  run: PhoneRunOwner,
  timeoutMs: number,
): Promise<PhoneRunControl | undefined> {
  return runAsSystem("acquire phone input control", () =>
    prisma.$transaction(async (tx) => {
      if (!(await lockActivePhoneRun(tx, target, run))) return;
      const now = new Date();
      const current = await tx.phoneControlLease.findUnique({
        where: { deviceId: target.deviceId },
      });
      if (await phoneHasManualControl(tx, current)) return;
      if (
        current?.holder === "run" &&
        current.expiresAt! > now &&
        (current.runId !== run.id || current.runFence! >= run.fence)
      )
        return;
      const data = {
        bindingId: target.bindingId,
        runId: run.id,
        runFence: run.fence,
        generation: (current?.generation ?? 0) + 1,
        expiresAt: new Date(now.getTime() + timeoutMs + PHONE_CONTROL_RELEASE_GRACE_MS),
      };
      await tx.phoneControlLease.upsert({
        where: { deviceId: target.deviceId },
        create: { ...data, deviceId: target.deviceId, holder: "run" },
        update: { ...data, holder: "run" },
      });
      return {
        runId: data.runId,
        runFence: data.runFence,
        generation: data.generation,
        expiresAt: data.expiresAt.toISOString(),
      };
    }),
  );
}

export function reservePhoneTakeover(
  prisma: PrismaClient,
  target: PhoneControlTarget,
  run: PhoneRunOwner,
) {
  return runAsSystem("reserve a phone takeover for the current run", () =>
    prisma.$transaction(async (tx) => {
      if (!(await lockActivePhoneRun(tx, target, run))) return;
      const current = await tx.phoneControlLease.findUnique({
        where: { deviceId: target.deviceId },
      });
      if (
        current?.holder === "takeover" &&
        current.runId === run.id &&
        current.bindingId === target.bindingId
      )
        return current.generation;
      if (await phoneHasManualControl(tx, current)) return;
      if (current?.holder === "run" && current.runId !== run.id && current.expiresAt! > new Date())
        return;
      const data = {
        holder: "takeover",
        bindingId: target.bindingId,
        runId: run.id,
        runFence: run.fence,
        generation: (current?.generation ?? 0) + 1,
        expiresAt: null,
      };
      await tx.phoneControlLease.upsert({
        where: { deviceId: target.deviceId },
        create: { ...data, deviceId: target.deviceId },
        update: data,
      });
      return data.generation;
    }),
  );
}

export function readPhoneTakeover(
  prisma: PrismaClient,
  target: PhoneControlTarget,
  runId: string,
  generation: number,
) {
  return runAsSystem("read the run's phone takeover", () =>
    prisma.phoneControlLease.findFirst({
      where: {
        deviceId: target.deviceId,
        bindingId: target.bindingId,
        generation,
        OR: [{ holder: "takeover", runId }, { holder: "idle" }],
        device: { userId: target.userId, ...activePairing },
      },
      select: { holder: true },
    }),
  );
}

export function releasePhoneTakeover(
  prisma: PrismaClient,
  target: PhoneControlTarget,
  runId: string,
  generation: number,
) {
  return runAsSystem("release the run's phone takeover", () =>
    prisma.phoneControlLease.updateMany({
      where: {
        deviceId: target.deviceId,
        bindingId: target.bindingId,
        generation,
        holder: "takeover",
        runId,
        device: { userId: target.userId, ...activePairing },
      },
      data: { ...cleared, holder: "idle" },
    }),
  );
}

export async function phoneRunControlsDevice(
  prisma: PrismaClient,
  target: PhoneControlTarget,
  control: PhoneRunControl,
) {
  const now = new Date();
  const run = await runAsSystem("check phone input control", () =>
    prisma.run.findFirst({
      where: {
        id: control.runId,
        botId: target.botId,
        userId: target.userId,
        spaceId: target.spaceId,
        status: "running",
        leaseFence: control.runFence,
        leaseExpiresAt: { gt: now },
        bot: {
          phoneBinding: {
            ...scopedBinding(target),
            device: {
              userId: target.userId,
              ...activePairing,
              phoneControl: {
                bindingId: target.bindingId,
                generation: control.generation,
                holder: "run",
                runId: control.runId,
                runFence: control.runFence,
                expiresAt: { equals: new Date(control.expiresAt), gt: now },
              },
            },
          },
        },
      },
      select: { id: true },
    }),
  );
  return Boolean(run);
}

export function releasePhoneRunControl(
  prisma: PrismaClient,
  target: PhoneControlTarget,
  control: PhoneRunControl,
) {
  return runAsSystem("release phone input control", () =>
    prisma.phoneControlLease.updateMany({
      where: {
        deviceId: target.deviceId,
        bindingId: target.bindingId,
        generation: control.generation,
        holder: "run",
      },
      data: { ...cleared, holder: "idle" },
    }),
  );
}

/** The caller has cancelled these runs in this transaction. Keep each device's generation. */
export async function releaseStoppedPhoneControls(
  tx: Prisma.TransactionClient,
  runIds: readonly string[],
) {
  if (runIds.length === 0) return;
  await runAsSystemInTransaction(tx, "release phone control for stopped runs", () =>
    tx.phoneControlLease.updateMany({
      where: { runId: { in: [...runIds] }, holder: { in: ["run", "takeover"] } },
      data: { ...cleared, holder: "idle" },
    }),
  );
}

export function acquireManualPhoneControl(
  prisma: PrismaClient,
  deviceId: string,
  userId: string,
  options: { live?: boolean; bindingId?: string } = {},
) {
  return runAsSystem("take manual control of a paired phone", () =>
    prisma.$transaction(async (tx) => {
      if (!(await lockPhonePairing(tx, deviceId, userId))) return;
      const binding = await tx.phoneBinding.findFirst({
        where: {
          deviceId,
          userId,
          ...(options.bindingId && { id: options.bindingId }),
          bot: { userId, archivedAt: null },
        },
        select: { id: true, botId: true, spaceId: true },
      });
      if (!binding) return;
      const current = await tx.phoneControlLease.findUnique({ where: { deviceId } });
      if (current?.holder === "takeover" && (await phoneHasManualControl(tx, current))) return;
      // A persistent snapshot hold belongs to this owner and can be upgraded to live.
      // A connected live viewer keeps exclusive control until it releases or expires.
      if (current?.holder === "manual" && current.expiresAt && current.expiresAt > new Date())
        return;
      if (options.bindingId && !options.live && current?.holder === "manual" && !current.expiresAt)
        return;
      const generation =
        !options.live &&
        !options.bindingId &&
        current?.holder === "manual" &&
        !current.expiresAt &&
        current.bindingId === binding.id
          ? current.generation
          : (current?.generation ?? 0) + 1;
      const data = {
        ...cleared,
        holder: "manual",
        bindingId: binding.id,
        generation,
        expiresAt: options.live
          ? new Date(Date.now() + 30_000)
          : options.bindingId
            ? new Date(Date.now() + SNAPSHOT_IDLE_MS)
            : null,
      };
      await tx.phoneControlLease.upsert({
        where: { deviceId },
        create: { deviceId, ...data },
        update: data,
      });
      return {
        deviceId,
        userId,
        bindingId: binding.id,
        botId: binding.botId,
        spaceId: binding.spaceId,
        generation,
      };
    }),
  );
}

export async function readManualPhoneControl(
  prisma: PrismaClient,
  deviceId: string,
  userId: string,
  generation: number,
  includeRunTakeovers = false,
) {
  return runAsSystem("check manual phone control", async () => {
    const control = await prisma.phoneControlLease.findFirst({
      where: {
        deviceId,
        generation,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        holder: includeRunTakeovers ? { in: ["manual", "takeover"] } : "manual",
        device: { userId, ...activePairing },
      },
      select: { bindingId: true, holder: true, runId: true },
    });
    if (!control) return;
    if (control.holder === "takeover" && !(await phoneHasManualControl(prisma, control))) return;
    const binding = await prisma.phoneBinding.findFirst({
      where: { deviceId, userId, id: control.bindingId, bot: { userId, archivedAt: null } },
      select: { botId: true, spaceId: true },
    });
    if (!binding) return;
    return { ...binding, deviceId, userId, bindingId: control.bindingId, generation };
  });
}

export const SNAPSHOT_IDLE_MS = 5 * 60_000;

export function renewLivePhoneControl(
  prisma: PrismaClient,
  target: PhoneControlTarget,
  generation: number,
  timeoutMs = 30_000,
) {
  return runAsSystem("renew a watched phone control session", () =>
    prisma.phoneControlLease.updateMany({
      where: {
        deviceId: target.deviceId,
        bindingId: target.bindingId,
        holder: "manual",
        generation,
        expiresAt: { gt: new Date() },
      },
      data: { expiresAt: new Date(Date.now() + timeoutMs) },
    }),
  );
}

export function releaseManualPhoneControl(
  prisma: PrismaClient,
  target: PhoneControlTarget,
  generation: number,
) {
  return runAsSystem("release manual phone control", () =>
    prisma.phoneControlLease.updateMany({
      where: {
        deviceId: target.deviceId,
        bindingId: target.bindingId,
        generation,
        holder: "manual",
        device: { userId: target.userId, ...activePairing },
      },
      data: { ...cleared, holder: "idle" },
    }),
  );
}

import { randomBytes } from "node:crypto";
import type { UserDevices } from "@rakazo/adapters";
import { createUserDeviceToken, hashUserDeviceToken } from "@rakazo/adapters";
import {
  EMULATOR_PAIRING_CODE_PATH,
  EMULATOR_PAIRING_EXCHANGE_PATH,
  emulatorPairingRequest,
  PAIRED_DEVICE_KIND,
} from "@rakazo/contracts";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { lockOwner, pairedDeviceChangesScope, recordSecurityEvent, runAsSystem } from "@rakazo/db";
import type { Hono } from "hono";
import { z } from "zod";
import { parseJson, readBoundedBody } from "../http/http-body.js";
import { registerPairedDevice } from "./paired-device-registration.js";

const CODE_TTL_MS = 5 * 60_000;
const codePrefix = "emulator-pairing:";
const issuerSchema = z.strictObject({ userId: z.string().min(1), sessionId: z.string().min(1) });
type Issuer = z.infer<typeof issuerSchema>;

function codeIdentifier(code: string) {
  return `${codePrefix}${hashUserDeviceToken(code)}`;
}

async function issueCode(prisma: PrismaClient, issuer: Issuer) {
  const code = randomBytes(32).toString("base64url");
  const id = `${codePrefix}${issuer.userId}`;
  return runAsSystem("issue an emulator pairing code", () =>
    prisma.$transaction(async (tx) => {
      await lockOwner(tx, issuer.userId, "user-devices");
      const expiresAt = new Date(Date.now() + CODE_TTL_MS);
      const data = { identifier: codeIdentifier(code), value: JSON.stringify(issuer), expiresAt };
      await tx.verification.upsert({ where: { id }, create: { id, ...data }, update: data });
      return { code, expiresAt: expiresAt.toISOString() };
    }),
  );
}

function exchangeCode(prisma: PrismaClient, code: string, name: string) {
  const identifier = codeIdentifier(code);
  return runAsSystem("redeem an emulator pairing code", () =>
    prisma.$transaction(async (tx) => {
      const entry = await tx.verification.findFirst({
        where: { identifier, expiresAt: { gt: new Date() } },
        select: { id: true, value: true },
      });
      if (!entry) return { status: "invalid" } as const;
      const issuer = issuerSchema.safeParse(parseJson(entry.value)).data;
      if (!issuer || entry.id !== `${codePrefix}${issuer.userId}`)
        return { status: "invalid" } as const;
      await lockOwner(tx, issuer.userId, "user-devices");
      const { count } = await tx.verification.deleteMany({
        where: { id: entry.id, identifier, expiresAt: { gt: new Date() } },
      });
      if (count !== 1) return { status: "invalid" } as const;
      const token = createUserDeviceToken();
      const device = await registerPairedDevice(tx, issuer, {
        name,
        platform: "emulator",
        kind: PAIRED_DEVICE_KIND.emulator,
        tokenHash: hashUserDeviceToken(token),
      });
      if (!device) return { status: "limit" } as const;
      if (!("id" in device) || "reused" in device) return { status: "invalid" } as const;
      return { status: "paired", deviceId: device.id, userId: issuer.userId, token } as const;
    }),
  );
}

export function mountEmulatorPairingRoutes(
  app: Hono,
  deps: {
    prisma: PrismaClient;
    devices: Pick<UserDevices, "releaseSignedOut">;
    session: (request: Request) => Promise<Issuer | null>;
    trustedOrigin: (origin: string) => boolean;
    publishSpaceChange?: ThreadEvents["publishSpaceChange"];
  },
) {
  const pairingRequest = (request: Request) => {
    const origin = request.headers.get("origin");
    if (origin && !deps.trustedOrigin(origin)) return 403;
    if (!request.headers.get("content-type")?.startsWith("application/json")) return 415;
  };

  app.post(EMULATOR_PAIRING_CODE_PATH, async (c) => {
    const rejected = pairingRequest(c.req.raw);
    if (rejected) return c.body(null, rejected);
    const session = await deps.session(c.req.raw);
    if (!session) return c.body(null, 401);
    await deps.devices.releaseSignedOut(session.userId);
    return c.json(await issueCode(deps.prisma, session));
  });

  app.post(EMULATOR_PAIRING_EXCHANGE_PATH, async (c) => {
    const rejected = pairingRequest(c.req.raw);
    if (rejected) return c.body(null, rejected);
    const body = await readBoundedBody(c.req.raw, 4096);
    if (body === null) return c.body(null, 413);
    const input = emulatorPairingRequest.safeParse(parseJson(body));
    if (!input.success) return c.json({ error: "Invalid emulator pairing request" }, 400);
    const result = await exchangeCode(deps.prisma, input.data.code, input.data.name);
    if (result.status === "invalid")
      return c.json({ error: "Pairing link is invalid, used or expired" }, 401);
    if (result.status === "limit")
      return c.json({ error: "Remove an emulator before adding another" }, 409);
    await recordSecurityEvent({
      type: "device.paired",
      userId: result.userId,
      metadata: { deviceId: result.deviceId, platform: "emulator" },
    });
    await deps.publishSpaceChange?.(pairedDeviceChangesScope(result.userId), "pairedDevices");
    return c.json({ deviceId: result.deviceId, token: result.token }, 201);
  });
}

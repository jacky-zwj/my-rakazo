import type { UserDevices } from "@rakazo/adapters";
import { PHONE_PROJECTION_ACTIVE, phoneTakeoverAction, USER_DEVICE_PATH } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  acquireManualPhoneControl,
  readManualPhoneControl,
  releaseManualPhoneControl,
  renewLivePhoneControl,
  SNAPSHOT_IDLE_MS,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { Hono } from "hono";
import { streamText } from "hono/streaming";
import { z } from "zod";
import { parseJson, readBoundedBody } from "../http/http-body.js";

const phoneControlRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("hold"), bindingId: z.uuid().optional() }),
  z.strictObject({ action: z.literal("release"), generation: z.number().int().positive() }),
]);
const phonePreviewRequest = z.strictObject({
  generation: z.number().int().positive(),
  bindingId: z.uuid().optional(),
});
const phoneApplyRequest = z.strictObject({
  generation: z.number().int().positive(),
  frameId: z.string().uuid(),
  action: phoneTakeoverAction,
});

export function mountPhoneControlRoutes(
  app: Hono,
  deps: {
    prisma: PrismaClient;
    devices: Pick<
      UserDevices,
      | "phoneLive"
      | "phoneDisplayStream"
      | "projectionBinding"
      | "setPhoneManualControl"
      | "phoneManualPreview"
      | "phoneManualApply"
    >;
    session: (request: Request) => Promise<{ userId: string } | null>;
    trustedOrigin: (origin: string) => boolean;
  },
) {
  const { prisma } = deps;
  app.post(`${USER_DEVICE_PATH}/:deviceId/phone-live`, async (c) => {
    const request = c.req.raw;
    const origin = request.headers.get("origin");
    if (origin && !deps.trustedOrigin(origin)) return c.body(null, 403);
    if (!request.headers.get("content-type")?.startsWith("application/json"))
      return c.body(null, 415);
    const actor = await deps.session(request);
    if (!actor) return c.body(null, 401);
    const deviceId = c.req.param("deviceId");
    const body = await readBoundedBody(request, 65536);
    const base = z.strictObject({
      control: z.boolean(),
      fromHome: z.literal(true).optional(),
      botId: z.string().min(1).max(256),
    });
    const offer = z
      .union([
        base.extend({ sdp: z.string().min(1).max(64000) }),
        base.extend({ transport: z.literal("gateway") }),
      ])
      .safeParse(parseJson(body ?? ""));
    if (!offer.success || (offer.data.fromHome && !offer.data.control)) return c.body(null, 400);
    const binding = await deps.devices.projectionBinding(actor.userId, deviceId);
    if (!binding || binding.botId !== offer.data.botId) return c.body(null, 404);
    const target = { ...binding, userId: actor.userId, deviceId };
    const held = offer.data.control
      ? await acquireManualPhoneControl(prisma, deviceId, actor.userId, {
          live: true,
          bindingId: target.bindingId,
        })
      : undefined;
    if (offer.data.control && !held) return c.body(null, 409);
    c.header("Cache-Control", "no-store, no-transform");
    c.header("X-Accel-Buffering", "no");
    return streamText(c, async (stream) => {
      const stop = new AbortController();
      stream.onAbort(() => stop.abort());
      const signal = AbortSignal.any([request.signal, stop.signal]);
      let timer: ReturnType<typeof setTimeout> | undefined;
      async function keepAlive() {
        try {
          const owner = await deps.session(request);
          const current = await deps.devices.projectionBinding(actor!.userId, deviceId);
          if (
            owner?.userId !== actor!.userId ||
            current?.bindingId !== target.bindingId ||
            (held && !(await renewLivePhoneControl(prisma, target, held.generation)).count)
          ) {
            stop.abort();
            return;
          }
          await stream.writeln("");
          if (!signal.aborted) timer = setTimeout(keepAlive, 8000);
        } catch {
          stop.abort();
        }
      }
      try {
        if (
          held &&
          (held.bindingId !== target.bindingId ||
            !(await deps.devices.setPhoneManualControl(held, "hold", signal)))
        )
          throw new Error("Phone control unavailable");
        timer = setTimeout(keepAlive, 8000);
        if ("sdp" in offer.data) {
          for await (const sdp of deps.devices.phoneLive(
            target,
            offer.data.sdp,
            held?.generation,
            signal,
            offer.data.fromHome,
          )) {
            await stream.writeln(JSON.stringify({ sdp }));
          }
        } else {
          for await (const frame of deps.devices.phoneDisplayStream(
            target,
            held?.generation,
            signal,
            offer.data.fromHome,
          )) {
            await stream.writeln(JSON.stringify({ frame, generation: held?.generation }));
          }
        }
      } catch (cause) {
        if (!signal.aborted) {
          const error =
            cause instanceof Error && cause.message === PHONE_PROJECTION_ACTIVE
              ? "projection_active"
              : "offline";
          await stream.writeln(JSON.stringify({ error }));
        }
      } finally {
        stop.abort();
        clearTimeout(timer);
        if (held) {
          await bestEffort(
            "release live phone gateway",
            deps.devices.setPhoneManualControl(held, "release", AbortSignal.timeout(3000)),
          );
          await releaseManualPhoneControl(prisma, held, held.generation);
        }
      }
    });
  });
  app.post(`${USER_DEVICE_PATH}/:deviceId/phone-control`, async (c) => {
    const origin = c.req.header("origin");
    if (origin && !deps.trustedOrigin(origin)) return c.json({ error: "Forbidden" }, 403);
    if (!c.req.header("content-type")?.startsWith("application/json"))
      return c.json({ error: "Expected JSON" }, 415);
    const actor = await deps.session(c.req.raw);
    if (!actor) return c.json({ error: "Unauthorized" }, 401);
    const body = await readBoundedBody(c.req.raw, 1024);
    if (body === null) return c.json({ error: "Request too large" }, 413);
    const input = phoneControlRequest.safeParse(parseJson(body));
    if (!input.success) return c.json({ error: "Invalid phone control request" }, 400);

    const { action } = input.data;
    const deviceId = c.req.param("deviceId");
    const target =
      action === "hold"
        ? await acquireManualPhoneControl(prisma, deviceId, actor.userId, {
            bindingId: input.data.bindingId,
          })
        : await readManualPhoneControl(prisma, deviceId, actor.userId, input.data.generation);
    if (!target)
      return c.json({ error: "Phone control is unavailable", code: "CONTROL_UNAVAILABLE" }, 409);
    const acknowledged = await bestEffort(
      "confirm manual phone control with its gateway",
      deps.devices.setPhoneManualControl(target, action, c.req.raw.signal),
    );
    if (!acknowledged) {
      if (input.data.action === "hold" && input.data.bindingId) {
        await bestEffort(
          "release an unconfirmed phone snapshot hold",
          deps.devices.setPhoneManualControl(target, "release", AbortSignal.timeout(3000)),
        );
        await releaseManualPhoneControl(prisma, target, target.generation);
      }
      return c.json({ error: "The phone gateway has not confirmed control" }, 409);
    }
    if (action === "release") {
      const released = await releaseManualPhoneControl(prisma, target, target.generation);
      if (released.count !== 1) return c.json({ error: "Phone control changed" }, 409);
      return c.json({ status: "released" });
    }
    return c.json({ status: "held", generation: target.generation });
  });

  // The owner's projection panel: one frame under the held manual control.
  app.post(`${USER_DEVICE_PATH}/:deviceId/phone-preview`, async (c) => {
    const origin = c.req.header("origin");
    if (origin && !deps.trustedOrigin(origin)) return c.json({ error: "Forbidden" }, 403);
    if (!c.req.header("content-type")?.startsWith("application/json"))
      return c.json({ error: "Expected JSON" }, 415);
    const actor = await deps.session(c.req.raw);
    if (!actor) return c.json({ error: "Unauthorized" }, 401);
    const body = await readBoundedBody(c.req.raw, 1024);
    if (body === null) return c.json({ error: "Request too large" }, 413);
    const input = phonePreviewRequest.safeParse(parseJson(body));
    if (!input.success) return c.json({ error: "Invalid phone preview request" }, 400);
    const target = await readManualPhoneControl(
      prisma,
      c.req.param("deviceId"),
      actor.userId,
      input.data.generation,
    );
    if (!target)
      return c.json({ error: "Phone control is unavailable", code: "CONTROL_UNAVAILABLE" }, 409);
    if (
      input.data.bindingId &&
      (target.bindingId !== input.data.bindingId ||
        !(await renewLivePhoneControl(prisma, target, target.generation, SNAPSHOT_IDLE_MS)).count)
    ) {
      return c.json({ error: "Phone control is unavailable", code: "CONTROL_UNAVAILABLE" }, 409);
    }
    // The gateway's own reason (an app outside the binding, a busy phone) is what the owner
    // needs to see, so it reaches them instead of a generic failure.
    let frame: Awaited<ReturnType<typeof deps.devices.phoneManualPreview>>;
    try {
      frame = await deps.devices.phoneManualPreview(target, c.req.raw.signal);
    } catch (error) {
      return c.json(
        {
          error:
            error instanceof Error ? error.message : "The phone gateway has not confirmed control",
        },
        409,
      );
    }
    if (!frame) return c.json({ error: "The phone gateway has not confirmed control" }, 409);
    return c.json(frame);
  });

  app.post(`${USER_DEVICE_PATH}/:deviceId/phone-apply`, async (c) => {
    const origin = c.req.header("origin");
    if (origin && !deps.trustedOrigin(origin)) return c.json({ error: "Forbidden" }, 403);
    if (!c.req.header("content-type")?.startsWith("application/json"))
      return c.json({ error: "Expected JSON" }, 415);
    const actor = await deps.session(c.req.raw);
    if (!actor) return c.json({ error: "Unauthorized" }, 401);
    const body = await readBoundedBody(c.req.raw, 4096);
    if (body === null) return c.json({ error: "Request too large" }, 413);
    const input = phoneApplyRequest.safeParse(parseJson(body));
    if (!input.success) return c.json({ error: "Invalid phone apply request" }, 400);
    const target = await readManualPhoneControl(
      prisma,
      c.req.param("deviceId"),
      actor.userId,
      input.data.generation,
    );
    if (!target)
      return c.json({ error: "Phone control is unavailable", code: "CONTROL_UNAVAILABLE" }, 409);
    const result = await bestEffort(
      "apply the manual phone projection action",
      deps.devices.phoneManualApply(
        target,
        input.data.frameId,
        input.data.action,
        c.req.raw.signal,
      ),
    );
    return c.json(result ?? { status: "unknown" });
  });
}

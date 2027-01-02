import { z } from "zod";
import { Id } from "../ids.js";

export const PHONE_PROJECTION_ACTIVE = "Close the projection on the target phone, then try again.";

export const PHONE_NAVIGATION_TOOL = "phone_task";
export const PHONE_TAKEOVER_EFFECT = "phone_takeover";

export const phoneTakeoverEffectRequest = z.strictObject({
  generation: z.number().int().positive(),
});

const phoneTakeoverCard = z.object({ runId: Id, approvalEffectId: Id });
export const phoneTakeoverPreviewInput = phoneTakeoverCard.extend({
  interactive: z.literal(true).optional(),
});
export type PhoneTakeoverPreviewInput = z.infer<typeof phoneTakeoverPreviewInput>;

/** Coordinates relative to an observed frame, from 0 to 999 on each axis. */
const phoneCoordinate = z.number().int().min(0).max(999);
export const phonePoint = z.strictObject({ x: phoneCoordinate, y: phoneCoordinate });

export const phoneTakeoverAction = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("tap"), point: phonePoint }),
  z.strictObject({ kind: z.literal("swipe"), start: phonePoint, end: phonePoint }),
  z.strictObject({ kind: z.enum(["back", "home"]) }),
]);
export type PhoneTakeoverAction = z.infer<typeof phoneTakeoverAction>;

export const phoneTakeoverApplyInput = phoneTakeoverCard.extend({
  frameId: z.uuid(),
  action: phoneTakeoverAction,
});
export type PhoneTakeoverApplyInput = z.infer<typeof phoneTakeoverApplyInput>;

export const phoneActionResult = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("applied") }),
  z.strictObject({ status: z.literal("unknown") }),
  z.strictObject({
    status: z.literal("not_applied"),
    reason: z.enum(["busy", "stale_frame", "unsupported_action", "not_authorized"]),
  }),
]);
export type PhoneActionResult = z.infer<typeof phoneActionResult>;

const PHONE_SCREEN_MAX_BYTES = 8 * 1024 * 1024;
export const phoneScreenFrame = z.strictObject({
  image: z
    .base64()
    .min(1)
    .max(4 * Math.ceil(PHONE_SCREEN_MAX_BYTES / 3)),
  width: z.number().int().positive().max(8192),
  height: z.number().int().positive().max(8192),
});
// Bounded JPEG frames carried by the authenticated phone gateway stream.
export const phoneDisplayFrame = z.strictObject({
  image: z
    .string()
    .min(1)
    .max(768 * 1024)
    .base64(),
  width: z.int().positive().max(720),
  height: z.int().positive().max(720),
  frameId: z.uuid().optional(),
});
export type PhoneDisplayFrame = z.infer<typeof phoneDisplayFrame>;

export const phoneTakeoverScreenFrame = phoneScreenFrame.extend({ frameId: z.uuid().optional() });
export type PhoneTakeoverScreenFrame = z.infer<typeof phoneTakeoverScreenFrame>;

const packageName = z
  .string()
  .max(256)
  .regex(/^[A-Za-z][\w]*(?:\.[A-Za-z][\w]*)+$/u);
const appName = z.string().trim().min(1).max(128);

export const phoneNavigationApps = z
  .array(z.strictObject({ name: appName, packageName, textInput: z.literal(true).optional() }))
  .min(1)
  .max(16)
  .refine(
    (apps) =>
      new Set(apps.map(({ name }) => name)).size === apps.length &&
      new Set(apps.map(({ packageName }) => packageName)).size === apps.length,
    "Each app needs a distinct name and package.",
  );

export const phoneGatewayCatalog = z.strictObject({
  launcherPackage: packageName,
  apps: phoneNavigationApps,
});
export type PhoneGatewayCatalog = z.infer<typeof phoneGatewayCatalog>;

export const phoneNavigationBindingInput = phoneGatewayCatalog.extend({
  botId: z.string().min(1).max(256),
  deviceId: z.string().min(1).max(64),
  credentialId: z.string().min(1).max(256),
  modelId: z.string().min(1).max(256),
});
export type PhoneNavigationBindingInput = z.infer<typeof phoneNavigationBindingInput>;

export const emulatorBindingTarget = z.strictObject({ deviceId: Id.max(64) });
export const emulatorBindingView = z.strictObject({
  state: z.enum(["ready", "other_space", "gateway_unavailable", "needs_model"]),
  bindingId: z.uuid().nullable(),
  botId: Id.nullable(),
  appNames: z.array(appName).optional(),
  bots: z.array(z.object({ id: Id, name: z.string() })),
  model: z.object({ key: z.string(), label: z.string() }).nullable(),
  /** The paired emulator's id, for the owner's projection panel control endpoints. */
  deviceId: Id.nullable(),
});
export type EmulatorBindingView = z.infer<typeof emulatorBindingView>;
export const emulatorBindingEdit = emulatorBindingTarget.extend({
  expectedBindingId: z.uuid().nullable(),
  botId: Id.nullable(),
  modelKey: z.string().min(1).max(1024).optional(),
});
export type EmulatorBindingEdit = z.infer<typeof emulatorBindingEdit>;

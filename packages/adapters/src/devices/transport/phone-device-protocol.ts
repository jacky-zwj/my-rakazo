import { phoneAction } from "@rakazo/adapter-kit";
import { emulatorCheckStatus, phoneScreenFrame } from "@rakazo/contracts";
import { z } from "zod";

export const phoneDeviceBinding = z.strictObject({
  botId: z.string().min(1).max(256),
  spaceId: z.string().min(1).max(256),
  bindingId: z.string().min(1).max(64),
});
export type PhoneDeviceBinding = z.infer<typeof phoneDeviceBinding>;

const generation = z.number().int().positive();

/** Where the person who asked is. The gateway places it on the phone before the run's first look. */
const phoneLocation = z.strictObject({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});
export type PhoneLocation = z.infer<typeof phoneLocation>;

const run = {
  ...phoneDeviceBinding.shape,
  runId: z.string().min(1).max(256),
  control: z.strictObject({
    generation,
    runFence: z.number().int().nonnegative(),
    expiresAt: z.iso.datetime(),
  }),
  location: phoneLocation.optional(),
};
const frameId = z.uuid();

export const phoneDeviceRequest = z.discriminatedUnion("method", [
  phoneDeviceBinding.extend({
    method: z.literal("phoneLive"),
    offer: z.string().min(1).max(64000),
    fromHome: z.literal(true).optional(),
    generation: generation.optional(),
  }),
  phoneDeviceBinding.extend({
    method: z.literal("phoneDisplayStream"),
    generation: generation.optional(),
    fromHome: z.literal(true).optional(),
  }),
  z.strictObject({ method: z.literal("phoneCatalog") }),
  phoneDeviceBinding.extend({ method: z.literal("phoneCheck") }),
  z.strictObject({ ...run, method: z.literal("phoneObserve") }),
  z.strictObject({ ...run, method: z.literal("phoneApply"), frameId, action: phoneAction }),
  z.strictObject({
    ...phoneDeviceBinding.shape,
    method: z.literal("phonePreview"),
    generation,
    interactive: z.literal(true).optional(),
    // Run context accompanies takeover previews; a manual session (the owner's projection
    // panel) holds control without a run and omits both.
    runId: z.string().min(1).max(256).optional(),
    approvalEffectId: z.string().min(1).max(64).optional(),
  }),
  z.strictObject({
    ...phoneDeviceBinding.shape,
    method: z.literal("phoneManualApply"),
    generation,
    frameId,
    action: phoneAction,
    runId: z.string().min(1).max(256).optional(),
    approvalEffectId: z.string().min(1).max(64).optional(),
  }),
  z.strictObject({
    ...phoneDeviceBinding.shape,
    method: z.literal("phoneControl"),
    generation,
    operation: z.enum(["hold", "release"]),
  }),
]);
export type PhoneDeviceRequest = z.infer<typeof phoneDeviceRequest>;

export const phoneDeviceCheckStatus = emulatorCheckStatus.extract([
  "ready",
  "starting",
  "unreachable",
  "binding_changed",
  "busy",
]);

export const phoneDeviceFrame = z.strictObject({
  ...phoneScreenFrame.shape,
  frameId,
  foregroundApp: z.string().min(1).max(256),
  capturedAt: z.iso.datetime(),
  mimeType: z.literal("image/png"),
});

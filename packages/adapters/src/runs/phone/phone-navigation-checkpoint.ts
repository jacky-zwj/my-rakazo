import { z } from "zod";
import { PHONE_SCROLL_LIMIT } from "./phone-navigation.tool-definition.js";

export const PHONE_NAVIGATION_STEP_LIMIT = 30;
const PHONE_TASK_STEP_LIMIT = 60;
const MAX_NAVIGATION_TARGETS = Math.max(5, PHONE_SCROLL_LIMIT + 2);

const progressSchema = z.strictObject({
  verified: z.number().int().min(0).max(MAX_NAVIGATION_TARGETS),
  applied: z.number().int().min(0).max(PHONE_TASK_STEP_LIMIT),
  remaining: z.number().int().min(0).max(PHONE_TASK_STEP_LIMIT),
  pending: z.enum(["dispatching", "acknowledged"]).nullable(),
});

export type PhoneNavigationProgress = z.infer<typeof progressSchema>;

export const phoneNavigationCheckpoint = z.strictObject({
  type: z.literal("phone_navigation"),
  version: z.literal(1),
  bindingId: z.string().min(1).max(64),
  approved: z.literal(true).optional(),
  takeover: z
    .strictObject({
      step: progressSchema.shape.applied,
      status: z.enum(["requested", "returned"]),
    })
    .optional(),
  fence: z.number().int().nonnegative(),
  startedAt: z.iso.datetime(),
  progress: progressSchema,
});
export type PhoneNavigationCheckpoint = z.infer<typeof phoneNavigationCheckpoint>;

export function initialPhoneNavigationProgress(directPhone = false): PhoneNavigationProgress {
  return {
    verified: 0,
    applied: 0,
    remaining: directPhone ? PHONE_TASK_STEP_LIMIT : PHONE_NAVIGATION_STEP_LIMIT,
    pending: null,
  };
}

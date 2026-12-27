import type { PhoneActionResult } from "@rakazo/contracts";
import { phonePoint } from "@rakazo/contracts";
import { z } from "zod";
import type { ComputerObservation } from "../computers.js";

export type { PhoneActionResult } from "@rakazo/contracts";
export { phoneActionResult } from "@rakazo/contracts";
export type PhonePoint = z.infer<typeof phonePoint>;

export const phoneAction = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("launchApp"), app: z.string().min(1).max(256) }),
  z.strictObject({
    kind: z.literal("tap"),
    point: phonePoint,
    reviewHint: z.string().max(4096).optional(),
  }),
  z.strictObject({ kind: z.enum(["longPress", "doubleTap"]), point: phonePoint }),
  z.strictObject({ kind: z.literal("swipe"), start: phonePoint, end: phonePoint }),
  z.strictObject({ kind: z.literal("replaceText"), text: z.string().max(4096) }),
  z.strictObject({ kind: z.enum(["back", "home"]) }),
]);
export type PhoneAction = z.infer<typeof phoneAction>;

export type PhoneDecision =
  | PhoneAction
  | { kind: "wait"; ms: number }
  | { kind: "requestTakeover"; reason: string }
  | { kind: "requestChoice" }
  | { kind: "proposeCompletion"; summary: string };

export interface PhoneObservation extends ComputerObservation {
  foregroundApp: string;
}

export interface PhoneDevice {
  observe(signal: AbortSignal): Promise<PhoneObservation>;
  act(frameId: string, action: PhoneAction, signal: AbortSignal): Promise<PhoneActionResult>;
}

import type { PhoneDevice } from "@rakazo/adapter-kit";
import type {
  PhoneActionResult,
  PhoneGatewayCatalog,
  PhoneTakeoverApplyInput,
  PhoneTakeoverPreviewInput,
  PhoneTakeoverScreenFrame,
  UserDeviceSummary,
} from "@rakazo/contracts";
import type { PhoneControlTarget, PhoneRunControl, PhoneTakeoverScope } from "@rakazo/db";
import { z } from "zod";
import type { PhoneDeviceRequest } from "../../devices/transport/phone-device-protocol.js";
import { phoneDeviceRequest } from "../../devices/transport/phone-device-protocol.js";
import type { HostComputerRequest } from "./host-computer-protocol.js";
import { hostComputerRequest } from "./host-computer-protocol.js";

export const userDeviceRevokeReason = z.enum(["session-ended"]);
/** Carries the revoke reason on a refused connection, which has no message to put it in. */
export const USER_DEVICE_REVOKED_HEADER = "x-rakazo-device-revoked";
export type UserDeviceRevokeReason = z.infer<typeof userDeviceRevokeReason>;

export const pairedDeviceRequest = z.union([phoneDeviceRequest, hostComputerRequest]);
export type PairedDeviceRequest = z.infer<typeof pairedDeviceRequest>;

export function isPhoneDeviceRequest(request: PairedDeviceRequest): request is PhoneDeviceRequest {
  return (
    request.method === "phoneLive" ||
    request.method === "phoneDisplayStream" ||
    request.method === "phoneCatalog" ||
    request.method === "phoneCheck" ||
    request.method === "phoneObserve" ||
    request.method === "phoneApply" ||
    request.method === "phonePreview" ||
    request.method === "phoneManualApply" ||
    request.method === "phoneControl"
  );
}

export const userDeviceServerMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("request"),
    id: z.string().min(1).max(64),
    request: pairedDeviceRequest,
  }),
  z.object({ type: z.literal("cancel"), id: z.string().min(1).max(64) }),
  // "session-ended": the sign-in that paired it ended, so the next sign-in pairs again.
  z.object({ type: z.literal("revoked"), reason: userDeviceRevokeReason.optional() }),
]);

/** One HostComputerFrame per message, tagged with the request id. */
export const userDeviceClientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("frame"), id: z.string().min(1).max(64), frame: z.unknown() }),
]);
export type UserDeviceClientMessage = z.infer<typeof userDeviceClientMessage>;

export interface UserDevice {
  deviceId: string;
  name: string;
  platform: string;
  /** Only its screen is offered: commands there already run as the bot's own computer. */
  screenOnly?: boolean;
}

export type UserComputerSummary = UserDeviceSummary & Pick<UserDevice, "screenOnly">;

/** How runs reach the requesting user's connected device, from any API or worker process. */
export interface UserDeviceGateway {
  emulatorCatalog?(
    userId: string,
    deviceId: string,
    signal: AbortSignal,
  ): Promise<PhoneGatewayCatalog | null>;
  phoneDevice?(binding: PhoneControlTarget & { control: PhoneRunControl }): PhoneDevice;
  phoneTakeoverPreview?(
    scope: PhoneTakeoverScope & PhoneTakeoverPreviewInput,
    signal: AbortSignal,
  ): Promise<PhoneTakeoverScreenFrame | null>;
  phoneTakeoverApply?(
    scope: PhoneTakeoverScope & PhoneTakeoverApplyInput,
    signal: AbortSignal,
  ): Promise<PhoneActionResult>;
  setPhoneManualControl?(
    target: PhoneControlTarget & { generation: number },
    operation: "hold" | "release",
    signal: AbortSignal,
  ): Promise<boolean>;
  /** The earliest-paired connected computer when omitted; an explicit unavailable id never falls back. */
  connected(userId: string, deviceId?: string): Promise<UserDevice | null>;
  /** Paired, allowed computers, including connection status and the omitted-id binding. */
  list(userId: string): Promise<UserComputerSummary[]>;
  /** Start of the selected pairing, or the oldest current pairing when the id is omitted. */
  pairedSince(userId: string, deviceId?: string): Promise<Date | null>;
  /**
   * Streams HostComputerFrame values for one request. Throws when the device is offline,
   * revoked, or disconnects mid-request; a command is never retried after a lost response.
   * Pass `deviceId` to keep every request of one operation on the same computer.
   */
  request<T>(
    userId: string,
    request: HostComputerRequest,
    signal: AbortSignal,
    deviceId?: string,
  ): AsyncIterable<T>;
}

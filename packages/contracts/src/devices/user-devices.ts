import { z } from "zod";

/** Owner-session revoke: DELETE `${USER_DEVICE_PATH}/:deviceId`. Device-token self revoke: DELETE `${USER_DEVICE_PATH}/self`. */
export const USER_DEVICE_PATH = "/api/devices";
export const USER_DEVICE_PAIR_PATH = `${USER_DEVICE_PATH}/pair`;
export const USER_DEVICE_CONNECT_PATH = `${USER_DEVICE_PATH}/connect`;
export const USER_EMULATOR_CONNECT_PATH = `${USER_DEVICE_PATH}/emulator/connect`;
export const USER_EMULATOR_CHECK_PATH = `${USER_DEVICE_PATH}/:deviceId/emulator-check`;
export const EMULATOR_PAIRING_CODE_PATH = `${USER_DEVICE_PATH}/emulator/pairing-code`;
export const EMULATOR_PAIRING_EXCHANGE_PATH = `${USER_DEVICE_PATH}/emulator/pair`;
export const BROWSER_EGRESS_BROWSER_PATH = `${USER_DEVICE_PATH}/browser-egress`;
export const BROWSER_EGRESS_DESKTOP_PATH = `${BROWSER_EGRESS_BROWSER_PATH}/join`;
export const BROWSER_EGRESS_BOTS_PATH = `${BROWSER_EGRESS_BROWSER_PATH}/bots`;
/** POST with the device token and the sign-in cookie: ties a pairing that predates session tracking to that sign-in. */
export const USER_DEVICE_SESSION_PATH = `${USER_DEVICE_PATH}/self/session`;

export const userDevicePairRequest = z.object({
  name: z.string().min(1).max(128),
  platform: z.enum(["darwin", "win32", "linux", "android", "emulator"]),
  /** A random request key reused when a pairing response is lost; never a bearer credential. */
  pairingKey: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
export type UserDevicePairRequest = z.infer<typeof userDevicePairRequest>;

/** A 409 code: the pairing key already paired a device under another sign-in; pair with a new key. */
export const PAIRING_KEY_TAKEN = "PAIRING_KEY_TAKEN";

export interface UserDevicePairResponse {
  deviceId: string;
  /** The account it was paired for. This computer's consent belongs to that account. */
  userId: string;
  /** The server keeps only its hash. */
  token: string;
}

export const userDeviceListSchema = z.object({
  devices: z.array(
    z.object({
      deviceId: z.string(),
      name: z.string(),
      platform: z.string().optional(),
      connected: z.boolean(),
      bound: z.boolean().optional(),
    }),
  ),
  /** Absent from older servers. */
  phones: z
    .array(z.object({ deviceId: z.string(), name: z.string() }))
    .optional()
    .default([]),
  emulators: z
    .array(
      z.object({
        deviceId: z.string(),
        name: z.string(),
        connected: z.boolean(),
        botName: z.string().nullable(),
      }),
    )
    .default([]),
  emulatorPairing: z.literal(true).optional(),
});
export type UserDeviceList = z.infer<typeof userDeviceListSchema>;
export type UserDeviceSummary = UserDeviceList["devices"][number];
export type UserPhoneSummary = UserDeviceList["phones"][number];
export type UserEmulatorSummary = UserDeviceList["emulators"][number];

export const emulatorCheckStatus = z.enum([
  "ready",
  "starting",
  "unreachable",
  "offline",
  "not_bound",
  "binding_changed",
  "busy",
  "unconfirmed",
]);
export type EmulatorCheckStatus = z.infer<typeof emulatorCheckStatus>;
export const emulatorCheckResponse = z.object({ status: emulatorCheckStatus });

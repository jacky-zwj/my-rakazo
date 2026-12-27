import type { EmulatorPairingCode, UserDeviceList, UserDeviceSummary } from "@rakazo/contracts";
import {
  EMULATOR_PAIRING_CODE_PATH,
  emulatorCheckResponse,
  emulatorPairingCodeResponse,
  USER_DEVICE_PATH,
  USER_EMULATOR_CHECK_PATH,
  userDeviceListSchema,
} from "@rakazo/contracts";

export type UserDeviceRequest = (
  path: string,
  method: "GET" | "DELETE" | "POST",
) => Promise<{
  ok: boolean;
  status: number;
  readBody: () => Promise<unknown>;
}>;

/** Paired devices in one read, so the list never shows one kind before the other. */
export async function listPairedDevicesWith(
  request: UserDeviceRequest,
  failureMessage: string,
): Promise<UserDeviceList> {
  const response = await request(USER_DEVICE_PATH, "GET");
  if (response.status === 404) return { devices: [], phones: [], emulators: [] };
  if (!response.ok) throw new Error(failureMessage);
  try {
    return userDeviceListSchema.parse(await response.readBody());
  } catch {
    throw new Error(failureMessage);
  }
}

export async function listUserDevicesWith(
  request: UserDeviceRequest,
  failureMessage: string,
): Promise<UserDeviceSummary[]> {
  return (await listPairedDevicesWith(request, failureMessage)).devices;
}

export async function removeUserDeviceWith(
  request: UserDeviceRequest,
  deviceId: string,
  failureMessage: string,
): Promise<void> {
  const response = await request(`${USER_DEVICE_PATH}/${encodeURIComponent(deviceId)}`, "DELETE");
  if (!response.ok && response.status !== 404) throw new Error(failureMessage);
}

export async function checkPairedEmulatorWith(
  request: UserDeviceRequest,
  deviceId: string,
  failureMessage: string,
) {
  const path = USER_EMULATOR_CHECK_PATH.replace(":deviceId", encodeURIComponent(deviceId));
  const response = await request(path, "POST");
  if (!response.ok) throw new Error(failureMessage);
  try {
    return emulatorCheckResponse.parse(await response.readBody()).status;
  } catch {
    throw new Error(failureMessage);
  }
}

export async function createEmulatorPairingCodeWith(
  request: UserDeviceRequest,
  failureMessage: string,
): Promise<EmulatorPairingCode> {
  const response = await request(EMULATOR_PAIRING_CODE_PATH, "POST");
  if (!response.ok) throw new Error(failureMessage);
  try {
    return emulatorPairingCodeResponse.parse(await response.readBody());
  } catch {
    throw new Error(failureMessage);
  }
}

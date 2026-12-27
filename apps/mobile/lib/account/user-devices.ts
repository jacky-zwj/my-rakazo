import { t } from "@lingui/core/macro";
import type { UserDeviceRequest } from "@rakazo/core";
import {
  checkPairedEmulatorWith,
  createEmulatorPairingCodeWith,
  listPairedDevicesWith,
  removeUserDeviceWith,
} from "@rakazo/core";
import { fetchAuthenticatedAccountJson } from "../api/api";

const request: UserDeviceRequest = async (path, method) => {
  const { response, body } = await fetchAuthenticatedAccountJson<unknown>(
    path,
    method === "POST"
      ? { method, headers: { "content-type": "application/json" }, body: "{}" }
      : method === "DELETE"
        ? { method }
        : {},
    method === "DELETE" ? null : {},
  );
  return { ok: response.ok, status: response.status, readBody: async () => body };
};

export function listUserDevices() {
  return listPairedDevicesWith(request, t`Could not load`);
}

export function removeUserDevice(deviceId: string) {
  return removeUserDeviceWith(request, deviceId, t`Could not remove`);
}

export function checkUserEmulator(deviceId: string) {
  return checkPairedEmulatorWith(request, deviceId, t`Could not test the emulator connection`);
}

export function createEmulatorPairingCode() {
  return createEmulatorPairingCodeWith(request, t`Could not create an emulator pairing link`);
}

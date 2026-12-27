import { t } from "@lingui/core/macro";
import type { LocationFix } from "@rakazo/contracts";
import { LOCATION_REPORT_MAX_AGE_MS } from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging/best-effort";
import * as Location from "expo-location";
import { rpc } from "../api/api";
import { currentSessionAccountGeneration } from "../api/session";
import type { SaveSend } from "../query/query";

/** Fixes closer together than this are not worth a request each. */
const SEND_EVERY_MS = 15_000;
/** How long turning reporting on waits for the phone's first fix. */
const FIRST_FIX_MS = 20_000;

/** The fix the server keeps, or none when the phone's answer says where it was, not where it is. */
export function toLocationFix(
  location: Location.LocationObject,
  now = Date.now(),
): LocationFix | null {
  const { latitude, longitude, accuracy } = location.coords;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const age = now - location.timestamp;
  if (age > LOCATION_REPORT_MAX_AGE_MS || age < -60_000) return null;
  return {
    latitude,
    longitude,
    ...(accuracy !== null && accuracy > 0 && Number.isFinite(accuracy)
      ? { accuracyMeters: accuracy }
      : {}),
    capturedAt: new Date(location.timestamp).toISOString(),
  };
}

/** Asks the system for this phone's location, or says where Rakazo may be allowed it. */
export async function requestLocationPermission(): Promise<void> {
  if ((await Location.requestForegroundPermissionsAsync()).granted) return;
  throw new Error(t`Allow Rakazo to use this phone's location in the system settings.`);
}

interface Reporting {
  /** The sign-in reporting started under. Another account ends it. */
  account: number;
  watch: Location.LocationSubscription | undefined;
  lastSentAt: number;
  sent: boolean;
  /** Ends once a fix has gone out, or when one could not. */
  firstFix: Promise<void>;
}
let reporting: Reporting | undefined;

/**
 * Sends this phone's fixes to the server until `stopLocationReporting`. Resolves once a fix has
 * gone out, or says why none could: no permission, location off, or the phone stayed silent.
 * A fix that cannot be sent is tried again with the next one.
 */
export function startLocationReporting(now: () => number = Date.now): Promise<void> {
  if (reporting) return reporting.firstFix;
  const account = currentSessionAccountGeneration();
  let markSent: () => void = () => undefined;
  let refuse: (error: Error) => void = () => undefined;
  const firstFix = new Promise<void>((resolve, reject) => {
    markSent = resolve;
    refuse = reject;
  });
  const state: Reporting = {
    account,
    watch: undefined,
    lastSentAt: 0,
    sent: false,
    firstFix,
  };
  reporting = state;
  const timer = setTimeout(
    () => refuse(new Error(t`This phone did not find its location. Check that location is on.`)),
    FIRST_FIX_MS,
  );
  const unarm = () => clearTimeout(timer);
  firstFix.then(unarm, unarm);

  async function send(location: Location.LocationObject) {
    // A sign-out or account switch ends reporting, whatever a fix already on its way says.
    if (reporting !== state) return;
    if (currentSessionAccountGeneration() !== account) return stopLocationReporting();
    const fix = toLocationFix(location, now());
    if (!fix || now() - state.lastSentAt < SEND_EVERY_MS) return;
    state.lastSentAt = now();
    try {
      await rpc("location/report", fix);
      state.sent = true;
      markSent();
    } catch (error) {
      // Only the first fix can fail reporting. A later one is tried again with the next fix.
      if (!state.sent) refuse(asError(error));
      else await bestEffort("share this phone's location", Promise.reject(error));
    }
  }

  void (async () => {
    // The owner may have turned location off for Rakazo since reporting was last on.
    if (!(await Location.getForegroundPermissionsAsync()).granted)
      throw new Error(t`Allow Rakazo to use this phone's location in the system settings.`);
    if (!(await Location.hasServicesEnabledAsync()))
      throw new Error(t`Location is off on this phone. Turn it on to share where it is.`);
    const watch = await Location.watchPositionAsync(
      { accuracy: Location.Accuracy.Balanced, timeInterval: SEND_EVERY_MS, distanceInterval: 0 },
      (location) => void send(location),
    );
    // Reporting ended while the phone was asked where it is.
    if (reporting !== state) return watch.remove();
    state.watch = watch;
  })().catch((error: unknown) => {
    if (reporting === state) stopLocationReporting();
    refuse(asError(error));
  });
  return firstFix;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** Ends this phone's reports. The server keeps its last fix until the owner turns reporting off. */
export function stopLocationReporting(): void {
  const state = reporting;
  reporting = undefined;
  state?.watch?.remove();
}

/** Turning reporting on waits for this phone's first fix; turning it off forgets the last one. */
export async function setLocationReporting(on: boolean, send: SaveSend): Promise<void> {
  if (!on) {
    stopLocationReporting();
    await send("location/disable", {});
    return;
  }
  try {
    await startLocationReporting();
  } catch (error) {
    stopLocationReporting();
    throw error;
  }
}

// @vitest-environment jsdom
import { LOCATION_REPORT_MAX_AGE_MS } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import type { LocationObject } from "expo-location";
import { usePathname } from "expo-router";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../query/query";
import {
  setLocationReporting,
  startLocationReporting,
  stopLocationReporting,
  toLocationFix,
} from "./location-report";
import { useLocationReporting } from "./use-location-reporting";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  granted: true,
  services: true,
  account: 1,
  foreground: true,
  pathname: "/",
  watch: undefined as undefined | ((location: unknown) => void),
  removed: 0,
}));
vi.mock("expo-location", () => ({
  Accuracy: { Balanced: 3 },
  getForegroundPermissionsAsync: async () => ({ granted: mocks.granted }),
  hasServicesEnabledAsync: async () => mocks.services,
  requestForegroundPermissionsAsync: vi.fn(async () => ({ granted: mocks.granted })),
  watchPositionAsync: vi.fn(async (_options: unknown, listener: (location: unknown) => void) => {
    mocks.watch = listener;
    return { remove: () => void mocks.removed++ };
  }),
}));
vi.mock("../api/api", () => ({
  rpc: mocks.rpc,
  captureApiRequestContext: async () => ({
    apiBase: "https://app.example.test",
    sessionGeneration: 1,
    headers: {},
  }),
  currentApiBase: () => "https://app.example.test",
}));
vi.mock("../api/session", () => ({
  currentSessionAccountGeneration: () => mocks.account,
  currentSessionGeneration: () => 1,
}));
vi.mock("../platform/app-foreground", () => ({ useAppForeground: () => mocks.foreground }));

const fix = (latitude: number, at: number): LocationObject => ({
  coords: {
    latitude,
    longitude: 121.4737,
    accuracy: 12,
    altitude: null,
    altitudeAccuracy: null,
    heading: null,
    speed: null,
  },
  timestamp: at,
});
const reports = () => mocks.rpc.mock.calls.filter(([proc]) => proc === "location/report");
/** Waits until the phone has a listener, and hands over what it reports each fix to. */
const listening = async () => {
  await vi.waitFor(() => expect(mocks.watch).toBeTypeOf("function"));
  return mocks.watch!;
};
const sends = () => reports().map(([, fix]) => fix);
const at = () => new Date(now).toISOString();
let now = 0;

beforeEach(() => {
  now = 1_800_000_000_000;
  // What the phone's own clock says, for the paths that read it directly.
  vi.setSystemTime(now);
  mocks.granted = true;
  mocks.services = true;
  mocks.account = 1;
  mocks.foreground = true;
  mocks.pathname = "/";
  vi.mocked(usePathname).mockReturnValue(mocks.pathname);
  mocks.watch = undefined;
  mocks.removed = 0;
  mocks.rpc.mockReset();
});
afterEach(() => {
  stopLocationReporting();
  vi.useRealTimers();
});

it("keeps a fresh fix with its own time, and drops one that says where the phone was", () => {
  expect(toLocationFix(fix(31.2304, now), now)).toEqual({
    latitude: 31.2304,
    longitude: 121.4737,
    accuracyMeters: 12,
    capturedAt: at(),
  });
  expect(toLocationFix(fix(31.2304, now - LOCATION_REPORT_MAX_AGE_MS - 1), now)).toBeNull();
  expect(toLocationFix(fix(31.2304, now + 61_000), now)).toBeNull();
  expect(toLocationFix(fix(Number.NaN, now), now)).toBeNull();
  const unknown = fix(31.2304, now);
  expect(toLocationFix({ ...unknown, coords: { ...unknown.coords, accuracy: null } }, now)).toEqual(
    {
      latitude: 31.2304,
      longitude: 121.4737,
      capturedAt: at(),
    },
  );
});

it("sends the phone's fixes no closer together than the interval, and resolves on the first", async () => {
  mocks.rpc.mockResolvedValue({ ok: true });
  const clock = vi.fn(() => now);
  const started = startLocationReporting(clock);
  const deliver = await listening();
  await act(async () => deliver(fix(31.2304, now)));
  await expect(started).resolves.toBeUndefined();

  // A fix the phone repeats a moment later, and an old one, stay on the phone.
  now += 5_000;
  await act(async () => deliver(fix(31.2305, now)));
  await act(async () => deliver(fix(31.2306, now - LOCATION_REPORT_MAX_AGE_MS - 1)));
  now += 10_000;
  await act(async () => deliver(fix(31.2307, now)));
  expect(sends()).toEqual([
    {
      latitude: 31.2304,
      longitude: 121.4737,
      accuracyMeters: 12,
      capturedAt: new Date(now - 15_000).toISOString(),
    },
    { latitude: 31.2307, longitude: 121.4737, accuracyMeters: 12, capturedAt: at() },
  ]);
  expect(mocks.watch).toBeTypeOf("function");
});

it("ends with the account, and a fix the earlier account had coming is not sent", async () => {
  mocks.rpc.mockResolvedValue({ ok: true });
  const started = startLocationReporting(() => now);
  const deliver = await listening();
  await act(async () => deliver(fix(31.2304, now)));
  await expect(started).resolves.toBeUndefined();

  mocks.account = 2;
  now += 20_000;
  await act(async () => deliver(fix(31.2305, now)));
  expect(sends()).toHaveLength(1);
  expect(mocks.removed).toBe(1);
});

it("says why the phone cannot report, and keeps nothing watching", async () => {
  mocks.granted = false;
  await expect(startLocationReporting(() => now)).rejects.toThrow(
    "Allow Rakazo to use this phone's location in the system settings.",
  );
  mocks.granted = true;
  mocks.services = false;
  await expect(startLocationReporting(() => now)).rejects.toThrow("Location is off on this phone");
  expect(mocks.watch).toBeUndefined();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("gives up on a phone that stays silent, and stops asking it", async () => {
  vi.useFakeTimers({ now });
  const turningOn = setLocationReporting(true, mocks.rpc);
  await listening();
  const refused = expect(turningOn).rejects.toThrow("This phone did not find its location");
  await vi.advanceTimersByTimeAsync(20_000);
  await refused;
  expect(mocks.removed).toBe(1);
});

it("fails turning reporting on when the first fix cannot be sent, and tells the server nothing more", async () => {
  mocks.rpc.mockRejectedValueOnce(new Error("Server said no")).mockResolvedValue({ ok: true });
  const sending = setLocationReporting(true, mocks.rpc);
  const refused = expect(sending).rejects.toThrow("Server said no");
  const deliver = await listening();
  await act(async () => deliver(fix(31.2304, now)));
  await refused;
  expect(mocks.removed).toBe(1);
  now += 20_000;
  await act(async () => deliver(fix(31.2305, now)));
  expect(sends()).toHaveLength(1);
});

it("tries again with the next fix once one has been sent", async () => {
  mocks.rpc.mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new Error("Offline"));
  const started = startLocationReporting(() => now);
  const deliver = await listening();
  await act(async () => deliver(fix(31.2304, now)));
  await expect(started).resolves.toBeUndefined();
  now += 20_000;
  await act(async () => deliver(fix(31.2305, now)));
  now += 20_000;
  await act(async () => deliver(fix(31.2306, now)));
  expect(sends()).toHaveLength(3);
  expect(mocks.removed).toBe(0);
});

it("forgets the last fix on the server when reporting is turned off", async () => {
  mocks.rpc.mockResolvedValue({ ok: true });
  const send = vi.fn(mocks.rpc);
  const started = startLocationReporting(() => now);
  const deliver = await listening();
  await act(async () => deliver(fix(31.2304, now)));
  await expect(started).resolves.toBeUndefined();

  await setLocationReporting(false, send);
  expect(send).toHaveBeenCalledWith("location/disable", {});
  expect(mocks.removed).toBe(1);
  now += 20_000;
  await act(async () => deliver(fix(31.2305, now)));
  expect(sends()).toHaveLength(1);
});

let container: HTMLDivElement;
let root: Root;
const status = (enabled: boolean) => ({ enabled, updatedAt: enabled ? at() : null });
/** Mounts the app-level hook once, the way the root layout does. */
async function mountApp() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(Harness)));
  await act(flush);
  await act(flush);
}
function Harness() {
  useLocationReporting();
  return null;
}
/** What a change of state does to a mounted root layout: it renders once more. */
const rerender = () => act(async () => root.render(createElement(Harness)));

beforeEach(() => {
  mocks.rpc.mockImplementation(async (proc: string) =>
    proc === "location/status" ? status(true) : { ok: true },
  );
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
  vi.unstubAllGlobals();
  root = undefined!;
  queryClient.clear();
});

it("reports while the server says it is on and the app is on screen, and stops when either ends", async () => {
  await mountApp();
  await listening();
  const deliver = mocks.watch!;
  await act(async () => deliver(fix(31.2304, now)));
  expect(sends()).toHaveLength(1);

  mocks.foreground = false;
  await rerender();
  expect(mocks.removed).toBe(1);

  mocks.foreground = true;
  await rerender();
  await listening();
  now += 20_000;
  await act(async () => mocks.watch!(fix(31.2305, now)));
  expect(sends()).toHaveLength(2);

  mocks.pathname = "/sign-in";
  vi.mocked(usePathname).mockReturnValue(mocks.pathname);
  await rerender();
  expect(mocks.removed).toBe(2);
});

it("never asks the phone when the server holds no fix", async () => {
  mocks.rpc.mockImplementation(async (proc: string) =>
    proc === "location/status" ? status(false) : { ok: true },
  );
  await mountApp();
  await act(flush);
  expect(mocks.watch).toBeUndefined();
  expect(mocks.rpc.mock.calls.map(([proc]) => proc)).toEqual(["location/status"]);
});

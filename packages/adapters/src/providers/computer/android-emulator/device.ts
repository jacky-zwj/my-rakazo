import { createHash, randomUUID } from "node:crypto";
import type {
  PhoneAction,
  PhoneActionResult,
  PhoneDevice,
  PhoneObservation,
  PhonePoint,
} from "@rakazo/adapter-kit";
import { bestEffort } from "@rakazo/logging";
import type { PhoneLocation } from "../../../devices/transport/phone-device-protocol.js";
import type { AdbRunner, AndroidEmulatorTarget } from "./adb.js";
import {
  androidForegroundApp,
  androidPngDimensions,
  androidTransport,
  localAdb,
  validateTarget,
} from "./adb.js";
import { KeyboardUnavailable, typeWithKeyboard } from "./keyboard.js";
import type { LocationProvider, Spawn } from "./mock-location.js";
import { removeMockLocation, startMockLocation } from "./mock-location.js";
import { checkProjection } from "./projection-guard.js";
import {
  PHONE_TEXT_FIXTURE_COMPONENT,
  PHONE_TEXT_FIXTURE_PACKAGE,
  replaceFixtureText,
} from "./text-fixture.js";

type NotApplied = Extract<PhoneActionResult, { status: "not_applied" }>;

interface DeviceOptions {
  target: AndroidEmulatorTarget;
  apps: Readonly<Record<string, string>>;
  authorize(
    request: { frameId: string; foregroundApp: string; action: PhoneAction },
    signal: AbortSignal,
  ): boolean | Promise<boolean>;
  checkObservation?(foregroundApp: string): void;
  adb?: AdbRunner;
  spawn?: Spawn;
}

const POINT_LIMIT = 999;
const MAX_DISPATCH_FRAME_AGE_MS = 1_000;
const SWIPE_DURATION_MS = "325";
const LONG_PRESS_DURATION_MS = "700";
const COMPONENT = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+\/\.?[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/u;
const notApplied = (reason: NotApplied["reason"]): NotApplied => ({
  status: "not_applied",
  reason,
});

function pixels(point: PhonePoint, frame: Pick<PhoneObservation, "width" | "height">) {
  if ([point.x, point.y].some((n) => !Number.isInteger(n) || n < 0 || n > POINT_LIMIT))
    return undefined;
  return [
    String(Math.floor((point.x * frame.width) / (POINT_LIMIT + 1))),
    String(Math.floor((point.y * frame.height) / (POINT_LIMIT + 1))),
  ];
}

export function commandFor(
  action: PhoneAction,
  frame: Pick<PhoneObservation, "width" | "height">,
  apps: ReadonlyMap<string, string>,
): string[] | undefined {
  switch (action.kind) {
    case "tap":
    case "longPress": {
      const at = pixels(action.point, frame);
      if (!at) return undefined;
      return action.kind === "tap"
        ? ["input", "tap", ...at]
        : ["input", "swipe", ...at, ...at, LONG_PRESS_DURATION_MS];
    }
    case "swipe": {
      const start = pixels(action.start, frame);
      const end = pixels(action.end, frame);
      return start && end ? ["input", "swipe", ...start, ...end, SWIPE_DURATION_MS] : undefined;
    }
    case "launchApp": {
      const component = apps.get(action.app);
      return component ? ["am", "start", "-W", "-n", component] : undefined;
    }
    case "home":
    case "back":
      return ["input", "keyevent", action.kind === "home" ? "KEYCODE_HOME" : "KEYCODE_BACK"];
    default:
      return undefined;
  }
}

export function createAndroidEmulatorDevice({
  target: binding,
  apps,
  authorize,
  checkObservation,
  adb = localAdb,
  spawn,
}: DeviceOptions): PhoneDevice & {
  observe(
    signal: AbortSignal,
    options?: { anyApp?: boolean; preview?: boolean },
  ): Promise<PhoneObservation>;
  setLocation(location: PhoneLocation, signal: AbortSignal): Promise<LocationProvider>;
  clearLocation(signal: AbortSignal): Promise<void>;
} {
  const target = { ...binding };
  validateTarget(target);
  const allowedApps = new Map(Object.entries(apps));
  if ([...allowedApps.values()].some((component) => !COMPONENT.test(component)))
    throw new Error("Configure Android launch targets as explicit app components");
  const textFixture = [...allowedApps.values()].includes(PHONE_TEXT_FIXTURE_COMPONENT);
  const typedApps = new Set(
    [...allowedApps.values()].map((component) => component.split("/", 1)[0]),
  );

  // anyApp records that a frame was captured for the owner's own hold, outside the binding.
  let observed: { frameId: string; binding: string; pixels: string; anyApp: boolean } | undefined;
  let acting = false;

  async function capture(signal: AbortSignal, anyApp = false, preview = false) {
    const id = await androidTransport(adb, target, signal);
    const read = (...args: string[]) => adb(["-t", id, ...args], signal);
    async function foreground(): Promise<string> {
      const state = (await read("shell", "dumpsys", "activity", "activities")).toString("utf8");
      const activity = androidForegroundApp(state);
      if (!activity) throw new Error("Android has no observable foreground app");
      return activity;
    }

    const bootId = (await read("shell", "cat", "/proc/sys/kernel/random/boot_id"))
      .toString("utf8")
      .trim();
    if (!/^[a-f0-9-]{36}$/u.test(bootId)) throw new Error("Android boot identity is unavailable");
    const foregroundApp = await foreground();
    if (!anyApp) checkObservation?.(foregroundApp);
    if (preview) await checkProjection(read);
    const image = await read("exec-out", "screencap", "-p");
    const capturedAt = new Date().toISOString();
    const capturedClock = performance.now();
    const dimensions = androidPngDimensions(image);
    if (
      (await foreground()) !== foregroundApp ||
      (await androidTransport(adb, target, signal)) !== id
    )
      throw new Error("Android changed while its screen was being captured");
    signal.throwIfAborted();

    return {
      id,
      foregroundApp,
      image,
      capturedAt,
      capturedClock,
      ...dimensions,
      binding: JSON.stringify([id, bootId, foregroundApp, dimensions]),
      pixels: createHash("sha256").update(image).digest("hex"),
    };
  }

  return {
    async setLocation(location: PhoneLocation, signal: AbortSignal): Promise<LocationProvider> {
      const id = await androidTransport(adb, target, signal);
      return startMockLocation(adb, id, location, signal, spawn);
    },
    /** A fix stays on the device after its provider stops, until it is taken off. */
    async clearLocation(signal: AbortSignal) {
      const id = await androidTransport(adb, target, signal);
      await removeMockLocation(adb, id, signal);
    },
    async observe(
      signal: AbortSignal,
      options?: { anyApp?: boolean; preview?: boolean },
    ): Promise<PhoneObservation> {
      observed = undefined;
      const anyApp = options?.anyApp === true;
      const {
        id: _id,
        capturedClock: _clock,
        binding,
        pixels,
        ...frame
      } = await capture(signal, anyApp, options?.preview);
      const frameId = randomUUID();
      observed = { frameId, binding, pixels, anyApp };
      return { ...frame, frameId, mimeType: "image/png" };
    },
    async act(frameId, action, signal) {
      signal.throwIfAborted();
      if (acting) return notApplied("busy");
      const expected = observed;
      if (!expected || expected.frameId !== frameId) return notApplied("stale_frame");

      acting = true;
      try {
        // The act re-captures to verify the frame; it keeps the frame's own app scope.
        const current = await capture(signal, expected.anyApp);
        // A live map keeps changing pixels while the app and screen size stay put. Requiring
        // an identical screenshot made every tap and swipe on those screens stale_frame.
        if (expected.binding !== current.binding) return notApplied("stale_frame");
        const foregroundApp = current.foregroundApp;
        async function ready(): Promise<NotApplied | undefined> {
          if (!(await authorize({ frameId, foregroundApp, action }, signal)))
            return notApplied("not_authorized");
          signal.throwIfAborted();
          if (
            observed !== expected ||
            performance.now() - current.capturedClock > MAX_DISPATCH_FRAME_AGE_MS
          )
            return notApplied("stale_frame");
          // A lost response after dispatch says nothing about whether Android consumed the input.
          observed = undefined;
        }
        if (action.kind === "replaceText") {
          const fixture = textFixture && foregroundApp === PHONE_TEXT_FIXTURE_PACKAGE;
          // Text goes into a field of an app this binding names, never a surface outside it.
          if (
            (!fixture && !typedApps.has(foregroundApp)) ||
            Buffer.from(action.text, "utf8").toString("utf8") !== action.text
          )
            return notApplied("unsupported_action");
          if (!(await authorize({ frameId, foregroundApp, action }, signal)))
            return notApplied("not_authorized");
          if (fixture) return await replaceFixtureText(adb, current.id, action.text, signal, ready);
          const rejected = await ready();
          if (rejected) return rejected;
          try {
            await typeWithKeyboard(adb, current.id, action.text, signal);
          } catch (error) {
            // Nothing reached the phone when its keyboard could not take the text.
            if (!(error instanceof KeyboardUnavailable)) throw error;
            return notApplied("unsupported_action");
          }
          // Typed text shows on screen; the same pixels mean no field took it.
          const after = await bestEffort(
            "capture the screen after typing",
            capture(signal),
            signal,
          );
          return after && !after.image.equals(current.image)
            ? { status: "applied" }
            : { status: "unknown" };
        }
        const args = commandFor(action, current, allowedApps);
        if (!args) return notApplied("unsupported_action");
        const rejected = await ready();
        if (rejected) return rejected;
        const applied = await adb(["-t", current.id, "shell", ...args], signal).then(
          () => true,
          () => false,
        );
        return { status: applied ? "applied" : "unknown" };
      } finally {
        acting = false;
      }
    },
  };
}

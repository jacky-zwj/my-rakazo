import type { PhoneAction, PhoneDevice } from "@rakazo/adapter-kit";
import { TransientModelError } from "@rakazo/adapter-kit";
import { expect, it, vi } from "vitest";
import { UserDeviceOfflineError } from "../../devices/transport/desktop-forwarding.js";
import { drivePhoneNavigation } from "./phone-navigation.js";
import { initialPhoneNavigationProgress } from "./phone-navigation-checkpoint.js";

const launcher = "com.test.launcher";
const settings = "com.test.settings";
const signal = new AbortController().signal;
const scrollDown = { packageName: settings, scroll: "down" } as const;

it.each([false, true])(
  "stops after unverified text without replaying it (resumed: %s)",
  async (resumed) => {
    const actions: PhoneAction[] = [];
    const text = "北京天坛\n第二行 🙂";
    const result = await drivePhoneNavigation({
      device: {
        observe: () => phone(settings).observe(signal),
        async act(_frameId, action) {
          actions.push(action);
          return { status: "unknown" };
        },
      },
      approvedPackages: new Set([launcher, settings]),
      targets: [
        { name: "Settings", packageName: settings },
        { packageName: settings, text },
        { packageName: launcher },
      ],
      async decide() {
        throw new Error("Unverified input must not reach the next target");
      },
      signal,
      checkpoint: {
        progress: resumed
          ? { ...initialPhoneNavigationProgress(), verified: 1, pending: "dispatching" }
          : initialPhoneNavigationProgress(),
        async save() {},
      },
    });
    expect(result).toMatchObject({ status: "uncertain", textVerified: false, applied: 0 });
    expect(actions).toEqual(resumed ? [] : [{ kind: "replaceText", text }]);
  },
);

function phone(foregroundApp = launcher): PhoneDevice {
  return {
    async observe() {
      return {
        foregroundApp,
        frameId: "frame",
        capturedAt: "2026-01-01T00:00:00.000Z",
        mimeType: "image/png",
        image: Uint8Array.of(1),
        width: 1,
        height: 1,
      };
    },
    async act() {
      throw new Error("No phone action should have been sent");
    },
  };
}

const search = { name: "Settings", packageName: settings, text: "征服", field: true } as const;

it("has the phone model find the field, then types the text that was asked for", async () => {
  const actions: PhoneAction[] = [];
  const asked: Array<[string | undefined, boolean | undefined]> = [];
  const result = await drivePhoneNavigation({
    device: {
      observe: () => phone(settings).observe(signal),
      async act(_frameId, action) {
        actions.push(action);
        return { status: "applied" };
      },
    },
    approvedPackages: new Set([launcher, settings]),
    targets: [search],
    async decide(app, _frame, _signal, field) {
      asked.push([app, field]);
      // The field is found with a tap; the model's own words are never what gets typed.
      return asked.length === 1
        ? { kind: "tap", point: { x: 500, y: 120 } }
        : { kind: "replaceText", text: "the model's own words" };
    },
    signal,
  });
  expect(asked).toEqual([
    ["Settings", true],
    ["Settings", true],
  ]);
  expect(actions).toEqual([
    { kind: "tap", point: { x: 500, y: 120 } },
    { kind: "replaceText", text: "征服" },
  ]);
  expect(result).toEqual({
    status: "completed",
    visited: ["Settings"],
    textVerified: true,
    returnedHome: false,
    applied: 2,
  });
});

it.each([
  { kind: "tap", point: { x: 10, y: 10 }, reviewHint: "支付" } as const,
  { kind: "launchApp", app: "Different App" } as const,
])("blocks a $kind the phone model proposes while looking for the field", async (decision) => {
  const result = await drivePhoneNavigation({
    device: phone(settings),
    approvedPackages: new Set([launcher, settings]),
    targets: [search],
    decide: async () => decision,
    signal,
  });
  expect(result).toEqual({
    status: "blocked",
    visited: [],
    textVerified: false,
    reason: "The phone model proposed an action outside this task.",
  });
});

it("lets the phone model swipe or go back while looking for the field", async () => {
  const actions: PhoneAction[] = [];
  const result = await drivePhoneNavigation({
    device: {
      observe: () => phone(settings).observe(signal),
      async act(_frameId, action) {
        actions.push(action);
        return { status: "applied" };
      },
    },
    approvedPackages: new Set([launcher, settings]),
    targets: [search],
    async decide() {
      if (actions.length === 0)
        return { kind: "swipe", start: { x: 500, y: 750 }, end: { x: 500, y: 250 } };
      if (actions.length === 1) return { kind: "back" };
      return { kind: "replaceText", text: "ignored" };
    },
    signal,
  });
  expect(actions).toEqual([
    { kind: "swipe", start: { x: 500, y: 750 }, end: { x: 500, y: 250 } },
    { kind: "back" },
    { kind: "replaceText", text: "征服" },
  ]);
  expect(result).toMatchObject({ status: "completed", textVerified: true, applied: 3 });
});

it("does not spend the field-tap budget on taps the phone never applied", async () => {
  const actions: PhoneAction[] = [];
  let attempts = 0;
  const result = await drivePhoneNavigation({
    device: {
      observe: () => phone(settings).observe(signal),
      async act(_frameId, action) {
        attempts++;
        if (attempts <= 4) return { status: "not_applied", reason: "stale_frame" };
        actions.push(action);
        return { status: "applied" };
      },
    },
    approvedPackages: new Set([launcher, settings]),
    targets: [search],
    async decide() {
      return actions.some((action) => action.kind === "tap")
        ? { kind: "replaceText", text: "ignored" }
        : { kind: "tap", point: { x: 100, y: 10 + attempts } };
    },
    signal,
  });
  expect(actions).toEqual([
    { kind: "tap", point: { x: 100, y: 14 } },
    { kind: "replaceText", text: "征服" },
  ]);
  expect(result).toMatchObject({ status: "completed", textVerified: true });
});

it("stops looking for the field after three taps", async () => {
  const actions: PhoneAction[] = [];
  const result = await drivePhoneNavigation({
    device: {
      observe: () => phone(settings).observe(signal),
      async act(_frameId, action) {
        actions.push(action);
        return { status: "applied" };
      },
    },
    approvedPackages: new Set([launcher, settings]),
    targets: [search],
    decide: async (_app, _frame, _signal) => ({
      kind: "tap",
      point: { x: 100 + actions.length, y: 10 },
    }),
    signal,
  });
  expect(actions).toHaveLength(3);
  expect(result).toEqual({
    status: "stopped",
    visited: [],
    textVerified: false,
    applied: 3,
    reason: "The phone model did not find a text field.",
  });
});

it("does not ask the phone model about a field in an app that is not on screen", async () => {
  const result = await drivePhoneNavigation({
    device: phone(launcher),
    approvedPackages: new Set([launcher, settings]),
    targets: [search],
    async decide() {
      throw new Error("No screenshot should have been sent to the model");
    },
    signal,
  });
  expect(result).toMatchObject({ status: "stopped", reason: "The app changed before text entry." });
});

it.each([
  { kind: "launchApp", app: "Different App" } as const,
  { kind: "tap", point: { x: 10, y: 10 } } as const,
  { kind: "swipe", start: { x: 500, y: 750 }, end: { x: 500, y: 250 } } as const,
  { kind: "proposeCompletion", summary: "Opened Settings" } as const,
])("blocks an unapproved $kind before touching the phone", async (decision) => {
  const result = await drivePhoneNavigation({
    device: phone(),
    approvedPackages: new Set([launcher, settings]),
    targets: [{ name: "Settings", packageName: settings }],
    decide: async () => decision,
    signal,
  });
  expect(result).toEqual({
    status: "blocked",
    visited: [],
    reason: "The phone model proposed an action outside this task.",
  });
});

it("does not send an unapproved foreground screenshot to the model", async () => {
  const result = await drivePhoneNavigation({
    device: phone("com.test.unapproved"),
    approvedPackages: new Set([settings]),
    targets: [{ name: "Settings", packageName: settings }],
    async decide() {
      throw new Error("No screenshot should have been sent to the model");
    },
    signal,
  });
  expect(result).toEqual({
    status: "blocked",
    visited: [],
    reason: "The current phone app is outside this binding.",
  });
});

it("verifies a lost acknowledgement by observing the target without repeating the launch", async () => {
  let foreground = launcher;
  let writes = 0;
  const states: Array<{ pending: string | null; verified: number }> = [];
  const result = await drivePhoneNavigation({
    device: {
      observe: () => phone(foreground).observe(signal),
      async act() {
        expect(states.at(-1)).toMatchObject({ pending: "dispatching", verified: 0 });
        writes++;
        foreground = settings;
        return { status: "unknown" };
      },
    },
    approvedPackages: new Set([launcher, settings]),
    targets: [{ name: "Settings", packageName: settings }],
    decide: async () => ({ kind: "launchApp", app: "Settings" }),
    signal,
    checkpoint: {
      progress: initialPhoneNavigationProgress(),
      async save(progress) {
        states.push(progress);
      },
    },
  });
  expect(writes).toBe(1);
  expect(states.at(-1)).toMatchObject({ pending: null, verified: 1 });
  expect(result).toEqual({
    status: "completed",
    visited: ["Settings"],
    returnedHome: false,
    applied: 0,
  });
});

it("retries a transient model failure using a fresh frame before dispatch", async () => {
  vi.useFakeTimers();
  let foreground = launcher;
  let observations = 0;
  const decisions: string[] = [];
  const dispatched: string[] = [];
  try {
    const result = drivePhoneNavigation({
      device: {
        async observe(signal) {
          const frame = await phone(foreground).observe(signal);
          return { ...frame, frameId: String(++observations) };
        },
        async act(frameId) {
          dispatched.push(frameId);
          foreground = settings;
          return { status: "applied" };
        },
      },
      approvedPackages: new Set([launcher, settings]),
      targets: [{ name: "Settings", packageName: settings }],
      async decide(_app, frame) {
        decisions.push(frame.frameId);
        if (decisions.length === 1) throw new TransientModelError("Request timed out");
        return { kind: "launchApp", app: "Settings" };
      },
      signal,
    });
    await vi.advanceTimersByTimeAsync(250);
    await expect(result).resolves.toMatchObject({ status: "completed", applied: 1 });
    expect(decisions).toEqual(["1", "2"]);
    expect(dispatched).toEqual(["2"]);
  } finally {
    vi.useRealTimers();
  }
});

it.each([true, false])(
  "rechecks after disconnecting during a launch (gateway reconnects: %s)",
  async (reconnected) => {
    vi.useFakeTimers();
    let writes = 0;
    let failedReads = 0;
    try {
      const result = drivePhoneNavigation({
        device: {
          async observe(signal) {
            if (writes > 0 && (!reconnected || failedReads === 0)) {
              failedReads++;
              throw new UserDeviceOfflineError();
            }
            return phone(writes > 0 ? settings : launcher).observe(signal);
          },
          async act() {
            writes++;
            return { status: "unknown" };
          },
        },
        approvedPackages: new Set([launcher, settings]),
        targets: [{ name: "Settings", packageName: settings }],
        decide: async () => ({ kind: "launchApp", app: "Settings" }),
        signal,
      });
      await vi.advanceTimersByTimeAsync(3_000);
      await expect(result).resolves.toMatchObject({
        status: reconnected ? "completed" : "uncertain",
        visited: reconnected ? ["Settings"] : [],
        applied: 0,
      });
      expect(writes).toBe(1);
      expect(failedReads).toBe(reconnected ? 1 : 3);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("continues from the next target after a verified step", async () => {
  let foreground = settings;
  const result = await drivePhoneNavigation({
    device: {
      observe: () => phone(foreground).observe(signal),
      async act(_frameId, action) {
        expect(action).toEqual({ kind: "home" });
        foreground = launcher;
        return { status: "applied" };
      },
    },
    approvedPackages: new Set([launcher, settings]),
    targets: [{ name: "Settings", packageName: settings }, { packageName: launcher }],
    async decide(app) {
      expect(app).toBeUndefined();
      return { kind: "home" };
    },
    signal,
    checkpoint: {
      progress: { ...initialPhoneNavigationProgress(), verified: 1, applied: 1 },
      async save() {},
    },
  });
  expect(result).toEqual({
    status: "completed",
    visited: ["Settings"],
    returnedHome: true,
    applied: 2,
  });
});

it("reports a pending step as uncertain when the phone is unavailable on recovery", async () => {
  const result = await drivePhoneNavigation({
    device: {
      ...phone(),
      async observe() {
        throw new Error("Device offline");
      },
    },
    approvedPackages: new Set([launcher, settings]),
    targets: [{ name: "Settings", packageName: settings }],
    async decide() {
      throw new Error("An unavailable phone cannot confirm the pending launch");
    },
    signal,
    checkpoint: {
      progress: { ...initialPhoneNavigationProgress(), pending: "dispatching" },
      async save() {},
    },
  });
  expect(result).toEqual({ status: "uncertain", visited: [], applied: 0 });
});

it("scrolls the selected app eight times with a fresh frame for every swipe", async () => {
  let foreground = launcher;
  let frames = 0;
  let swipes = 0;
  const result = await drivePhoneNavigation({
    device: {
      async observe(signal) {
        return {
          ...(await phone(foreground).observe(signal)),
          frameId: String(++frames),
          image: Uint8Array.of(swipes),
        };
      },
      async act(frameId, action) {
        expect(frameId).toBe(String(frames));
        if (action.kind === "launchApp") foreground = settings;
        else {
          expect(foreground).toBe(settings);
          expect(action).toEqual({
            kind: "swipe",
            start: { x: 500, y: 750 },
            end: { x: 500, y: 250 },
          });
          swipes++;
        }
        return { status: "applied" };
      },
    },
    approvedPackages: new Set([launcher, settings]),
    targets: [
      { name: "Settings", packageName: settings },
      ...Array.from({ length: 8 }, () => scrollDown),
    ],
    async decide(_app, frame) {
      // The model selects the app, while the executor handles the approved swipes.
      expect(frame.foregroundApp).toBe(launcher);
      return { kind: "launchApp", app: "Settings" };
    },
    signal,
  });
  expect(result).toEqual({
    status: "completed",
    visited: ["Settings"],
    scrolled: 8,
    returnedHome: false,
    applied: 9,
  });
});

it.each(["stalled", "lost_reply", "app_changed", "rotated", "recovered"] as const)(
  "does not send another swipe when the last step is %s",
  async (condition) => {
    let swipes = 0;
    const result = await drivePhoneNavigation({
      device: {
        async observe(signal) {
          const frame = await phone(
            swipes && condition === "app_changed" ? launcher : settings,
          ).observe(signal);
          return swipes && condition === "rotated"
            ? { ...frame, width: 2, image: Uint8Array.of(2) }
            : frame;
        },
        async act() {
          swipes++;
          return { status: condition === "lost_reply" ? "unknown" : "applied" };
        },
      },
      approvedPackages: new Set([launcher, settings]),
      targets: [{ name: "Settings", packageName: settings }, scrollDown, scrollDown],
      async decide() {
        throw new Error("Scrolling must not ask the model for an action");
      },
      checkpoint: {
        progress: {
          ...initialPhoneNavigationProgress(),
          verified: 1,
          pending: condition === "recovered" ? "dispatching" : null,
        },
        async save() {},
      },
      signal,
    });
    expect(result).toMatchObject({
      status: condition === "stalled" ? "stopped" : "uncertain",
      visited: ["Settings"],
      scrolled: 0,
    });
    expect(swipes).toBe(condition === "recovered" ? 0 : 1);
  },
);

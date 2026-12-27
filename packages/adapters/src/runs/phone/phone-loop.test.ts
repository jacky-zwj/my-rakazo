import type { PhoneDevice, PhoneObservation } from "@rakazo/adapter-kit";
import { expect, it } from "vitest";
import { runPhoneLoop } from "./phone-loop.js";

const signal = new AbortController().signal;
const frame: PhoneObservation = {
  frameId: "launcher",
  capturedAt: "2026-01-01T00:00:00.000Z",
  foregroundApp: "com.android.launcher",
  width: 720,
  height: 1280,
  mimeType: "image/png",
  image: Uint8Array.of(1),
};

it("uses current device state for consecutive decisions and verifies completion", async () => {
  let foreground = frame.foregroundApp;
  let id = frame.frameId;
  const device: PhoneDevice = {
    observe: async () => ({ ...frame, frameId: id, foregroundApp: foreground }),
    async act(frameId, action) {
      expect(frameId).toBe(id);
      if (action.kind === "launchApp") {
        id = "settings";
        foreground = "com.android.settings";
      } else if (action.kind === "back") {
        id = "launcher-return";
        foreground = frame.foregroundApp;
      } else {
        throw new Error("Unexpected action");
      }
      return { status: "applied" };
    },
  };

  const result = await runPhoneLoop({
    device,
    signal,
    decide: async (observation, progress) => {
      if (observation.frameId === "settings") return { kind: "back" };
      if (progress.length > 0) return { kind: "proposeCompletion", summary: "Returned home" };
      return { kind: "launchApp", app: "Settings" };
    },
    verifyCompletion: (observation) => observation.frameId === "launcher-return",
  });

  expect(result).toEqual({ status: "completed", summary: "Returned home", applied: 2 });
});

it("observes again after a stale-frame refusal and stops at an unknown write outcome", async () => {
  const observations: string[] = [];
  let sequence = 0;
  const device: PhoneDevice = {
    async observe() {
      sequence++;
      return { ...frame, frameId: String(sequence) };
    },
    async act(id) {
      expect(id).toBe(String(sequence));
      return sequence === 1
        ? { status: "not_applied", reason: "stale_frame" }
        : { status: "unknown" };
    },
  };

  expect(
    await runPhoneLoop({
      device,
      signal,
      decide: async (observation) => {
        observations.push(observation.frameId);
        return { kind: "tap", point: { x: 10, y: 20 } };
      },
      verifyCompletion: () => false,
    }),
  ).toEqual({ status: "uncertain", action: "tap", applied: 0 });
  expect(observations).toEqual(["1", "2"]);
});

it("does not report a model's completion proposal as verified success", async () => {
  const device: PhoneDevice = {
    observe: async () => frame,
    act: async () => {
      throw new Error("Expected no device writes");
    },
  };
  expect(
    await runPhoneLoop({
      device,
      signal,
      decide: async () => ({ kind: "proposeCompletion", summary: "Looks done" }),
      verifyCompletion: () => false,
    }),
  ).toEqual({ status: "unverified", applied: 0 });
});

it("stops repeated inputs on unchanged pixels even when frame IDs keep changing", async () => {
  let observed = 0;
  let writes = 0;
  const device: PhoneDevice = {
    observe: async () => ({ ...frame, frameId: String(++observed) }),
    async act() {
      writes++;
      return { status: "applied" };
    },
  };

  expect(
    await runPhoneLoop({
      device,
      signal,
      decide: async () => ({ kind: "tap", point: { x: 200, y: 150 } }),
      verifyCompletion: () => false,
    }),
  ).toEqual({ status: "stuck", applied: 3 });
  expect(writes).toBe(3);
});

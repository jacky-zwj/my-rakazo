import { expect, it } from "vitest";
import { validateTarget } from "./adb.js";
import { checkAndroidEmulator, probeAndroidEmulator } from "./probe.js";

const target = { serial: "emulator-5554", avd: "rakazo-test" };
const signal = new AbortController().signal;
const fixture = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFVcAAAAASUVORK5CYII=",
  "base64",
);

it.each([
  [{ serial: "R58M1234XYZ" }, true],
  [{ serial: "192.0.2.8:37121" }, true],
  [{ serial: "emulator-5554" }, false],
  [{ serial: "bad serial!" }, false],
  [{ serial: "emulator-5554", avd: "rakazo-test" }, true],
  [{ serial: "R58M1234XYZ", avd: "rakazo-test" }, false],
])("takes %j as a target only with a phone serial or an emulator with its AVD", (candidate, ok) => {
  const check = () => validateTarget(candidate);
  if (ok) expect(check).not.toThrow();
  else expect(check).toThrow();
});

it("checks a USB phone by its serial alone and never asks for an emulator console", async () => {
  const adb = async (args: string[]) => {
    if (args.includes("emu")) throw new Error("A phone has no emulator console");
    if (args[0] === "devices")
      return Buffer.from("List of devices attached\nR58M1234XYZ device transport_id:7\n");
    return Buffer.from("1\n");
  };

  expect(await checkAndroidEmulator({ serial: "R58M1234XYZ" }, signal, adb)).toBe("ready");
});

it("reports a phone whose debugging prompt was not allowed as unreachable", async () => {
  const adb = async (args: string[]) => {
    if (args[0] === "devices")
      return Buffer.from("List of devices attached\nR58M1234XYZ unauthorized transport_id:7\n");
    return Buffer.from("1\n");
  };

  expect(await checkAndroidEmulator({ serial: "R58M1234XYZ" }, signal, adb)).toBe("unreachable");
});

it("returns the checked AVD's frame dimensions and capture time", async () => {
  const info = await probeAndroidEmulator(target, signal, async (args) => {
    if (args.includes("getprop")) return Buffer.from("1\n");
    if (args.includes("screencap")) return fixture;
    return Buffer.from("rakazo-test\nOK\n");
  });

  expect(info).toEqual({ width: 1, height: 1, captureMs: expect.any(Number) });
});

it("refuses to capture from an emulator with a different AVD name", async () => {
  const attempts: string[][] = [];
  await expect(
    probeAndroidEmulator(target, signal, async (args) => {
      attempts.push(args);
      return Buffer.from("other-test\nOK\n");
    }),
  ).rejects.toThrow("The serial does not belong to the configured AVD");
  expect(attempts.flat()).not.toContain("screencap");
});

it("rejects a frame returned without the PNG end marker", async () => {
  await expect(
    probeAndroidEmulator(target, signal, async (args) => {
      if (args.includes("getprop")) return Buffer.from("1\n");
      if (args.includes("screencap")) return fixture.subarray(0, -1);
      return Buffer.from("rakazo-test\nOK\n");
    }),
  ).rejects.toThrow("Android did not return a complete PNG frame");
});

it("rejects a frame when another AVD takes the serial during capture", async () => {
  let captured = false;
  await expect(
    probeAndroidEmulator(target, signal, async (args) => {
      if (args.includes("getprop")) return Buffer.from("1\n");
      if (args.includes("screencap")) {
        captured = true;
        return fixture;
      }
      return Buffer.from(captured ? "other-test\nOK\n" : "rakazo-test\nOK\n");
    }),
  ).rejects.toThrow("The serial does not belong to the configured AVD");
});

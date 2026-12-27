import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import type { AdbRunner } from "./adb.js";
import type { Spawn } from "./mock-location.js";
import { PHONE_BRIDGE_PACKAGE, removeMockLocation, startMockLocation } from "./mock-location.js";

const signal = new AbortController().signal;
const nanjing = { latitude: 32.0562, longitude: 118.7778 };

function helper(output: () => string, installed = true) {
  const calls: string[][] = [];
  const adb: AdbRunner = async (args) => {
    calls.push(args);
    return Buffer.from(args.includes("pm") && installed ? "package:/data/app/x/base.apk\n" : "");
  };
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdout,
    stderr: new PassThrough(),
    kill: vi.fn(() => true),
  }) as unknown as ChildProcess;
  const launch = vi.fn<Spawn>(() => {
    process.nextTick(() => stdout.write(output()));
    return child;
  });
  return { calls, child, launch, adb };
}

it("starts the helper once its fix is registered and stops it on request", async () => {
  const setup = helper(() => "INSTRUMENTATION_STATUS: rakazo.result=providing\n");

  const provider = await startMockLocation(setup.adb, "11", nanjing, signal, setup.launch);

  expect(setup.calls.map((args) => args.slice(2, 4))).toEqual([
    ["shell", "am"],
    ["shell", "pm"],
    ["shell", "appops"],
  ]);
  expect(setup.launch.mock.calls[0]?.[1]).toEqual(
    expect.arrayContaining(["118.7778", `${PHONE_BRIDGE_PACKAGE}/.ProvideLocation`]),
  );
  expect(setup.child.kill).not.toHaveBeenCalled();
  provider.stop();
  expect(setup.child.kill).toHaveBeenCalledOnce();
});

it("says what to change when Android refuses the helper as a mock location app", async () => {
  const setup = helper(() => "INSTRUMENTATION_RESULT: rakazo.result=not_allowed\n");

  await expect(startMockLocation(setup.adb, "11", nanjing, signal, setup.launch)).rejects.toThrow(
    "Select the Rakazo phone helper as the mock location app",
  );
  expect(setup.child.kill).toHaveBeenCalledOnce();
});

it("refuses a phone without the helper and never starts anything on it", async () => {
  const setup = helper(() => "", false);

  await expect(startMockLocation(setup.adb, "11", nanjing, signal, setup.launch)).rejects.toThrow(
    "Install the Rakazo phone helper on this phone",
  );
  expect(setup.launch).not.toHaveBeenCalled();
});

it("takes an earlier fix off through the helper", async () => {
  const calls: string[][] = [];
  const adb: AdbRunner = async (args) => {
    calls.push(args);
    return Buffer.from(
      args.includes("instrument")
        ? "INSTRUMENTATION_RESULT: rakazo.result=removed\nINSTRUMENTATION_CODE: -1\n"
        : "",
    );
  };

  await removeMockLocation(adb, "11", signal);

  expect(calls.map((args) => args.slice(2))).toEqual([
    ["shell", "am", "force-stop", PHONE_BRIDGE_PACKAGE],
    [
      "shell",
      "am",
      "instrument",
      "-w",
      "-e",
      "remove",
      "true",
      `${PHONE_BRIDGE_PACKAGE}/.ProvideLocation`,
    ],
  ]);
  calls.length = 0;
  await expect(
    removeMockLocation(
      async (args) => {
        calls.push(args);
        return Buffer.from("");
      },
      "11",
      signal,
    ),
  ).rejects.toThrow("could not take its location off this phone");
});

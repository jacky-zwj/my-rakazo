import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { phoneTakeoverScreenFrame } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { expect, it, vi } from "vitest";
import { phoneDeviceFrame } from "../../../devices/transport/phone-device-protocol.js";
import type { AdbRunner } from "./adb.js";
import { createAndroidEmulatorDevice } from "./device.js";
import { createAndroidEmulatorGateway } from "./gateway.js";
import type { Spawn } from "./mock-location.js";

const target = { serial: "emulator-5554", avd: "rakazo-test" };
const signal = new AbortController().signal;
const frame = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFVcAAAAASUVORK5CYII=",
  "base64",
);

function fixture(waitForWrite?: () => Promise<void>) {
  let foreground = "com.android.settings";
  let olderAndroid = false;
  let projection = false;
  let transport = "11";
  let currentFrame = frame;
  let allow = true;
  let lostReply = false;
  const writes: string[][] = [];
  const apps = { Settings: "com.android.settings/.Settings" };
  const adb: AdbRunner = async (args) => {
    if (args[0] === "devices")
      return Buffer.from(
        `List of devices attached\n${target.serial} device transport_id:${transport}`,
      );
    if (args.includes("emu")) return Buffer.from(`${target.avd}\nOK`);
    if (args[1] !== transport) throw new Error("Disconnected");
    if (args.includes("getprop")) return Buffer.from("1");
    if (args.includes("broadcast"))
      return Buffer.from(`Broadcast completed: result=${projection ? 19873 : 0}`);
    if (args.includes("cat")) return Buffer.from("043a3f64-0b5a-41b9-9f32-ea3136722232");
    if (args.includes("dumpsys"))
      return Buffer.from(
        olderAndroid
          ? `Display #0 (activities from top to bottom):\n  Stack #46: type=standard mode=fullscreen\n  isSleeping=false\n    mResumedActivity: ActivityRecord{77b4b3e u0 ${foreground}/.Activity t46}\n    * Task{9ed3eec #46 visible=true type=standard mode=fullscreen U=0 StackId=46 sz=1}`
          : `topResumedActivity=ActivityRecord{abc u0 ${foreground}/.Activity t1}`,
      );
    if (args.includes("screencap")) return currentFrame;
    writes.push(args);
    await waitForWrite?.();
    if (lostReply) throw new Error("Lost ADB response");
    return Buffer.alloc(0);
  };
  const device = createAndroidEmulatorDevice({ target, apps, adb, authorize: () => allow });
  return {
    device,
    apps,
    adb,
    writes,
    changeApp: () => {
      foreground = "com.android.launcher3";
    },
    setProjection: (visible: boolean) => {
      projection = visible;
    },
    useOlderAndroid: () => {
      olderAndroid = true;
    },
    reconnect: () => {
      transport = "12";
    },
    changePixels: () => {
      currentFrame = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
        "base64",
      );
    },
    deny: () => {
      allow = false;
    },
    loseReply: () => {
      lostReply = true;
    },
  };
}

it("observes an AVD, then injects a bounded tap on that same transport", async () => {
  const { device, writes } = fixture();
  const observation = await device.observe(signal);

  expect(observation.foregroundApp).toBe("com.android.settings");
  expect(
    await device.act(observation.frameId, { kind: "tap", point: { x: 999, y: 999 } }, signal),
  ).toEqual({ status: "applied" });
  expect(writes).toEqual([["-t", "11", "shell", "input", "tap", "0", "0"]]);
});

it("refuses a snapshot of an open viewer and resumes when the viewer closes", async () => {
  const { device, setProjection } = fixture();
  setProjection(true);
  await expect(device.observe(signal, { preview: true })).rejects.toThrow("Close the projection");
  setProjection(false);
  expect((await device.observe(signal, { preview: true })).image).toEqual(frame);
});

it("finds the foreground app on Android releases that only print mResumedActivity", async () => {
  const { device, useOlderAndroid } = fixture();
  useOlderAndroid();

  expect((await device.observe(signal)).foregroundApp).toBe("com.android.settings");
});

it("observes and acts on a USB phone, which has no emulator console to ask", async () => {
  const writes: string[][] = [];
  const adb: AdbRunner = async (args) => {
    if (args.includes("emu")) throw new Error("A phone has no emulator console");
    if (args[0] === "devices")
      return Buffer.from("List of devices attached\nR58M1234XYZ device transport_id:21\n");
    if (args.includes("cat")) return Buffer.from("043a3f64-0b5a-41b9-9f32-ea3136722232");
    if (args.includes("dumpsys"))
      return Buffer.from(
        "    mResumedActivity: ActivityRecord{77b u0 com.android.settings/.Settings t1}",
      );
    if (args.includes("screencap")) return frame;
    writes.push(args);
    return Buffer.alloc(0);
  };
  const device = createAndroidEmulatorDevice({
    target: { serial: "R58M1234XYZ" },
    apps: { Settings: "com.android.settings/.Settings" },
    adb,
    authorize: () => true,
  });

  const observation = await device.observe(signal);
  expect(observation.foregroundApp).toBe("com.android.settings");
  expect(await device.act(observation.frameId, { kind: "back" }, signal)).toEqual({
    status: "applied",
  });
  expect(writes).toEqual([["-t", "21", "shell", "input", "keyevent", "KEYCODE_BACK"]]);
});

it("scopes work to the configured binding, current connection and observing run", async () => {
  const setup = fixture();
  const binding = { spaceId: "space", botId: "bot", bindingId: "binding" };
  const handle = createAndroidEmulatorGateway({
    binding,
    target,
    apps: setup.apps,
    foregroundApps: [],
    adb: setup.adb,
  });
  const connection = Symbol();
  const observe = {
    ...binding,
    runId: "run",
    method: "phoneObserve",
    control: { generation: 1, runFence: 1, expiresAt: "2099-01-01T00:00:00.000Z" },
  } as const;
  await expect(
    handle({ ...observe, bindingId: "old-binding" }, signal, connection),
  ).rejects.toThrow("The phone is not bound to this bot and space");
  const screen = phoneDeviceFrame.parse(await handle(observe, signal, connection));
  expect(screen.image).toBe(frame.toString("base64"));
  const apply = {
    ...observe,
    method: "phoneApply",
    frameId: screen.frameId,
    action: { kind: "back" },
  } as const;

  await expect(handle({ ...apply, botId: "other" }, signal, connection)).resolves.toEqual({
    status: "not_applied",
    reason: "not_authorized",
  });
  await expect(handle({ ...apply, runId: "other" }, signal, connection)).resolves.toEqual({
    status: "not_applied",
    reason: "not_authorized",
  });
  await expect(handle(apply, signal, Symbol())).resolves.toEqual({
    status: "not_applied",
    reason: "stale_frame",
  });
  expect(setup.writes).toHaveLength(0);

  const applying = handle(apply, signal, connection);
  await expect(handle(apply, signal, connection)).resolves.toEqual({
    status: "not_applied",
    reason: "busy",
  });
  await expect(applying).resolves.toEqual({ status: "applied" });
  await expect(handle(apply, signal, connection)).resolves.toEqual({
    status: "not_applied",
    reason: "stale_frame",
  });
  expect(setup.writes).toHaveLength(1);
  setup.changeApp();
  await expect(handle(observe, signal, connection)).rejects.toThrow(
    "The current app is outside the phone binding",
  );
});

it("checks Android boot and transport without capturing a screen or taking control", async () => {
  const setup = fixture();
  const binding = { spaceId: "space", botId: "bot", bindingId: "binding" };
  const commands: string[][] = [];
  const readingBoot = deferred<void>();
  const releaseBoot = deferred<void>();
  let booted = false;
  let replace = false;
  const handle = createAndroidEmulatorGateway({
    binding,
    target,
    apps: setup.apps,
    foregroundApps: [],
    async adb(args, abort) {
      commands.push(args);
      if (args.includes("getprop")) {
        readingBoot.resolve();
        await releaseBoot.promise;
        if (replace) setup.reconnect();
        return Buffer.from(booted ? "1\n" : "\n");
      }
      return setup.adb(args, abort);
    },
  });
  const check = { ...binding, method: "phoneCheck" } as const;
  const connection = Symbol();
  await expect(handle({ ...check, bindingId: "old" }, signal, connection)).resolves.toBe(
    "binding_changed",
  );
  expect(commands).toEqual([]);
  const starting = handle(check, signal, connection);
  await readingBoot.promise;
  try {
    await expect(handle(check, signal, connection)).resolves.toBe("busy");
  } finally {
    releaseBoot.resolve();
  }
  await expect(starting).resolves.toBe("starting");
  booted = true;
  await expect(handle(check, signal, connection)).resolves.toBe("ready");
  replace = true;
  await expect(handle(check, signal, connection)).resolves.toBe("unreachable");
  expect(commands.filter((args) => args[0] === "-t")).toEqual([
    ["-t", "11", "shell", "getprop", "sys.boot_completed"],
    ["-t", "11", "shell", "getprop", "sys.boot_completed"],
    ["-t", "11", "shell", "getprop", "sys.boot_completed"],
  ]);
  expect(setup.writes).toEqual([]);
});

it("lets a managed gateway accept a newer binding without giving it earlier frames", async () => {
  const setup = fixture();
  const handle = createAndroidEmulatorGateway({
    launcherPackage: "com.android.launcher3",
    target,
    apps: setup.apps,
    foregroundApps: [],
    adb: setup.adb,
  });
  const connection = Symbol();
  await expect(handle({ method: "phoneCatalog" }, signal, connection)).resolves.toEqual({
    launcherPackage: "com.android.launcher3",
    apps: [{ name: "Settings", packageName: "com.android.settings" }],
  });
  const observe = {
    spaceId: "space",
    botId: "first",
    bindingId: "binding-one",
    runId: "run",
    method: "phoneObserve",
    control: { generation: 1, runFence: 1, expiresAt: "2099-01-01T00:00:00.000Z" },
  } as const;
  const earlier = phoneDeviceFrame.parse(await handle(observe, signal, connection));
  const next = { ...observe, botId: "second", bindingId: "binding-two" } as const;
  await expect(
    handle(
      { ...next, method: "phoneApply", frameId: earlier.frameId, action: { kind: "back" } },
      signal,
      connection,
    ),
  ).resolves.toEqual({ status: "not_applied", reason: "not_authorized" });
  const active = { ...next, runId: "next-run", control: { ...next.control, generation: 2 } };
  setup.changeApp();
  const current = phoneDeviceFrame.parse(await handle(active, signal, connection));
  await expect(
    handle(
      { ...observe, method: "phoneApply", frameId: earlier.frameId, action: { kind: "back" } },
      signal,
      connection,
    ),
  ).resolves.toEqual({ status: "not_applied", reason: "not_authorized" });
  await expect(
    handle(
      { ...active, method: "phoneApply", frameId: earlier.frameId, action: { kind: "back" } },
      signal,
      connection,
    ),
  ).resolves.toEqual({ status: "not_applied", reason: "stale_frame" });
  await expect(
    handle(
      {
        ...active,
        method: "phoneApply",
        frameId: current.frameId,
        action: { kind: "launchApp", app: "Unknown" },
      },
      signal,
      connection,
    ),
  ).resolves.toEqual({ status: "not_applied", reason: "unsupported_action" });
  expect(setup.writes).toEqual([]);
});

it("accepts manual input once from the current handoff frame", async () => {
  const setup = fixture();
  const binding = { spaceId: "space", botId: "bot", bindingId: "binding" };
  const handle = createAndroidEmulatorGateway({
    binding,
    target,
    apps: setup.apps,
    foregroundApps: [],
    adb: setup.adb,
  });
  const connection = Symbol();
  const manual = { ...binding, method: "phoneControl", generation: 1, operation: "hold" } as const;
  await handle(manual, signal, connection);
  const preview = {
    ...binding,
    method: "phonePreview",
    generation: 1,
    runId: "run",
    approvalEffectId: "handoff",
    interactive: true,
  } as const;
  const read = async (interactive?: true) =>
    phoneTakeoverScreenFrame.parse(await handle({ ...preview, interactive }, signal, connection));
  const { frameId } = await read(true);
  await expect(handle({ ...binding, method: "phoneCheck" }, signal, connection)).resolves.toBe(
    "ready",
  );
  const apply = {
    ...preview,
    method: "phoneManualApply",
    frameId: frameId!,
    action: { kind: "tap", point: { x: 500, y: 500 } },
  } as const;
  const stale = { status: "not_applied", reason: "stale_frame" };
  await expect(handle(apply, signal, Symbol())).resolves.toEqual(stale);
  await expect(
    handle({ ...apply, approvalEffectId: "other" }, signal, connection),
  ).resolves.toEqual(stale);
  await expect(handle(apply, signal, connection)).resolves.toEqual({ status: "applied" });
  await expect(handle(apply, signal, connection)).resolves.toEqual(stale);
  const second = await read(true);
  expect((await read()).frameId).toBeUndefined();
  await expect(handle({ ...apply, frameId: second.frameId! }, signal, connection)).resolves.toEqual(
    stale,
  );
  const third = await read(true);
  setup.changePixels();
  await expect(handle({ ...apply, frameId: third.frameId! }, signal, connection)).resolves.toEqual({
    status: "applied",
  });
  const fourth = await read(true);
  await handle({ ...manual, operation: "release" }, signal, connection);
  await expect(handle({ ...apply, frameId: fourth.frameId! }, signal, connection)).resolves.toEqual(
    {
      status: "not_applied",
      reason: "not_authorized",
    },
  );
  expect(setup.writes).toEqual([
    ["-t", "11", "shell", "input", "tap", "0", "0"],
    ["-t", "11", "shell", "input", "tap", "0", "0"],
  ]);
});

it("drains issued input before acknowledging manual control and fences off earlier observations", async () => {
  const sent = deferred<void>();
  const reply = deferred<void>();
  const setup = fixture(async () => {
    sent.resolve();
    await reply.promise;
  });
  const binding = { spaceId: "space", botId: "bot", bindingId: "binding" };
  const handle = createAndroidEmulatorGateway({
    binding,
    target,
    apps: setup.apps,
    foregroundApps: [],
    adb: setup.adb,
  });
  const connection = Symbol();
  const observe = {
    ...binding,
    runId: "run",
    method: "phoneObserve",
    control: { generation: 1, runFence: 1, expiresAt: "2099-01-01T00:00:00.000Z" },
  } as const;
  const before = phoneDeviceFrame.parse(await handle(observe, signal, connection));
  const apply = {
    ...observe,
    method: "phoneApply",
    frameId: before.frameId,
    action: { kind: "back" },
  } as const;
  const inFlight = handle(apply, signal, connection);
  await sent.promise;
  const manual = { ...binding, method: "phoneControl", generation: 2, operation: "hold" } as const;
  const preview = {
    ...binding,
    method: "phonePreview",
    generation: 2,
    runId: "run",
    approvalEffectId: "effect",
  } as const;
  let held = false;
  const wait = handle(manual, signal, connection).then((result) => {
    held = true;
    return result;
  });
  try {
    await expect(handle(observe, signal, connection)).rejects.toThrow(
      "Phone control is no longer held",
    );
    expect(held).toBe(false);
    await expect(handle(preview, signal, connection)).rejects.toThrow(
      "The phone is not available for preview",
    );
    await expect(handle(apply, signal, connection)).resolves.toEqual({
      status: "not_applied",
      reason: "not_authorized",
    });
  } finally {
    reply.resolve();
  }
  await expect(inFlight).resolves.toEqual({ status: "applied" });
  await expect(wait).resolves.toBe("hold");
  const snapshot = await handle(preview, signal, connection);
  expect(snapshot).toEqual({
    image: expect.any(String),
    width: before.width,
    height: before.height,
  });
  await expect(handle({ ...preview, generation: 1 }, signal, connection)).rejects.toThrow(
    "The phone is not available for preview",
  );
  await expect(handle({ ...manual, operation: "release" }, signal, connection)).resolves.toBe(
    "release",
  );
  await expect(handle(preview, signal, connection)).rejects.toThrow(
    "The phone is not available for preview",
  );
  const newControl = { ...observe.control, generation: 3, runFence: 2 };
  const after = phoneDeviceFrame.parse(
    await handle({ ...observe, control: newControl }, signal, connection),
  );
  await expect(handle({ ...apply, control: newControl }, signal, connection)).resolves.toEqual({
    status: "not_applied",
    reason: "stale_frame",
  });
  await expect(handle(manual, signal, connection)).rejects.toThrow(
    "Phone control has already changed",
  );
  await expect(
    handle({ ...apply, control: newControl, frameId: after.frameId }, signal, connection),
  ).resolves.toEqual({ status: "applied" });
  expect(setup.writes).toHaveLength(2);
});

it("still taps when the same app's pixels moved, as a live map does", async () => {
  const setup = fixture();
  const { frameId } = await setup.device.observe(signal);
  setup.changePixels();

  expect(await setup.device.act(frameId, { kind: "tap", point: { x: 20, y: 20 } }, signal)).toEqual(
    {
      status: "applied",
    },
  );
  expect(setup.writes).toEqual([["-t", "11", "shell", "input", "tap", "0", "0"]]);
});

it.each(["changeApp", "reconnect"] as const)("invalidates a frame after %s", async (change) => {
  const setup = fixture();
  const observation = await setup.device.observe(signal);
  setup[change]();

  expect(await setup.device.act(observation.frameId, { kind: "back" }, signal)).toEqual({
    status: "not_applied",
    reason: "stale_frame",
  });
  expect(setup.writes).toHaveLength(0);
});

it("checks authorization and resolves app launches only against the configured catalog", async () => {
  const setup = fixture();
  const observation = await setup.device.observe(signal);
  expect(
    await setup.device.act(observation.frameId, { kind: "launchApp", app: "unlisted" }, signal),
  ).toEqual({ status: "not_applied", reason: "unsupported_action" });

  setup.deny();
  expect(
    await setup.device.act(observation.frameId, { kind: "launchApp", app: "Settings" }, signal),
  ).toEqual({ status: "not_applied", reason: "not_authorized" });
  expect(setup.writes).toHaveLength(0);
});

it("refuses text on a surface outside the binding and, before any keyboard change, without one", async () => {
  const setup = fixture();
  const { device, writes } = setup;
  const { frameId } = await device.observe(signal);
  await expect(device.act(frameId, { kind: "replaceText", text: "北京" }, signal)).resolves.toEqual(
    {
      status: "not_applied",
      reason: "unsupported_action",
    },
  );
  // The bound app is asked whether it has a keyboard to type with, and nothing else.
  expect(writes.map((args) => args.slice(2, 4))).toEqual([["shell", "pm"]]);

  setup.changeApp();
  const { frameId: launcherFrame } = await device.observe(signal);
  await expect(
    device.act(launcherFrame, { kind: "replaceText", text: "北京" }, signal),
  ).resolves.toEqual({ status: "not_applied", reason: "unsupported_action" });
  expect(writes).toHaveLength(1);
});

/** A bound app with the keyboard installed; its field shows the text only when it took it. */
function keyboardPhone(fieldTakesText: boolean) {
  const setup = fixture();
  const latin = "com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME";
  const keyboard: string[][] = [];
  const adb: AdbRunner = async (args, signal) => {
    if (args.includes("path")) return Buffer.from("package:/data/app/kb/base.apk\n");
    if (args.includes("settings")) return Buffer.from(`${latin}\n`);
    if (args.includes("ime") || args.includes("broadcast")) {
      keyboard.push(args.slice(3));
      if (fieldTakesText && args.includes("ADB_INPUT_B64")) setup.changePixels();
      return Buffer.from(
        args.includes("ime")
          ? "Input method com.android.adbkeyboard/.AdbIME selected for user #0\n"
          : "Broadcast completed: result=0\n",
      );
    }
    return setup.adb(args, signal);
  };
  const device = createAndroidEmulatorDevice({
    target,
    apps: setup.apps,
    adb,
    authorize: () => true,
  });
  return { device, keyboard, latin, setup };
}

async function typeInto(device: ReturnType<typeof createAndroidEmulatorDevice>, text: string) {
  const { frameId } = await device.observe(signal);
  const typing = device.act(frameId, { kind: "replaceText", text }, signal);
  await vi.runAllTimersAsync();
  return typing;
}

it("types into a bound app through its keyboard, then puts the owner's keyboard back", async () => {
  vi.useFakeTimers();
  const { device, keyboard, latin, setup } = keyboardPhone(true);
  expect(await typeInto(device, "征服")).toEqual({ status: "applied" });
  expect(keyboard.map((args) => args.slice(0, 3))).toEqual([
    ["ime", "enable", "com.android.adbkeyboard/.AdbIME"],
    ["ime", "set", "com.android.adbkeyboard/.AdbIME"],
    ["am", "broadcast", "-a"],
    ["am", "broadcast", "-a"],
    ["ime", "set", latin],
  ]);
  expect(keyboard[3]).toContain(Buffer.from("征服", "utf8").toString("base64"));
  expect(setup.writes).toHaveLength(0);
});

it("does not report text as entered when no field on screen took it", async () => {
  vi.useFakeTimers();
  const { device } = keyboardPhone(false);
  expect(await typeInto(device, "征服")).toEqual({ status: "unknown" });
});

it("does not send an old action again if ADB loses its reply after injection", async () => {
  const setup = fixture();
  const observation = await setup.device.observe(signal);
  setup.loseReply();
  const action = { kind: "back" } as const;
  expect(await setup.device.act(observation.frameId, action, signal)).toEqual({
    status: "unknown",
  });
  expect(await setup.device.act(observation.frameId, action, signal)).toEqual({
    status: "not_applied",
    reason: "stale_frame",
  });
  expect(setup.writes).toHaveLength(1);
});

function locationGateway(targetForGateway: { serial: string; avd?: string }, helper = true) {
  const calls: string[][] = [];
  const adb: AdbRunner = async (args) => {
    calls.push(args);
    if (args.includes("emu")) return Buffer.from(`${target.avd}\nOK\n`);
    if (args[0] === "devices")
      return Buffer.from(
        `List of devices attached\n${targetForGateway.serial} device transport_id:11\n`,
      );
    if (args.includes("pm"))
      return Buffer.from(helper ? "package:/data/app/bridge/base.apk\n" : "");
    if (args.includes("instrument"))
      return Buffer.from(
        "INSTRUMENTATION_RESULT: rakazo.result=removed\nINSTRUMENTATION_CODE: -1\n",
      );
    if (args.includes("cat")) return Buffer.from("043a3f64-0b5a-41b9-9f32-ea3136722232");
    if (args.includes("dumpsys"))
      return Buffer.from(
        "topResumedActivity=ActivityRecord{abc u0 com.android.settings/.Activity t1}",
      );
    if (args.includes("screencap")) return frame;
    return Buffer.alloc(0);
  };
  const providers: { kill: ReturnType<typeof vi.fn> }[] = [];
  const spawn = vi.fn<Spawn>(() => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(() => true),
    });
    providers.push(child);
    process.nextTick(() => child.stdout.write("INSTRUMENTATION_STATUS: rakazo.result=providing\n"));
    return child as unknown as ChildProcess;
  });
  const binding = { spaceId: "space", botId: "bot", bindingId: "binding" };
  return {
    calls,
    binding,
    providers,
    spawn,
    handle: createAndroidEmulatorGateway({
      binding,
      target: targetForGateway,
      apps: { Settings: "com.android.settings/.Settings" },
      foregroundApps: [],
      adb,
      spawn,
    }),
  };
}

const control = (generation: number) => ({
  generation,
  runFence: 1,
  expiresAt: "2099-01-01T00:00:00.000Z",
});
const nanjing = { latitude: 32.0562, longitude: 118.7778 };

it("places a run's reported location once, before its first look", async () => {
  const { calls, handle, binding, spawn } = locationGateway(target);
  const observe = {
    ...binding,
    runId: "run",
    method: "phoneObserve",
    control: control(1),
    location: nanjing,
  } as const;
  await handle(observe, signal, Symbol());
  await handle(observe, signal, Symbol());

  expect(spawn).toHaveBeenCalledOnce();
  expect(spawn.mock.calls[0]?.[1]).toEqual(expect.arrayContaining(["118.7778", "32.0562"]));
  expect(calls.findIndex((args) => args.includes("appops"))).toBeLessThan(
    calls.findIndex((args) => args.includes("screencap")),
  );
});

it("does not place a location for a run that no longer holds control", async () => {
  const { handle, binding, spawn } = locationGateway(target);
  await handle(
    { ...binding, runId: "run", method: "phoneObserve", control: control(1), location: nanjing },
    signal,
    Symbol(),
  );
  await expect(
    handle(
      {
        ...binding,
        runId: "other",
        method: "phoneObserve",
        control: control(1),
        location: nanjing,
      },
      signal,
      Symbol(),
    ),
  ).rejects.toThrow("Phone control is no longer held");

  expect(spawn).toHaveBeenCalledOnce();
});

it("takes the location off when a later run reports none", async () => {
  const { calls, handle, binding, providers } = locationGateway(target);
  await handle(
    { ...binding, runId: "run", method: "phoneObserve", control: control(1), location: nanjing },
    signal,
    Symbol(),
  );
  await handle(
    { ...binding, runId: "later", method: "phoneObserve", control: control(2) },
    signal,
    Symbol(),
  );

  expect(providers[0]?.kill).toHaveBeenCalledOnce();
  expect(calls.filter((args) => args.includes("instrument"))).toHaveLength(1);
});

it("keeps looking at the phone when it has no helper to place the location with", async () => {
  const { handle, binding, spawn } = locationGateway({ serial: "R58M1234XYZ" }, false);

  const screen = phoneDeviceFrame.parse(
    await handle(
      { ...binding, runId: "run", method: "phoneObserve", control: control(1), location: nanjing },
      signal,
      Symbol(),
    ),
  );
  expect(screen.foregroundApp).toBe("com.android.settings");
  expect(spawn).not.toHaveBeenCalled();
});

it("clears a placed location from an emulator and a phone alike", async () => {
  const calls: string[][] = [];
  const adb: AdbRunner = async (args) => {
    calls.push(args);
    if (args.includes("emu")) return Buffer.from(`${target.avd}\nOK\n`);
    if (args[0] === "devices")
      return Buffer.from(
        "List of devices attached\nemulator-5554 device transport_id:11\nR58M1234XYZ device transport_id:12\n",
      );
    return Buffer.from(
      args.includes("instrument")
        ? "INSTRUMENTATION_RESULT: rakazo.result=removed\nINSTRUMENTATION_CODE: -1\n"
        : "",
    );
  };
  const options = {
    apps: { Settings: "com.android.settings/.Settings" },
    authorize: () => true,
    adb,
  };

  await createAndroidEmulatorDevice({ ...options, target }).clearLocation(signal);
  await createAndroidEmulatorDevice({
    ...options,
    target: { serial: "R58M1234XYZ" },
  }).clearLocation(signal);

  expect(calls.filter((args) => args.includes("instrument")).map((args) => args[1])).toEqual([
    "11",
    "12",
  ]);
});

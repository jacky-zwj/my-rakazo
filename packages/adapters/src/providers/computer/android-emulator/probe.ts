import type { AdbRunner, AndroidEmulatorTarget } from "./adb.js";
import {
  androidPngDimensions,
  androidTransport,
  assertAvd,
  localAdb,
  validateTarget,
} from "./adb.js";

export async function checkAndroidEmulator(
  target: AndroidEmulatorTarget,
  signal: AbortSignal,
  adb: AdbRunner = localAdb,
) {
  try {
    const transport = await androidTransport(adb, target, signal);
    const boot = await adb(["-t", transport, "shell", "getprop", "sys.boot_completed"], signal);
    const current = await androidTransport(adb, target, signal);
    signal.throwIfAborted();
    if (current !== transport) return "unreachable" as const;
    return boot.toString("utf8").trim() === "1" ? ("ready" as const) : ("starting" as const);
  } catch {
    signal.throwIfAborted();
    return "unreachable" as const;
  }
}

export async function probeAndroidEmulator(
  target: AndroidEmulatorTarget,
  signal: AbortSignal,
  adb: AdbRunner = localAdb,
): Promise<{ width: number; height: number; captureMs: number }> {
  validateTarget(target);

  async function read(...args: string[]): Promise<Buffer> {
    signal.throwIfAborted();
    return adb(["-s", target.serial, ...args], signal);
  }

  await assertAvd(adb, target, signal);
  const booted = (await read("shell", "getprop", "sys.boot_completed")).toString("utf8").trim();
  if (booted !== "1") throw new Error("The configured phone is still starting");

  const started = performance.now();
  const frame = await read("exec-out", "screencap", "-p");
  const captureMs = Math.round(performance.now() - started);
  const dimensions = androidPngDimensions(frame);
  await assertAvd(adb, target, signal);
  signal.throwIfAborted();
  return { ...dimensions, captureMs };
}

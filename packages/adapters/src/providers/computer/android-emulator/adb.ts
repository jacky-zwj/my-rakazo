import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { imageHeaderDimensions } from "../../../media/image-dimensions.js";

const exec = promisify(execFile);
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const PNG_END = Buffer.from("0000000049454e44ae426082", "hex");

export interface AndroidEmulatorTarget {
  serial: string;
  /** Named for an emulator. A USB phone has none: its serial is the hardware's own. */
  avd?: string;
}

export type AdbRunner = (args: string[], signal: AbortSignal, input?: string) => Promise<Buffer>;

export function validateTarget(target: AndroidEmulatorTarget) {
  if (target.avd === undefined) {
    // An emulator serial without its AVD name would skip the check that the paired
    // emulator is still the one behind that port.
    if (/^[A-Za-z0-9._:-]{1,64}$/u.test(target.serial) && !target.serial.startsWith("emulator-"))
      return;
  } else if (
    /^emulator-\d{4,5}$/u.test(target.serial) &&
    /^[A-Za-z0-9_.-]{1,128}$/u.test(target.avd)
  )
    return;
  throw new Error(
    "Provide a USB phone serial, or a local emulator serial with its configured AVD name",
  );
}

export async function localAdb(
  args: string[],
  signal: AbortSignal,
  input?: string,
): Promise<Buffer> {
  const command = exec("adb", ["-H", "127.0.0.1", "-P", "5037", ...args], {
    encoding: "buffer",
    maxBuffer: MAX_FRAME_BYTES,
    timeout: 5_000,
    signal,
  });
  if (input !== undefined) {
    command.child.stdin?.on("error", () => command.child.kill());
    command.child.stdin?.end(input, "utf8");
  }
  const result = await command.catch(() => {
    signal.throwIfAborted();
    throw new Error(
      "ADB could not reach the configured phone. Check Platform Tools, the USB cable and the debugging prompt on it",
    );
  });
  return result.stdout;
}

export async function assertAvd(
  adb: AdbRunner,
  target: AndroidEmulatorTarget,
  signal: AbortSignal,
) {
  // A USB phone's serial already names that hardware, and adb only lists it once the
  // person allowed debugging on it.
  if (target.avd === undefined) return;
  signal.throwIfAborted();
  const reply = await adb(["-s", target.serial, "emu", "avd", "name"], signal);
  const name = reply.toString("utf8").trim().split(/\r?\n/u);
  if (name.length !== 2 || name[0] !== target.avd || name[1] !== "OK")
    throw new Error("The serial does not belong to the configured AVD");
}

export async function androidTransport(
  adb: AdbRunner,
  target: AndroidEmulatorTarget,
  signal: AbortSignal,
) {
  await assertAvd(adb, target, signal);
  const devices = (await adb(["devices", "-l"], signal)).toString("utf8");
  for (const line of devices.split(/\r?\n/u)) {
    const [serial, state, ...details] = line.trim().split(/\s+/u);
    if (serial !== target.serial || state !== "device") continue;
    const id = details.find((entry) => /^transport_id:[1-9]\d*$/u.test(entry));
    if (id) return id.slice("transport_id:".length);
  }
  throw new Error("The configured Android transport is unavailable");
}

/** The package of the top resumed app in `dumpsys activity activities`. Android 12+ prints
 * `topResumedActivity=` per task; earlier releases only the per-stack `mResumedActivity:` line. */
export function androidForegroundApp(dump: string): string | undefined {
  return /(?:topResumedActivity=|mResumedActivity:\s*)ActivityRecord\{[^\n]*?\bu\d+ ([A-Za-z][\w.]*)\//u.exec(
    dump,
  )?.[1];
}

export function androidPngDimensions(frame: Buffer): { width: number; height: number } {
  const dimensions = imageHeaderDimensions(
    frame.subarray(0, 256 * 1024).toString("base64"),
    "image/png",
  );
  if (
    dimensions?.[2] !== 1 ||
    frame.length > MAX_FRAME_BYTES ||
    !frame.subarray(-PNG_END.length).equals(PNG_END)
  )
    throw new Error("Android did not return a complete PNG frame");
  return { width: dimensions[0], height: dimensions[1] };
}

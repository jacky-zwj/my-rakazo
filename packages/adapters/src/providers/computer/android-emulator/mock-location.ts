import type { ChildProcess, SpawnOptions } from "node:child_process";
import { spawn } from "node:child_process";
import type { PhoneLocation } from "../../../devices/transport/phone-device-protocol.js";
import type { AdbRunner } from "./adb.js";

/** The helper that places locations on a phone: packages/testkit/android/phone-text. */
export const PHONE_BRIDGE_PACKAGE = "app.rakazo.test.phonebridge";
export interface LocationProvider {
  stop(): void;
}

const PROVIDER = `${PHONE_BRIDGE_PACKAGE}/.ProvideLocation`;
const READY_MS = 8_000;
/** Node's `spawn`, narrowed to the one call that starts the helper. */
export type Spawn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

/**
 * Keeps Android's GPS provider at one mock fix until stopped. The fix stays registered after
 * that, so the phone keeps this place until a later run replaces or removes it.
 */
export async function startMockLocation(
  adb: AdbRunner,
  transport: string,
  location: PhoneLocation,
  signal: AbortSignal,
  launch: Spawn = spawn,
): Promise<LocationProvider> {
  // A provider left by an earlier run, or by a gateway that did not exit cleanly.
  await adb(["-t", transport, "shell", "am", "force-stop", PHONE_BRIDGE_PACKAGE], signal);
  const installed = await adb(
    ["-t", transport, "shell", "pm", "path", PHONE_BRIDGE_PACKAGE],
    signal,
  );
  if (!installed.length)
    throw new Error("Install the Rakazo phone helper on this phone to place a location on it");
  await adb(
    [
      "-t",
      transport,
      "shell",
      "appops",
      "set",
      PHONE_BRIDGE_PACKAGE,
      "android:mock_location",
      "allow",
    ],
    signal,
  );
  signal.throwIfAborted();
  const child = launch(
    "adb",
    [
      "-H",
      "127.0.0.1",
      "-P",
      "5037",
      "-t",
      transport,
      "shell",
      "am",
      "instrument",
      "-w",
      "-e",
      "latitude",
      String(location.latitude),
      "-e",
      "longitude",
      String(location.longitude),
      PROVIDER,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const stop = () => child.kill();
  signal.addEventListener("abort", stop, { once: true });
  child.stderr?.resume();
  return new Promise<LocationProvider>((resolve, reject) => {
    let output = "";
    const settle = (error?: Error) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (!error) return resolve({ stop });
      stop();
      reject(error);
    };
    const timer = setTimeout(
      () => settle(new Error("The Rakazo phone helper did not start providing a location")),
      READY_MS,
    );
    child.stdout!.on("data", (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-4_096);
      if (output.includes("INSTRUMENTATION_STATUS: rakazo.result=providing")) settle();
      else if (output.includes("INSTRUMENTATION_RESULT: rakazo.result=not_allowed"))
        settle(
          new Error(
            "Select the Rakazo phone helper as the mock location app in the phone's developer options",
          ),
        );
      else if (output.includes("INSTRUMENTATION_RESULT: rakazo.result=invalid"))
        settle(new Error("The Rakazo phone helper refused the location"));
    });
    child.once("error", (error) => settle(error));
    child.once("exit", () =>
      settle(new Error("The Rakazo phone helper stopped before providing a location")),
    );
  });
}

/** Takes an earlier fix off the phone, for an owner who stopped sharing where they are. */
export async function removeMockLocation(
  adb: AdbRunner,
  transport: string,
  signal: AbortSignal,
): Promise<void> {
  await adb(["-t", transport, "shell", "am", "force-stop", PHONE_BRIDGE_PACKAGE], signal);
  const reply = (
    await adb(
      ["-t", transport, "shell", "am", "instrument", "-w", "-e", "remove", "true", PROVIDER],
      signal,
    )
  ).toString("utf8");
  if (!reply.includes("INSTRUMENTATION_RESULT: rakazo.result=removed"))
    throw new Error("The Rakazo phone helper could not take its location off this phone");
}

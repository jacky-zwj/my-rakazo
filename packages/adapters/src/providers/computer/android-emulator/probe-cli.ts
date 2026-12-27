import { probeAndroidEmulator } from "./probe.js";

const [serial, avd, ...extra] = process.argv.slice(2);
if (!serial || extra.length > 0) {
  process.stderr.write("Usage: pnpm phone:probe <serial> [avd-name]\n");
  process.exitCode = 1;
} else {
  try {
    // A USB phone has no AVD name.
    const frame = await probeAndroidEmulator(
      avd ? { serial, avd } : { serial },
      AbortSignal.timeout(15_000),
    );
    process.stdout.write(`${JSON.stringify(frame)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "Android probe failed"}\n`);
    process.exitCode = 1;
  }
}

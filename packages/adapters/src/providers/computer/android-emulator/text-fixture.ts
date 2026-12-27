import { randomUUID } from "node:crypto";
import type { PhoneActionResult } from "@rakazo/adapter-kit";
import { deadlineSignal } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import type { AdbRunner } from "./adb.js";

export const PHONE_TEXT_FIXTURE_PACKAGE = "app.rakazo.test.phonefixture";
export const PHONE_TEXT_FIXTURE_COMPONENT = `${PHONE_TEXT_FIXTURE_PACKAGE}/.TextFixture`;
const BRIDGE = "app.rakazo.test.phonebridge";

export async function replaceFixtureText(
  adb: AdbRunner,
  transport: string,
  text: string,
  signal: AbortSignal,
  ready: () => Promise<Extract<PhoneActionResult, { status: "not_applied" }> | undefined>,
): Promise<PhoneActionResult> {
  const request = randomUUID();
  const path = `files/input-${request}`;
  const shell = (command: string) => [
    "-t",
    transport,
    "shell",
    "-T",
    `run-as ${BRIDGE} sh -c '${command}'`,
  ];

  try {
    try {
      await adb(shell(`umask 077; mkdir -p files && mkfifo ${path}`), signal);
    } catch {
      signal.throwIfAborted();
      return { status: "not_applied", reason: "unsupported_action" };
    }
    const rejected = await ready();
    if (rejected) return rejected;
    const [written, completed] = await Promise.allSettled([
      adb(shell(`cat > ${path}`), signal, text),
      adb(
        [
          "-t",
          transport,
          "shell",
          "-T",
          "am",
          "instrument",
          "-w",
          "-r",
          "-e",
          "request",
          request,
          `${BRIDGE}/.ReplaceFocusedText`,
        ],
        signal,
      ),
    ]);
    if (completed.status === "fulfilled") {
      const lines = completed.value.toString("utf8").split(/\r?\n/u);
      const results = lines.filter((line) =>
        line.startsWith("INSTRUMENTATION_RESULT: rakazo.result="),
      );
      if (results.length === 1 && lines.includes("INSTRUMENTATION_CODE: -1")) {
        const [result] = results;
        if (result === "INSTRUMENTATION_RESULT: rakazo.result=not_applied")
          return { status: "not_applied", reason: "not_authorized" };
        if (
          written.status === "fulfilled" &&
          result === "INSTRUMENTATION_RESULT: rakazo.result=verified"
        )
          return { status: "applied" };
      }
    }
    return { status: "unknown" };
  } finally {
    await bestEffort(
      "remove the Android text fixture input pipe",
      adb(shell(`rm -f ${path}`), deadlineSignal(1_000)),
    );
  }
}

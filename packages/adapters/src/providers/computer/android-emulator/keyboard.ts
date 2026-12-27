import { abortableDelay, retry } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import type { AdbRunner } from "./adb.js";

/** The keyboard the official phone agent types through: senzhk/ADBKeyBoard. */
export const ADB_KEYBOARD = "com.android.adbkeyboard/.AdbIME";
const KEYBOARD_PACKAGE = "com.android.adbkeyboard";
/** Android binds a focused field to a keyboard only a moment after it is selected. */
const SWITCH_MS = 1_200;
const SETTLE_MS = 500;

/** The phone cannot take text until its owner installs the keyboard. Nothing was sent to it. */
export class KeyboardUnavailable extends Error {}

type Shell = (...args: string[]) => Promise<string>;

/**
 * Replaces the focused field's text the way a keyboard would, then puts the owner's keyboard
 * back. The text travels base64 encoded, so no shell quoting can turn it into another command.
 */
export async function typeWithKeyboard(
  adb: AdbRunner,
  transport: string,
  text: string,
  signal: AbortSignal,
): Promise<void> {
  const shell: Shell = async (...args) =>
    (await adb(["-t", transport, "shell", ...args], signal)).toString("utf8");
  if (!(await shell("pm", "path", KEYBOARD_PACKAGE)).trim()) throw new KeyboardUnavailable();
  const previous = (await shell("settings", "get", "secure", "default_input_method")).trim();
  if (previous === ADB_KEYBOARD) return replace(shell, text, signal);
  try {
    await select(shell, signal);
    await abortableDelay(SWITCH_MS, signal);
    await replace(shell, text, signal);
  } finally {
    // The owner keeps the keyboard they had.
    if (previous) await bestEffort("put the owner's keyboard back", shell("ime", "set", previous));
  }
}

async function select(shell: Shell, signal: AbortSignal) {
  // Android lists a keyboard installed a moment ago only after a short while.
  await retry(
    async () => {
      if (/unknown input method/iu.test(await shell("ime", "enable", ADB_KEYBOARD)))
        throw new KeyboardUnavailable();
    },
    { attempts: 3, delayMs: 1_000, signal },
  );
  if (!/selected for user/iu.test(await shell("ime", "set", ADB_KEYBOARD)))
    throw new Error("The ADB keyboard could not be selected on this phone");
}

async function replace(shell: Shell, text: string, signal: AbortSignal) {
  await shell("am", "broadcast", "-a", "ADB_CLEAR_TEXT");
  await abortableDelay(SETTLE_MS, signal);
  // An empty text leaves the field cleared; Android's shell drops an empty argument.
  if (!text) return;
  await shell(
    "am",
    "broadcast",
    "-a",
    "ADB_INPUT_B64",
    "--es",
    "msg",
    Buffer.from(text, "utf8").toString("base64"),
  );
  await abortableDelay(SETTLE_MS, signal);
}

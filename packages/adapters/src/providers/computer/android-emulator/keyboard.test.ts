import { expect, it, vi } from "vitest";
import type { AdbRunner } from "./adb.js";
import { ADB_KEYBOARD, KeyboardUnavailable, typeWithKeyboard } from "./keyboard.js";

const signal = new AbortController().signal;
const latin = "com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME";

function phone(keyboard = true, current = latin) {
  const calls: string[][] = [];
  const adb: AdbRunner = async (args) => {
    calls.push(args.slice(3));
    if (args.includes("path"))
      return Buffer.from(keyboard ? "package:/data/app/kb/base.apk\n" : "");
    if (args.includes("settings")) return Buffer.from(`${current}\n`);
    if (args.includes("enable"))
      return Buffer.from(keyboard ? "now enabled for user #0\n" : "Unknown input method\n");
    if (args.includes("ime")) return Buffer.from(`${args.at(-1)} selected for user #0\n`);
    return Buffer.from("Broadcast completed: result=0\n");
  };
  return { adb, calls };
}

/** Runs a typing with the clock moved past each of its waits, and reports how it ended. */
async function typed(adb: AdbRunner, text: string): Promise<unknown> {
  const typing = typeWithKeyboard(adb, "11", text, signal).then(
    () => "typed",
    (error: unknown) => error,
  );
  await vi.runAllTimersAsync();
  return typing;
}

it("replaces the field's text through the keyboard, then puts the owner's keyboard back", async () => {
  vi.useFakeTimers();
  const { adb, calls } = phone();
  expect(await typed(adb, "你好 bilibili")).toBe("typed");
  expect(calls.map((args) => args.slice(0, 3))).toEqual([
    ["pm", "path", "com.android.adbkeyboard"],
    ["settings", "get", "secure"],
    ["ime", "enable", ADB_KEYBOARD],
    ["ime", "set", ADB_KEYBOARD],
    ["am", "broadcast", "-a"],
    ["am", "broadcast", "-a"],
    ["ime", "set", latin],
  ]);
  expect(calls[4]).toEqual(["am", "broadcast", "-a", "ADB_CLEAR_TEXT"]);
  // Base64 on the wire, so no quoting can turn the text into another command.
  expect(calls[5]).toEqual([
    "am",
    "broadcast",
    "-a",
    "ADB_INPUT_B64",
    "--es",
    "msg",
    Buffer.from("你好 bilibili", "utf8").toString("base64"),
  ]);
});

it("leaves the keyboard as it is when the ADB keyboard is already the one in use", async () => {
  vi.useFakeTimers();
  const { adb, calls } = phone(true, ADB_KEYBOARD);
  expect(await typed(adb, "征服")).toBe("typed");
  expect(calls.map((args) => args.slice(0, 2))).toEqual([
    ["pm", "path"],
    ["settings", "get"],
    ["am", "broadcast"],
    ["am", "broadcast"],
  ]);
});

it("refuses a phone without the keyboard before touching its keyboard settings", async () => {
  vi.useFakeTimers();
  const { adb, calls } = phone(false);
  expect(await typed(adb, "征服")).toBeInstanceOf(KeyboardUnavailable);
  expect(calls.map((args) => args.slice(0, 2))).toEqual([["pm", "path"]]);
});

it("only clears the field for an empty text", async () => {
  vi.useFakeTimers();
  const { adb, calls } = phone(true, ADB_KEYBOARD);
  expect(await typed(adb, "")).toBe("typed");
  expect(calls.map((args) => args.slice(0, 1))).toEqual([["pm"], ["settings"], ["am"]]);
});

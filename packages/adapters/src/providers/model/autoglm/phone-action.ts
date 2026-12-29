import type { PhoneDecision, PhonePoint } from "@rakazo/adapter-kit";
import { z } from "zod";

const MAX_RESPONSE_CHARS = 16_384;
const MAX_TEXT_CHARS = 4_096;
const MAX_WAIT_MS = 5_000;
const ANSWER = /^(?:(?!<\/?answer>)[\s\S])*<answer>((?:(?!<\/?answer>)[\s\S])*)<\/answer>$/u;
const CALL = /^(do|finish)\s*\(([\s\S]*)\)$/u;
const CALL_START = /(?<!\w)(?:do|finish)[ \t]*\(/gu;
const NESTED_LAUNCH = /^action\s*=\s*"Launch\(app\s*=\s*("(?:[^"\\\r\n]|\\.)*")$/u;
type Argument = string | number[];

const completion = z.object({
  choices: z.tuple([
    z.object({
      finish_reason: z.literal("stop"),
      message: z.object({
        content: z.string().max(MAX_RESPONSE_CHARS),
        tool_calls: z.array(z.unknown()).max(0).nullish(),
        function_call: z.null().optional(),
        refusal: z.null().optional(),
      }),
    }),
  ]),
});

export function readAutoGlmPhoneCompletion(json: unknown): PhoneDecision | null {
  const parsed = completion.safeParse(json);
  return parsed.success ? parseAutoGlmPhoneAction(parsed.data.choices[0].message.content) : null;
}

/** The protocol uses named arguments with string literals and coordinate pairs. */
function readArguments(
  source: string,
  multilineFinish: boolean,
): Map<string, Argument> | undefined {
  const args = new Map<string, Argument>();
  const field =
    /\s*([a-z_]+)\s*=\s*("(?:[^"\\]|\\.)*"|\[\s*(?:0|[1-9]\d*)\s*,\s*(?:0|[1-9]\d*)\s*\])\s*/uy;
  let offset = 0;
  while (offset < source.length) {
    field.lastIndex = offset;
    const entry = field.exec(source);
    if (!entry || args.has(entry[1]!)) return undefined;
    const [, name, literal] = entry;
    // The endpoint can put literal line breaks in a finish summary. Action strings
    // still have to use the exact JSON escaping required by the input protocol.
    const json = multilineFinish
      ? literal!.replace(/[\r\n]/gu, (line) => (line === "\n" ? "\\n" : "\\r"))
      : literal!;
    args.set(name!, JSON.parse(json) as Argument);
    offset = field.lastIndex;
    if (offset === source.length) break;
    if (source[offset] !== "," || offset === source.length - 1) return undefined;
    offset++;
  }
  return args;
}

function point(value: Argument | undefined): PhonePoint | undefined {
  if (!Array.isArray(value) || !value.every((n) => n <= 999)) return undefined;
  return { x: value[0]!, y: value[1]! };
}

function nonblank(value: Argument | undefined, max = MAX_TEXT_CHARS): string | undefined {
  if (typeof value !== "string" || !value.trim() || value.length > max) return undefined;
  return value;
}

function launchApp(value: Argument | undefined): PhoneDecision | null {
  const app = nonblank(value, 256);
  return app ? { kind: "launchApp", app } : null;
}

function waitMs(value: Argument | undefined): number | undefined {
  if (typeof value !== "string") return undefined;
  const seconds = /^(\d+(?:\.\d+)?)\s+seconds?$/u.exec(value);
  if (!seconds || !Number.isFinite(Number(seconds[1]))) return undefined;
  return Math.min(MAX_WAIT_MS, Math.round(Number(seconds[1]) * 1000));
}

/** The model sometimes states its reasoning as plain text before the one bare call that ends
 * its reply. A second call anywhere still makes the reply ambiguous. */
function soleTrailingCall(response: string): RegExpExecArray | null {
  const starts = [...response.matchAll(CALL_START)];
  const start = starts[0]?.index;
  if (starts.length !== 1 || start === undefined) return null;
  return CALL.exec(
    response
      .slice(start)
      .replace(/(?:<\/answer>)?[`\s]*$/u, "")
      .trim(),
  );
}

/** Unrecognized responses never become a device action or a completion proposal. */
export function parseAutoGlmPhoneAction(response: string): PhoneDecision | null {
  if (response.length > MAX_RESPONSE_CHARS) return null;
  const trimmed = response.trim();
  const call =
    CALL.exec((ANSWER.exec(trimmed)?.[1] ?? trimmed).trim()) ?? soleTrailingCall(trimmed);
  if (!call) return null;
  let args: Map<string, Argument> | undefined;
  try {
    const fields = call[2]!.trim();
    // The provider can nest a launch in the action field. The complete app name
    // still goes through the caller's binding check before the device can open it.
    const nestedLaunch = call[1] === "do" && NESTED_LAUNCH.exec(fields);
    if (nestedLaunch) return launchApp(JSON.parse(nestedLaunch[1]!));
    args = readArguments(fields, call[1] === "finish");
  } catch {
    return null;
  }
  if (!args) return null;
  if (call[1] === "finish") {
    const summary = nonblank(args.get("message"));
    return args.size === 1 && summary ? { kind: "proposeCompletion", summary } : null;
  }

  switch (args.get("action")) {
    case "Launch":
      return args.size === 2 ? launchApp(args.get("app") ?? args.get("app_name")) : null;
    case "Tap": {
      const target = point(args.get("element"));
      if (!target) return null;
      if (args.size === 2) return { kind: "tap", point: target };
      const reviewHint = nonblank(args.get("message"));
      return args.size === 3 && reviewHint ? { kind: "tap", point: target, reviewHint } : null;
    }
    case "Long Press":
    case "Double Tap": {
      const target = point(args.get("element"));
      const kind = args.get("action") === "Long Press" ? "longPress" : "doubleTap";
      return args.size === 2 && target ? { kind, point: target } : null;
    }
    case "Swipe": {
      const start = point(args.get("start"));
      const end = point(args.get("end"));
      return args.size === 3 && start && end ? { kind: "swipe", start, end } : null;
    }
    case "Type":
    case "Type_Name": {
      const text = args.get("text");
      return args.size === 2 && typeof text === "string" && text.length <= MAX_TEXT_CHARS
        ? { kind: "replaceText", text }
        : null;
    }
    case "Back":
      return args.size === 1 ? { kind: "back" } : null;
    case "Home":
      return args.size === 1 ? { kind: "home" } : null;
    case "Wait": {
      const ms = waitMs(args.get("duration"));
      return args.size === 2 && ms !== undefined ? { kind: "wait", ms } : null;
    }
    case "Take_over": {
      const reason = nonblank(args.get("message"));
      return args.size === 2 && reason ? { kind: "requestTakeover", reason } : null;
    }
    case "Interact":
      return args.size === 1 ? { kind: "requestChoice" } : null;
    default:
      return null;
  }
}

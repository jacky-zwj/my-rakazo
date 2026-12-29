import type { AgentRuntimeEvent } from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import type { RunContext } from "../assembly/run-context.js";
import { flushPendingTools } from "../lifecycle/run-progress.js";
import { applyTool } from "../tools/run-tools.js";
import { PHONE_NAVIGATION_TOOL } from "./phone-navigation.tool-definition.js";

type PhoneTurnResult = {
  status?: string;
  summary?: string;
  reason?: string;
  error?: string;
  applied?: number;
  invalidModelAction?: boolean;
  screenshot?: Extract<MessageBlock, { kind: "image" }>;
  screenshotUnavailable?: boolean;
};

export async function* phoneTurnEvents(ctx: RunContext): AsyncGenerator<AgentRuntimeEvent> {
  yield { type: "thinking", active: true };
  // The same call is replayed after approval or takeover. The original instruction stays
  // with the encrypted turn; the approval receipt only needs the binding and run identity.
  const result = (await applyTool(ctx, PHONE_NAVIGATION_TOOL, {}, "direct-phone-task")) as
    | PhoneTurnResult
    | undefined;
  if (ctx.state.approval.pausePending) return;
  yield { type: "text", text: phoneReply(result) };
  if (result?.status === "completed" && result.screenshot?.kind === "image") {
    const { reply } = ctx.state;
    flushPendingTools(reply);
    reply.messageSegments.push(result.screenshot);
  }
}

function phoneReply(result: PhoneTurnResult | undefined): string {
  if (result?.status === "completed" && result.summary)
    return result.screenshotUnavailable
      ? `${result.summary}\n\nI couldn't attach the final phone screenshot.`
      : result.summary;
  if (result?.error) return result.error;
  if (result?.status === "uncertain")
    return "The phone may have received the last action. Check its screen before trying again.";
  if (result?.status === "choice")
    return "The phone task needs a choice from you. Check the phone screen and tell me what to select.";
  if (result?.status === "unverified")
    return "I couldn't verify the requested result on the phone screen.";
  if (result?.status === "budget_exhausted")
    return "The phone task reached its step limit. You can continue from the current screen.";
  if (result?.invalidModelAction) {
    const applied = result.applied ?? 0;
    return `The phone model couldn't provide a usable next action after retrying. ${
      applied === 0
        ? "No actions were sent to the phone."
        : `The phone acknowledged ${applied} ${applied === 1 ? "action" : "actions"} before stopping. You can continue from the current screen.`
    }`;
  }
  if (result?.status === "stopped" && result.reason) return result.reason;
  return "The phone task stopped before the requested result was verified. You can continue from the current screen.";
}

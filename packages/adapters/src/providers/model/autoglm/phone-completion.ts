import { randomUUID } from "node:crypto";
import type {
  AdapterContext,
  AgentRunModel,
  AgentUsage,
  PhoneDecision,
  PhoneObservation,
} from "@rakazo/adapter-kit";
import { ModelAccountError, ModelOutputError, TransientModelError } from "@rakazo/adapter-kit";
import {
  cancelResponseBody,
  deadlineSignal,
  parseRetryAfter,
  ResponseBodyTooLargeError,
  readBoundedJsonResponse,
} from "@rakazo/core";
import { z } from "zod";
import { assertAllowedOpenAiCompatibleUrl } from "../../../models/endpoints/openai-compatible-url.js";
import { estimateTextTokens, lowTextTokens } from "../../../runtime/context/context-selection.js";
import { createOpenAiCompatibleFetch } from "../../../runtime/pi/models/pi-openai-compatible-provider.js";
import { readAutoGlmPhoneCompletion } from "./phone-action.js";
import { AUTOGLM_PHONE_PROMPT } from "./phone-completion.prompt.js";
import { PhoneDecisionFormatError } from "./phone-decision-error.js";

const DEFAULT_MAX_OUTPUT_TOKENS = 2_048;
const MAX_RETRY_OUTPUT_TOKENS = 4_096;
const MAX_CONTEXT_TOKENS = 20_000;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_REPLY_BYTES = 64_000;
const TIMEOUT_MS = 25_000;

const receipt = z.object({
  id: z.string().max(256).optional(),
  usage: z
    .object({
      prompt_tokens: z.number().int().nonnegative(),
      completion_tokens: z.number().int().nonnegative(),
      prompt_tokens_details: z
        .object({ cached_tokens: z.number().int().nonnegative().optional() })
        .nullish(),
    })
    .nullish(),
});

interface PhoneStepRequest {
  goal: string;
  apps: readonly string[];
  constraints?: readonly string[];
  doneWhen?: string;
  confirmed?: readonly string[];
  observation: PhoneObservation;
  retryTruncatedOutput?: true;
}

function stepBody(modelId: string, maxTokens: number, request: PhoneStepRequest) {
  const { observation: frame } = request;
  if (
    !frame.image.length ||
    frame.image.length > MAX_IMAGE_BYTES ||
    !Number.isInteger(frame.width) ||
    !Number.isInteger(frame.height) ||
    frame.width < 1 ||
    frame.height < 1
  )
    throw new ModelOutputError("The current phone image is outside the supported bounds");

  const text = JSON.stringify({
    goal: request.goal,
    allowed_apps: request.apps,
    constraints: request.constraints,
    done_when: request.doneWhen,
    confirmed_progress: request.confirmed?.slice(-8),
    current_app: frame.foregroundApp,
  });
  // Reserve conservatively for the image rather than counting its base64 as text.
  const imageTokens = Math.ceil(frame.width / 14) * Math.ceil(frame.height / 14);
  const inputTokensEstimate = estimateTextTokens(text + AUTOGLM_PHONE_PROMPT) + imageTokens + 64;
  return {
    inputTokensEstimate,
    lowInputTokens: lowTextTokens(text + AUTOGLM_PHONE_PROMPT),
    body: JSON.stringify({
      model: modelId,
      max_tokens: maxTokens,
      stream: false,
      messages: [
        { role: "system", content: AUTOGLM_PHONE_PROMPT },
        {
          role: "user",
          content: [
            { type: "text", text },
            {
              type: "image_url",
              image_url: {
                url: `data:${frame.mimeType};base64,${Buffer.from(frame.image).toString("base64")}`,
              },
            },
          ],
        },
      ],
    }),
  };
}

function providerError({ status, headers }: Response): Error {
  if ([401, 402, 403, 404].includes(status))
    return new ModelAccountError("The phone model connection was rejected");
  if (status === 408 || status === 429 || status >= 500)
    return Object.assign(new TransientModelError("The phone model is temporarily unavailable"), {
      retryAfterMs: parseRetryAfter(headers.get("retry-after")),
    });
  return new ModelOutputError("The phone model rejected the request");
}

export async function requestAutoGlmPhoneDecision(
  model: AgentRunModel,
  request: PhoneStepRequest,
  context: Pick<AdapterContext, "runId" | "signal">,
  fetchImpl?: typeof fetch,
): Promise<PhoneDecision> {
  context.signal.throwIfAborted();
  if (!supportsAutoGlmPhoneModel(model))
    throw new ModelAccountError("Configure a connected vision model with Chat Completions");

  const policy = { allowPrivate: model.allowPrivateEndpoint };
  const base = assertAllowedOpenAiCompatibleUrl(model.baseUrl, policy);
  const url = new URL("chat/completions", `${base.href}/`);
  const send = createOpenAiCompatibleFetch(fetchImpl, undefined, {
    ...policy,
    headers: model.headers,
  });
  const output = Math.min(
    model.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    request.retryTruncatedOutput ? MAX_RETRY_OUTPUT_TOKENS : DEFAULT_MAX_OUTPUT_TOKENS,
  );
  const { inputTokensEstimate, lowInputTokens, body } = stepBody(model.id, output, request);
  if (
    !Number.isInteger(output) ||
    output < 1 ||
    inputTokensEstimate + output >
      Math.min(model.contextWindow ?? MAX_CONTEXT_TOKENS, MAX_CONTEXT_TOKENS)
  )
    throw new ModelOutputError("The phone task exceeds the model's context budget");

  const callId = randomUUID();
  const observer = model.callObserver;
  const reservation = await observer?.beforeCall({
    callId,
    runId: context.runId,
    provider: model.provider,
    modelId: model.id,
    operationKind: "answer",
    inputTokensEstimate,
    maxOutputTokens: output,
    maxCostUsd: model.cost
      ? (model.cost.input * inputTokensEstimate + model.cost.output * output) / 1_000_000
      : undefined,
  });
  const signal = deadlineSignal(TIMEOUT_MS, context.signal);
  let usage: AgentUsage | null = null;
  try {
    signal.throwIfAborted();
    usage = {
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      usageSource: "unavailable",
      countedTokens: { inputTokens: lowInputTokens, outputTokens: 0 },
    };
    const response = await send(url, {
      method: "POST",
      signal,
      redirect: "error",
      headers: {
        Authorization: `Bearer ${model.apiKey}`,
        "Content-Type": "application/json",
      },
      body,
    });
    if (!response.ok) {
      cancelResponseBody(response);
      if (response.status >= 400 && response.status < 500 && response.status !== 408)
        usage = { inputTokens: 0, outputTokens: 0, costUsd: 0, usageSource: "provider-rejected" };
      throw providerError(response);
    }

    const json = await readBoundedJsonResponse<unknown>(response, MAX_REPLY_BYTES, signal);
    const reported = receipt.safeParse(json);
    if (reported.success && reported.data.usage) {
      const tokens = reported.data.usage;
      const cached = Math.min(
        tokens.prompt_tokens_details?.cached_tokens ?? 0,
        tokens.prompt_tokens,
      );
      usage = {
        inputTokens: tokens.prompt_tokens - cached,
        outputTokens: tokens.completion_tokens,
        cacheReadTokens: cached,
        providerRequestId: reported.data.id ?? null,
        usageSource: "response",
      };
    }
    const decision = readAutoGlmPhoneCompletion(json);
    if (!decision) {
      const ended = z
        .object({ choices: z.tuple([z.object({ finish_reason: z.literal("length") })]) })
        .safeParse(json);
      throw new PhoneDecisionFormatError(ended.success);
    }
    return decision;
  } catch (error) {
    if (context.signal.aborted) {
      if (usage?.usageSource === "unavailable") usage.usageSource = "aborted";
      context.signal.throwIfAborted();
    }
    if (
      error instanceof ModelAccountError ||
      error instanceof ModelOutputError ||
      error instanceof TransientModelError
    )
      throw error;
    if (error instanceof SyntaxError)
      throw new ModelOutputError("The phone model returned invalid JSON");
    if (error instanceof ResponseBodyTooLargeError)
      throw new ModelOutputError("The phone model response exceeded the size limit");
    throw new TransientModelError("The phone model request could not be completed");
  } finally {
    if (reservation) await observer?.afterCall(reservation, usage);
  }
}

export function supportsAutoGlmPhoneModel(
  model: AgentRunModel,
): model is AgentRunModel & { baseUrl: string; apiKey: string; connectionId: string } {
  return (
    model.provider === "openai-compatible" &&
    Boolean(model.connectionId && model.baseUrl && model.apiKey?.trim()) &&
    !model.oauth &&
    !model.zeroDataRetention &&
    model.acceptsImages === true &&
    (!model.apiProtocol || model.apiProtocol === "chat-completions")
  );
}

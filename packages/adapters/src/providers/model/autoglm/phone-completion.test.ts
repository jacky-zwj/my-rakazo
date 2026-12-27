import type { AgentRunModel, AgentUsage, PhoneObservation } from "@rakazo/adapter-kit";
import { expect, it } from "vitest";
import { requestAutoGlmPhoneDecision } from "./phone-completion.js";

const model: AgentRunModel = {
  provider: "openai-compatible",
  id: "autoglm-phone",
  connectionId: "phone-model-connection",
  apiKey: "fixture-only",
  baseUrl: "https://models.example.com/api/paas/v4",
  acceptsImages: true,
  maxTokens: 4_096,
};
const observation: PhoneObservation = {
  frameId: "fixture-frame",
  capturedAt: "2026-01-01T00:00:00.000Z",
  foregroundApp: "com.android.settings",
  width: 1,
  height: 1,
  mimeType: "image/png",
  image: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFVcAAAAASUVORK5CYII=",
    "base64",
  ),
};
const task = { goal: "查看设置中的搜索结果", apps: ["Settings"], observation };
const signal = new AbortController().signal;

it("sends only the phone task and its current image and reports the provider's usage", async () => {
  const receipts: (AgentUsage | null)[] = [];
  const decision = await requestAutoGlmPhoneDecision(
    {
      ...model,
      callObserver: {
        beforeCall: () => "reservation",
        afterCall: (_reservation, usage) => {
          receipts.push(usage);
        },
      },
    },
    task,
    { runId: "phone-run", signal },
    async (url, init) => {
      expect(String(url)).toBe("https://models.example.com/api/paas/v4/chat/completions");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-only");
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({ model: "autoglm-phone", max_tokens: 2048, stream: false });
      expect(body.messages.map((entry: { role: string }) => entry.role)).toEqual([
        "system",
        "user",
      ]);
      const [state, image] = body.messages[1].content;
      expect(JSON.parse(state.text)).toMatchObject({
        goal: task.goal,
        current_app: "com.android.settings",
      });
      expect(image.image_url.url).toBe(
        `data:image/png;base64,${Buffer.from(observation.image).toString("base64")}`,
      );
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: 'do(action="Back")' } }],
        usage: { prompt_tokens: 331, completion_tokens: 12 },
      });
    },
  );
  expect(decision).toEqual({ kind: "back" });
  expect(receipts).toEqual([expect.objectContaining({ inputTokens: 331, outputTokens: 12 })]);
});

it("never fetches from a blocked endpoint", async () => {
  let called = false;
  await expect(
    requestAutoGlmPhoneDecision(
      { ...model, baseUrl: "http://169.254.169.254/v1" },
      task,
      { signal },
      async () => {
        called = true;
        return Response.json({});
      },
    ),
  ).rejects.toThrow();
  expect(called).toBe(false);
});

it("returns a safe account error when the provider rejects credentials", async () => {
  await expect(
    requestAutoGlmPhoneDecision(
      model,
      task,
      { signal },
      async () => new Response("unauthorized: fixture-only", { status: 401 }),
    ),
  ).rejects.toThrow("The phone model connection was rejected");
});

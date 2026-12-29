import { describe, expect, it } from "vitest";
import { parseAutoGlmPhoneAction, readAutoGlmPhoneCompletion } from "./phone-action.js";

describe("AutoGLM phone actions", () => {
  it("preserves Chinese text, punctuation and line breaks in a wrapped action", () => {
    const text = '上海，找「面馆」\n备注：搜索 "附近"。';
    const response = `<think>已定位搜索框</think><answer>do(action="Type", text=${JSON.stringify(text)})</answer>`;

    expect(parseAutoGlmPhoneAction(response)).toEqual({ kind: "replaceText", text });
  });

  it("preserves a sensitive tap hint for approval", () => {
    expect(parseAutoGlmPhoneAction('do(action="Tap", element=[0, 999], message="请确认")')).toEqual(
      { kind: "tap", point: { x: 0, y: 999 }, reviewHint: "请确认" },
    );
  });

  it("returns completion as a proposal for the caller to verify", () => {
    expect(parseAutoGlmPhoneAction('finish(message="找到三条记录")')).toEqual({
      kind: "proposeCompletion",
      summary: "找到三条记录",
    });
  });

  it("accepts literal line breaks in a single finish summary", () => {
    const summary = "首条方案\n\n**地铁 2 号线**\n- 56 分钟";
    expect(parseAutoGlmPhoneAction(`已看见结果。\nfinish(message="${summary}")`)).toEqual({
      kind: "proposeCompletion",
      summary,
    });
  });

  it("returns a human intervention request without a device action", () => {
    expect(parseAutoGlmPhoneAction('do(action="Take_over", message="请登录")')).toEqual({
      kind: "requestTakeover",
      reason: "请登录",
    });
  });

  it("bounds model-requested waits", () => {
    expect(parseAutoGlmPhoneAction('do(action="Wait", duration="15 seconds")')).toEqual({
      kind: "wait",
      ms: 5000,
    });
  });

  it("accepts plain reasoning before the one bare call that ends the reply", () => {
    expect(parseAutoGlmPhoneAction('当前是系统桌面，应启动目标应用。\ndo(action="Home")')).toEqual({
      kind: "home",
    });
  });

  it("reads the one answer separately from action examples in the reasoning", () => {
    expect(
      parseAutoGlmPhoneAction(
        '考虑 do(action="Home")。\n<answer>do(action="Launch", app="Settings")</answer>',
      ),
    ).toEqual({ kind: "launchApp", app: "Settings" });
  });

  it("reads the app to launch from either argument name the model uses", () => {
    expect(parseAutoGlmPhoneAction('do(action="Launch", app_name="bilibili")')).toEqual({
      kind: "launchApp",
      app: "bilibili",
    });
  });

  it("reads a complete app name from the provider's nested launch form", () => {
    expect(parseAutoGlmPhoneAction('应启动应用。\ndo(action="Launch(app="测试应用")')).toEqual({
      kind: "launchApp",
      app: "测试应用",
    });
  });

  it.each(['do(action="Back") 然后结束', '先返回桌面\ndo(action="Home")\ndo(action="Back")'])(
    "rejects a reply whose one call is not its whole ending %s",
    (response) => {
      expect(parseAutoGlmPhoneAction(response)).toBeNull();
    },
  );

  it.each([
    'do(action="Tap", element=[1000, 20])',
    'do(action="Tap", element=[20, 20, 20])',
    'do(action="Tap", element=[20, 20], action="Back")',
    'do(action="Tap", element=[20, 20], extra="something")',
    'do(action="Tap", element=[20, 20], message="")',
    'do(action="Type", text="partial',
    'do(action="Type", text="第一行\n第二行")',
    'do(action="Launch(app="测试应用)',
    'do(action="Launch(app="测试应用")\ndo(action="Home")',
    'do(action="Tap(element=[500,500])',
    'do(action="Tap", element=[20, 20])\ndo(action="Back")',
    '<answer>do(action="Back")</answer><answer>do(action="Home")</answer>',
    'do(action="Call_API", instruction="some API")',
    'do(action="Tap", element=[20, 1+1])',
    'do(action="Wait", duration="Infinity seconds")',
    'do(action="Type", text="x") && something()',
  ])("rejects ambiguous or unsupported output %s", (response) => {
    expect(parseAutoGlmPhoneAction(response)).toBeNull();
  });
});

it("discards usable-looking text when the endpoint did not finish normally", () => {
  const message = { content: 'do(action="Back")' };
  expect(readAutoGlmPhoneCompletion({ choices: [{ finish_reason: "stop", message }] })).toEqual({
    kind: "back",
  });
  expect(
    readAutoGlmPhoneCompletion({ choices: [{ finish_reason: "length", message }] }),
  ).toBeNull();
});

it("rejects a response with competing choices or tool calls", () => {
  const choice = { finish_reason: "stop", message: { content: 'do(action="Back")' } };
  expect(readAutoGlmPhoneCompletion({ choices: [choice, choice] })).toBeNull();
  const message = { ...choice.message, tool_calls: [{ function: { name: "tap" } }] };
  expect(readAutoGlmPhoneCompletion({ choices: [{ ...choice, message }] })).toBeNull();
});

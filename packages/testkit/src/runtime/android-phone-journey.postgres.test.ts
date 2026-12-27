import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import {
  androidForegroundApp,
  ComposioConnector,
  FakeComposioClient,
  FakeSandboxProvider,
  validateTarget,
} from "@rakazo/adapters";
import type { RpcInput, RpcOutput, RpcPath } from "@rakazo/contracts";
import {
  EMULATOR_PAIRING_CODE_PATH,
  emulatorGatewayCredentials,
  emulatorPairingCodeResponse,
  emulatorPairingLink,
  PHONE_NAVIGATION_TOOL,
  USER_DEVICE_PATH,
  USER_EMULATOR_CHECK_PATH,
  userDeviceListSchema,
} from "@rakazo/contracts";
import { deadlineSignal, withAbort } from "@rakazo/core";
import { expect, it } from "vitest";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import type { ModelEmulatorStep } from "../model-emulator.js";
import { startModelEmulator } from "../model-emulator.js";
import { asSystem } from "../system-db.js";

const databaseUrl = process.env.DATABASE_URL;
const serial = process.env.RAKAZO_PHONE_TEST_SERIAL;
const avd = process.env.RAKAZO_PHONE_TEST_AVD;
const testText = process.env.RAKAZO_PHONE_TEST_TEXT === "1";
const fixturePackage = "app.rakazo.test.phonefixture";
const fixtureComponent = `${fixturePackage}/.TextFixture`;
const sample = "北京天坛，第一行。\n第二行：\"引号\"、'单引号'、$() & ; 🙂。";
const webOrigin = "http://127.0.0.1:5173";
const launcher = "com.android.launcher3";
const emulatorCli = "packages/adapters/src/providers/computer/android-emulator";
const root = fileURLToPath(new URL("../../../../", import.meta.url));

function adb(serial: string, ...args: string[]) {
  return execFileSync("adb", ["-H", "127.0.0.1", "-P", "5037", "-s", serial, ...args], {
    encoding: "utf8",
    timeout: 5_000,
  }).trim();
}

function startPhoneCommand(command: "pair" | "gateway", input: string, args: string[] = []) {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", `${emulatorCli}/${command}-cli.ts`, ...args],
    {
      cwd: root,
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const exited = new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("close", resolve);
  });
  const output = text(child.stdout);
  child.stdin.on("error", () => child.kill());
  child.stdin.end(input);
  return {
    exited,
    output,
    async stop() {
      child.kill();
      await withAbort(exited, deadlineSignal(3_000)).catch(() => child.kill("SIGKILL"));
    },
  };
}

it.skipIf(!serial && !avd)(
  "pairs and binds a real Android phone or emulator, runs approved chat tasks and revokes the gateway",
  async ({ onTestFinished }) => {
    if (
      process.platform !== "linux" ||
      !serial ||
      !databaseUrl ||
      process.env.VERIFY_DATABASE !== "1"
    ) {
      throw new Error(
        "Use Linux, a dedicated test phone and a disposable PostgreSQL test database",
      );
    }
    // A USB phone is given by its serial alone; an emulator also names its AVD.
    const target = avd ? { serial, avd } : { serial };
    validateTarget(target);
    if (avd) expect(adb(serial, "emu", "avd", "name").split(/\r?\n/u)).toEqual([avd, "OK"]);
    expect(adb(serial, "shell", "getprop", "sys.boot_completed")).toBe("1");

    const dataDir = await mkdtemp(join(tmpdir(), "rakazo-android-journey-"));
    onTestFinished(() => rm(dataDir, { recursive: true, force: true }));
    if (testText) {
      execFileSync("bash", ["packages/testkit/android/phone-text/build.sh", dataDir], {
        cwd: root,
        timeout: 30_000,
      });
      for (const [apk, name] of [
        ["fixture.apk", fixturePackage],
        ["bridge.apk", "app.rakazo.test.phonebridge"],
      ] as const) {
        expect(adb(serial, "install", "-R", join(dataDir, apk))).toContain("Success");
        onTestFinished(() => {
          adb(serial, "uninstall", name);
        });
      }
    }
    let respond: (request: Request) => Response | Promise<Response> = () =>
      new Response(null, { status: 503 });
    const server = serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => respond(request) });
    onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    const serverUrl = `http://127.0.0.1:${port}`;
    const { createApp } = await import("@rakazo/api/app");
    const handles = await createApp({
      databaseUrl,
      realtimeDatabaseUrl: databaseUrl,
      authUrl: webOrigin,
      webOrigin,
      dataDir,
      agentRuntime: "pi",
      sandboxProvider: "fake",
      sandbox: new FakeSandboxProvider(),
      wakeupDriver: "memory",
      signupsEnabled: "true",
      signupAllowlist: "",
      mcpAllowPrivateEndpoint: true,
      composio: new ComposioConnector({ client: new FakeComposioClient() }),
      userDevicesEnabled: true,
      apiHost: "127.0.0.1",
      port,
    });
    onTestFinished(() => handles.stop());
    respond = handles.app.fetch;
    if (!handles.handleUpgrade) throw new Error("The test API needs paired-device WebSockets");
    server.on("upgrade", handles.handleUpgrade);

    const signup = await handles.app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: webOrigin },
      body: JSON.stringify({
        email: `android-journey-${randomUUID()}@example.test`,
        password: "android-fixture-password",
        name: "Emulator tester",
      }),
    });
    expect(signup.status).toBe(200);
    const cookie = sessionCookieHeader(signup);
    const headers = { "content-type": "application/json", origin: webOrigin, cookie };
    async function rpc<Path extends RpcPath>(procedure: Path, input: RpcInput<Path>) {
      const response = await handles.app.request(`/rpc/${procedure}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ json: input }),
      });
      expect(response.status, procedure).toBe(200);
      return ((await response.json()) as { json: RpcOutput<Path> }).json;
    }
    async function emulators() {
      const response = await handles.app.request(USER_DEVICE_PATH, { headers });
      expect(response.status).toBe(200);
      return userDeviceListSchema.parse(await response.json()).emulators;
    }

    const primary = await startModelEmulator({
      modelId: "fixture-chat",
      steps: [
        {
          expect(request) {
            expect(request.tools?.map(({ function: tool }) => tool.name)).toContain(
              PHONE_NAVIGATION_TOOL,
            );
          },
          response: {
            type: "tool",
            id: "navigate-phone",
            name: PHONE_NAVIGATION_TOOL,
            arguments: {
              apps: ["Settings"],
              scroll: { direction: "down", count: 2 },
              return_home: true,
            },
          },
        },
        {
          expect(request) {
            const message = request.messages.findLast(({ role }) => role === "tool");
            expect(JSON.stringify(message?.content)).toContain("returnedHome");
          },
          response: {
            type: "text",
            text: "I scrolled in Settings and returned to the home screen.",
          },
        },
        ...(testText
          ? ([
              {
                expect(request) {
                  const tool = request.tools?.find(
                    ({ function: tool }) => tool.name === PHONE_NAVIGATION_TOOL,
                  );
                  expect(tool?.function.parameters).toHaveProperty("properties.replace_text");
                },
                response: {
                  type: "tool" as const,
                  id: "replace-phone-text",
                  name: PHONE_NAVIGATION_TOOL,
                  arguments: { apps: ["Text fixture"], replace_text: sample },
                },
              },
              {
                expect(request) {
                  const message = request.messages.findLast(({ role }) => role === "tool");
                  expect(JSON.stringify(message?.content)).toContain("textVerified");
                },
                response: { type: "text" as const, text: "The replacement was verified." },
              },
              {
                expect(request) {
                  expect(JSON.stringify(request.messages)).toContain("北京天坛公园");
                },
                response: {
                  type: "tool" as const,
                  id: "replace-limited-phone-text",
                  name: PHONE_NAVIGATION_TOOL,
                  arguments: {
                    apps: ["Text fixture"],
                    replace_text: "北京天坛公园",
                    return_home: true,
                  },
                },
              },
              {
                expect(request) {
                  const message = request.messages.findLast(({ role }) => role === "tool");
                  expect(JSON.stringify(message?.content)).toContain("uncertain");
                },
                response: { type: "text" as const, text: "The result is uncertain." },
              },
            ] satisfies ModelEmulatorStep[])
          : []),
      ],
    });
    onTestFinished(primary.close);
    const phoneModel = await startModelEmulator({
      modelId: "fixture-phone",
      stream: false,
      steps: [
        {
          expect(request) {
            const content = JSON.stringify(request.messages);
            expect(content.includes("image/png") && content.includes(launcher)).toBe(true);
          },
          response: { type: "text", text: 'do(action="Launch", app="Settings")' },
        },
        ...(testText
          ? ([
              {
                expect(request) {
                  expect(JSON.stringify(request.messages)).toContain("Text fixture");
                },
                response: {
                  type: "text" as const,
                  text: 'do(action="Launch", app="Text fixture")',
                },
              },
            ] satisfies ModelEmulatorStep[])
          : []),
      ],
    });
    onTestFinished(phoneModel.close);

    const bot = await rpc("bots/create", {
      name: "Phone fixture",
      notifyOnFinish: false,
    });
    await discardBotIntroRun(handles, cookie, bot.id);
    const main = await rpc("models/connect", {
      provider: primary.model.provider,
      modelId: primary.model.id,
      baseUrl: primary.baseUrl,
      apiKey: "local",
      credentialId: null,
    });
    await rpc("bots/update", {
      botId: bot.id,
      modelProvider: primary.model.provider,
      modelId: primary.model.id,
      modelCredentialId: main.id,
    });
    const phone = await rpc("models/connect", {
      provider: phoneModel.model.provider,
      modelId: phoneModel.model.id,
      baseUrl: phoneModel.baseUrl,
      apiKey: "local",
      supportsImages: true,
      credentialId: null,
      makeDefault: false,
    });
    await rpc("models/setRole", {
      role: "computer",
      primary: {
        provider: phoneModel.model.provider,
        modelId: phoneModel.model.id,
        credentialId: phone.id,
      },
    });
    expect(await emulators()).toEqual([]);
    const issue = await handles.app.request(EMULATOR_PAIRING_CODE_PATH, {
      method: "POST",
      headers,
      body: "{}",
    });
    expect(issue.status).toBe(200);
    const { code } = emulatorPairingCodeResponse.parse(await issue.json());
    const link = emulatorPairingLink(serverUrl, code);
    if (!link) throw new Error("The server did not produce a usable emulator pairing link");
    const credentialsFile = join(dataDir, "emulator-credentials.json");
    const pairing = startPhoneCommand("pair", `${link}\n`, [credentialsFile, "Test AVD"]);
    onTestFinished(pairing.stop);
    expect(await withAbort(pairing.exited, deadlineSignal(15_000))).toBe(0);
    expect((await pairing.output).length).toBe(0);
    expect((await stat(credentialsFile)).mode & 0o777).toBe(0o600);
    const { deviceId } = emulatorGatewayCredentials.parse(
      JSON.parse(await readFile(credentialsFile, "utf8")),
    );

    const gateway = startPhoneCommand(
      "gateway",
      JSON.stringify({
        credentialsFile,
        launcherPackage: launcher,
        target,
        apps: {
          Settings: "com.android.settings/.Settings",
          ...(testText && { "Text fixture": fixtureComponent }),
        },
        foregroundApps: [launcher],
      }),
    );
    onTestFinished(gateway.stop);
    await expect
      .poll(emulators, { timeout: 10_000 })
      .toEqual([{ deviceId, name: "Test AVD", connected: true, botName: null }]);
    const binding = await rpc("devices/emulatorBinding", { deviceId });
    expect(binding.state).toBe("ready");
    if (!binding.model) throw new Error("The configured Computer model is unavailable");
    expect(
      await rpc("devices/setEmulatorBinding", {
        deviceId,
        botId: bot.id,
        expectedBindingId: null,
        modelKey: binding.model.key,
      }),
    ).toEqual({ ok: true });
    const checked = await handles.app.request(
      USER_EMULATOR_CHECK_PATH.replace(":deviceId", deviceId),
      {
        method: "POST",
        headers,
        body: "{}",
      },
    );
    expect(checked.status).toBe(200);
    expect(await checked.json()).toEqual({ status: "ready" });

    adb(serial, "shell", "input", "keyevent", "KEYCODE_HOME");
    await rpc("autoReview/set", { mode: "ask" });
    const { runId } = await rpc("threads/send", {
      botId: bot.id,
      text: "Open system settings on the test phone, scroll down twice, then return home.",
      clientNonce: "android-journey",
    });
    if (!runId) throw new Error("The emulator task did not start");
    const system = asSystem(handles.prisma);
    const runStatus = async () =>
      (await system.run.findUnique({ where: { id: runId }, select: { status: true } }))?.status;
    await expect.poll(runStatus, { timeout: 15_000 }).toBe("waiting_input");
    expect(phoneModel.requests).toHaveLength(0);
    const approval = await system.message.findFirstOrThrow({
      where: { runId, role: "bot" },
      orderBy: { seq: "desc" },
      select: { id: true, blocks: true },
    });
    expect(approval.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "ask",
          detail: expect.stringContaining("Scroll: Down ×2"),
          approvalEffectId: expect.any(String),
        }),
      ]),
    );
    await rpc("threads/answer", { botId: bot.id, runId, messageId: approval.id, answer: "allow" });
    await expect.poll(runStatus, { timeout: 45_000 }).toMatch(/^(completed|failed)$/u);
    expect(await system.run.findUnique({ where: { id: runId }, select: { status: true } })).toEqual(
      { status: "completed" },
    );
    expect(
      await system.externalEffect.findMany({
        where: { runId, kind: PHONE_NAVIGATION_TOOL },
        select: { status: true, result: true },
      }),
    ).toEqual([
      {
        status: "completed",
        result: {
          status: "completed",
          visited: ["Settings"],
          scrolled: 2,
          returnedHome: true,
          applied: 4,
        },
      },
    ]);
    expect(androidForegroundApp(adb(serial, "shell", "dumpsys", "activity", "activities"))).toBe(
      launcher,
    );

    if (testText) {
      async function replaceFromChat(text: string, nonce: string, returnHome = false) {
        await rpc("threads/clear", { botId: bot.id });
        const { runId } = await rpc("threads/send", {
          botId: bot.id,
          text: `In the Text fixture, replace the focused field with this exact text${returnHome ? ", then return home" : ""}.\n${text}`,
          clientNonce: nonce,
        });
        if (!runId) throw new Error("The phone text task did not start");
        const status = async () =>
          (await system.run.findUnique({ where: { id: runId }, select: { status: true } }))?.status;
        const decisions = phoneModel.requests.length;
        await expect
          .poll(status, { timeout: 15_000 })
          .toMatch(/^(waiting_input|failed|completed)$/u);
        if ((await status()) === "failed") primary.assertComplete();
        expect(await status()).toBe("waiting_input");
        expect(phoneModel.requests).toHaveLength(decisions);
        const approval = await system.message.findFirstOrThrow({
          where: { runId, role: "bot" },
          orderBy: { seq: "desc" },
          select: { id: true, blocks: true },
        });
        expect(approval.blocks).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: "ask",
              text: expect.stringContaining("Replace text"),
              detail: expect.stringContaining(text),
            }),
          ]),
        );
        await rpc("threads/answer", {
          botId: bot.id,
          runId,
          messageId: approval.id,
          answer: "allow",
        });
        await expect.poll(status, { timeout: 30_000 }).toMatch(/^(completed|failed)$/u);
        expect(await status()).toBe("completed");
        return system.externalEffect.findFirstOrThrow({
          where: { runId, kind: PHONE_NAVIGATION_TOOL },
          select: { status: true, result: true },
        });
      }

      expect(await replaceFromChat(sample, "android-journey-text")).toEqual({
        status: "completed",
        result: {
          status: "completed",
          visited: ["Text fixture"],
          textVerified: true,
          returnedHome: false,
          applied: 2,
        },
      });
      adb(
        serial,
        "shell",
        "am",
        "start",
        "-W",
        "-S",
        "-n",
        fixtureComponent,
        "--es",
        "focus",
        "limited",
      );
      expect(await replaceFromChat("北京天坛公园", "android-journey-limited", true)).toEqual({
        status: "completed",
        result: { status: "uncertain", visited: ["Text fixture"], textVerified: false, applied: 0 },
      });
      expect(androidForegroundApp(adb(serial, "shell", "dumpsys", "activity", "activities"))).toBe(
        fixturePackage,
      );
    }
    primary.assertComplete();
    phoneModel.assertComplete();

    const removed = await handles.app.request(`${USER_DEVICE_PATH}/${deviceId}`, {
      method: "DELETE",
      headers,
    });
    expect(removed.status).toBe(204);
    expect(await withAbort(gateway.exited, deadlineSignal(10_000))).toBe(1);
    expect(await emulators()).toEqual([]);
  },
  150_000,
);

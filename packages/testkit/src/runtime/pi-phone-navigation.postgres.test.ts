import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PhoneAction } from "@rakazo/adapter-kit";
import type { UserDeviceSocket } from "@rakazo/adapters";
import {
  ComposioConnector,
  FakeComposioClient,
  hashUserDeviceToken,
  UserDeviceHub,
  UserDevices,
} from "@rakazo/adapters";
import type { EmulatorBindingView, PhoneGatewayCatalog } from "@rakazo/contracts";
import { deadlineSignal, withAbort } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import {
  acquireManualPhoneControl,
  configurePhoneBinding,
  readManualPhoneControl,
  readMessageBlocks,
  releaseManualPhoneControl,
  runAsSystem,
} from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import type { ModelEmulatorRequest, ModelEmulatorStep } from "../model-emulator.js";
import { startModelEmulator } from "../model-emulator.js";
import { asSystem } from "../system-db.js";

const databaseUrl = process.env.DATABASE_URL;
const fixtureOrigin = "http://127.0.0.1:5173";
const launcher = "com.test.launcher";
const settings = "com.test.settings";
const frame = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFVcAAAAASUVORK5CYII=",
  "base64",
);
const returnedHomeFrame = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQnFwPAAH0ASwHDP64AAAAAElFTkSuQmCC",
  "base64",
);

class TakeoverSocket extends EventEmitter implements UserDeviceSocket {
  readonly frameId = randomUUID();
  readonly actions: unknown[] = [];
  readonly checks: unknown[] = [];

  constructor(
    private readonly preview: () => Promise<void>,
    private readonly catalog?: PhoneGatewayCatalog,
  ) {
    super();
  }

  send(raw: string) {
    const message = JSON.parse(raw);
    if (message.type !== "request") return;
    if (message.request.method === "phoneCatalog") {
      this.reply(message.id, this.catalog ?? null);
      return;
    }
    if (message.request.method === "phoneCheck") {
      this.checks.push(message.request);
      this.reply(message.id, "ready");
      return;
    }
    if (message.request.method === "phonePreview") {
      void this.preview().then(() =>
        this.reply(message.id, {
          image: frame.toString("base64"),
          width: 1,
          height: 1,
          ...(message.request.interactive && { frameId: this.frameId }),
        }),
      );
      return;
    }
    if (message.request.method === "phoneManualApply") {
      expect(message.request.frameId).toBe(this.frameId);
      this.actions.push(message.request.action);
      this.reply(message.id, { status: "applied" });
      return;
    }
    expect(message.request.method).toBe("phoneControl");
    this.reply(message.id, message.request.operation);
  }

  private reply(id: string, value: unknown) {
    for (const frame of [{ value }, { done: true }])
      this.emit("message", JSON.stringify({ type: "frame", id, frame }));
  }

  ping() {}

  close() {
    this.emit("close");
  }

  terminate() {
    this.close();
  }
}

describe.skipIf(!process.env.VERIFY_DATABASE || !databaseUrl)("phone navigation from chat", () => {
  it.each([
    {
      scenario: "verifies an app launch and return home after a transient model failure",
      corrected: false,
      interrupted: null,
    },
    {
      scenario: "uses the saved phone model and switches to its backup after a bad decision",
      corrected: false,
      interrupted: null,
      phoneFallback: true,
    },
    {
      scenario: "continues a phone chat task beyond the previous 30-step limit",
      corrected: false,
      interrupted: null,
      extraTaps: 40,
    },
    {
      scenario: "keeps the successful phone result when the screenshot cannot be attached",
      corrected: false,
      interrupted: null,
      screenshotUnavailable: true,
    },
    {
      scenario: "stops before another device write when a correction arrives",
      corrected: true,
      interrupted: null,
    },
    {
      scenario: "does not repeat an interrupted launch even if the app opened",
      corrected: false,
      interrupted: "applied",
    },
    {
      scenario: "leaves an unverified interrupted launch uncertain",
      corrected: false,
      interrupted: "uncertain",
    },
    {
      scenario: "keeps approval and stops safely if a new worker cannot verify dispatch",
      corrected: false,
      interrupted: "applied",
      approval: "allow",
    },
    {
      scenario: "does not use a changed binding after an approval",
      corrected: false,
      interrupted: null,
      approval: "rebind",
    },
    {
      scenario: "blocks all device access in Never ask mode when the tool is blocked",
      corrected: false,
      interrupted: null,
      approval: "block",
    },
    {
      scenario: "asks the owner in Auto mode without calling the chat model",
      corrected: false,
      interrupted: null,
      approval: "auto",
    },
    {
      scenario: "stops the next device action when a Block rule is saved mid-task",
      corrected: false,
      interrupted: null,
      approval: "block-after-launch",
    },
    {
      scenario: "records an uncertain input when the owner stops during device dispatch",
      corrected: false,
      interrupted: null,
      stopAt: "launch",
    },
    {
      scenario: "keeps confirmed work when the owner stops during the next model decision",
      corrected: false,
      interrupted: null,
      stopAt: "model",
    },
    {
      scenario: "hands over the emulator and resumes from a new observation",
      corrected: false,
      interrupted: null,
      takeover: "resume",
    },
    {
      scenario: "ends an interrupted phone task and releases the control on request",
      corrected: false,
      interrupted: null,
      takeover: "end",
    },
    {
      scenario: "recovers an interrupted handover and posts one takeover card",
      corrected: false,
      interrupted: null,
      takeover: "recover",
    },
  ])(
    "$scenario",
    async ({
      corrected,
      interrupted,
      approval,
      takeover,
      stopAt,
      phoneFallback,
      extraTaps = 0,
      screenshotUnavailable,
    }) => {
      const actions: PhoneAction[] = [];
      const taps = Array.from({ length: extraTaps }, (_, x) => ({
        kind: "tap",
        point: { x, y: 150 },
      }));
      const pairedRuns: string[] = [];
      const controlCalls: { operation: string; generation: number }[] = [];
      let manuallyHeld = false;
      let foregroundApp = launcher;
      let beforeHome: (() => Promise<unknown>) | undefined;
      const launched = deferred<void>();
      const releaseLaunch = deferred<void>();
      const decidingHome = deferred<void>();
      const releaseDecision = deferred<void>();
      const holdSent = deferred<void>();
      const releaseHold = deferred<void>();
      const captureStarted = deferred<void>();
      const releaseCapture = deferred<void>();
      let previews = 0;
      const uncertain = Boolean(interrupted);
      const expectsDevice = approval !== "rebind" && approval !== "block";
      const recoverModel =
        !takeover &&
        !approval &&
        !corrected &&
        !interrupted &&
        !stopAt &&
        !phoneFallback &&
        !extraTaps &&
        !screenshotUnavailable;
      let observations = 0;
      const stopped = corrected || approval === "block-after-launch" || takeover === "end";
      const goal = "Open Settings on the test phone and then return home.";
      const summary = "I opened Settings and returned to the home screen.";
      const primary = await startModelEmulator({ modelId: "test-chat", steps: [] });
      const secondary = await startModelEmulator({
        modelId: "test-phone",
        stream: false,
        steps: expectsDevice
          ? [
              ...(recoverModel
                ? [
                    {
                      expect() {
                        expect(actions).toHaveLength(0);
                      },
                      response: {
                        type: "error",
                        status: 503,
                        message: "Temporary fixture failure",
                      },
                    } satisfies ModelEmulatorStep,
                    {
                      expect() {
                        expect(actions).toHaveLength(0);
                      },
                      response: { type: "text", text: 'do(action="Launch", app="Settings"' },
                    } satisfies ModelEmulatorStep,
                  ]
                : []),
              {
                expect(request) {
                  const content = JSON.stringify(request.messages);
                  expect(content).toContain("image/png");
                  expect(content).toContain(goal);
                  expect(content).toContain(launcher);
                  if (recoverModel)
                    expect(content).toContain("previous response could not be read");
                  if (phoneFallback) {
                    expect(observations).toBe(2);
                    expect(actions).toHaveLength(0);
                  }
                },
                response: { type: "text", text: 'do(action="Launch", app="Settings")' },
              },
              ...taps.map(({ point }) => ({
                expect() {
                  expect(actions).toHaveLength(point.x + 1);
                },
                response: {
                  type: "text" as const,
                  text: `do(action="Tap", element=[${point.x}, ${point.y}])`,
                },
              })),
              ...(takeover
                ? [
                    {
                      expect(request) {
                        expect(JSON.stringify(request.messages)).toContain(settings);
                      },
                      response: {
                        type: "text",
                        text: 'do(action="Take_over", message="Human input is required")',
                      },
                    } satisfies ModelEmulatorStep,
                  ]
                : []),
              ...(!uncertain && takeover !== "end" && stopAt !== "launch"
                ? [
                    {
                      async expect(request: ModelEmulatorRequest) {
                        expect(JSON.stringify(request.messages)).toContain(settings);
                        if (takeover) expect(controlCalls.at(-1)?.operation).toBe("release");
                        await beforeHome?.();
                      },
                      response: { type: "text" as const, text: 'do(action="Home")' },
                    },
                  ]
                : []),
              ...(!stopped && !uncertain && !stopAt
                ? ([
                    {
                      expect(request) {
                        expect(JSON.stringify(request.messages)).toContain(launcher);
                      },
                      response: {
                        type: "text",
                        text: `finish(message=${JSON.stringify(summary)})`,
                      },
                    },
                    {
                      expect(request) {
                        expect(JSON.stringify(request.messages)).toContain(summary);
                      },
                      response: {
                        type: "text",
                        text: `finish(message=${JSON.stringify(summary)})`,
                      },
                    },
                  ] satisfies ModelEmulatorStep[])
                : []),
            ]
          : [],
      });
      const brokenPhone = phoneFallback
        ? await startModelEmulator({
            modelId: "test-phone-broken",
            stream: false,
            steps: [1, 2].map((observation) => ({
              expect(request) {
                expect(observations).toBe(observation);
                expect(actions).toHaveLength(0);
                const content = JSON.stringify(request.messages);
                expect(content).toContain(goal);
                if (observation === 2)
                  expect(content).toContain("previous response could not be read");
              },
              response: { type: "text", text: 'do(action="Launch", app="Settings"' },
            })),
          })
        : undefined;
      const dataDir = await mkdtemp(path.join(tmpdir(), "rakazo-phone-chat-"));
      let stop: (() => Promise<void>) | undefined;
      let hub: UserDeviceHub | undefined;
      let controlTransport: UserDevices | undefined;
      let takeoverSocket: TakeoverSocket | undefined;
      let stopThreadRuns: (() => Promise<unknown>) | undefined;
      try {
        const { createApp } = await import("@rakazo/api/app");
        const handles = await createApp({
          databaseUrl: databaseUrl!,
          realtimeDatabaseUrl: databaseUrl!,
          authUrl: fixtureOrigin,
          webOrigin: fixtureOrigin,
          dataDir,
          sandboxProvider: "fake",
          agentRuntime: "pi",
          wakeupDriver: "memory",
          signupsEnabled: "true",
          mcpAllowPrivateEndpoint: true,
          composio: new ComposioConnector({ client: new FakeComposioClient() }),
          encryptionKey: "phone-navigation-offline-test-encryption-key",
          ...(screenshotUnavailable && { maxUploadSizeBytes: 1 }),
          userDevices: {
            connected: async () => null,
            list: async () => [],
            pairedSince: async () => null,
            request: async function* () {},
            async emulatorCatalog(userId, deviceId, signal) {
              return (await controlTransport?.emulatorCatalog(userId, deviceId, signal)) ?? null;
            },
            async phoneTakeoverPreview(scope, signal) {
              return (await controlTransport?.phoneTakeoverPreview(scope, signal)) ?? null;
            },
            async phoneTakeoverApply(scope, signal) {
              return (
                (await controlTransport?.phoneTakeoverApply(scope, signal)) ?? { status: "unknown" }
              );
            },
            async setPhoneManualControl(target, operation, signal) {
              const ack = await controlTransport?.setPhoneManualControl(target, operation, signal);
              if (!ack) return false;
              controlCalls.push({ generation: target.generation, operation });
              manuallyHeld = operation === "hold";
              if (takeover === "recover" && controlCalls.length === 1) {
                holdSent.resolve();
                await releaseHold.promise;
              }
              return true;
            },
            phoneDevice(scope) {
              expect(scope.control).not.toHaveProperty("bindingId");
              if (extraTaps)
                expect(Date.parse(scope.control.expiresAt) - Date.now()).toBeGreaterThan(
                  7 * 60_000,
                );
              pairedRuns.push(scope.control.runId);
              return {
                async observe() {
                  expect(manuallyHeld).toBe(false);
                  observations++;
                  return {
                    frameId: randomUUID(),
                    foregroundApp,
                    image: actions.at(-1)?.kind === "home" ? returnedHomeFrame : frame,
                    mimeType: "image/png",
                    width: 1,
                    height: 1,
                    capturedAt: new Date().toISOString(),
                  };
                },
                async act(_frameId, action) {
                  expect(manuallyHeld).toBe(false);
                  actions.push(action);
                  if (action.kind === "launchApp" && (interrupted || stopAt === "launch")) {
                    if (interrupted === "applied") foregroundApp = settings;
                    launched.resolve();
                    await releaseLaunch.promise;
                    return { status: "unknown" };
                  }
                  if (action.kind === "launchApp") foregroundApp = settings;
                  if (action.kind === "home") foregroundApp = launcher;
                  return { status: "applied" };
                },
              };
            },
          },
        });
        stop = handles.stop;
        const signup = await handles.app.request("/api/auth/sign-up/email", {
          method: "POST",
          headers: { "content-type": "application/json", origin: fixtureOrigin },
          body: JSON.stringify({
            email: `phone-nav-${randomUUID()}@rakazo.test`,
            password: "password12",
            name: "Phone fixture",
          }),
        });
        expect(signup.ok).toBe(true);
        const cookie = sessionCookieHeader(signup);
        async function rpc<T>(procedure: string, input: unknown) {
          const response = await handles.app.request(`/rpc/${procedure}`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie, origin: fixtureOrigin },
            body: JSON.stringify({ json: input }),
          });
          const body = (await response.json()) as { json: T; error?: { message: string } };
          if (!response.ok || body.error) throw new Error(`${procedure}: ${JSON.stringify(body)}`);
          return body.json;
        }
        const main = await rpc<{ id: string }>("models/connect", {
          provider: primary.model.provider,
          modelId: primary.model.id,
          baseUrl: primary.baseUrl,
          apiKey: "local",
          credentialId: null,
        });
        if (approval === "auto")
          await rpc("models/setRole", {
            role: "approval",
            primary: {
              provider: primary.model.provider,
              modelId: primary.model.id,
              credentialId: main.id,
            },
          });
        const phone = await rpc<{ id: string }>("models/connect", {
          provider: secondary.model.provider,
          modelId: secondary.model.id,
          baseUrl: secondary.baseUrl,
          apiKey: "local",
          supportsImages: true,
          credentialId: null,
          makeDefault: false,
        });
        await rpc("models/setRole", {
          role: "computer",
          primary: {
            provider: secondary.model.provider,
            modelId: secondary.model.id,
            credentialId: phone.id,
          },
        });
        const bot = await rpc<{ id: string; name: string }>("bots/create", {
          name: "Phone fixture",
          title: "",
          description: "",
          instructions: "Complete the task.",
          notifyOnFinish: false,
        });
        await discardBotIntroRun(handles, cookie, bot.id);
        stopThreadRuns = () => rpc("threads/stop", { botId: bot.id });
        await rpc("bots/update", {
          botId: bot.id,
          modelProvider: primary.model.provider,
          modelId: primary.model.id,
          modelCredentialId: main.id,
        });
        const system = asSystem(handles.prisma);
        const identity = await system.bot.findUniqueOrThrow({
          where: { id: bot.id },
          select: { spaceId: true, userId: true },
        });
        const device = await system.userDevice.create({
          data: {
            userId: identity.userId,
            name: "Test emulator",
            kind: "emulator",
            platform: "emulator",
            tokenHash: hashUserDeviceToken(randomUUID()),
          },
        });
        const configuration = {
          botId: bot.id,
          deviceId: device.id,
          credentialId: phone.id,
          modelId: secondary.model.id,
          apps: [{ name: "Settings", packageName: settings }],
          launcherPackage: launcher,
        };
        let binding =
          takeover === "resume" ? null : await configurePhoneBinding(system, configuration);
        if (binding) {
          expect(await configurePhoneBinding(system, configuration)).toEqual(binding);
        }
        if (brokenPhone) {
          const phonePrimary = {
            provider: brokenPhone.model.provider,
            modelId: brokenPhone.model.id,
            credentialId: (
              await rpc<{ id: string }>("models/connect", {
                provider: brokenPhone.model.provider,
                modelId: brokenPhone.model.id,
                baseUrl: brokenPhone.baseUrl,
                apiKey: "local",
                supportsImages: true,
                credentialId: null,
                makeDefault: false,
              })
            ).id,
          };
          const phoneBackup = {
            provider: secondary.model.provider,
            modelId: secondary.model.id,
            credentialId: phone.id,
          };
          await rpc("models/setRole", {
            role: "phone",
            primary: phonePrimary,
            backups: [phoneBackup],
          });
          expect(await rpc("models/role", { role: "phone" })).toMatchObject({
            primary: phonePrimary,
            backups: [phoneBackup],
          });
        }
        if (takeover) {
          hub = new UserDeviceHub({ prisma: handles.prisma, address: fixtureOrigin });
          controlTransport = new UserDevices({
            prisma: handles.prisma,
            forwardSecret: "test-forwarding-secret",
            hub,
          });
          const emulator = {
            deviceId: device.id,
            name: device.name,
            botName: takeover === "resume" ? null : bot.name,
          };
          expect(await controlTransport.listEmulators(identity.userId)).toEqual([
            { ...emulator, connected: false },
          ]);
          const checkSignal = new AbortController().signal;
          await expect(
            controlTransport.checkEmulator(identity.userId, device.id, checkSignal),
          ).resolves.toBe(takeover === "resume" ? "not_bound" : "offline");
          takeoverSocket = new TakeoverSocket(
            async () => {
              previews++;
              if (takeover === "resume" && previews === 3) {
                captureStarted.resolve();
                await releaseCapture.promise;
              }
            },
            takeover === "resume"
              ? { apps: configuration.apps, launcherPackage: launcher }
              : undefined,
          );
          await hub.attach({ ...device, emulator: true }, takeoverSocket);
          if (takeover === "resume") {
            const candidate = { deviceId: device.id };
            const setup = await rpc<EmulatorBindingView>("devices/emulatorBinding", candidate);
            expect(setup).toMatchObject({
              state: "ready",
              bindingId: null,
              bots: expect.arrayContaining([{ id: bot.id, name: bot.name }]),
            });
            const set = {
              ...candidate,
              botId: bot.id,
              expectedBindingId: null,
              modelKey: setup.model?.key,
            };
            await expect(
              rpc("devices/setEmulatorBinding", { ...set, botId: "unrelated-bot" }),
            ).rejects.toThrow("Choose one of your bots");
            await expect(rpc("devices/setEmulatorBinding", set)).resolves.toEqual({ ok: true });
            const projection = await rpc<EmulatorBindingView>("devices/emulatorBindingForBot", {
              botId: bot.id,
            });
            expect(projection.appNames).toEqual(configuration.apps.map(({ name }) => name));
            await expect(
              acquireManualPhoneControl(system, device.id, identity.userId, {
                bindingId: randomUUID(),
              }),
            ).resolves.toBeUndefined();
            const snapshot = await acquireManualPhoneControl(system, device.id, identity.userId, {
              bindingId: projection.bindingId!,
            });
            expect(snapshot).toBeDefined();
            await expect(
              acquireManualPhoneControl(system, device.id, identity.userId, {
                bindingId: projection.bindingId!,
              }),
            ).resolves.toBeUndefined();
            // Simulate a closed app whose last release never reached the server.
            await system.phoneControlLease.update({
              where: { deviceId: device.id },
              data: { expiresAt: new Date(0) },
            });
            await expect(
              readManualPhoneControl(system, device.id, identity.userId, snapshot!.generation),
            ).resolves.toBeUndefined();
            const next = await acquireManualPhoneControl(system, device.id, identity.userId, {
              bindingId: projection.bindingId!,
            });
            expect(next!.generation).toBeGreaterThan(snapshot!.generation);
            expect(
              (await releaseManualPhoneControl(system, snapshot!, snapshot!.generation)).count,
            ).toBe(0);
            await releaseManualPhoneControl(system, next!, next!.generation);
            const afterBind = await rpc<EmulatorBindingView>("devices/emulatorBinding", candidate);
            expect(afterBind).toMatchObject({
              state: "ready",
              botId: bot.id,
              bindingId: expect.any(String),
            });
            expect(await rpc("devices/setEmulatorBinding", set)).toEqual({ ok: true });
            // A bot works its phone or its owner's computer, never both: binding the phone
            // turns the computer off, and no later save turns it back on.
            const storedTools = async () =>
              (
                await system.bot.findUniqueOrThrow({
                  where: { id: bot.id },
                  select: { disabledBuiltinTools: true },
                })
              ).disabledBuiltinTools;
            expect(await storedTools()).toEqual(expect.arrayContaining(["user_computer_shell"]));
            await rpc("bots/update", { botId: bot.id, disabledBuiltinTools: [] });
            expect(await storedTools()).toEqual(expect.arrayContaining(["user_computer_shell"]));
            binding = { botId: bot.id, spaceId: identity.spaceId, bindingId: afterBind.bindingId! };
            expect(
              await system.phoneBinding.findUnique({ where: { deviceId: device.id } }),
            ).toMatchObject({
              id: binding.bindingId,
              credentialId: phone.id,
              modelId: secondary.model.id,
              apps: configuration.apps,
            });
          }
          expect(await controlTransport.listEmulators(identity.userId)).toEqual([
            { ...emulator, botName: bot.name, connected: true },
          ]);
          expect(await controlTransport.listEmulators("unrelated-viewer")).toEqual([]);
          await expect(
            controlTransport.checkEmulator("unrelated-viewer", device.id, checkSignal),
          ).resolves.toBeNull();
          await expect(
            controlTransport.checkEmulator(identity.userId, device.id, checkSignal),
          ).resolves.toBe("ready");
          expect(takeoverSocket.checks).toEqual([{ ...binding, method: "phoneCheck" }]);
        }
        const asks = approval === "allow" || approval === "rebind" || approval === "auto";
        await rpc("autoReview/set", {
          mode: approval === "auto" ? "auto" : asks ? "ask" : "never",
        });
        const block = () =>
          rpc("approvalRules/set", {
            effect: "deny",
            matchKind: "tool",
            matchValue: "phone_task",
          });
        if (approval === "block") await block();
        if (approval === "block-after-launch") beforeHome = block;
        if (stopAt === "model")
          beforeHome = async () => {
            decidingHome.resolve();
            await releaseDecision.promise;
          };
        if (corrected)
          beforeHome = () =>
            rpc("threads/send", {
              botId: bot.id,
              text: "Leave Settings open.",
              clientNonce: "correct-test-phone-chat",
            });
        const { runId } = await rpc<{ runId: string }>("threads/send", {
          botId: bot.id,
          text: goal,
          clientNonce: "test-phone-chat",
        });
        const waitForRun = (status: string) =>
          expect
            .poll(
              async () =>
                (await system.run.findUnique({ where: { id: runId }, select: { status: true } }))
                  ?.status,
              { timeout: 15_000 },
            )
            .toBe(status);
        if (asks) {
          await waitForRun("waiting_input");
          if (takeover === "resume" && binding) {
            await expect(
              rpc("devices/setEmulatorBinding", {
                deviceId: device.id,
                expectedBindingId: binding.bindingId,
                botId: null,
              }),
            ).rejects.toThrow("Finish the phone task or return control");
          }
          expect(pairedRuns).toEqual([]);
          expect(secondary.requests).toHaveLength(0);
          const card = await system.message.findFirstOrThrow({
            where: { runId, role: "bot" },
            orderBy: { seq: "desc" },
            select: { id: true, blocks: true },
          });
          expect(card.blocks).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                kind: "ask",
                detail: expect.stringContaining("Settings"),
                approvalEffectId: expect.any(String),
              }),
            ]),
          );
          if (approval === "rebind") {
            if (!binding) throw new Error("Missing the initial phone binding");
            const changed = await configurePhoneBinding(system, {
              ...configuration,
              apps: [{ name: "Settings", packageName: "com.test.other" }],
            });
            expect(changed.bindingId).not.toBe(binding.bindingId);
          }
          await rpc("threads/answer", {
            botId: bot.id,
            runId,
            messageId: card.id,
            answer: "allow",
          });
        }
        if (takeover === "recover") {
          await withAbort(holdSent.promise, AbortSignal.timeout(10_000));
          await system.run.update({ where: { id: runId }, data: { leaseExpiresAt: new Date(0) } });
          await runAsSystem("recover the interrupted phone takeover test", () =>
            handles.executor.continueRun(runId, "phone-handoff-recovery-test"),
          );
          releaseHold.resolve();
        }
        if (takeover) {
          await waitForRun("waiting_input");
          expect(manuallyHeld).toBe(true);
          expect(actions).toEqual([{ kind: "launchApp", app: "Settings" }]);
          expect(
            await acquireManualPhoneControl(system, device.id, identity.userId),
          ).toBeUndefined();
          const card = await system.message.findFirstOrThrow({
            where: { runId, role: "bot" },
            orderBy: { seq: "desc" },
            select: { id: true, blocks: true },
          });
          expect(card.blocks).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ kind: "ask", phoneTakeover: true, status: "pending" }),
            ]),
          );
          const effect = await system.externalEffect.findFirstOrThrow({
            where: { runId, kind: "phone_takeover", status: "intended" },
          });
          const input = { runId, approvalEffectId: effect.id };
          expect(
            await controlTransport!.phoneTakeoverPreview(
              { ...input, ...identity, userId: "unrelated-viewer" },
              AbortSignal.timeout(3_000),
            ),
          ).toBeNull();
          expect(
            await controlTransport!.phoneTakeoverPreview(
              { ...input, ...identity, spaceId: "unrelated-space" },
              AbortSignal.timeout(3_000),
            ),
          ).toBeNull();
          expect(previews).toBe(0);
          expect(await rpc("threads/phoneTakeoverPreview", input)).toEqual({
            image: frame.toString("base64"),
            width: 1,
            height: 1,
          });
          let capture: Promise<unknown> | undefined;
          const manualInput = {
            ...input,
            frameId: takeoverSocket!.frameId,
            action: { kind: "back" },
          } as const;
          const denied = { status: "not_applied", reason: "not_authorized" };
          if (takeover === "resume") {
            expect(
              await rpc("threads/phoneTakeoverPreview", { ...input, interactive: true }),
            ).toMatchObject({
              frameId: manualInput.frameId,
            });
            for (const invalidScope of [
              { userId: "unrelated-viewer" },
              { spaceId: "unrelated-space" },
            ]) {
              expect(
                await controlTransport!.phoneTakeoverApply(
                  { ...manualInput, ...identity, ...invalidScope },
                  AbortSignal.timeout(3_000),
                ),
              ).toEqual(denied);
            }
            expect(takeoverSocket!.actions).toEqual([]);
            expect(await rpc("threads/phoneTakeoverApply", manualInput)).toEqual({
              status: "applied",
            });
            expect(takeoverSocket!.actions).toEqual([manualInput.action]);
            capture = rpc("threads/phoneTakeoverPreview", input);
            await withAbort(captureStarted.promise, AbortSignal.timeout(3_000));
          }
          await rpc("threads/answer", {
            botId: bot.id,
            runId,
            messageId: card.id,
            answer: takeover === "end" ? "deny" : "allow",
          });
          releaseCapture.resolve();
          if (capture) await expect(capture).resolves.toBeNull();
          expect(await rpc("threads/phoneTakeoverPreview", input)).toBeNull();
          expect(await rpc("threads/phoneTakeoverApply", manualInput)).toEqual(denied);
          expect(takeoverSocket!.actions).toEqual(
            takeover === "resume" ? [manualInput.action] : [],
          );
          expect(previews).toBe(takeover === "resume" ? 3 : 1);
        }
        if (stopAt) {
          const duringLaunch = stopAt === "launch";
          await withAbort(
            duringLaunch ? launched.promise : decidingHome.promise,
            deadlineSignal(10_000),
          );
          expect(
            await system.phoneControlLease.findUnique({ where: { deviceId: device.id } }),
          ).toMatchObject({ holder: "run", runId });
          await rpc("threads/stop", { botId: bot.id });
          expect(
            await system.phoneControlLease.findUnique({ where: { deviceId: device.id } }),
          ).toMatchObject({ holder: "idle", runId: null });
          await rpc("threads/stop", { botId: bot.id });
          releaseLaunch.resolve();
          releaseDecision.resolve();
          await withAbort(handles.awaitIdle?.() ?? Promise.resolve(), deadlineSignal(10_000));
          await waitForRun("cancelled");
          expect(actions).toEqual([{ kind: "launchApp", app: "Settings" }]);
          expect(
            await system.externalEffect.findMany({
              where: { runId, kind: "phone_task" },
              select: { status: true, result: true },
            }),
          ).toEqual([
            {
              status: "completed",
              result: duringLaunch
                ? { status: "uncertain", applied: 0, verified: 0 }
                : { status: "stopped", applied: 1, verified: 0 },
            },
          ]);
          const notes = await system.message.findMany({
            where: {
              threadId: (await system.run.findUniqueOrThrow({ where: { id: runId } })).threadId,
              role: "system",
            },
            select: { blocks: true },
          });
          const phoneNotes = notes.filter(({ blocks }) =>
            JSON.stringify(blocks).includes("Phone task stopped"),
          );
          expect(phoneNotes).toHaveLength(1);
          expect(phoneNotes[0]?.blocks).toEqual([
            expect.objectContaining({
              kind: "meta",
              phoneStop: { applied: duringLaunch ? 0 : 1, uncertain: duringLaunch },
            }),
          ]);
          expect(JSON.stringify(phoneNotes[0])).toContain(
            duringLaunch ? "The outcome of the last action is uncertain" : "acknowledged 1 action",
          );
          primary.assertComplete();
          secondary.assertComplete();
          return;
        }
        if (interrupted) {
          await withAbort(launched.promise, AbortSignal.timeout(10_000));
          const effect = await system.externalEffect.findFirstOrThrow({
            where: { runId, kind: "phone_task" },
          });
          expect(effect).toMatchObject({
            status: "executing",
            result: { progress: { pending: "dispatching", verified: 0, applied: 0 } },
          });
          await system.run.update({
            where: { id: runId },
            data: { leaseExpiresAt: new Date(0) },
          });
          await runAsSystem("recover the interrupted phone test run", () =>
            handles.executor.continueRun(runId, "phone-recovery-test"),
          );
          releaseLaunch.resolve();
        }
        await waitForRun(approval === "rebind" ? "failed" : "completed");
        primary.assertComplete();
        secondary.assertComplete();
        brokenPhone?.assertComplete();
        expect(pairedRuns).toEqual(
          !expectsDevice
            ? []
            : interrupted || (takeover && takeover !== "end")
              ? [runId, runId]
              : [runId],
        );
        if (takeover) {
          expect(manuallyHeld).toBe(false);
          const generation = controlCalls[0]?.generation;
          expect(controlCalls).toEqual([
            { operation: "hold", generation },
            ...(takeover === "recover" ? [{ operation: "hold", generation }] : []),
            { operation: "release", generation },
          ]);
          expect(
            await system.externalEffect.count({ where: { runId, kind: "phone_takeover" } }),
          ).toBe(1);
          expect(
            await system.phoneControlLease.findUnique({ where: { deviceId: device.id } }),
          ).toMatchObject({
            holder: "idle",
          });
        }
        if (!expectsDevice) {
          expect(actions).toEqual([]);
          return;
        }
        expect(actions).toEqual([
          { kind: "launchApp", app: "Settings" },
          ...taps,
          ...(!stopped && !uncertain ? [{ kind: "home" }] : []),
        ]);
        const effects = await system.externalEffect.findMany({
          where: { runId, kind: "phone_task" },
        });
        expect(effects).toMatchObject([
          {
            status: "completed",
            result: stopped
              ? { status: "stopped", applied: 1 }
              : uncertain
                ? { status: "uncertain", applied: 0 }
                : {
                    status: "completed",
                    summary,
                    applied: 2 + extraTaps,
                  },
          },
        ]);
        if (extraTaps) {
          const artifact = await system.artifact.findFirstOrThrow({ where: { runId } });
          expect(artifact).toMatchObject({
            memberUserId: identity.userId,
            mimeType: "image/png",
          });
          expect(await system.artifact.count({ where: { runId } })).toBe(1);
          const replies = await system.message.findMany({ where: { runId, role: "bot" } });
          expect(replies.map((message) => readMessageBlocks(message).blocks)).toContainEqual([
            { kind: "text", text: summary },
            { kind: "image", artifactId: artifact.id, name: artifact.name, mimeType: "image/png" },
          ]);
          const downloaded = await rpc<{ contentBase64: string }>("artifacts/getById", {
            artifactId: artifact.id,
          });
          expect(downloaded.contentBase64).toBe(returnedHomeFrame.toString("base64"));
          expect(
            await system.phoneControlLease.findUnique({ where: { deviceId: device.id } }),
          ).toMatchObject({ holder: "idle" });

          const otherSignup = await handles.app.request("/api/auth/sign-up/email", {
            method: "POST",
            headers: { "content-type": "application/json", origin: fixtureOrigin },
            body: JSON.stringify({
              email: `phone-viewer-${randomUUID()}@rakazo.test`,
              password: "password12",
              name: "Another space member",
            }),
          });
          expect(otherSignup.ok).toBe(true);
          const { user } = (await otherSignup.json()) as { user: { id: string } };
          const { organizationId } = await system.space.findUniqueOrThrow({
            where: { id: identity.spaceId },
            select: { organizationId: true },
          });
          const member = { organizationId, userId: user.id, role: "member", createdAt: new Date() };
          await system.member.create({ data: { id: randomUUID(), ...member } });
          await system.spaceMember.upsert({
            where: { spaceId_userId: { spaceId: identity.spaceId, userId: user.id } },
            create: { id: randomUUID(), spaceId: identity.spaceId, ...member },
            update: {},
          });
          const denied = await handles.app.request("/rpc/artifacts/getById", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: sessionCookieHeader(otherSignup),
              origin: fixtureOrigin,
              "x-rakazo-space-id": identity.spaceId,
            },
            body: JSON.stringify({ json: { artifactId: artifact.id } }),
          });
          expect(denied.status).toBe(404);
        }
        if (screenshotUnavailable) {
          expect(effects[0]?.result).toMatchObject({
            status: "completed",
            screenshotUnavailable: true,
          });
          expect(await system.artifact.count({ where: { runId } })).toBe(0);
        }
        if (takeover === "resume") {
          const other = await rpc<{ id: string }>("bots/create", {
            name: "Other phone task",
            title: "",
            description: "",
            instructions: "Complete the task.",
            notifyOnFinish: false,
          });
          await discardBotIntroRun(handles, cookie, other.id);
          const request = { deviceId: device.id };
          const view = await rpc<EmulatorBindingView>("devices/emulatorBinding", request);
          await expect(
            rpc("devices/setEmulatorBinding", {
              ...request,
              botId: other.id,
              expectedBindingId: view.bindingId,
              modelKey: view.model?.key,
            }),
          ).resolves.toEqual({ ok: true });
          const moved = await rpc<EmulatorBindingView>("devices/emulatorBinding", request);
          expect(moved.botId).toBe(other.id);
          expect(moved.bindingId).not.toBe(view.bindingId);
          await expect(
            rpc("devices/setEmulatorBinding", {
              ...request,
              botId: null,
              expectedBindingId: view.bindingId,
            }),
          ).rejects.toThrow("The binding changed");
          await expect(
            rpc("devices/setEmulatorBinding", {
              ...request,
              botId: null,
              expectedBindingId: moved.bindingId,
            }),
          ).resolves.toEqual({ ok: true });
          expect(
            await system.phoneBinding.findUnique({ where: { deviceId: device.id } }),
          ).toBeNull();
        }
      } finally {
        releaseLaunch.resolve();
        releaseDecision.resolve();
        releaseHold.resolve();
        releaseCapture.resolve();
        try {
          // The cases share one database: a run left queued here would be taken up by every later
          // case's app, and a case that waits for the app to settle would wait for its turns.
          await stopThreadRuns?.();
          await hub?.close();
          await stop?.();
        } finally {
          await Promise.all([primary.close(), secondary.close(), brokenPhone?.close()]);
          await rm(dataDir, { recursive: true, force: true });
        }
      }
    },
    35_000,
  );
});

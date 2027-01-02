import type { PhoneAction, PhoneActionResult } from "@rakazo/adapter-kit";
import {
  phoneGatewayCatalog,
  phoneTakeoverAction,
  phoneTakeoverScreenFrame,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import type {
  PhoneDeviceBinding,
  PhoneDeviceRequest,
} from "../../../devices/transport/phone-device-protocol.js";
import { phoneDeviceFrame } from "../../../devices/transport/phone-device-protocol.js";
import type { AdbRunner, AndroidEmulatorTarget } from "./adb.js";
import { createAndroidEmulatorDevice } from "./device.js";
import type { DisplayInput } from "./display-stream.js";
import type { LocationProvider, Spawn } from "./mock-location.js";
import { checkAndroidEmulator } from "./probe.js";
import { PHONE_TEXT_FIXTURE_COMPONENT } from "./text-fixture.js";

type AndroidGatewayOptions = (
  | { binding: PhoneDeviceBinding; launcherPackage?: never }
  | { binding?: never; launcherPackage: string }
) & {
  target: AndroidEmulatorTarget;
  apps: Readonly<Record<string, string>>;
  /** Approved launcher and other supporting Android packages. */
  foregroundApps: readonly string[];
  adb?: AdbRunner;
  spawn?: Spawn;
};

type RunControl = {
  mode: "run";
  generation: number;
  scope: string;
  runId: string;
  runFence: number;
  expiresAt: number;
};
type ManualControl = { mode: "manual"; generation: number; scope: string };
type InputControl = RunControl | ManualControl;
type Control = InputControl | { mode: "released"; generation: number; scope?: string };

const MANUAL_FRAME_LIFETIME_MS = 30_000;

class PhoneGatewayRefusal extends ClientError {}

function refused(
  reason: Extract<PhoneActionResult, { status: "not_applied" }>["reason"],
): PhoneActionResult {
  return { status: "not_applied", reason };
}

function bindingScope({ spaceId, botId, bindingId }: PhoneDeviceBinding) {
  return JSON.stringify([spaceId, botId, bindingId]);
}

export function createAndroidEmulatorGateway(options: AndroidGatewayOptions) {
  const fixedScope = options.binding && bindingScope(options.binding);
  const catalog = options.binding
    ? null
    : phoneGatewayCatalog.parse({
        launcherPackage: options.launcherPackage,
        apps: Object.entries(options.apps).map(([name, component]) => ({
          name,
          packageName: component.split("/", 1)[0],
          ...(component === PHONE_TEXT_FIXTURE_COMPONENT && { textInput: true }),
        })),
      });
  const apps = catalog
    ? Object.fromEntries(
        Object.entries(options.apps).map(([name, component]) => [name.trim(), component]),
      )
    : options.apps;
  const target = { ...options.target };
  let control: Control = { mode: "released", generation: 0 };
  /** Runs whose reported location is already on the phone. */
  const placed = new WeakSet<RunControl>();
  let provider: LocationProvider | undefined;
  let locationPlaced = false;
  let controlLifetime = new AbortController();
  let applying: { control: InputControl; validUntil?: number; anyApp?: boolean } | undefined;
  let active: Promise<void> | undefined;
  let checking = false;
  let last:
    | {
        frameId: string;
        control: InputControl;
        connection: symbol;
        approvalEffectId?: string;
        validUntil?: number;
        /** Set for the owner's manual projection, which has no run and may show any app. */
        anyApp?: boolean;
      }
    | undefined;
  let displayInput: { input: DisplayInput; lease: Control; connection: symbol } | undefined;
  const foregroundApps = new Set([
    ...options.foregroundApps,
    ...(catalog ? [catalog.launcherPackage] : []),
    ...Object.values(apps).map((component) => component.split("/", 1)[0]!),
  ]);
  const device = createAndroidEmulatorDevice({
    target,
    apps,
    adb: options.adb,
    spawn: options.spawn,
    checkObservation(foregroundApp) {
      if (!foregroundApps.has(foregroundApp))
        throw new PhoneGatewayRefusal("FORBIDDEN", "The current app is outside the phone binding");
    },
    authorize: ({ foregroundApp, action }) =>
      applying !== undefined &&
      current(applying.control) &&
      (applying.validUntil === undefined || applying.validUntil > performance.now()) &&
      // The owner's own hold may touch any app; a run's takeover stays inside the binding.
      (applying.anyApp === true || foregroundApps.has(foregroundApp)) &&
      (action.kind !== "tap" || action.reviewHint === undefined),
  });

  function current(lease: InputControl) {
    return control === lease && (lease.mode === "manual" || lease.expiresAt > Date.now());
  }

  function changeControl(next: Control) {
    controlLifetime.abort();
    controlLifetime = new AbortController();
    control = next;
    last = undefined;
    // The provider's last fix stays on the phone; only its updates end with this control.
    provider?.stop();
    provider = undefined;
  }

  async function onDevice<T>(operation: () => Promise<T>) {
    let settle!: () => void;
    active = new Promise<void>((resolve) => {
      settle = resolve;
    });
    try {
      return await operation();
    } finally {
      active = undefined;
      settle();
    }
  }

  async function manualControl(
    request: Extract<PhoneDeviceRequest, { method: "phoneControl" }>,
    scope: string,
    signal: AbortSignal,
  ) {
    const mode = request.operation === "hold" ? "manual" : "released";
    if (
      request.generation < control.generation ||
      (request.generation === control.generation &&
        (control.scope !== scope ||
          control.mode === "run" ||
          (control.mode === "released" && mode === "manual")))
    )
      throw new PhoneGatewayRefusal("CONFLICT", "Phone control has already changed");
    if (
      control.generation !== request.generation ||
      control.mode !== mode ||
      control.scope !== scope
    )
      changeControl({ mode, generation: request.generation, scope });
    // No new device work starts under this generation. An action already sent must settle
    // before the emulator window can be handed to the person.
    await active;
    signal.throwIfAborted();
    if (
      control.mode !== mode ||
      control.generation !== request.generation ||
      control.scope !== scope
    )
      throw new PhoneGatewayRefusal("CONFLICT", "Phone control changed during handoff");
    return request.operation;
  }

  async function applyObserved(
    frameId: string,
    action: PhoneAction,
    lease: InputControl,
    connection: symbol,
    signal: AbortSignal,
    approvalEffectId?: string,
  ) {
    if (active) return refused("busy");
    if (
      last?.frameId !== frameId ||
      last.control !== lease ||
      last.connection !== connection ||
      last.approvalEffectId !== approvalEffectId ||
      (last.validUntil !== undefined && last.validUntil <= performance.now())
    )
      return refused("stale_frame");
    const { validUntil, anyApp } = last;
    return onDevice(async () => {
      last = undefined;
      applying = { control: lease, validUntil, anyApp };
      try {
        return await device.act(frameId, action, signal);
      } finally {
        applying = undefined;
      }
    });
  }

  return async function handle(
    request: PhoneDeviceRequest,
    signal: AbortSignal,
    connection: symbol,
  ) {
    signal.throwIfAborted();
    if (request.method === "phoneCatalog") return catalog;
    const scope = bindingScope(request);
    const matches = fixedScope === undefined || scope === fixedScope;
    if (request.method === "phoneCheck") {
      if (!matches) return "binding_changed";
      if (checking) return "busy";
      checking = true;
      try {
        return await checkAndroidEmulator(target, signal, options.adb);
      } finally {
        checking = false;
      }
    }
    if (!matches) {
      if (request.method === "phoneApply" || request.method === "phoneManualApply")
        return refused("not_authorized");
      throw new PhoneGatewayRefusal("FORBIDDEN", "The phone is not bound to this bot and space");
    }
    if (request.method === "phoneLive" || request.method === "phoneDisplayStream") {
      const lease = control;
      const currentManual = () => {
        return (
          control === lease &&
          lease.mode === "manual" &&
          lease.scope === scope &&
          lease.generation === request.generation
        );
      };
      const canControl = () => request.generation !== undefined && currentManual();
      if (request.generation !== undefined && !currentManual())
        throw new PhoneGatewayRefusal("CONFLICT", "Phone control has already changed");
      const lifetime =
        request.generation === undefined
          ? signal
          : AbortSignal.any([signal, controlLifetime.signal]);
      if (request.method === "phoneDisplayStream") {
        const { displayStream } = await import("./display-stream.js");
        let bound: DisplayInput | undefined;
        return displayStream(
          target,
          lifetime,
          (input) => {
            if (input) displayInput = { input, lease, connection };
            else if (bound && displayInput?.input === bound) displayInput = undefined;
            bound = input;
          },
          canControl,
          request.fromHome,
        );
      }
      const { liveScreen } = await import("./live-screen.js");
      return liveScreen(target, request.offer, lifetime, canControl, request.fromHome);
    }
    if (request.method === "phoneControl") return manualControl(request, scope, signal);
    if (request.method === "phoneManualApply") {
      const manual = control;
      if (
        manual.mode !== "manual" ||
        manual.generation !== request.generation ||
        manual.scope !== scope
      )
        return refused("not_authorized");
      if (
        !request.runId &&
        !request.approvalEffectId &&
        displayInput?.input.id === request.frameId &&
        displayInput.lease === manual &&
        displayInput.connection === connection
      ) {
        const { input } = displayInput;
        const action = phoneTakeoverAction.safeParse(request.action).data;
        if (!action) return refused("unsupported_action");
        if (active) return refused("busy");
        return onDevice(async () =>
          (await input.apply(action, signal))
            ? { status: "applied" as const }
            : refused("not_authorized"),
        );
      }
      return applyObserved(
        request.frameId,
        request.action,
        manual,
        connection,
        signal,
        request.approvalEffectId,
      );
    }
    if (request.method === "phonePreview") {
      const manual = control;
      if (
        manual.mode !== "manual" ||
        manual.generation !== request.generation ||
        manual.scope !== scope ||
        active
      )
        throw new PhoneGatewayRefusal("CONFLICT", "The phone is not available for preview");
      return onDevice(async () => {
        last = undefined;
        // A projection without a run is the owner's own hold: its frames go only to the
        // owner, so they are not limited to the binding's apps.
        const anyApp = request.runId === undefined;
        const { image, width, height, frameId } = await device.observe(signal, {
          anyApp,
          preview: true,
        });
        signal.throwIfAborted();
        if (control !== manual)
          throw new PhoneGatewayRefusal("CONFLICT", "Phone control changed during preview");
        const wire = phoneTakeoverScreenFrame.parse({
          image: Buffer.from(image).toString("base64"),
          width,
          height,
          ...(request.interactive && { frameId }),
        });
        if (request.interactive)
          last = {
            frameId,
            control: manual,
            connection,
            approvalEffectId: request.approvalEffectId,
            validUntil: performance.now() + MANUAL_FRAME_LIFETIME_MS,
            anyApp: anyApp || undefined,
          };
        return wire;
      });
    }

    const { generation, runFence, expiresAt } = request.control;
    const expiry = Date.parse(expiresAt);
    if (generation > control.generation && expiry > Date.now())
      changeControl({
        mode: "run",
        generation,
        scope,
        runId: request.runId,
        runFence,
        expiresAt: expiry,
      });
    const lease = control;
    if (
      lease.mode !== "run" ||
      lease.generation !== generation ||
      lease.scope !== scope ||
      lease.runId !== request.runId ||
      lease.runFence !== runFence ||
      lease.expiresAt !== expiry ||
      !current(lease)
    ) {
      if (request.method === "phoneApply") return refused("not_authorized");
      throw new PhoneGatewayRefusal("CONFLICT", "Phone control is no longer held");
    }
    // The place the person reported goes on the phone before the run's first look at it.
    const location = request.location;
    if (location && !placed.has(lease)) {
      placed.add(lease);
      await onDevice(async () => {
        provider?.stop();
        provider = undefined;
        await bestEffort(
          "place the reported location on the phone",
          device.setLocation(location, signal).then((next) => {
            provider = next;
            locationPlaced = true;
          }),
        );
      });
    } else if (!location && locationPlaced) {
      // The person stopped sharing where they are, so the phone stops standing in for them.
      locationPlaced = false;
      provider?.stop();
      provider = undefined;
      await onDevice(() =>
        bestEffort("take the reported location off the phone", device.clearLocation(signal)),
      );
    }
    if (request.method === "phoneObserve") {
      if (active) throw new PhoneGatewayRefusal("CONFLICT", "The phone is busy");
      return onDevice(async () => {
        last = undefined;
        const frame = await device.observe(signal);
        signal.throwIfAborted();
        if (!current(lease))
          throw new PhoneGatewayRefusal("CONFLICT", "Phone control changed during observation");
        const wire = phoneDeviceFrame.parse({
          ...frame,
          image: Buffer.from(frame.image).toString("base64"),
        });
        last = { frameId: wire.frameId, control: lease, connection };
        return wire;
      });
    }

    return applyObserved(request.frameId, request.action, lease, connection, signal);
  };
}

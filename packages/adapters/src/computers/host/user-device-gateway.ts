import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type {
  EmulatorCheckStatus,
  LocationFix,
  PhoneActionResult,
  PhoneGatewayCatalog,
  PhoneTakeoverAction,
  PhoneTakeoverApplyInput,
  PhoneTakeoverPreviewInput,
  UserDeviceSummary,
  UserEmulatorSummary,
} from "@rakazo/contracts";
import {
  PAIRED_DEVICE_KIND,
  phoneActionResult,
  phoneGatewayCatalog,
  phoneTakeoverScreenFrame,
  USER_DEVICE_CONNECT_PATH,
  USER_EMULATOR_CONNECT_PATH,
} from "@rakazo/contracts";
import { deadlineSignal } from "@rakazo/core";
import type {
  PhoneControlTarget,
  PhoneRunControl,
  PhoneTakeoverScope,
  PrismaClient,
  ThreadEvents,
} from "@rakazo/db";
import { pairedDeviceChangesScope, readPhoneTakeoverTarget, runAsSystem } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { WebSocketServer } from "ws";
import { revokeSignedOut } from "../../devices/registry/paired-device-session-revocation.js";
import {
  forgetPairedDesktopConnection,
  forgetPairedDesktopConnections,
  readPairedDesktopConnectionSession,
  recordPairedDesktopConnection,
  refreshPairedDesktopConnections,
} from "../../devices/registry/paired-device-socket-records.js";
import type { UserDeviceRoute } from "../../devices/transport/desktop-forwarding.js";
import {
  DesktopDeviceForwarder,
  DISCONNECTED_MESSAGE,
  forwardedDesktopStream,
  MAX_MESSAGE_BYTES,
  UserDeviceOfflineError,
} from "../../devices/transport/desktop-forwarding.js";
import {
  createPairedPhoneDevice,
  singlePhoneReply,
} from "../../devices/transport/paired-phone-device.js";
import { phoneDeviceCheckStatus } from "../../devices/transport/phone-device-protocol.js";
import {
  ownedEmulator,
  phoneRequestAllowed,
  readEmulatorCheckBinding,
  visibleEmulatorBinding,
} from "../../devices/transport/phone-request-access.js";
import type { HostComputerFrame, HostComputerRequest } from "./host-computer-protocol.js";
import { HOST_COMPUTER_MAX_BYTES, hostComputerDeadlineMs } from "./host-computer-protocol.js";
import type {
  PairedDeviceRequest,
  UserDevice,
  UserDeviceGateway,
  UserDeviceRevokeReason,
} from "./user-device-protocol.js";
import {
  isPhoneDeviceRequest,
  USER_DEVICE_REVOKED_HEADER,
  userDeviceClientMessage,
} from "./user-device-protocol.js";

export type { UserDeviceRoute } from "../../devices/transport/desktop-forwarding.js";
export {
  USER_DEVICE_DISCONNECT_PATH,
  USER_DEVICE_FORWARD_PATH,
  USER_DEVICE_OFFLINE_MESSAGE,
  UserDeviceOfflineError,
  userDeviceDisconnectBody,
  userDeviceForwardBody,
  userDeviceForwardSecret,
  userDeviceInternalAddress,
  validUserDeviceForwardSecret,
} from "../../devices/transport/desktop-forwarding.js";

const REVOKED_MESSAGE = "This computer was disconnected from Rakazo.";
export const USER_DEVICE_LIMIT = 10;
const PING_INTERVAL_MS = 25_000;
/** Command routing treats a connection past this cutoff as offline. */
const STALE_AFTER_MS = 3 * PING_INTERVAL_MS;
const PHONE_CHECK_TIMEOUT_MS = 6_000;
const PHONE_CATALOG_TIMEOUT_MS = 3_000;

export function createUserDeviceToken(): string {
  return randomBytes(32).toString("hex");
}

export function hashUserDeviceToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function userDeviceBearer(header: string | null | undefined): string | null {
  const match = /^Bearer ([a-f0-9]{64})$/.exec(header ?? "");
  return match?.[1] ?? null;
}

/** The subset of a `ws` socket the hub uses, so tests can pass a fake. */
export interface UserDeviceSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping(): void;
  terminate(): void;
  on(event: "message", listener: (data: unknown) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  on(event: "pong", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

interface AuthenticatedDevice {
  id: string;
  userId: string;
  name: string;
  platform: string;
  emulator?: true;
}

type SocketDeviceKind = typeof PAIRED_DEVICE_KIND.computer | typeof PAIRED_DEVICE_KIND.emulator;

interface LiveDevice {
  device: AuthenticatedDevice;
  connectionId: string;
  socket: UserDeviceSocket;
  pending: Map<string, FrameQueue>;
  alive: boolean;
  /** Settles once this connection's initial DB upsert finishes or is skipped. */
  recorded?: Promise<void>;
}

/** Why a device was revoked, as the device is told. */
function revokeReason(revokedBy: string | null): UserDeviceRevokeReason | undefined {
  return revokedBy === "session" ? "session-ended" : undefined;
}

/**
 * Holds the live device sockets of one API process. Connections are recorded in the database
 * with this process's internal address so the worker and other API processes can forward.
 */
export class UserDeviceHub {
  readonly address: string;
  private readonly live = new Map<string, LiveDevice>();
  /** Per-device upsert chain so competing attaches never reorder in the DB. */
  private readonly connectionUpserts = new Map<string, Promise<void>>();
  /** In-flight connection deletes tracked so close() waits for cleanup to finish. */
  private readonly connectionCleanups = new Set<Promise<void>>();
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  private readonly timer: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(
    private readonly deps: {
      prisma: PrismaClient;
      address: string;
      pingIntervalMs?: number;
      publishSpaceChange?: ThreadEvents["publishSpaceChange"];
    },
  ) {
    this.address = deps.address;
    this.timer = setInterval(() => void this.heartbeat(), deps.pingIntervalMs ?? PING_INTERVAL_MS);
    this.timer.unref();
  }

  async authenticate(header: string | null | undefined): Promise<AuthenticatedDevice | null> {
    return (await this.lookup(header)).device ?? null;
  }

  /** The device a token belongs to, or why it was turned away. */
  private async lookup(
    header: string | null | undefined,
    kind: SocketDeviceKind = PAIRED_DEVICE_KIND.computer,
  ): Promise<{ device?: AuthenticatedDevice; reason?: UserDeviceRevokeReason }> {
    const token = userDeviceBearer(header);
    if (!token) return {};
    const hash = hashUserDeviceToken(token);
    const device = await runAsSystem("authenticate a user device", () =>
      this.deps.prisma.userDevice.findUnique({
        where: { tokenHash: hash, kind },
        select: {
          id: true,
          userId: true,
          name: true,
          platform: true,
          tokenHash: true,
          revokedAt: true,
          revokedBy: true,
          sessionId: true,
        },
      }),
    );
    // The lookup is by hash; compare again in constant time so a lookup quirk never authorizes.
    if (!device || !timingSafeEqual(Buffer.from(device.tokenHash), Buffer.from(hash))) return {};
    if (device.revokedAt) return { reason: revokeReason(device.revokedBy) };
    if ((await revokeSignedOut(this.deps.prisma, [device])).length)
      return { reason: "session-ended" };
    return {
      device: {
        id: device.id,
        userId: device.userId,
        name: device.name,
        platform: device.platform,
        ...(kind === PAIRED_DEVICE_KIND.emulator ? { emulator: true } : {}),
      },
    };
  }

  /** Node `upgrade` listener for the device socket path; every other upgrade is refused. */
  handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Until ws takes over the socket, a client reset (say during the token lookup) would
    // otherwise crash the process.
    const onError = (error: Error) =>
      getLogger().warn("user device upgrade socket error", { reason: "socket_error", error });
    socket.on("error", onError);
    const reject = (status: number, text: string, reason?: UserDeviceRevokeReason) => {
      const why = reason ? `${USER_DEVICE_REVOKED_HEADER}: ${reason}\r\n` : "";
      socket.end(
        `HTTP/1.1 ${status} ${text}\r\n${why}Connection: close\r\nContent-Length: 0\r\n\r\n`,
      );
    };
    const path = new URL(request.url ?? "/", "http://device").pathname;
    if ((path !== USER_DEVICE_CONNECT_PATH && path !== USER_EMULATOR_CONNECT_PATH) || this.closed)
      return reject(404, "Not Found");
    const kind =
      path === USER_EMULATOR_CONNECT_PATH
        ? PAIRED_DEVICE_KIND.emulator
        : PAIRED_DEVICE_KIND.computer;
    void this.lookup(request.headers.authorization, kind)
      .then(({ device, reason }) => {
        if (!device) return reject(401, "Unauthorized", reason);
        socket.off("error", onError);
        this.wss.handleUpgrade(request, socket, head, (ws) => {
          void this.attach(device, ws).catch((error) => {
            getLogger().error("user device attach failed", error, {
              "device.id": device.id,
              platform: device.platform,
            });
            ws.close(1011, "Unavailable");
          });
        });
      })
      .catch((error) => {
        getLogger().error("user device upgrade failed", error, { reason: "upgrade_error" });
        reject(500, "Internal Server Error");
      });
  };

  /** Registers a connected device socket; a newer socket for the same device replaces the older. */
  async attach(device: AuthenticatedDevice, socket: UserDeviceSocket): Promise<string> {
    const connectionId = randomUUID();
    const entry: LiveDevice = { device, connectionId, socket, pending: new Map(), alive: true };
    const previous = this.live.get(device.id);
    this.live.set(device.id, entry);
    if (previous) this.drop(previous, DISCONNECTED_MESSAGE, [4000, "Replaced"]);
    socket.on("pong", () => {
      entry.alive = true;
    });
    socket.on("message", (data) => this.receive(entry, data));
    // An oversized or malformed frame must close this device, never crash the process.
    socket.on("error", (error) => {
      getLogger().warn("user device socket error", {
        "device.id": device.id,
        "connection.id": connectionId,
        platform: device.platform,
        reason: "socket_error",
        error,
      });
      socket.terminate();
    });
    socket.on("close", () => {
      if (this.live.get(device.id) !== entry) return;
      this.drop(entry, DISCONNECTED_MESSAGE);
    });
    const now = new Date();
    const recorded = this.enqueueConnectionUpsert(device.id, async () => {
      if (this.closed || this.live.get(device.id) !== entry) return;
      await recordPairedDesktopConnection(this.deps.prisma, {
        deviceId: device.id,
        connectionId,
        address: this.address,
        now,
      });
    });
    entry.recorded = recorded;
    await recorded;
    if (this.closed || this.live.get(device.id) !== entry) return connectionId;
    // A sign-out that revoked this device while it was connecting found no socket to close.
    const current = await readPairedDesktopConnectionSession(this.deps.prisma, device.id);
    if (this.closed || this.live.get(device.id) !== entry) return connectionId;
    if (current?.revokedAt) this.disconnect(device.id, revokeReason(current.revokedBy));
    else if (current && (await revokeSignedOut(this.deps.prisma, [current])).length)
      this.disconnect(device.id, "session-ended");
    else if (current) await this.signalDeviceChange(device.userId);
    return connectionId;
  }

  private signalDeviceChange(userId: string) {
    return this.deps.publishSpaceChange?.(pairedDeviceChangesScope(userId), "pairedDevices");
  }

  holds(route: UserDeviceRoute): boolean {
    const entry = this.live.get(route.deviceId);
    return Boolean(
      entry && entry.connectionId === route.connectionId && entry.device.userId === route.userId,
    );
  }

  /** Raw HostComputerFrame values from the device for one request. */
  async *frames(
    route: UserDeviceRoute,
    request: PairedDeviceRequest,
    signal: AbortSignal,
  ): AsyncIterable<unknown> {
    const entry = this.live.get(route.deviceId);
    if (!entry || !this.holds(route)) throw new UserDeviceOfflineError();
    if (isPhoneDeviceRequest(request) !== (entry.device.emulator === true))
      throw new UserDeviceOfflineError();
    if (isPhoneDeviceRequest(request)) {
      if (!(await phoneRequestAllowed(this.deps.prisma, route, request))) {
        if (request.method !== "phoneApply" && request.method !== "phoneManualApply")
          throw new UserDeviceOfflineError("Phone control is no longer held");
        yield { value: { status: "not_applied", reason: "not_authorized" } };
        yield { done: true };
        return;
      }
      if (this.live.get(route.deviceId) !== entry) throw new UserDeviceOfflineError();
    }
    signal.throwIfAborted();
    const id = randomUUID();
    const queue = new FrameQueue();
    entry.pending.set(id, queue);
    const abort = () => queue.fail(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    let finished = false;
    try {
      entry.socket.send(JSON.stringify({ type: "request", id, request }));
      for await (const frame of queue) {
        if (isTerminal(frame)) finished = true;
        yield frame;
        if (finished) return;
      }
    } finally {
      signal.removeEventListener("abort", abort);
      entry.pending.delete(id);
      // Aborted, timed out, or the consumer stopped early: tell the device to stop the work.
      if (!finished && !queue.lost && this.live.get(route.deviceId) === entry) {
        try {
          entry.socket.send(JSON.stringify({ type: "cancel", id }));
        } catch {
          // The socket is closing; its close handler fails the rest.
        }
      }
    }
  }

  /** NDJSON stream of frames for a forwarded request; a failure becomes an error frame. */
  stream(route: UserDeviceRoute, request: PairedDeviceRequest, signal: AbortSignal): Response {
    if (!this.holds(route)) return new Response(null, { status: 409 });
    return forwardedDesktopStream(signal, (linked) => this.frames(route, request, linked));
  }

  /** Closes this process's socket for a device and fails its in-flight requests. */
  disconnect(deviceId: string, reason?: UserDeviceRevokeReason): string | undefined {
    const entry = this.live.get(deviceId);
    if (!entry) return;
    try {
      entry.socket.send(JSON.stringify({ type: "revoked", reason }));
    } catch {
      // Closing anyway.
    }
    this.drop(entry, REVOKED_MESSAGE, [4001, "Revoked"]);
    return entry.connectionId;
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    const entries = [...this.live.values()];
    for (const entry of entries)
      this.drop(entry, DISCONNECTED_MESSAGE, [1001, "Server restarting"]);
    this.wss.close();
    await Promise.allSettled([...this.connectionUpserts.values(), ...this.connectionCleanups]);
    if (entries.length)
      await forgetPairedDesktopConnections(
        this.deps.prisma,
        entries.map((entry) => entry.connectionId),
      ).catch(() => undefined);
  }

  private receive(entry: LiveDevice, data: unknown) {
    const text = String(data);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    const message = userDeviceClientMessage.safeParse(parsed);
    if (!message.success) return;
    entry.pending.get(message.data.id)?.push(message.data.frame, text.length);
  }

  /** Forgets a connection and fails its requests; without a close code the socket is dead and is terminated. */
  private drop(entry: LiveDevice, message: string, close?: [code: number, reason: string]) {
    if (this.live.get(entry.device.id) === entry) this.live.delete(entry.device.id);
    const error =
      entry.device.emulator && message === DISCONNECTED_MESSAGE
        ? new UserDeviceOfflineError(message)
        : new Error(message);
    for (const queue of entry.pending.values()) queue.fail(error, true);
    entry.pending.clear();
    try {
      if (close) entry.socket.close(...close);
      else entry.socket.terminate();
    } catch {
      entry.socket.terminate();
    }
    const forget = async () => {
      const removed = await forgetPairedDesktopConnection(this.deps.prisma, entry.connectionId);
      if (removed.count) await this.signalDeviceChange(entry.device.userId);
    };
    const cleanup: Promise<void> = (entry.recorded ?? Promise.resolve())
      .then(forget, forget)
      .catch((error) =>
        getLogger().warn("user device connection cleanup failed", {
          "device.id": entry.device.id,
          "connection.id": entry.connectionId,
          reason: "cleanup_failed",
          error,
        }),
      )
      .finally(() => {
        this.connectionCleanups.delete(cleanup);
      });
    this.connectionCleanups.add(cleanup);
  }

  private enqueueConnectionUpsert(deviceId: string, write: () => Promise<void>): Promise<void> {
    const previous = this.connectionUpserts.get(deviceId) ?? Promise.resolve();
    const next = previous.then(write, write);
    this.connectionUpserts.set(deviceId, next);
    void next.then(
      () => {
        if (this.connectionUpserts.get(deviceId) === next) this.connectionUpserts.delete(deviceId);
      },
      () => {
        if (this.connectionUpserts.get(deviceId) === next) this.connectionUpserts.delete(deviceId);
      },
    );
    return next;
  }

  private async heartbeat() {
    const entries = [...this.live.values()];
    for (const entry of entries) {
      if (!entry.alive) {
        this.drop(entry, DISCONNECTED_MESSAGE);
        continue;
      }
      entry.alive = false;
      try {
        entry.socket.ping();
      } catch {
        this.drop(entry, DISCONNECTED_MESSAGE);
      }
    }
    const live = [...this.live.values()];
    if (!live.length) return;
    try {
      const now = new Date();
      const devices = await refreshPairedDesktopConnections(
        this.deps.prisma,
        live.map((entry) => ({ deviceId: entry.device.id, connectionId: entry.connectionId })),
        now,
      );
      // Account deletion can remove the device row before the next heartbeat observes revocation.
      const present = new Set(devices.map((device) => device.id));
      for (const entry of live) {
        if (!present.has(entry.device.id) && this.live.get(entry.device.id) === entry)
          this.disconnect(entry.device.id, "session-ended");
      }
      // A revoke whose direct disconnect did not reach this process still closes here.
      for (const device of devices.filter((device) => device.revokedAt))
        this.disconnect(device.id, revokeReason(device.revokedBy));
      const signedOut = await revokeSignedOut(
        this.deps.prisma,
        devices.filter((device) => !device.revokedAt),
      );
      for (const id of signedOut) this.disconnect(id, "session-ended");
    } catch (error) {
      getLogger().warn("user device heartbeat failed", {
        liveCount: live.length,
        reason: "heartbeat_failed",
        error,
      });
    }
  }
}

/**
 * Reaches the requesting user's connected device from any API or worker process: directly when
 * this process holds the socket, otherwise over internal HTTP to the process that does.
 */
export class UserDevices implements UserDeviceGateway {
  private readonly forwarder: DesktopDeviceForwarder;

  constructor(
    private readonly deps: {
      prisma: PrismaClient;
      /** userDeviceForwardSecret(ENCRYPTION_KEY). */
      forwardSecret: string;
      /** Present in API processes, which hold device sockets. */
      hub?: UserDeviceHub;
      fetch?: typeof fetch;
    },
  ) {
    this.forwarder = new DesktopDeviceForwarder(deps.forwardSecret, deps.fetch);
  }

  async connected(userId: string, deviceId?: string): Promise<UserDevice | null> {
    const route = await this.route(userId, deviceId);
    return route && { deviceId: route.deviceId, name: route.name, platform: route.platform };
  }

  /** Revokes the user's devices whose pairing sign-in ended while they were offline. */
  async releaseSignedOut(userId: string): Promise<void> {
    const devices = await runAsSystem("find a user's signed-in devices", () =>
      this.deps.prisma.userDevice.findMany({
        where: { userId, revokedAt: null },
        select: { id: true, userId: true, sessionId: true, kind: true },
      }),
    );
    const connected = new Set(
      devices.filter((device) => device.kind !== PAIRED_DEVICE_KIND.mobile).map(({ id }) => id),
    );
    // A phone holds no socket; revoking it is enough.
    for (const id of await revokeSignedOut(this.deps.prisma, devices))
      if (connected.has(id)) await this.disconnect(id, "session-ended", { background: true });
  }

  /** The user's paired devices, newest first, each with its own live connection. */
  async list(userId: string): Promise<UserDeviceSummary[]> {
    const devices = await runAsSystem("list a user's devices", () =>
      this.deps.prisma.userDevice.findMany({
        where: { userId, revokedAt: null, kind: PAIRED_DEVICE_KIND.computer },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          name: true,
          platform: true,
          connections: {
            where: { heartbeatAt: { gt: new Date(Date.now() - STALE_AFTER_MS) } },
            select: { deviceId: true },
          },
        },
      }),
    );
    const bound = await this.connected(userId);
    return devices.map((device) => ({
      deviceId: device.id,
      name: device.name,
      platform: device.platform,
      connected: device.connections.length > 0,
      bound: device.id === bound?.deviceId,
    }));
  }

  async listEmulators(userId: string): Promise<UserEmulatorSummary[]> {
    const rows = await runAsSystem("list a user's emulator pairings", () =>
      this.deps.prisma.userDevice.findMany({
        where: ownedEmulator(userId),
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          name: true,
          connections: {
            where: { heartbeatAt: { gt: new Date(Date.now() - STALE_AFTER_MS) } },
            select: { deviceId: true },
          },
          phoneBinding: visibleEmulatorBinding(userId),
        },
      }),
    );
    return rows.map(({ id, name, connections, phoneBinding }) => ({
      deviceId: id,
      name,
      connected: connections.length > 0,
      botName:
        phoneBinding && phoneBinding.spaceId === phoneBinding.bot.spaceId
          ? phoneBinding.bot.name
          : null,
    }));
  }

  projectionBinding(userId: string, deviceId: string) {
    return readEmulatorCheckBinding(this.deps.prisma, userId, deviceId);
  }

  async *phoneLive(
    target: PhoneControlTarget,
    offer: string,
    generation: number | undefined,
    signal: AbortSignal,
  ) {
    const { userId, deviceId, ...binding } = target;
    for await (const value of this.pairedRequest(
      userId,
      { ...binding, method: "phoneLive", offer, generation },
      signal,
      deviceId,
    )) {
      if (typeof value !== "string" || value.length > 64000)
        throw new Error("Invalid phone video answer");
      yield value;
    }
  }

  async checkEmulator(
    userId: string,
    deviceId: string,
    signal: AbortSignal,
  ): Promise<EmulatorCheckStatus | null> {
    const { prisma } = this.deps;
    const binding = await readEmulatorCheckBinding(prisma, userId, deviceId);
    if (binding === undefined) return null;
    if (binding === null) return "not_bound";
    const checking = deadlineSignal(PHONE_CHECK_TIMEOUT_MS, signal);
    const result = await singlePhoneReply(
      this.pairedRequest(userId, { ...binding, method: "phoneCheck" }, checking, deviceId),
    ).then(
      (reply) => phoneDeviceCheckStatus.safeParse(reply).data ?? "unconfirmed",
      (error) => (error instanceof UserDeviceOfflineError ? "offline" : "unconfirmed"),
    );
    signal.throwIfAborted();
    const current = await readEmulatorCheckBinding(prisma, userId, deviceId);
    if (current === undefined) return null;
    return current?.bindingId === binding.bindingId ? result : "binding_changed";
  }

  async emulatorCatalog(
    userId: string,
    deviceId: string,
    signal: AbortSignal,
  ): Promise<PhoneGatewayCatalog | null> {
    const reply = await bestEffort(
      "read the paired emulator gateway catalog",
      singlePhoneReply(
        this.pairedRequest(
          userId,
          { method: "phoneCatalog" },
          deadlineSignal(PHONE_CATALOG_TIMEOUT_MS, signal),
          deviceId,
        ),
      ),
    );
    signal.throwIfAborted();
    return phoneGatewayCatalog.safeParse(reply).data ?? null;
  }

  async pairedSince(userId: string, deviceId?: string): Promise<Date | null> {
    const device = await runAsSystem("find a user's paired device", () =>
      this.deps.prisma.userDevice.findFirst({
        where: {
          userId,
          ...(deviceId !== undefined ? { id: deviceId } : {}),
          revokedAt: null,
          kind: PAIRED_DEVICE_KIND.computer,
        },
        orderBy: { createdAt: "asc" },
        select: { createdAt: true },
      }),
    );
    return device?.createdAt ?? null;
  }

  async *request<T>(
    userId: string,
    request: HostComputerRequest,
    signal: AbortSignal,
    deviceId?: string,
  ): AsyncIterable<T> {
    yield* this.pairedRequest<T>(userId, request, signal, deviceId);
  }

  /** A run's phone. The fix's accuracy and time stay here: the gateway reads coordinates only. */
  phoneDevice(binding: PhoneControlTarget & { control: PhoneRunControl; location?: LocationFix }) {
    const { userId, deviceId, control, location, ...scope } = binding;
    const { runId, ...wireControl } = control;
    if (!deviceId) throw new Error("A phone needs an explicit paired device");
    const coordinates = location && {
      latitude: location.latitude,
      longitude: location.longitude,
    };
    // A gateway from before locations carries on without the field.
    return createPairedPhoneDevice(
      { ...scope, runId, control: wireControl, ...(coordinates && { location: coordinates }) },
      (request, signal) => this.pairedRequest(userId, request, signal, deviceId),
    );
  }

  async phoneTakeoverPreview(
    viewer: PhoneTakeoverScope & PhoneTakeoverPreviewInput,
    signal: AbortSignal,
  ) {
    const { prisma } = this.deps;
    const target = await readPhoneTakeoverTarget(prisma, viewer);
    if (!target) return null;
    const { userId, deviceId, ...scope } = target;
    const reply = await singlePhoneReply(
      this.pairedRequest(
        userId,
        { ...scope, method: "phonePreview", interactive: viewer.interactive },
        signal,
        deviceId,
      ),
    );
    const current = await readPhoneTakeoverTarget(prisma, viewer);
    signal.throwIfAborted();
    if (
      current?.deviceId !== deviceId ||
      current.bindingId !== scope.bindingId ||
      current.generation !== scope.generation
    )
      return null;
    const frame = phoneTakeoverScreenFrame.safeParse(reply).data;
    if (!frame) return null;
    return viewer.interactive
      ? frame
      : { image: frame.image, width: frame.width, height: frame.height };
  }

  async phoneTakeoverApply(
    viewer: PhoneTakeoverScope & PhoneTakeoverApplyInput,
    signal: AbortSignal,
  ): Promise<PhoneActionResult> {
    const target = await readPhoneTakeoverTarget(this.deps.prisma, viewer);
    if (!target) return { status: "not_applied", reason: "not_authorized" };
    const { userId, deviceId, ...scope } = target;
    const reply = await singlePhoneReply(
      this.pairedRequest(
        userId,
        { ...scope, method: "phoneManualApply", frameId: viewer.frameId, action: viewer.action },
        signal,
        deviceId,
      ),
    );
    return phoneActionResult.safeParse(reply).data ?? { status: "unknown" };
  }

  /** The owner's projection panel: one frame under an explicit manual-control hold. */
  async phoneManualPreview(
    scope: PhoneControlTarget & { generation: number },
    signal: AbortSignal,
  ) {
    const { userId, deviceId, ...binding } = scope;
    const reply = await singlePhoneReply(
      this.pairedRequest(
        userId,
        { ...binding, method: "phonePreview", interactive: true },
        signal,
        deviceId,
      ),
    );
    signal.throwIfAborted();
    return phoneTakeoverScreenFrame.safeParse(reply).data ?? null;
  }

  async phoneManualApply(
    scope: PhoneControlTarget & { generation: number },
    frameId: string,
    action: PhoneTakeoverAction,
    signal: AbortSignal,
  ) {
    const { userId, deviceId, ...binding } = scope;
    const reply = await singlePhoneReply(
      this.pairedRequest(
        userId,
        { ...binding, method: "phoneManualApply", frameId, action },
        signal,
        deviceId,
      ),
    );
    signal.throwIfAborted();
    return phoneActionResult.safeParse(reply).data ?? { status: "unknown" };
  }

  async setPhoneManualControl(
    target: PhoneControlTarget & { generation: number },
    operation: "hold" | "release",
    signal: AbortSignal,
  ): Promise<boolean> {
    const { deviceId, userId, ...scope } = target;
    let acknowledged = false;
    const frames = this.pairedRequest(
      userId,
      { ...scope, method: "phoneControl", operation },
      signal,
      deviceId,
    );
    for await (const frame of frames) {
      if (acknowledged || frame !== operation) return false;
      acknowledged = true;
    }
    return acknowledged;
  }

  private async *pairedRequest<T>(
    userId: string,
    request: PairedDeviceRequest,
    signal: AbortSignal,
    deviceId?: string,
  ): AsyncIterable<T> {
    const body = JSON.stringify(request);
    if (Buffer.byteLength(body) > HOST_COMPUTER_MAX_BYTES)
      throw new Error("Request to your computer is too large");
    const phone = isPhoneDeviceRequest(request);
    const route = await this.route(
      userId,
      deviceId,
      phone ? PAIRED_DEVICE_KIND.emulator : PAIRED_DEVICE_KIND.computer,
    );
    if (!route)
      throw new UserDeviceOfflineError(phone ? "The paired phone gateway is offline" : undefined);
    const deadline =
      request.method === "browserEgress" || request.method === "phoneLive"
        ? signal
        : deadlineSignal(phone ? 45_000 : hostComputerDeadlineMs(request), signal);
    const target = { deviceId: route.deviceId, userId, connectionId: route.connectionId };
    const frames = this.deps.hub?.holds(target)
      ? this.deps.hub.frames(target, request, deadline)
      : this.forwarder.frames(route.address, target, request, deadline);
    yield* framesToValues<T>(frames, deadline);
  }

  /** Closes a local socket immediately and forwards a device-level revocation if needed. */
  async disconnect(
    deviceId: string,
    reason?: UserDeviceRevokeReason,
    options?: { background?: boolean },
  ): Promise<void> {
    const closedConnectionId = this.deps.hub?.disconnect(deviceId, reason);
    const connection = await runAsSystem("find a user device connection", () =>
      this.deps.prisma.userDeviceConnection.findUnique({ where: { deviceId } }),
    );
    if (!connection || connection.connectionId === closedConnectionId) return;
    const forwarding = bestEffort(
      "forward desktop disconnect",
      this.forwarder.disconnect(connection.address, deviceId, reason),
    );
    if (!options?.background) await forwarding;
  }

  private async route(
    userId: string,
    deviceId?: string,
    kind: SocketDeviceKind = PAIRED_DEVICE_KIND.computer,
  ) {
    const connection = await runAsSystem("find a user's connected device", () =>
      this.deps.prisma.userDeviceConnection.findFirst({
        where: {
          heartbeatAt: { gt: new Date(Date.now() - STALE_AFTER_MS) },
          device: { userId, revokedAt: null, kind },
          ...(deviceId !== undefined ? { deviceId } : {}),
        },
        // Pairing order, not connection time, so a reconnect never moves bots to another computer.
        orderBy: [{ device: { createdAt: "asc" } }, { deviceId: "asc" }],
        include: { device: { select: { name: true, platform: true } } },
      }),
    );
    if (!connection) return null;
    return {
      deviceId: connection.deviceId,
      connectionId: connection.connectionId,
      address: connection.address,
      name: connection.device.name,
      platform: connection.device.platform,
    };
  }
}

async function* framesToValues<T>(
  frames: AsyncIterable<unknown>,
  signal: AbortSignal,
): AsyncIterable<T> {
  for await (const raw of frames) {
    signal.throwIfAborted();
    const frame = hostFrame<T>(raw);
    if (!frame) throw new Error("Your computer sent an invalid response");
    if ("error" in frame) throw new Error(frame.error);
    if ("heartbeat" in frame) continue;
    if ("done" in frame) return;
    yield frame.value;
  }
  signal.throwIfAborted();
  throw new Error(DISCONNECTED_MESSAGE);
}

function hostFrame<T>(value: unknown): HostComputerFrame<T> | null {
  if (!value || typeof value !== "object") return null;
  const frame = value as Record<string, unknown>;
  if (typeof frame.error === "string") return { error: frame.error };
  if (frame.heartbeat === true) return { heartbeat: true };
  if (frame.done === true) return { done: true };
  if ("value" in frame) return { value: frame.value as T };
  return null;
}

function isTerminal(frame: unknown) {
  const parsed = hostFrame(frame);
  return !parsed || "error" in parsed || "done" in parsed;
}

/** Buffers device frames for one request until its consumer reads them. */
class FrameQueue implements AsyncIterable<unknown> {
  private readonly items: Array<{ frame: unknown; size: number }> = [];
  private bytes = 0;
  private error: unknown;
  private failed = false;
  /** The connection went away, so there is no device to cancel on. */
  lost = false;
  private wake?: () => void;

  push(frame: unknown, size: number) {
    if (this.failed) return;
    this.bytes += size;
    if (this.bytes > 2 * MAX_MESSAGE_BYTES) {
      this.fail(new Error("Response from your computer is too large"));
      return;
    }
    this.items.push({ frame, size });
    this.wake?.();
  }

  fail(error: unknown, lost = false) {
    if (this.failed) return;
    this.failed = true;
    this.lost = lost;
    this.error = error;
    this.wake?.();
  }

  async *[Symbol.asyncIterator]() {
    while (true) {
      if (this.failed) throw this.error;
      const next = this.items.shift();
      if (next) {
        this.bytes -= next.size;
        yield next.frame;
        continue;
      }
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = undefined;
    }
  }
}

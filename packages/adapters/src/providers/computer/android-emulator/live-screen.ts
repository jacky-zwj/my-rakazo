import { spawn } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { readFile } from "node:fs/promises";
import type { Socket } from "node:net";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { deadlineSignal } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import { z } from "zod";
import type { AndroidEmulatorTarget } from "./adb.js";
import { androidTransport, localAdb } from "./adb.js";
import { h264Payloads } from "./h264.js";
import { checkProjection } from "./projection-guard.js";

const version = "3.3.4";
const serverName = `scrcpy-server-v${version}`;
const sha256 = "8588238c9a5a00aa542906b6ec7e6d5541d9ffb9b5d0f6e1bc0e365e2303079e";
const input = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("key"), key: z.enum(["back", "home"]) }),
  z.object({
    kind: z.literal("touch"),
    phase: z.enum(["down", "move", "up", "cancel"]),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.int().min(1).max(8192),
    height: z.int().min(1).max(8192),
  }),
]);

// scrcpy validates each event against the captured display size, including after rotation.
function sendInput(socket: Socket, message: z.infer<typeof input>) {
  if (message.kind === "key") {
    for (const action of [0, 1]) {
      const packet = Buffer.alloc(14);
      packet[1] = action;
      packet.writeUInt32BE(message.key === "back" ? 4 : 3, 2);
      socket.write(packet);
    }
    return;
  }
  const action = { down: 0, move: 2, up: 1, cancel: 3 }[message.phase];
  const packet = Buffer.alloc(32);
  packet[0] = 2;
  packet[1] = action;
  packet.writeUInt32BE(Math.round(message.x * (message.width - 1)), 10);
  packet.writeUInt32BE(Math.round(message.y * (message.height - 1)), 14);
  packet.writeUInt16BE(message.width, 18);
  packet.writeUInt16BE(message.height, 20);
  packet.writeUInt16BE(action === 0 || action === 2 ? 65535 : 0, 22);
  socket.write(packet);
}

async function* videoFrames(socket: Socket) {
  let pending = Buffer.alloc(0);
  let configuration = Buffer.alloc(0);
  for await (const data of socket) {
    pending = Buffer.concat([pending, data]);
    while (pending.length >= 12) {
      const bytes = pending.readUInt32BE(8);
      if (bytes > 8 * 1024 * 1024) throw new Error("Invalid Android video frame");
      if (pending.length < bytes + 12) break;
      const flags = pending.readBigUInt64BE(0);
      if (flags >> 63n) configuration = Buffer.from(pending.subarray(12, 12 + bytes));
      else
        yield {
          timestamp: Number((((flags & ((1n << 62n) - 1n)) * 9n) / 100n) & 0xffffffffn),
          frame:
            flags & (1n << 62n)
              ? Buffer.concat([configuration, pending.subarray(12, 12 + bytes)])
              : pending.subarray(12, 12 + bytes),
        };
      pending = pending.subarray(bytes + 12);
    }
  }
}

export async function* liveScreen(
  target: AndroidEmulatorTarget,
  offer: string,
  signal: AbortSignal,
  canControl: () => boolean,
  fromHome?: true,
) {
  const jar = join(homedir(), ".cache", "rakazo", "phone", serverName);
  const bytes = await readFile(jar);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256)
    throw new Error("Invalid scrcpy server");
  const transport = await androidTransport(localAdb, target, signal);
  const adb = (...args: string[]) => localAdb(["-t", transport, ...args], signal);
  await checkProjection(adb, fromHome ? canControl : undefined);
  const remote = `/data/local/tmp/${serverName}.jar`;
  await adb("push", jar, remote);
  const rtc = await import("werift");
  const peer = new rtc.RTCPeerConnection({
    iceServers: [],
    iceUseDefaultStunServer: false,
    codecs: { video: [rtc.useH264()], audio: [] },
  });
  const track = new rtc.MediaStreamTrack({ kind: "video" });
  const stop = new AbortController();
  const lifetime = AbortSignal.any([signal, stop.signal]);
  const finish = () => stop.abort();
  const events = new EventEmitter();
  peer.connectionStateChange.subscribe((state) => {
    if (state === "connected") events.emit("connected");
    if (state === "failed" || state === "closed" || state === "disconnected") finish();
  });
  let control: Socket | undefined;
  let lastTouch: Extract<z.infer<typeof input>, { kind: "touch" }> | undefined;
  function lift() {
    if (lastTouch && control?.writable) sendInput(control, { ...lastTouch, phase: "up" });
    lastTouch = undefined;
  }
  peer.onDataChannel.subscribe((channel) => {
    if (channel.label !== "input") return;
    channel.stateChange.subscribe((state) => {
      if (state === "closed") finish();
    });
    channel.onMessage.subscribe((raw) => {
      if (!canControl() || !control?.writable || lifetime.aborted) {
        lift();
        return;
      }
      if (typeof raw !== "string" || raw.length > 300) return;
      try {
        const event = input.safeParse(JSON.parse(raw)).data;
        if (!event) return;
        if (event.kind === "touch") {
          if (event.phase !== "down" && !lastTouch) return;
          lastTouch = event.phase === "up" || event.phase === "cancel" ? undefined : event;
        }
        sendInput(control, event);
      } catch {
        finish();
      }
    });
  });
  const sockets: Socket[] = [];

  const server = createServer((socket) => {
    if (sockets.length >= 2) {
      socket.destroy();
      return;
    }
    socket.on("error", finish);
    socket.setNoDelay(true);
    sockets.push(socket);
    if (sockets.length === 2) events.emit("sockets");
  });
  const scid = randomInt(1, 0x7fffffff).toString(16).padStart(8, "0");
  const address = `localabstract:scrcpy_${scid}`;
  let reports: ReturnType<typeof setTimeout> | undefined;
  let forwarded = false;
  let child: ReturnType<typeof spawn> | undefined;
  try {
    await peer.setRemoteDescription({ type: "offer", sdp: offer });
    const sender = peer.addTrack(track);
    sender.onRtcp.subscribe(() => reports?.refresh());
    await peer.setLocalDescription(await peer.createAnswer());
    yield peer.localDescription!.sdp;
    lifetime.throwIfAborted();
    const startup = deadlineSignal(20_000, lifetime);
    if (peer.connectionState !== "connected") await once(events, "connected", { signal: startup });
    // A vanished tab may leave its HTTP proxy connected. A live receiver sends RTCP
    // reports even while the screen is still. Stop encoding when those reports stop.
    reports = setTimeout(finish, 30_000);
    const listening = once(server, "listening", { signal: startup });
    server.listen(0, "127.0.0.1");
    await listening;
    const endpoint = server.address();
    if (!endpoint || typeof endpoint === "string") throw new Error("No screen socket");
    await adb("reverse", address, `tcp:${endpoint.port}`);
    forwarded = true;
    child = spawn(
      "adb",
      [
        "-H",
        "127.0.0.1",
        "-P",
        "5037",
        "-t",
        transport,
        "shell",
        `CLASSPATH=${remote}`,
        "app_process",
        "/",
        "com.genymobile.scrcpy.Server",
        version,
        `scid=${scid}`,
        "audio=false",
        "video_codec=h264",
        "max_size=960",
        "max_fps=30",
        "video_bit_rate=2000000",
        "send_device_meta=false",
        "send_codec_meta=false",
        "cleanup=false",
        "clipboard_autosync=false",
        "power_on=false",
      ],
      { stdio: "ignore" },
    );
    child.once("error", finish);
    child.once("exit", finish);
    if (sockets.length !== 2) await once(events, "sockets", { signal: startup });
    control = sockets[1]!;
    const video = sockets[0]!;
    const closeSockets = () => {
      lift();
      for (const socket of sockets) socket.destroy();
    };
    lifetime.addEventListener("abort", closeSockets, { once: true });
    lifetime.throwIfAborted();
    let sequence = randomInt(65536);
    for await (const { frame, timestamp } of videoFrames(video)) {
      const payloads = h264Payloads(frame);
      for (const [index, payload] of payloads.entries()) {
        track.writeRtp(
          new rtc.RtpPacket(
            new rtc.RtpHeader({
              payloadType: 96,
              sequenceNumber: sequence++ & 65535,
              timestamp,
              marker: index === payloads.length - 1,
            }),
            payload,
          ),
        );
      }
    }
  } finally {
    clearTimeout(reports);
    lift();
    finish();
    for (const socket of sockets) socket.destroy();
    server.close();
    child?.kill();
    if (forwarded)
      await bestEffort(
        "remove the phone screen socket",
        localAdb(["-t", transport, "reverse", "--remove", address], deadlineSignal(3000)),
      );
    track.stop();
    await peer.close();
  }
}

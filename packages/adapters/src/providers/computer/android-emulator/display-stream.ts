import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { PhoneTakeoverAction } from "@rakazo/contracts";
import type { AndroidEmulatorTarget } from "./adb.js";
import { androidPngDimensions, androidTransport, localAdb } from "./adb.js";
import { commandFor } from "./device.js";
import { checkProjection } from "./projection-guard.js";

export type DisplayInput = {
  id: string;
  apply: (action: PhoneTakeoverAction, signal: AbortSignal) => Promise<boolean>;
};

// Android screenrecord's "frames" output is a little-endian length followed by
// width, height, row bytes, bytes per pixel, and the RGB pixels of each display update.
export async function* displayPixels(chunks: AsyncIterable<Buffer>, width: number, height: number) {
  const bytes = width * height * 3;
  const frame = Buffer.allocUnsafe(20 + bytes);
  let filled = 0;
  for await (const chunk of chunks) {
    let offset = 0;
    while (offset < chunk.length) {
      const count = chunk.copy(frame, filled, offset, offset + frame.length - filled);
      filled += count;
      offset += count;
      if (filled !== frame.length) continue;
      if (
        frame.readUInt32LE(0) !== bytes + 16 ||
        frame.readUInt32LE(4) !== width ||
        frame.readUInt32LE(8) !== height ||
        frame.readUInt32LE(12) !== width * 3 ||
        frame.readUInt32LE(16) !== 3
      )
        throw new Error("Invalid phone display frame");
      yield frame.subarray(20);
      filled = 0;
    }
  }
  if (filled) throw new Error("Incomplete phone display frame");
}

export async function* displayStream(
  target: AndroidEmulatorTarget,
  signal: AbortSignal,
  bind: (input?: DisplayInput) => void,
  canControl: () => boolean,
  fromHome?: true,
) {
  const id = await androidTransport(localAdb, target, signal);
  const read = (...args: string[]) => localAdb(["-t", id, ...args], signal);
  await checkProjection(read, fromHome ? canControl : undefined);
  const { default: sharp } = await import("sharp");
  // screenrecord fixes its output geometry for each recording. Reopen it periodically
  // to follow display rotation and to support devices with a recording time limit.
  while (!signal.aborted) {
    const size = androidPngDimensions(await read("exec-out", "screencap", "-p"));
    const scale = Math.min(1, 720 / Math.max(size.width, size.height));
    const width = Math.max(2, Math.round((size.width * scale) / 2) * 2);
    const height = Math.max(2, Math.round((size.height * scale) / 2) * 2);
    const frameId = randomUUID();
    const recording = spawn(
      "adb",
      [
        "-H",
        "127.0.0.1",
        "-P",
        "5037",
        "-t",
        id,
        "exec-out",
        "screenrecord",
        "--output-format=frames",
        "--size",
        `${width}x${height}`,
        "--time-limit",
        "10",
        "-",
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    const closed = new Promise<number | null>((resolve, reject) => {
      recording.once("error", reject);
      recording.once("close", resolve);
    });
    void closed.catch(() => recording.stdout.destroy());
    const stop = () => {
      recording.kill();
    };
    signal.addEventListener("abort", stop, { once: true });
    let received = false;
    let next = 0;
    try {
      signal.throwIfAborted();
      if (canControl())
        bind({
          id: frameId,
          async apply(action, requestSignal) {
            const lifetime = AbortSignal.any([signal, requestSignal]);
            if (action.kind === "tap" || action.kind === "swipe") {
              const currentSize = androidPngDimensions(
                await localAdb(["-t", id, "exec-out", "screencap", "-p"], lifetime),
              );
              if (currentSize.width !== size.width || currentSize.height !== size.height)
                return false;
            }
            const args = commandFor(action, size, new Map());
            if (!args || !canControl() || lifetime.aborted) return false;
            await localAdb(["-t", id, "shell", ...args], lifetime);
            return true;
          },
        });
      for await (const pixels of displayPixels(recording.stdout, width, height)) {
        signal.throwIfAborted();
        if (performance.now() < next) continue;
        next = performance.now() + 100;
        const jpeg = await sharp(pixels, { raw: { width, height, channels: 3 } })
          .jpeg({ quality: 65 })
          .toBuffer();
        received = true;
        yield { width, height, image: jpeg.toString("base64"), ...(canControl() && { frameId }) };
      }
      if ((await closed) !== 0 || !received) throw new Error("Phone display recording stopped");
    } finally {
      bind(undefined);
      signal.removeEventListener("abort", stop);
      stop();
    }
  }
}

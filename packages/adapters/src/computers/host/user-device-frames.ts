import {
  DISCONNECTED_MESSAGE,
  MAX_MESSAGE_BYTES,
} from "../../devices/transport/desktop-forwarding.js";
import type { HostComputerFrame } from "./host-computer-protocol.js";

export async function* framesToValues<T>(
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

export function isTerminal(frame: unknown) {
  const parsed = hostFrame(frame);
  return !parsed || "error" in parsed || "done" in parsed;
}

/** Buffers device frames for one request until its consumer reads them. */
export class FrameQueue implements AsyncIterable<unknown> {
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

import type { PhoneDevice } from "@rakazo/adapter-kit";
import { phoneActionResult } from "@rakazo/adapter-kit";
import type { PhoneDeviceRequest } from "./phone-device-protocol.js";
import { phoneDeviceFrame } from "./phone-device-protocol.js";

export async function singlePhoneReply(replies: AsyncIterable<unknown>) {
  let value: unknown;
  let received = false;
  for await (const reply of replies) {
    if (received) throw new Error("Phone gateway sent more than one reply");
    received = true;
    value = reply;
  }
  if (!received) throw new Error("Phone gateway closed without a reply");
  return value;
}

export function createPairedPhoneDevice(
  run: Omit<Extract<PhoneDeviceRequest, { method: "phoneObserve" }>, "method">,
  request: (request: PhoneDeviceRequest, signal: AbortSignal) => AsyncIterable<unknown>,
): PhoneDevice {
  const scope = { ...run };

  return {
    async observe(signal) {
      const raw = await singlePhoneReply(request({ ...scope, method: "phoneObserve" }, signal));
      const parsed = phoneDeviceFrame.safeParse(raw);
      if (!parsed.success) throw new Error("Phone gateway sent an invalid screen");
      const { image, ...frame } = parsed.data;
      return { ...frame, image: Buffer.from(image, "base64") };
    },
    async act(frameId, action, signal) {
      signal.throwIfAborted();
      try {
        const raw = await singlePhoneReply(
          request({ ...scope, method: "phoneApply", frameId, action }, signal),
        );
        return phoneActionResult.safeParse(raw).data ?? { status: "unknown" };
      } catch {
        // The paired transport cannot prove that an action was never delivered.
        return { status: "unknown" };
      }
    },
  };
}

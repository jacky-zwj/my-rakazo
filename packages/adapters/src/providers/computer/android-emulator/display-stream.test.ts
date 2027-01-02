import { expect, it } from "vitest";
import { displayPixels } from "./display-stream.js";

async function* chunks(...buffers: Buffer[]) {
  yield* buffers;
}

function displayFrame(color: number) {
  const packet = Buffer.alloc(26, color);
  for (const [index, field] of [22, 2, 1, 6, 3].entries()) packet.writeUInt32LE(field, index * 4);
  return packet;
}

it("preserves display updates split or combined across ADB reads", async () => {
  const first = displayFrame(40);
  const second = displayFrame(80);
  const stream = chunks(
    first.subarray(0, 3),
    first.subarray(3, 25),
    Buffer.concat([first.subarray(25), second.subarray(0, 22)]),
    second.subarray(22),
  );
  const colors: number[][] = [];
  for await (const rgb of displayPixels(stream, 2, 1)) colors.push([...rgb]);
  expect(colors).toEqual([Array(6).fill(40), Array(6).fill(80)]);
});

it("rejects a truncated display update or a recorder with different pixel geometry", async () => {
  const wrong = displayFrame(40);
  wrong.writeUInt32LE(4, 16);
  await expect(displayPixels(chunks(wrong), 2, 1).next()).rejects.toThrow(
    "Invalid phone display frame",
  );
  await expect(displayPixels(chunks(wrong.subarray(0, 12)), 2, 1).next()).rejects.toThrow(
    "Incomplete phone display frame",
  );
});

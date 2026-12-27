import { expect, it } from "vitest";
import { h264Payloads } from "./h264.js";

it("sends parameter sets before a fragmented IDR and preserves its bytes", () => {
  const sps = Buffer.from([0x67, 0x42, 0xe0, 0x1f]);
  const pps = Buffer.from([0x68, 0xce]);
  const idr = Buffer.alloc(2600, 0x52);
  idr[0] = 0x65;
  const prefix = Buffer.from([0, 0, 1]);
  const packets = h264Payloads(
    Buffer.concat([prefix, sps, Buffer.from([0]), prefix, pps, prefix, idr]),
  );
  expect(packets.slice(0, 2)).toEqual([sps, pps]);
  const fragments = packets.slice(2);
  expect(fragments.map((p) => [...p.subarray(0, 2)])).toEqual([
    [0x7c, 0x85],
    [0x7c, 0x05],
    [0x7c, 0x45],
  ]);
  expect(fragments.every((p) => p.length <= 1100)).toBe(true);
  expect(Buffer.concat(fragments.map((p) => p.subarray(2)))).toEqual(idr.subarray(1));
});

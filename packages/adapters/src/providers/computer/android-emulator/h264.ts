// MediaCodec emits Annex B access units. WebRTC packetization-mode=1 uses a
// single NAL per packet or FU-A fragments, with the RTP marker on the last one.
export function h264Payloads(frame: Buffer): Buffer[] {
  const prefix = Buffer.from([0, 0, 1]);
  const payloads: Buffer[] = [];
  let start = frame.indexOf(prefix);
  while (start !== -1) {
    const next = frame.indexOf(prefix, start + 3);
    let end = next === -1 ? frame.length : next;
    while (end > start + 3 && frame[end - 1] === 0) end--;
    const nal = frame.subarray(start + 3, end);
    if (nal.length > 1100) {
      const header = nal[0]!;
      for (let pos = 1; pos < nal.length; pos += 1098) {
        const last = pos + 1098 >= nal.length;
        const flags = (pos === 1 ? 0x80 : 0) | (last ? 0x40 : 0);
        payloads.push(
          Buffer.concat([
            Buffer.from([(header & 0xe0) | 28, flags | (header & 31)]),
            nal.subarray(pos, pos + 1098),
          ]),
        );
      }
    } else if (nal.length) payloads.push(nal);
    start = next;
  }
  return payloads;
}

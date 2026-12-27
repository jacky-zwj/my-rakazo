import { expect, it } from "vitest";
import { emulatorPairingLink, parseEmulatorPairingLink } from "./emulator-pairing.js";

it("carries the server origin in a link meant only for an emulator host", () => {
  const code = "A".repeat(43);
  const origin = "https://app.example.test";
  const link = emulatorPairingLink(origin, code)!;
  expect(parseEmulatorPairingLink(link)).toEqual({ serverUrl: origin, code });
  expect(parseEmulatorPairingLink(link.replace("pair-emulator", "pair"))).toBeNull();
  expect(parseEmulatorPairingLink(`${link}&code=${"B".repeat(43)}`)).toBeNull();
  expect(emulatorPairingLink("http://app.example.test", code)).toBeNull();
  const local = "http://127.0.0.1:8080";
  expect(parseEmulatorPairingLink(emulatorPairingLink(local, code)!)).toEqual({
    serverUrl: local,
    code,
  });
});

import { z } from "zod";
import { secureHttpOrigin } from "../clients/network-host.js";

const pairingCode = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);

export const emulatorPairingCodeResponse = z.object({
  code: pairingCode,
  expiresAt: z.iso.datetime(),
});
export type EmulatorPairingCode = z.infer<typeof emulatorPairingCodeResponse>;

export const emulatorPairingRequest = z.strictObject({
  code: pairingCode,
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine((name) => !/\p{Cc}/u.test(name)),
});

export const emulatorPairingResponse = z.strictObject({
  deviceId: z.string().min(1).max(64),
  token: z.string().regex(/^[a-f0-9]{64}$/u),
});

export const emulatorGatewayCredentials = emulatorPairingResponse.extend({ serverUrl: z.url() });

export function emulatorPairingLink(server: string, code: string) {
  const origin = secureHttpOrigin(server);
  if (!origin || !pairingCode.safeParse(code).success) return null;
  const params = new URLSearchParams({ server: origin, code });
  return `rakazo://pair-emulator?${params}`;
}

export function parseEmulatorPairingLink(link: string) {
  const parsed = URL.parse(link.trim());
  if (parsed?.protocol !== "rakazo:" || parsed.hostname !== "pair-emulator") return null;
  if (parsed.username || parsed.password || parsed.port || parsed.hash || parsed.pathname)
    return null;
  if (
    parsed.searchParams.size !== 2 ||
    !parsed.searchParams.has("server") ||
    !parsed.searchParams.has("code")
  )
    return null;
  const server = parsed.searchParams.get("server");
  const origin = secureHttpOrigin(server ?? undefined);
  const code = pairingCode.safeParse(parsed.searchParams.get("code"));
  return origin && server === origin && code.success
    ? { serverUrl: origin, code: code.data }
    : null;
}

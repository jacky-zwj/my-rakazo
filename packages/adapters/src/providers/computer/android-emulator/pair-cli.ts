import { open, unlink } from "node:fs/promises";
import { stderr, stdin } from "node:process";
import { createInterface } from "node:readline";
import {
  EMULATOR_PAIRING_EXCHANGE_PATH,
  emulatorPairingRequest,
  emulatorPairingResponse,
  parseEmulatorPairingLink,
} from "@rakazo/contracts";
import { ClientError, deadlineSignal, readBoundedJsonResponse } from "@rakazo/core";

async function readLink() {
  const input = createInterface({ input: stdin, crlfDelay: Infinity });
  if (stdin.isTTY) stderr.write("Paste the emulator pairing link and press Enter.\n");
  try {
    for await (const line of input) return parseEmulatorPairingLink(line);
    return null;
  } finally {
    input.close();
  }
}

async function main() {
  const [fileName, name = "Android phone", extra] = process.argv.slice(2);
  if (!fileName || extra !== undefined) {
    throw new ClientError("BAD_REQUEST", "Usage: pnpm phone:pair <credentials-file> [device-name]");
  }
  const link = await readLink();
  const request = link && emulatorPairingRequest.safeParse({ code: link.code, name });
  if (!link || !request?.success) {
    throw new ClientError("BAD_REQUEST", "Provide a valid emulator pairing link and device name.");
  }

  const file = await open(fileName, "wx", 0o600).catch(() => {
    throw new ClientError("CONFLICT", "Choose a new writable credentials file.");
  });
  let saved = false;
  try {
    const response = await fetch(new URL(EMULATOR_PAIRING_EXCHANGE_PATH, link.serverUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request.data),
      redirect: "error",
      signal: deadlineSignal(10_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) {
        throw new ClientError("UNAUTHORIZED", "The pairing link is invalid, used or expired.");
      }
      if (response.status === 409) {
        throw new ClientError("CONFLICT", "Remove an emulator in Settings before pairing another.");
      }
      throw new ClientError("BAD_REQUEST", "The server refused the emulator pairing.");
    }
    const credentials = emulatorPairingResponse.parse(
      await readBoundedJsonResponse(response, 4096),
    );
    await file.writeFile(`${JSON.stringify({ ...credentials, serverUrl: link.serverUrl })}\n`);
    await file.sync();
    saved = true;
  } finally {
    await file.close();
    if (!saved) await unlink(fileName);
  }
  stderr.write("Phone paired. Credentials saved.\n");
}

try {
  await main();
} catch (error) {
  const message = error instanceof ClientError ? error.message : "Could not pair the emulator.";
  stderr.write(`${message}\n`);
  process.exitCode = 1;
}

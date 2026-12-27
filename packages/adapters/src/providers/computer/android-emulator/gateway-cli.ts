import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { text } from "node:stream/consumers";
import { emulatorGatewayCredentials, phoneGatewayCatalog } from "@rakazo/contracts";
import { secureHttpOrigin } from "@rakazo/contracts/network-host";
import { z } from "zod";
import { phoneDeviceBinding } from "../../../devices/transport/phone-device-protocol.js";
import { startPairedPhoneClient } from "../../../devices/transport/user-device-client.js";
import { validateTarget } from "./adb.js";
import { createAndroidEmulatorGateway } from "./gateway.js";

const gatewaySettings = z.strictObject({
  // A USB phone has no AVD; validateTarget tells the two kinds of target apart.
  target: z.union([
    z.strictObject({ serial: z.string(), avd: z.string() }),
    z.strictObject({ serial: z.string() }),
  ]),
  apps: z.record(z.string().min(1).max(256), z.string()),
  foregroundApps: z.array(z.string().regex(/^[A-Za-z][\w.]*$/u)),
});
const fixed = gatewaySettings.extend({ binding: phoneDeviceBinding });
const managed = gatewaySettings.extend({
  launcherPackage: phoneGatewayCatalog.shape.launcherPackage,
});
const inline = emulatorGatewayCredentials.pick({ serverUrl: true, token: true }).shape;
const stored = { credentialsFile: z.string().min(1) };
const gatewayConfig = z.union([
  fixed.extend(inline),
  fixed.extend(stored),
  managed.extend(inline),
  managed.extend(stored),
]);

async function main() {
  const config = gatewayConfig.safeParse(JSON.parse(await text(process.stdin)));
  if (!config.success) throw new Error("Invalid phone gateway configuration");
  const options = config.data;
  const { serverUrl, token } =
    "credentialsFile" in options
      ? emulatorGatewayCredentials.parse(
          JSON.parse(await readFile(options.credentialsFile, "utf8")),
        )
      : options;
  if (secureHttpOrigin(serverUrl) === null) throw new Error("Use HTTPS or loopback");
  validateTarget(options.target);
  const phone = createAndroidEmulatorGateway(options);

  if (process.platform !== "linux") throw new Error("The phone gateway requires a Linux host");
  // The kernel releases this local lock if the gateway exits. It never serves requests.
  const lock = createServer((socket) => {
    socket.destroy();
  });
  const ready = once(lock, "listening");
  lock.listen({ path: `\0rakazo-phone-${options.target.serial}` });
  try {
    await ready;
  } catch {
    throw new Error("Could not reserve the configured Android device");
  }

  const client = startPairedPhoneClient({
    serverUrl,
    token,
    phone,
    onRevoked() {
      process.stderr.write("Phone gateway pairing was revoked\n");
      process.exitCode = 1;
      close();
    },
  });
  process.once("SIGINT", close);
  process.once("SIGTERM", close);

  function close() {
    process.removeListener("SIGINT", close);
    process.removeListener("SIGTERM", close);
    client.close();
    lock.unref();
  }
}

try {
  await main();
} catch {
  process.stderr.write(
    "Could not start the phone gateway. Check the local configuration and device reservation.\n",
  );
  process.exitCode = 1;
}

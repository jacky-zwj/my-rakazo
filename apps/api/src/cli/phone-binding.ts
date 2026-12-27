import { text } from "node:stream/consumers";
import { PostgresRealtimeFanout } from "@rakazo/adapters";
import { phoneNavigationBindingInput } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import {
  configurePhoneBinding,
  createDb,
  pairedDeviceChangesScope,
  runAsSystem,
  spaceChangesTopic,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { loadEnv } from "../env.js";

async function main() {
  const input = phoneNavigationBindingInput.safeParse(JSON.parse(await text(process.stdin)));
  if (!input.success) throw new ClientError("BAD_REQUEST", "Invalid test phone binding");
  const env = loadEnv();
  const { prisma, pool } = createDb(env.databaseUrl);
  const realtime = new PostgresRealtimeFanout({
    connectionString: env.realtimeDatabaseUrl,
    publisher: pool,
  });
  try {
    const binding = await runAsSystem("configure a test phone binding", () =>
      configurePhoneBinding(prisma, input.data, (userId) =>
        bestEffort(
          "signal a new emulator binding",
          realtime.publish(spaceChangesTopic(pairedDeviceChangesScope(userId)), "pairedDevices"),
        ),
      ),
    );
    process.stdout.write(`${JSON.stringify(binding)}\n`);
  } finally {
    await realtime.close();
    await prisma.$disconnect();
    await pool.end();
  }
}

try {
  await main();
} catch (error) {
  const message = error instanceof ClientError ? error.message : "Could not bind the test phone.";
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

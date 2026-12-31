import { PHONE_PROJECTION_ACTIVE } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";

class ProjectionActive extends ClientError {}

/** Only an open Rakazo projection registers this receiver on the target display. */
export async function checkProjection(read: (...args: string[]) => Promise<Buffer>) {
  const reply = await read(
    "shell",
    "am",
    "broadcast",
    "--user",
    "current",
    "-f",
    "0x40000000",
    "-a",
    "com.rakazo.phone.CHECK_PROJECTION",
  );
  if (/^Broadcast completed: result=19873$/mu.test(reply.toString("utf8").trim()))
    throw new ProjectionActive("CONFLICT", PHONE_PROJECTION_ACTIVE);
}

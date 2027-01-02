import { PHONE_PROJECTION_ACTIVE } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";

class ProjectionActive extends ClientError {}

type TargetCommand = (...args: string[]) => Promise<Buffer>;

/** Only an open Rakazo projection registers this receiver on the target display. */
async function viewerOpen(read: TargetCommand) {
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
  const code = /^Broadcast completed: result=(-?\d+)$/mu.exec(reply.toString("utf8").trim())?.[1];
  if (code === undefined) throw new Error("Could not check the target phone display");
  return code === "19873";
}

export async function checkProjection(read: TargetCommand, canReturnHome?: () => boolean) {
  if (!(await viewerOpen(read))) return;
  if (canReturnHome?.()) {
    await read(
      "shell",
      "am",
      "start",
      "-W",
      "--user",
      "current",
      "-a",
      "android.intent.action.MAIN",
      "-c",
      "android.intent.category.HOME",
    );
    if (!(await viewerOpen(read))) return;
  }
  throw new ProjectionActive("CONFLICT", PHONE_PROJECTION_ACTIVE);
}

import { removeUserLocation, saveUserLocation, userLocationStatus } from "@rakazo/db";
import type { RouterContext } from "../routes/context.js";

/** Where this account's phones report they are, so a phone task starts from there. */
export function locationRoutes({ deps, authed }: RouterContext) {
  return {
    report: authed.location.report.handler(async ({ context, input }) => {
      await saveUserLocation(deps.prisma, context.actor.userId, input);
      return { ok: true as const };
    }),
    status: authed.location.status.handler(({ context }) =>
      userLocationStatus(deps.prisma, context.actor.userId),
    ),
    disable: authed.location.disable.handler(async ({ context }) => {
      await removeUserLocation(deps.prisma, context.actor.userId);
      return { ok: true as const };
    }),
  };
}

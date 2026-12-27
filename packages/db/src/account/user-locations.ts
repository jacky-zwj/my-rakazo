import type { LocationFix, UserLocationStatus } from "@rakazo/contracts";
import {
  LOCATION_FRESH_FOR_MS,
  LOCATION_REPORT_MAX_AGE_MS,
  LOCATION_RETENTION_MS,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";

type LocationDb = Pick<PrismaClient, "userLocation">;

const age = (at: Date, now: Date) => now.getTime() - at.getTime();

/** The phone app's latest fix, replacing the previous one. Storing it is the owner's choice. */
export async function saveUserLocation(
  db: LocationDb,
  userId: string,
  fix: LocationFix,
  now = new Date(),
) {
  const stale = age(new Date(fix.capturedAt), now);
  if (stale > LOCATION_REPORT_MAX_AGE_MS || stale < -60_000)
    throw new ClientError(
      "BAD_REQUEST",
      "The location fix is too old to be where the person is now",
    );
  await db.userLocation.upsert({
    where: { userId },
    create: { userId, ...fix },
    update: {
      latitude: fix.latitude,
      longitude: fix.longitude,
      accuracyMeters: fix.accuracyMeters,
      capturedAt: new Date(fix.capturedAt),
    },
    select: { userId: true },
  });
}

/** Whether the phone app reports the owner's location and when it last did. No coordinates. */
export async function userLocationStatus(
  db: LocationDb,
  userId: string,
  now = new Date(),
): Promise<UserLocationStatus> {
  const row = await db.userLocation.findUnique({ where: { userId }, select: { capturedAt: true } });
  if (!row) return { enabled: false, updatedAt: null };
  // A fix nobody refreshed for days says where the person was, and is not kept.
  if (age(row.capturedAt, now) > LOCATION_RETENTION_MS) {
    await db.userLocation.deleteMany({ where: { userId } });
    return { enabled: false, updatedAt: null };
  }
  return { enabled: true, updatedAt: row.capturedAt.toISOString() };
}

/** The fix a phone task may place on its phone, while it still says where the person is. */
export async function freshUserLocation(
  db: LocationDb,
  userId: string,
  now = new Date(),
): Promise<LocationFix | null> {
  return runAsSystem("place the owner's reported location on their phone", async () => {
    const row = await db.userLocation.findUnique({ where: { userId } });
    if (!row || age(row.capturedAt, now) > LOCATION_FRESH_FOR_MS) return null;
    return {
      latitude: row.latitude,
      longitude: row.longitude,
      ...(row.accuracyMeters !== null && { accuracyMeters: row.accuracyMeters }),
      capturedAt: row.capturedAt.toISOString(),
    };
  });
}

/** Turns reporting off and forgets the fix. */
export async function removeUserLocation(db: LocationDb, userId: string) {
  await db.userLocation.deleteMany({ where: { userId } });
}

import {
  LOCATION_FRESH_FOR_MS,
  LOCATION_REPORT_MAX_AGE_MS,
  LOCATION_RETENTION_MS,
} from "@rakazo/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import {
  freshUserLocation,
  removeUserLocation,
  saveUserLocation,
  userLocationStatus,
} from "./user-locations.js";

const runtimeUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && runtimeUrl ? describe : describe.skip;

describePostgres("user locations (PostgreSQL)", () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const ownerId = `location-user-${suffix}`;
  const otherId = `location-other-${suffix}`;
  const spaceId = `location-space-${suffix}`;
  const ownerScope = { spaceId, userId: ownerId };
  const otherScope = { spaceId, userId: otherId };
  const now = new Date("2026-12-27T10:00:00.000Z");
  /** The runtime login, which the policies apply to. */
  let db: Db;
  let owner: Db;
  let close: () => Promise<void>;

  const fix = (capturedAt: Date, latitude = 32.0562) => ({
    latitude,
    longitude: 118.7778,
    accuracyMeters: 12,
    capturedAt: capturedAt.toISOString(),
  });
  const stored = async (userId = ownerId) =>
    (await owner.userLocation.findMany({ where: { userId } })).map((row) => ({
      ...row,
      capturedAt: row.capturedAt.toISOString(),
    }));

  beforeAll(async () => {
    const runtime = createDb(runtimeUrl!);
    const fixtures = createDb(process.env.DATABASE_MIGRATION_URL ?? runtimeUrl!);
    db = runtime.prisma;
    owner = asSystem(fixtures.prisma);
    close = async () => {
      await owner.userLocation.deleteMany({ where: { userId: { in: [ownerId, otherId] } } });
      await owner.user.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
      await fixtures.prisma.$disconnect();
      await fixtures.pool.end();
    };
    for (const userId of [ownerId, otherId])
      await owner.user.create({
        data: { id: userId, name: "Location", email: `${userId}@example.test` },
      });
  });

  beforeEach(async () => {
    await owner.userLocation.deleteMany({ where: { userId: ownerId } });
  });
  afterAll(async () => close?.());

  it("keeps the latest fix, and hands it to a phone task while it says where the person is", async () => {
    await runAsTenant(ownerScope, async () => {
      await saveUserLocation(db, ownerId, fix(new Date(now.getTime() - 60_000), 31.2), now);
      await saveUserLocation(db, ownerId, fix(now), now);
    });

    expect(await stored()).toMatchObject([fix(now)]);
    expect(await runAsTenant(ownerScope, () => userLocationStatus(db, ownerId, now))).toEqual({
      enabled: true,
      updatedAt: now.toISOString(),
    });
    expect(await freshUserLocation(db, ownerId, now)).toEqual(fix(now));
  });

  it("refuses a fix that says where the person was, or one from the future", async () => {
    await expect(
      runAsTenant(ownerScope, () =>
        saveUserLocation(
          db,
          ownerId,
          fix(new Date(now.getTime() - LOCATION_REPORT_MAX_AGE_MS - 1)),
          now,
        ),
      ),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    await expect(
      runAsTenant(ownerScope, () =>
        saveUserLocation(db, ownerId, fix(new Date(now.getTime() + 61_000)), now),
      ),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    expect(await stored()).toEqual([]);
    expect(await runAsTenant(ownerScope, () => userLocationStatus(db, ownerId, now))).toEqual({
      enabled: false,
      updatedAt: null,
    });
  });

  it("hands no fix to a phone task once it is older than the task would trust", async () => {
    await runAsTenant(ownerScope, () =>
      saveUserLocation(db, ownerId, fix(new Date(now.getTime() - 60_000)), now),
    );

    expect(await freshUserLocation(db, ownerId, now)).toEqual(
      fix(new Date(now.getTime() - 60_000)),
    );
    const later = new Date(now.getTime() + LOCATION_FRESH_FOR_MS);
    expect(await freshUserLocation(db, ownerId, later)).toBeNull();
    // Sharing is still on: the owner's phone may yet report again.
    expect(
      await runAsTenant(ownerScope, () => userLocationStatus(db, ownerId, later)),
    ).toMatchObject({ enabled: true });
  });

  it("forgets a fix nobody refreshed for days, and the last one when the owner turns sharing off", async () => {
    const later = new Date(now.getTime() + LOCATION_RETENTION_MS + 1);
    expect(await runAsTenant(ownerScope, () => userLocationStatus(db, ownerId, later))).toEqual({
      enabled: false,
      updatedAt: null,
    });
    expect(await stored()).toEqual([]);

    await runAsTenant(ownerScope, () => saveUserLocation(db, ownerId, fix(now), now));
    await runAsTenant(ownerScope, () => removeUserLocation(db, ownerId));
    expect(await stored()).toEqual([]);
    expect(await freshUserLocation(db, ownerId, now)).toBeNull();
  });

  it("keeps one owner's location from another signed-in owner", async () => {
    await runAsTenant(ownerScope, () => saveUserLocation(db, ownerId, fix(now), now));

    expect(await runAsTenant(ownerScope, () => db.userLocation.findMany())).toMatchObject([
      { latitude: 32.0562 },
    ]);
    expect(await runAsTenant(otherScope, () => db.userLocation.findMany())).toEqual([]);
    await expect(
      runAsTenant(otherScope, () => saveUserLocation(db, ownerId, fix(now, 31.2), now)),
    ).rejects.toThrow();
    // A delete the policy hides from reaches nothing, and says nothing.
    await runAsTenant(otherScope, () => removeUserLocation(db, ownerId));
    expect(await stored()).toMatchObject([fix(now)]);
  });
});

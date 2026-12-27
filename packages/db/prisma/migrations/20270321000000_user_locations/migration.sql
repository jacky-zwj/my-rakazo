-- CreateTable
CREATE TABLE "user_locations" (
    "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "accuracyMeters" DOUBLE PRECISION,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_locations_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "user_locations_latitude_check" CHECK ("latitude" >= -90 AND "latitude" <= 90),
    CONSTRAINT "user_locations_longitude_check" CHECK ("longitude" >= -180 AND "longitude" <= 180)
);

ALTER TABLE "user_locations" ENABLE ROW LEVEL SECURITY;
-- Only the person's own signed-in request reads or writes their fix; jobs that place it on a
-- phone name their bypass.
CREATE POLICY user_locations_tenant ON "user_locations"
  USING ("userId" = NULLIF(current_setting('app.user_id', true), ''));
CREATE POLICY user_locations_system ON "user_locations"
  USING ((SELECT app_rls_bypass()));

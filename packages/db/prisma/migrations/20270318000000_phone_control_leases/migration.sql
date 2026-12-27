CREATE TABLE "phone_control_leases" (
  "deviceId" TEXT PRIMARY KEY REFERENCES "user_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "bindingId" TEXT NOT NULL,
  "generation" INTEGER NOT NULL CHECK ("generation" > 0),
  "holder" TEXT NOT NULL,
  "runId" TEXT,
  "runFence" INTEGER,
  "expiresAt" TIMESTAMP(3),
  CONSTRAINT "phone_control_leases_holder" CHECK (
    ("holder" = 'run' AND "runId" IS NOT NULL AND "runFence" IS NOT NULL AND "expiresAt" IS NOT NULL)
    OR ("holder" IN ('manual', 'idle') AND "runId" IS NULL AND "runFence" IS NULL AND "expiresAt" IS NULL)
  )
);

ALTER TABLE "phone_control_leases" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "phone_control_leases_system" ON "phone_control_leases"
  USING ((SELECT app_rls_bypass()));

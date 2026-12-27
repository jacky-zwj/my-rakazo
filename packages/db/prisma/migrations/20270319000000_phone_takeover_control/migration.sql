ALTER TABLE "phone_control_leases" DROP CONSTRAINT "phone_control_leases_holder",
  ADD CONSTRAINT "phone_control_leases_holder" CHECK (
    ("holder" = 'run' AND "runId" IS NOT NULL AND "runFence" IS NOT NULL AND "expiresAt" IS NOT NULL)
    OR ("holder" = 'takeover' AND "runId" IS NOT NULL AND "runFence" IS NOT NULL AND "expiresAt" IS NULL)
    OR ("holder" IN ('manual', 'idle') AND "runId" IS NULL AND "runFence" IS NULL AND "expiresAt" IS NULL)
  );

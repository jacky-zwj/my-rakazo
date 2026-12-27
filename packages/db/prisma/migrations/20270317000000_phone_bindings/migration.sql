CREATE TABLE "phone_bindings" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" TEXT NOT NULL,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "deviceId" TEXT NOT NULL REFERENCES "user_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "credentialId" TEXT NOT NULL REFERENCES "user_model_credentials"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "modelId" TEXT NOT NULL,
  "apps" JSONB NOT NULL,
  "launcherPackage" TEXT NOT NULL
);

CREATE UNIQUE INDEX "phone_bindings_botId_key" ON "phone_bindings"("botId");
CREATE UNIQUE INDEX "phone_bindings_deviceId_key" ON "phone_bindings"("deviceId");
CREATE INDEX "phone_bindings_spaceId_idx" ON "phone_bindings"("spaceId");
CREATE INDEX "phone_bindings_credentialId_idx" ON "phone_bindings"("credentialId");

ALTER TABLE "phone_bindings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "phone_bindings_tenant_read" ON "phone_bindings" FOR SELECT
  USING ("spaceId" = current_setting('app.space_id', true) AND "userId" = current_setting('app.user_id', true));
CREATE POLICY "phone_bindings_system" ON "phone_bindings"
  USING ((SELECT app_rls_bypass()));

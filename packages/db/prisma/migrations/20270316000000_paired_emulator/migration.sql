ALTER TABLE "user_devices"
  DROP CONSTRAINT "user_devices_kind",
  ADD CONSTRAINT "user_devices_kind" CHECK ("kind" IN ('computer', 'mobile', 'emulator'));

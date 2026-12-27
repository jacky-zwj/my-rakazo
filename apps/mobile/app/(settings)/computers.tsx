import { useLingui } from "@lingui/react/macro";
import { secureHttpOrigin } from "@rakazo/contracts/network-host";
import { refreshQueriesAfterSignal } from "@rakazo/core";
import { removeEmulatorDescription } from "@rakazo/i18n/computer-usage";
import { useState } from "react";
import { Alert, RefreshControl, StyleSheet, Text } from "react-native";
import { ComputerSizeRow, computerSizeRead } from "../../components/computers/computer-size-row";
import { EmulatorDeviceSettings } from "../../components/computers/emulator-device-settings";
import { SettingsGroup, SettingsRow } from "../../components/settings/settings-group";
import { SettingsScreen } from "../../components/settings/settings-screen";
import { EmptyState } from "../../components/ui/empty-state";
import { LoadFailure } from "../../components/ui/load-failure";
import { LoadingIndicator } from "../../components/ui/loading-indicator";
import { listUserDevices, removeUserDevice } from "../../lib/account/user-devices";
import { currentApiBase } from "../../lib/api/api";
import { useSpaceChanges } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { mobileTokens } from "../../lib/appearance/appearance";
import { useThemedStyles } from "../../lib/native/native";
import { accountQuery, queryClient, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { ACCOUNT_SETTINGS } from "../../lib/query/settings-target";

export default function ComputersSettings() {
  const styles = useThemedStyles(createStyles);
  const { t } = useLingui();
  const devicesRead = accountQuery("userDevices", listUserDevices);
  const devicesQuery = useScreenQuery(devicesRead);
  useSpaceChanges(
    "pairedDevices",
    () => refreshQueriesAfterSignal(queryClient, { queryKey: devicesRead.queryKey }),
    true,
    { onForeground: false },
  );
  const cloudQuery = useScreenQuery(computerSizeRead(ACCOUNT_SETTINGS));
  const cloud = cloudQuery.data;
  const [refreshing, setRefreshing] = useState(false);

  // Paired devices are not an rpc, so this save writes through their own route.
  const removal = useSave({
    target: ACCOUNT_SETTINGS,
    stale: [devicesRead.queryKey],
    save: async (deviceId: string) => {
      await removeUserDevice(deviceId);
      // Gone even if the read that follows fails.
      queryClient.setQueryData(devicesRead.queryKey, (listed) =>
        listed
          ? {
              ...listed,
              devices: listed.devices.filter((kept) => kept.deviceId !== deviceId),
              emulators: listed.emulators.filter((kept) => kept.deviceId !== deviceId),
            }
          : listed,
      );
    },
  });
  // A removal in flight already reads as gone.
  const visible = (device: { deviceId: string }) =>
    !(removal.pending && removal.input === device.deviceId);
  const devices = devicesQuery.data?.devices.filter(visible);
  const emulators = devicesQuery.data?.emulators.filter(visible);
  const pairingOrigin = devicesQuery.data?.emulatorPairing
    ? secureHttpOrigin(currentApiBase())
    : null;
  const loadFailure = devicesQuery.error ?? cloudQuery.error;
  const loadError = loadFailure ? errorText(loadFailure, t`Could not load`) : null;
  const error = removal.error ? errorText(removal.error, t`Could not remove`) : loadError;

  async function refresh() {
    setRefreshing(true);
    removal.reset();
    await Promise.all([devicesQuery.refetch(), cloudQuery.refetch()]);
    setRefreshing(false);
  }

  function confirmRemove(device: { name: string; deviceId: string }, description: string) {
    if (removal.pending) return;
    Alert.alert(t`Remove ${device.name}?`, description, [
      { text: t`Cancel`, style: "cancel" },
      { text: t`Remove`, style: "destructive", onPress: () => removal.run(device.deviceId) },
    ]);
  }

  return (
    <SettingsScreen
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
    >
      {!devices && !error ? <LoadingIndicator accessibilityLabel={t`Loading…`} /> : null}
      {cloud ? (
        <SettingsGroup>
          <ComputerSizeRow target={ACCOUNT_SETTINGS} setting={cloud} />
        </SettingsGroup>
      ) : null}
      {!pairingOrigin && devices?.length === 0 && emulators?.length === 0 && cloud === null ? (
        <EmptyState message={t`No paired computers`} />
      ) : null}
      {devices?.length ? (
        <SettingsGroup label={cloud ? t`Your devices` : undefined}>
          {devices.map((device) => {
            const status = device.connected ? t`Connected` : t`Offline`;
            return (
              <SettingsRow
                key={device.deviceId}
                accessibilityRole="button"
                accessibilityLabel={t`Remove ${device.name}, ${status}`}
                disabled={removal.pending}
                onPress={() =>
                  confirmRemove(device, t`This computer will stop running bots for your account`)
                }
                title={device.name}
                value={status}
              />
            );
          })}
        </SettingsGroup>
      ) : null}
      {pairingOrigin || emulators?.length ? (
        <EmulatorDeviceSettings
          emulators={emulators ?? []}
          pairingOrigin={pairingOrigin}
          removing={removal.pending}
          onBindingChanged={() => devicesQuery.refetch()}
          onRemove={(emulator) => confirmRemove(emulator, removeEmulatorDescription())}
        />
      ) : null}
      {removal.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : loadError ? (
        <LoadFailure
          message={loadError}
          onRetry={() => void Promise.all([devicesQuery.refetch(), cloudQuery.refetch()])}
        />
      ) : null}
    </SettingsScreen>
  );
}

function createStyles() {
  const tokens = mobileTokens();
  return StyleSheet.create({
    content: { gap: 16 },
    error: { color: tokens.destructive, fontSize: 15 },
  });
}

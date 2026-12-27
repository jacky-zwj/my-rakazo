import { MenuView } from "@expo/ui/community/menu";
import { useLingui } from "@lingui/react/macro";
import type { UserEmulatorSummary } from "@rakazo/contracts";
import { emulatorPairingLink } from "@rakazo/contracts";
import {
  emulatorCheckMessage,
  emulatorLabels,
  emulatorPairingExpired,
  emulatorPairingInstructions,
} from "@rakazo/i18n/computer-usage";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Alert } from "react-native";
import { checkUserEmulator, createEmulatorPairingCode } from "../../lib/account/user-devices";
import { currentApiBase } from "../../lib/api/api";
import { currentSessionGeneration } from "../../lib/api/session";
import { useSave } from "../../lib/query/query";
import { ACCOUNT_SETTINGS } from "../../lib/query/settings-target";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";
import { EmulatorBindingEditor } from "./emulator-binding-editor";

export function EmulatorDeviceSettings({
  emulators,
  pairingOrigin,
  removing,
  onRemove,
  onBindingChanged,
}: {
  emulators: UserEmulatorSummary[];
  pairingOrigin: string | null;
  removing: boolean;
  onRemove: (emulator: UserEmulatorSummary) => void;
  onBindingChanged: () => Promise<unknown>;
}) {
  const { t } = useLingui();
  const [editingId, setEditingId] = useState<string>();
  const editing = emulators.find(({ deviceId }) => deviceId === editingId);
  const check = useSave({
    target: ACCOUNT_SETTINGS,
    save: (emulator: UserEmulatorSummary) => checkUserEmulator(emulator.deviceId),
    onSaved: (status, emulator) => Alert.alert(emulator.name, emulatorCheckMessage(status)),
    onFailed: () => Alert.alert(t`Could not test the emulator connection`),
  });
  const failure = t`Could not create an emulator pairing link`;
  const pair = useSave({
    target: ACCOUNT_SETTINGS,
    sensitive: true,
    save: async (origin: string) => {
      const base = currentApiBase();
      const generation = currentSessionGeneration();
      const { code, expiresAt } = await createEmulatorPairingCode();
      const link = emulatorPairingLink(origin, code);
      if (!link) throw new Error(failure);
      return { link, expiresAt, base, generation };
    },
    onFailed: () => Alert.alert(failure),
    onSaved: ({ link, expiresAt, base, generation }) => {
      Alert.alert(t`Pair emulator`, emulatorPairingInstructions(), [
        { text: t`Cancel`, style: "cancel" },
        {
          text: t`Copy pairing link`,
          onPress: () => {
            if (base !== currentApiBase() || generation !== currentSessionGeneration()) return;
            if (Date.parse(expiresAt) <= Date.now()) {
              Alert.alert(t`Pair emulator`, emulatorPairingExpired());
              return;
            }
            const copyFailed = () => Alert.alert(t`Could not copy the link`);
            void Clipboard.setStringAsync(link).then((ok) => {
              if (!ok) copyFailed();
            }, copyFailed);
          },
        },
      ]);
    },
  });
  const disabled = removing || check.pending;
  return editing ? (
    <EmulatorBindingEditor
      key={editing.deviceId}
      emulator={editing}
      onClose={() => setEditingId(undefined)}
      onChanged={onBindingChanged}
    />
  ) : (
    <SettingsGroup label={t`Android emulators`}>
      {pairingOrigin ? (
        <SettingsRow
          title={t`Pair emulator`}
          accessibilityRole="button"
          disabled={pair.pending}
          onPress={() => pair.run(pairingOrigin)}
        />
      ) : null}
      {emulators.map((emulator) => {
        const { connection, binding } = emulatorLabels(emulator);
        const status =
          check.pending && check.input?.deviceId === emulator.deviceId
            ? t`Testing connection…`
            : connection;
        return (
          <MenuView
            key={emulator.deviceId}
            actions={[
              { id: "binding", title: t`Manage binding`, attributes: { disabled } },
              { id: "test", title: t`Test connection`, attributes: { disabled } },
              { id: "remove", title: t`Remove`, attributes: { disabled, destructive: true } },
            ]}
            onPressAction={({ nativeEvent }) => {
              if (disabled) return;
              if (nativeEvent.event === "binding") setEditingId(emulator.deviceId);
              if (nativeEvent.event === "test") check.run(emulator);
              if (nativeEvent.event === "remove") onRemove(emulator);
            }}
          >
            <SettingsRow
              accessibilityRole="button"
              accessibilityLabel={t`${emulator.name}, ${status}, ${binding}`}
              disabled={disabled}
              title={emulator.name}
              detail={binding}
              value={status}
              chevron="down"
            />
          </MenuView>
        );
      })}
    </SettingsGroup>
  );
}

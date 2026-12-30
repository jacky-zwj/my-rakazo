import { useLingui } from "@lingui/react/macro";
import type { ComputerMode, EmulatorBindingEdit, EmulatorBindingView } from "@rakazo/contracts";
import { emulatorBindingProblem } from "@rakazo/i18n/computer-usage";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { listUserDevices } from "../../lib/account/user-devices";
import { errorText } from "../../lib/api/user-error";
import { accountQuery, rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { NativeMenuPicker } from "../native/native-menu-picker";
import { SettingsGroup, SettingsRow, SettingsSwitch } from "../settings/settings-group";

import { useComputerHomeVersionRows } from "./computer-home-versions";
import { useComputerMaintenanceRows } from "./computer-maintenance-actions";

export function ComputerSettings({
  botId,
  mode,
  canEdit,
  selectedAccess,
  onChange,
}: {
  botId: string;
  mode: ComputerMode;
  canEdit: boolean;
  selectedAccess: boolean;
  onChange: (mode: ComputerMode) => void;
}) {
  const { t } = useLingui();
  const maintenance = useComputerMaintenanceRows(botId, canEdit);
  const versions = useComputerHomeVersionRows(botId);
  return (
    <SettingsGroup>
      <SettingsSwitch
        label={t`Own computer`}
        value={mode === "dedicated"}
        disabled={!canEdit || selectedAccess}
        onChange={(value) => onChange(value ? "dedicated" : "team")}
      />
      {maintenance}
      {versions}
    </SettingsGroup>
  );
}

export function BotDeviceSettings({
  botId,
  binding,
}: {
  botId: string;
  binding: EmulatorBindingView | null;
}) {
  const { t } = useLingui();
  const router = useRouter();
  const [choosing, setChoosing] = useState(false);
  const [picked, setPicked] = useState("");
  const devices = accountQuery("userDevices", listUserDevices);
  const listed = useScreenQuery(devices);
  const phones = listed.data?.emulators.filter((phone) => !phone.botName) ?? [];
  const setup = useScreenQuery(rpcQuery("devices/emulatorBinding", { deviceId: picked }), {
    enabled: choosing && !!picked,
  });
  const save = useSave({
    save: (input: EmulatorBindingEdit, send) => send("devices/setEmulatorBinding", input),
    stale: [
      devices.queryKey,
      rpcQuery("devices/emulatorBindingForBot", { botId }).queryKey,
      rpcQuery("bots/get", { botId }).queryKey,
    ],
    onSaved: () => {
      setChoosing(false);
      setPicked("");
    },
    onFailed: (error) => Alert.alert(errorText(error, t`Could not change the emulator binding`)),
  });
  const phone = listed.data?.emulators.find((item) => item.deviceId === binding?.deviceId);
  const problem = setup.data && emulatorBindingProblem(setup.data.state);
  const model = setup.data?.model;
  function select(key: string) {
    if (save.pending) return;
    if (key === "phone") {
      setChoosing(true);
      return;
    }
    if (!binding?.deviceId || !binding.bindingId) {
      setChoosing(false);
      setPicked("");
      return;
    }
    const change = {
      deviceId: binding.deviceId,
      expectedBindingId: binding.bindingId,
      botId: null,
    };
    Alert.alert(
      t`Unbind ${phone?.name ?? t`Phone`}?`,
      t`This bot will use computers instead of this phone.`,
      [
        { text: t`Cancel`, style: "cancel" },
        { text: t`Unbind`, style: "destructive", onPress: () => save.run(change) },
      ],
    );
  }
  return (
    <SettingsGroup>
      <SettingsRow
        title={t`Device`}
        detail={phone?.name}
        trailing={
          <NativeMenuPicker
            label={t`Device`}
            value={binding?.deviceId || choosing ? "phone" : "computer"}
            choices={[
              { key: "computer", label: t`Computer` },
              { key: "phone", label: t`Phone` },
            ]}
            onChange={select}
          />
        }
      />
      {choosing &&
        !binding &&
        (listed.isError ? (
          <SettingsRow
            title={t`Could not load`}
            value={t`Retry`}
            onPress={() => void listed.refetch()}
          />
        ) : listed.isPending ? (
          <SettingsRow title={t`Loading…`} />
        ) : phones.length ? (
          <SettingsRow
            title={t`Phone`}
            trailing={
              <NativeMenuPicker
                label={t`Phone`}
                value={picked}
                choices={[
                  { key: "", label: t`Choose a phone` },
                  ...phones.map(({ deviceId, name }) => ({ key: deviceId, label: name })),
                ]}
                onChange={setPicked}
              />
            }
          />
        ) : (
          <SettingsRow
            title={t`Pair a phone`}
            chevron="right"
            onPress={() => router.push("/computers")}
          />
        ))}
      {choosing &&
        !binding &&
        picked &&
        (setup.isError ? (
          <SettingsRow title={t`Could not load`} onPress={() => void setup.refetch()} />
        ) : problem ? (
          <SettingsRow title={problem} />
        ) : (
          model && <SettingsRow title={t`Computer model`} value={model.label} />
        ))}
      {choosing && !binding && model && !problem && (
        <SettingsRow
          title={t`Save`}
          prominent
          disabled={
            save.pending ||
            setup.isFetching ||
            !phones.some((phone) => phone.deviceId === picked) ||
            !setup.data?.bots.some((bot) => bot.id === botId)
          }
          onPress={() =>
            save.run({ botId, deviceId: picked, expectedBindingId: null, modelKey: model.key })
          }
        />
      )}
    </SettingsGroup>
  );
}

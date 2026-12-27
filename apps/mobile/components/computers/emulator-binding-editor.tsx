import { useLingui } from "@lingui/react/macro";
import type { EmulatorBindingEdit, UserEmulatorSummary } from "@rakazo/contracts";
import { emulatorBindingProblem } from "@rakazo/i18n/computer-usage";
import { useState } from "react";
import { Alert } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { formRead, rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { NativeMenuPicker } from "../native/native-menu-picker";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";
import { LoadFailure } from "../ui/load-failure";
import { LoadingIndicator } from "../ui/loading-indicator";

export function EmulatorBindingEditor({
  emulator,
  onClose,
  onChanged,
}: {
  emulator: UserEmulatorSummary;
  onClose: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useLingui();
  const [picked, setPicked] = useState<string>();
  const read = useScreenQuery({
    ...formRead(rpcQuery("devices/emulatorBinding", { deviceId: emulator.deviceId })),
    gcTime: 0,
  });
  const data = read.data;
  const problem = data && emulatorBindingProblem(data.state);
  const botId = picked ?? data?.botId;
  const selected = data?.bots.find((bot) => bot.id === botId);
  const save = useSave({
    save: (input: EmulatorBindingEdit, send) => send("devices/setEmulatorBinding", input),
    onSaved: async () => {
      await onChanged();
      onClose();
    },
    onFailed: (error) => Alert.alert(errorText(error, t`Could not change the emulator binding`)),
  });
  const busy = save.pending || read.isFetching;
  function apply(next: string | null) {
    if (!data || busy) return;
    save.run({
      deviceId: emulator.deviceId,
      expectedBindingId: data.bindingId,
      botId: next,
      modelKey: next ? data.model?.key : undefined,
    });
  }
  return (
    <SettingsGroup label={t`Binding for ${emulator.name}`}>
      {read.isError ? (
        <LoadFailure message={t`Could not load`} onRetry={() => void read.refetch()} />
      ) : !data ? (
        <LoadingIndicator accessibilityLabel={t`Loading…`} />
      ) : problem ? (
        <SettingsRow title={problem} />
      ) : !data.bots.length ? (
        <SettingsRow title={t`No available bots in this space`} />
      ) : (
        <SettingsRow title={t`Computer model`} value={data.model?.label} />
      )}
      {!read.isError && !problem && data?.bots.length && (
        <SettingsRow
          title={t`Bot`}
          trailing={
            <NativeMenuPicker
              label={t`Bot`}
              value={selected?.id ?? ""}
              choices={[
                ...(!selected ? [{ key: "", label: t`Choose a bot` }] : []),
                ...data.bots.map(({ id, name }) => ({ key: id, label: name })),
              ]}
              onChange={(choice) => {
                if (!busy) setPicked(choice);
              }}
            />
          }
        />
      )}
      {!read.isError && data?.model && selected ? (
        <SettingsRow title={t`Save`} prominent disabled={busy} onPress={() => apply(selected.id)} />
      ) : null}
      {!read.isError && data?.bindingId ? (
        <SettingsRow title={t`Unbind`} destructive disabled={busy} onPress={() => apply(null)} />
      ) : null}
      <SettingsRow title={t`Cancel`} disabled={save.pending} onPress={onClose} />
    </SettingsGroup>
  );
}

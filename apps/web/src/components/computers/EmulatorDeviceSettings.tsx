import { Trans, useLingui } from "@lingui/react/macro";
import type { UserEmulatorSummary } from "@rakazo/contracts";
import {
  emulatorCheckMessage,
  emulatorLabels,
  removeEmulatorDescription,
} from "@rakazo/i18n/computer-usage";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  toast,
} from "@rakazo/ui-web";
import { Ellipsis } from "lucide-react";
import { useState } from "react";
import { checkUserEmulator } from "../../lib/auth/user-devices";
import { useQueryUserId, useSave } from "../../lib/query/query";
import { ConfirmDialog } from "../ConfirmDialog";
import { SettingsGroup, SettingsRow } from "../settings/SettingsRows";
import { EmulatorBindingDialog } from "./EmulatorBindingDialog";
import { EmulatorPairingButton } from "./EmulatorPairingButton";

export function EmulatorDeviceSettings({
  emulators,
  pairingOrigin,
  pending,
  onRemove,
  onBindingChanged,
}: {
  emulators: UserEmulatorSummary[];
  pairingOrigin: string | null;
  pending: boolean;
  onRemove: (deviceId: string) => void;
  onBindingChanged: () => Promise<unknown>;
}) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const [removingId, setRemovingId] = useState<string>();
  const [editingId, setEditingId] = useState<string>();
  const removing = emulators.find(({ deviceId }) => deviceId === removingId);
  const editing = emulators.find(({ deviceId }) => deviceId === editingId);
  const check = useSave({
    save: (deviceId: string) => checkUserEmulator(deviceId),
    failed: t`Could not test the emulator connection`,
    onSaved: (status) => {
      const message = emulatorCheckMessage(status);
      if (status === "ready") toast.success(message);
      else toast.error(message);
    },
  });
  if (emulators.length === 0 && !pairingOrigin) return null;
  return (
    <>
      <SettingsGroup
        title={<Trans>Android emulators</Trans>}
        action={
          pairingOrigin ? (
            <EmulatorPairingButton
              key={`${userId ?? ""}:${pairingOrigin}`}
              origin={pairingOrigin}
            />
          ) : null
        }
      >
        {emulators.length === 0 ? (
          <p className="px-4 py-3 text-body-sm text-muted-foreground">
            <Trans>No paired emulators</Trans>
          </p>
        ) : null}
        {emulators.map((emulator) => {
          const { connection, binding } = emulatorLabels(emulator);
          return (
            <SettingsRow
              key={emulator.deviceId}
              label={<span className="break-words">{emulator.name}</span>}
              description={binding}
              control={
                <>
                  <span role="status" className="text-body-sm text-muted-foreground">
                    {check.pending && check.input === emulator.deviceId
                      ? t`Testing connection…`
                      : connection}
                  </span>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      aria-label={t`Actions for ${emulator.name}`}
                      disabled={pending || check.pending}
                      render={<Button variant="ghost" size="icon" />}
                    >
                      <Ellipsis aria-hidden />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => setEditingId(emulator.deviceId)}>
                        <Trans>Manage binding</Trans>
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => check.run(emulator.deviceId)}>
                        <Trans>Test connection</Trans>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => setRemovingId(emulator.deviceId)}
                      >
                        <Trans>Remove</Trans>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </>
              }
            />
          );
        })}
      </SettingsGroup>
      {editing ? (
        <EmulatorBindingDialog
          key={editing.deviceId}
          emulator={editing}
          onClose={() => setEditingId(undefined)}
          onChanged={onBindingChanged}
        />
      ) : null}
      {removing ? (
        <ConfirmDialog
          title={t`Remove ${removing.name}?`}
          description={removeEmulatorDescription()}
          confirmLabel={<Trans>Remove</Trans>}
          onCancel={() => setRemovingId(undefined)}
          onConfirm={() => {
            setRemovingId(undefined);
            onRemove(removing.deviceId);
          }}
        />
      ) : null}
    </>
  );
}

import { useLingui } from "@lingui/react/macro";
import { useIsFocused, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { PhoneProjection } from "../components/computers/phone-projection";
import { SettingsGroup, SettingsRow } from "../components/settings/settings-group";
import { SettingsScreen } from "../components/settings/settings-screen";
import { LoadFailure } from "../components/ui/load-failure";
import { LoadingIndicator } from "../components/ui/loading-indicator";
import type { PhoneConnection } from "../lib/computers/phone-control";
import { phoneConnection } from "../lib/computers/phone-control";
import { useBotPhoneBinding } from "../lib/computers/use-bot-phone-binding";
import { useAppForeground } from "../lib/platform/app-foreground";

export default function Phone() {
  const { t } = useLingui();
  const { botId = "" } = useLocalSearchParams<{ botId?: string }>();
  const binding = useBotPhoneBinding(botId);
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const view = binding.data;
  return (
    <SettingsScreen>
      {binding.isError ? (
        <LoadFailure message={t`Could not load`} onRetry={() => void binding.refetch()} />
      ) : binding.isPending ? (
        <LoadingIndicator accessibilityLabel={t`Connecting to phone…`} />
      ) : !view?.deviceId ||
        !view.bindingId ||
        view.botId !== botId ||
        view.state === "gateway_unavailable" ||
        view.state === "other_space" ? (
        <LoadFailure message={t`Phone unavailable`} onRetry={() => void binding.refetch()} />
      ) : (
        focused &&
        foreground && (
          <ConnectedPhone
            key={view.bindingId}
            bindingId={view.bindingId}
            deviceId={view.deviceId}
            botId={botId}
          />
        )
      )}
      {!binding.isError && view?.botId === botId && view.appNames && (
        <SettingsGroup label={t`Bound apps`}>
          {view.appNames.map((name) => (
            <SettingsRow key={name} title={name} />
          ))}
        </SettingsGroup>
      )}
    </SettingsScreen>
  );
}
function ConnectedPhone({
  deviceId,
  botId,
  bindingId,
}: {
  deviceId: string;
  botId: string;
  bindingId: string;
}) {
  const { t } = useLingui();
  const [connection, setConnection] = useState<PhoneConnection>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    void phoneConnection(deviceId, bindingId).then(
      (value) => {
        if (active) setConnection(value);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [deviceId, bindingId, attempt]);
  if (failed)
    return <LoadFailure message={t`Phone unavailable`} onRetry={() => setAttempt(attempt + 1)} />;
  return connection ? (
    <PhoneProjection botId={botId} connection={connection} />
  ) : (
    <LoadingIndicator accessibilityLabel={t`Connecting to phone…`} />
  );
}

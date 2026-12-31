import { useLingui } from "@lingui/react/macro";
import { requireOptionalNativeModule } from "expo-modules-core";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, View } from "react-native";
import { PhoneProjection } from "../components/computers/phone-projection";
import { PhoneButton, PhoneToolbar } from "../components/computers/phone-toolbar";
import { LoadFailure } from "../components/ui/load-failure";
import { LoadingIndicator } from "../components/ui/loading-indicator";
import type { PhoneConnection } from "../lib/computers/phone-control";
import { phoneConnection } from "../lib/computers/phone-control";
import { useBotPhoneBinding } from "../lib/computers/use-bot-phone-binding";
import { useMobileTokens } from "../lib/native/native";
import { useAppForeground } from "../lib/platform/app-foreground";

const projectionMarker = requireOptionalNativeModule<{ start(): void; stop(): void }>(
  "RakazoPhoneProjection",
);

export default function Phone() {
  const { t } = useLingui();
  const { botId = "" } = useLocalSearchParams<{ botId?: string }>();
  const binding = useBotPhoneBinding(botId);
  const router = useRouter();
  const tokens = useMobileTokens();
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const view = binding.data;
  const apps = view?.botId === botId && !binding.isError ? view.appNames : undefined;
  return (
    <View style={{ flex: 1, justifyContent: "center", backgroundColor: tokens.background }}>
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
      <PhoneToolbar top>
        <PhoneButton
          accessibilityLabel={t`Close`}
          ios="xmark"
          android="close"
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
        />
        {apps?.length ? (
          <PhoneButton
            accessibilityLabel={t`Bound apps`}
            ios="square.grid.2x2"
            android="apps-outline"
            onPress={() => Alert.alert(t`Bound apps`, apps.join("\n"))}
          />
        ) : null}
      </PhoneToolbar>
    </View>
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
    projectionMarker?.start();
    return () => projectionMarker?.stop();
  }, []);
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

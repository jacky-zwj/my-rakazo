import { useLingui } from "@lingui/react/macro";
import { usePhoneLive } from "@rakazo/chat-ui/phone-live-session";
import { useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import type { PhoneConnection } from "../../lib/computers/phone-control";
import { NativeActionButton } from "../native/native-action-button";
import { SettingsRow } from "../settings/settings-group";
import { PhoneSnapshots } from "./phone-snapshots";
import PhoneVideoDom from "./phone-video-dom";

export function PhoneProjection({
  connection,
  botId,
}: {
  connection: PhoneConnection;
  botId: string;
}) {
  const [snapshots, setSnapshots] = useState(false);
  const [control, setControl] = useState(false);
  const [attempt, setAttempt] = useState(0);
  if (snapshots) return <PhoneSnapshots connection={connection} />;
  return (
    <Live
      key={`${control}:${attempt}`}
      connection={connection}
      botId={botId}
      control={control}
      toggle={() => setControl(!control)}
      retry={() => setAttempt(attempt + 1)}
      snapshots={() => setSnapshots(true)}
    />
  );
}
function Live({
  connection,
  botId,
  control,
  toggle,
  retry,
  snapshots,
}: {
  connection: PhoneConnection;
  botId: string;
  control: boolean;
  toggle: () => void;
  retry: () => void;
  snapshots: () => void;
}) {
  const { t } = useLingui();
  const { height } = useWindowDimensions();
  const keys = useRef<{ back: () => void; home: () => void }>(null);
  const { status, ...session } = usePhoneLive((sdp, signal) =>
    connection.live({ sdp, botId, control }, signal),
  );
  const active = status === "connecting" || status === "live";
  return (
    <View style={{ gap: 8 }}>
      {active && (
        <View style={{ height: height * 0.55 }}>
          <PhoneVideoDom
            ref={keys}
            {...session}
            control={control}
            dom={{
              allowsInlineMediaPlayback: true,
              mediaPlaybackRequiresUserAction: false,
              scrollEnabled: false,
            }}
          />
        </View>
      )}
      {status !== "live" && (
        <SettingsRow
          title={
            status === "connecting"
              ? t`Connecting to phone…`
              : status === "busy"
                ? t`Phone is in use`
                : t`Live phone screen unavailable`
          }
        />
      )}
      {(status === "live" || control) && (
        <NativeActionButton
          fill
          label={control ? t`Release control` : t`Take control`}
          onPress={toggle}
        />
      )}
      {control && status === "live" && (
        <View style={{ flexDirection: "row", gap: 8 }}>
          {(["back", "home"] as const).map((key) => (
            <NativeActionButton
              key={key}
              prominence="secondary"
              label={key === "back" ? t`Phone back` : t`Phone home`}
              onPress={() => keys.current?.[key]()}
            />
          ))}
        </View>
      )}
      {!active && <NativeActionButton fill label={t`Retry`} onPress={retry} />}
      <NativeActionButton
        fill
        prominence="secondary"
        label={t`Use snapshots`}
        onPress={snapshots}
      />
    </View>
  );
}

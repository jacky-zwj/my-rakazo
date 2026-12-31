import { useLingui } from "@lingui/react/macro";
import { usePhoneLive } from "@rakazo/chat-ui/phone-live-session";
import { useRef, useState } from "react";
import { View } from "react-native";
import type { PhoneConnection } from "../../lib/computers/phone-control";
import { NativeActionButton } from "../native/native-action-button";
import { PhoneSnapshots } from "./phone-snapshots";
import { PhoneButton, PhoneToolbar } from "./phone-toolbar";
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
  if (snapshots)
    return (
      <PhoneSnapshots
        connection={connection}
        live={() => {
          setControl(false);
          setSnapshots(false);
        }}
      />
    );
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

  const keys = useRef<{ back: () => void; home: () => void }>(null);
  const { status, ...session } = usePhoneLive((sdp, signal) =>
    connection.live({ sdp, botId, control }, signal),
  );
  const active = status === "connecting" || status === "live";
  return (
    <View style={{ flex: 1 }}>
      {active && (
        <PhoneVideoDom
          ref={keys}
          {...session}
          control={control}
          dom={{
            style: { flex: 1 },
            allowsInlineMediaPlayback: true,
            mediaPlaybackRequiresUserAction: false,
            scrollEnabled: false,
            bounces: false,
            allowsBackForwardNavigationGestures: false,
          }}
        />
      )}
      <PhoneToolbar
        status={
          status === "live"
            ? undefined
            : status === "connecting"
              ? t`Connecting to phone…`
              : status === "busy"
                ? t`Phone is in use`
                : status === "projection_active"
                  ? t`Close the projection on the target phone, then try again.`
                  : t`Live phone screen unavailable`
        }
      >
        {control && status === "live" && (
          <>
            <PhoneButton
              accessibilityLabel={t`Phone back`}
              ios="arrow.uturn.backward"
              android="return-up-back-outline"
              onPress={() => keys.current?.back()}
            />
            <PhoneButton
              accessibilityLabel={t`Phone home`}
              ios="house"
              android="home-outline"
              onPress={() => keys.current?.home()}
            />
          </>
        )}
        {(status === "live" || control) && (
          <NativeActionButton
            label={control ? t`Release control` : t`Take control`}
            fill={false}
            onPress={toggle}
          />
        )}
        {!active && <NativeActionButton fill={false} label={t`Retry`} onPress={retry} />}
        <PhoneButton
          accessibilityLabel={t`Use snapshots`}
          ios="photo"
          android="image-outline"
          onPress={snapshots}
        />
      </PhoneToolbar>
    </View>
  );
}

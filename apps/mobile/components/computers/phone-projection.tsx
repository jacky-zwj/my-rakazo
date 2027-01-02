import { useLingui } from "@lingui/react/macro";
import { usePhoneLive, usePhoneLiveMode } from "@rakazo/chat-ui/phone-live-session";
import { useRef, useState } from "react";
import { View } from "react-native";
import type { PhoneConnection } from "../../lib/computers/phone-control";
import { PhoneTakeoverSurface } from "../cards/PhoneTakeoverSurface";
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
  const mode = usePhoneLiveMode();
  if (snapshots)
    return (
      <PhoneSnapshots
        connection={connection}
        live={() => {
          mode.watch();
          setSnapshots(false);
        }}
      />
    );
  return (
    <Live
      key={mode.key}
      connection={connection}
      botId={botId}
      mode={mode}
      snapshots={() => setSnapshots(true)}
    />
  );
}
function Live({
  connection,
  botId,
  mode,
  snapshots,
}: {
  connection: PhoneConnection;
  botId: string;
  mode: ReturnType<typeof usePhoneLiveMode>;
  snapshots: () => void;
}) {
  const { t } = useLingui();

  const keys = useRef<{ back: () => void; home: () => void }>(null);
  const { control, fromHome } = mode;
  const { status, frame, act, ...session } = usePhoneLive(
    (sdp, signal) =>
      connection.live(
        { ...(sdp === null ? { transport: "gateway" } : { sdp }), botId, control, fromHome },
        signal,
      ),
    mode,
    (frameId, generation, action, signal) =>
      connection.applyLive({ frameId, generation, action }, signal),
  );
  if (status === "failed") {
    return <PhoneSnapshots connection={connection} live={mode.retry} liveUnavailable />;
  }
  const active = status === "connecting" || status === "live";
  return (
    <View style={{ flex: 1 }}>
      {active && frame && (
        <PhoneTakeoverSurface
          fullscreen
          live
          frame={{
            width: frame.width,
            height: frame.height,
            uri: "data:image/jpeg;base64," + frame.image,
          }}
          onAction={control ? act : undefined}
        />
      )}
      {active && !mode.gateway && (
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
            ? mode.busyView
              ? t`Phone in use. Viewing only.`
              : undefined
            : status === "connecting"
              ? session.answer
                ? t`Waiting for phone video…`
                : t`Connecting to phone…`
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
              onPress={() => (mode.gateway ? void act({ kind: "back" }) : keys.current?.back())}
            />
            <PhoneButton
              accessibilityLabel={t`Phone home`}
              ios="house"
              android="home-outline"
              onPress={() => (mode.gateway ? void act({ kind: "home" }) : keys.current?.home())}
            />
          </>
        )}
        {status === "live" && (
          <NativeActionButton
            label={control ? t`Release control` : t`Take control`}
            fill={false}
            onPress={mode.toggle}
          />
        )}
        {status === "projection_active" && (
          <NativeActionButton
            fill={false}
            label={t`Take control from home screen`}
            onPress={mode.takeFromHome}
          />
        )}
        {!active && <NativeActionButton fill={false} label={t`Retry`} onPress={mode.retry} />}
        {status !== "live" ? (
          <NativeActionButton fill={false} label={t`Use snapshots`} onPress={snapshots} />
        ) : (
          <PhoneButton
            accessibilityLabel={t`Use snapshots`}
            ios="photo"
            android="image-outline"
            onPress={snapshots}
          />
        )}
      </PhoneToolbar>
    </View>
  );
}

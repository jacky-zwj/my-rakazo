import { useLingui } from "@lingui/react/macro";
import type { usePhoneTakeover } from "@rakazo/chat-ui/phone-takeover-preview";
import type { PhoneTakeoverAction } from "@rakazo/contracts";
import {
  phoneControlFeedback,
  phoneControlHint,
  phoneControlLabel,
  phoneControlUnavailable,
  phoneSnapshotActionLabel,
  phoneSnapshotUnavailable,
} from "@rakazo/i18n/approval-action";
import { typeScale } from "@rakazo/ui-tokens";
import { StyleSheet, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSwitch } from "../native/native-switch";
import { PhoneTakeoverSurface } from "./PhoneTakeoverSurface";

const styles = StyleSheet.create({
  preview: { marginTop: 12, gap: 8 },
  row: { flexDirection: "row", alignItems: "center", columnGap: 8, flexWrap: "wrap" },
});

type Takeover = ReturnType<typeof usePhoneTakeover>;
export function PhoneSnapshotControls({
  takeover,
  presentation,
  refresh,
  applyAction,
}: {
  takeover: Takeover;
  presentation: ReturnType<Takeover["present"]>;
  refresh: () => void;
  applyAction: (action: PhoneTakeoverAction) => void;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const { opened, interactive, feedback, setInteractive } = takeover;
  const { busy, warning, frame, controlFrame } = presentation;
  const captionStyle = { ...typeScale.secondary, color: tokens.mutedForeground };
  return (
    <View style={styles.preview}>
      <NativeActionButton
        label={phoneSnapshotActionLabel(frame.status)}
        prominence="secondary"
        fill
        busy={frame.status === "loading"}
        disabled={busy}
        onPress={refresh}
      />
      {opened && (
        <View style={styles.row}>
          <Text style={captionStyle}>{phoneControlLabel()}</Text>
          <NativeSwitch
            accessibilityLabel={phoneControlLabel()}
            value={Boolean(interactive)}
            disabled={busy}
            onValueChange={setInteractive}
          />
        </View>
      )}
      {feedback && (
        <Text accessibilityRole="alert" style={captionStyle}>
          {phoneControlFeedback(feedback)}
        </Text>
      )}
      {controlFrame && <Text style={captionStyle}>{phoneControlHint()}</Text>}
      {frame.status === "ready" && (
        <PhoneTakeoverSurface
          key={frame.frameId}
          frame={frame}
          onAction={controlFrame && !busy ? applyAction : undefined}
        />
      )}
      {warning && (
        <Text accessibilityRole="alert" style={captionStyle}>
          {interactive ? phoneControlUnavailable() : phoneSnapshotUnavailable()}
        </Text>
      )}
      {controlFrame && (
        <View style={styles.row}>
          <NativeActionButton
            label={t`Phone back`}
            prominence="secondary"
            disabled={busy}
            onPress={() => applyAction({ kind: "back" })}
          />
          <NativeActionButton
            label={t`Phone home`}
            prominence="secondary"
            disabled={busy}
            onPress={() => applyAction({ kind: "home" })}
          />
        </View>
      )}
    </View>
  );
}

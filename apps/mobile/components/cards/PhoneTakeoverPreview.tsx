import { useLingui } from "@lingui/react/macro";
import {
  phoneSnapshotQueryOptions,
  usePhoneTakeover,
} from "@rakazo/chat-ui/phone-takeover-preview";
import type {
  PhoneActionResult,
  PhoneTakeoverAction,
  PhoneTakeoverApplyInput,
  PhoneTakeoverPreviewInput,
} from "@rakazo/contracts";
import {
  phoneControlFeedback,
  phoneControlHint,
  phoneControlLabel,
  phoneControlUnavailable,
  phoneSnapshotActionLabel,
  phoneSnapshotUnavailable,
} from "@rakazo/i18n/approval-action";
import { typeScale } from "@rakazo/ui-tokens";
import { useQuery } from "@tanstack/react-query";
import { StyleSheet, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { formRead, queryClient, rpcQuery, useSave } from "../../lib/query/query";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSwitch } from "../native/native-switch";
import { PhoneTakeoverSurface } from "./PhoneTakeoverSurface";

const styles = StyleSheet.create({
  preview: { marginTop: 12, gap: 8 },
  row: { flexDirection: "row", alignItems: "center", columnGap: 8, flexWrap: "wrap" },
});

export default function PhoneTakeoverPreview({
  input,
}: {
  input: Omit<PhoneTakeoverPreviewInput, "interactive">;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const takeover = usePhoneTakeover();
  const { opened, interactive, feedback } = takeover;
  const read = useQuery(
    {
      ...formRead(
        rpcQuery("threads/phoneTakeoverPreview", {
          ...input,
          interactive,
        }),
      ),
      ...phoneSnapshotQueryOptions,
      enabled: opened,
    },
    queryClient,
  );
  const refresh = () => void read.refetch({ cancelRefetch: false });
  function settled(status: PhoneActionResult["status"]) {
    takeover.recordResult(status);
    refresh();
  }
  const save = useSave<PhoneTakeoverApplyInput, PhoneActionResult>({
    sensitive: true,
    save: (submission, send) => send("threads/phoneTakeoverApply", submission),
    onSaved: ({ status }) => settled(status),
    onFailed: () => settled("unknown"),
  });
  const { frame, controlFrame, busy, warning } = takeover.present(read, save.pending);
  const captionStyle = { ...typeScale.secondary, color: tokens.mutedForeground };
  function applyAction(action: PhoneTakeoverAction) {
    if (!busy && controlFrame) {
      takeover.recordResult();
      save.run({ ...input, frameId: controlFrame, action });
    }
  }
  return (
    <View style={styles.preview}>
      <NativeActionButton
        label={phoneSnapshotActionLabel(frame.status)}
        prominence="secondary"
        fill
        busy={frame.status === "loading"}
        disabled={busy}
        onPress={opened ? refresh : takeover.open}
      />
      {opened && (
        <View style={styles.row}>
          <Text style={captionStyle}>{phoneControlLabel()}</Text>
          <NativeSwitch
            accessibilityLabel={phoneControlLabel()}
            value={Boolean(interactive)}
            disabled={busy}
            onValueChange={takeover.setInteractive}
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

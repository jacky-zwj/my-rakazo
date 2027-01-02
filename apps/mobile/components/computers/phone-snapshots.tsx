import { useLingui } from "@lingui/react/macro";
import { usePhoneTakeover } from "@rakazo/chat-ui/phone-takeover-preview";
import type { PhoneTakeoverAction, PhoneTakeoverScreenFrame } from "@rakazo/contracts";
import { phoneActionResult, phoneTakeoverScreenFrame } from "@rakazo/contracts";
import {
  phoneControlFeedback,
  phoneControlLabel,
  phoneControlUnavailable,
  phoneSnapshotUnavailable,
} from "@rakazo/i18n/approval-action";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import type { PhoneConnection } from "../../lib/computers/phone-control";
import { PhoneControlLost, PhoneProjectionBlocked } from "../../lib/computers/phone-control";
import { useSave } from "../../lib/query/query";
import { PhoneTakeoverSurface } from "../cards/PhoneTakeoverSurface";
import { NativeActionButton } from "../native/native-action-button";
import { PhoneButton, PhoneToolbar } from "./phone-toolbar";

export function PhoneSnapshots({
  connection,
  live,
  liveUnavailable = false,
}: {
  connection: PhoneConnection;
  live: () => void;
  liveUnavailable?: boolean;
}) {
  const { t } = useLingui();
  const takeover = usePhoneTakeover();
  const held = useRef<number | null>(null);
  const mounted = useRef(false);
  const [frame, setFrame] = useState<PhoneTakeoverScreenFrame | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (held.current !== null)
        void bestEffort(
          "release the phone on leaving snapshots",
          connection.json("phone-control", { action: "release", generation: held.current }),
        );
    };
  }, [connection]);
  // One command at a time, and a command that ends once the screen is gone reports nothing.
  const command = useSave<() => Promise<void>>({
    save: async (operation) => {
      setError("");
      await operation();
    },
    onFailed: (cause) => {
      if (cause instanceof PhoneControlLost) {
        held.current = null;
        setFrame(null);
        takeover.close();
      }
      setError(errorText(cause, t`Phone unavailable`));
    },
  });
  const busy = command.pending;
  const run = (operation: () => Promise<void>) => command.run(operation);
  async function refresh() {
    if (held.current === null) return;
    setFrame(null);
    try {
      const next = phoneTakeoverScreenFrame.parse(
        await connection.json("phone-preview", {
          generation: held.current,
          bindingId: connection.bindingId,
        }),
      );
      if (mounted.current) setFrame(next);
    } catch (cause) {
      if (cause instanceof PhoneProjectionBlocked && mounted.current)
        await bestEffort("release the blocked phone preview", release());
      throw cause;
    }
  }
  async function open() {
    const response = await connection.json("phone-control", {
      action: "hold",
      bindingId: connection.bindingId,
    });
    if (
      !response ||
      typeof response !== "object" ||
      !("generation" in response) ||
      typeof response.generation !== "number"
    )
      throw new Error(t`No control generation`);
    if (!mounted.current) {
      await connection.json("phone-control", {
        action: "release",
        generation: response.generation,
      });
      return;
    }
    held.current = response.generation;
    takeover.open();
    await refresh();
  }
  async function release() {
    await connection.json("phone-control", { action: "release", generation: held.current });
    held.current = null;
    if (mounted.current) {
      setFrame(null);
      takeover.close();
    }
  }
  async function apply(action: PhoneTakeoverAction) {
    if (!takeover.interactive || !frame?.frameId || held.current === null) return;
    const { frameId } = frame;
    setFrame(null);
    try {
      const result = phoneActionResult.parse(
        await connection.json("phone-apply", { generation: held.current, frameId, action }),
      );
      if (mounted.current) takeover.recordResult(result.status);
    } catch {
      if (mounted.current) takeover.recordResult("unknown");
    }
    if (mounted.current) await refresh();
  }
  const preview = takeover.present({ data: frame, isFetching: busy, isError: !!error }, busy);
  const status =
    error ||
    (takeover.feedback
      ? phoneControlFeedback(takeover.feedback)
      : preview.warning
        ? takeover.interactive
          ? phoneControlUnavailable()
          : phoneSnapshotUnavailable()
        : busy
          ? t`Loading…`
          : liveUnavailable && !takeover.opened
            ? t`Live phone screen unavailable`
            : undefined);
  return (
    <View style={{ flex: 1 }}>
      {preview.frame.status === "ready" && (
        <PhoneTakeoverSurface
          fullscreen
          frame={preview.frame}
          onAction={
            preview.controlFrame && !busy ? (action) => run(() => apply(action)) : undefined
          }
        />
      )}
      <PhoneToolbar status={status}>
        {preview.controlFrame && (
          <>
            <PhoneButton
              accessibilityLabel={t`Phone back`}
              ios="arrow.uturn.backward"
              android="return-up-back-outline"
              disabled={busy}
              onPress={() => run(() => apply({ kind: "back" }))}
            />
            <PhoneButton
              accessibilityLabel={t`Phone home`}
              ios="house"
              android="home-outline"
              disabled={busy}
              onPress={() => run(() => apply({ kind: "home" }))}
            />
          </>
        )}
        <NativeActionButton
          fill={false}
          label={
            takeover.opened
              ? t`Release control`
              : liveUnavailable
                ? t`Take control with snapshots`
                : t`Take control`
          }
          disabled={busy}
          onPress={() => run(takeover.opened ? release : open)}
        />
        {takeover.opened && (
          <>
            <PhoneButton
              accessibilityLabel={phoneControlLabel()}
              ios="hand.point.up.left"
              android="hand-left-outline"
              disabled={busy}
              selected={!!takeover.interactive}
              onPress={() => takeover.setInteractive(!takeover.interactive)}
            />
            <PhoneButton
              accessibilityLabel={t`Refresh snapshot`}
              ios="arrow.clockwise"
              android="refresh-outline"
              disabled={busy}
              onPress={() => run(refresh)}
            />
          </>
        )}
        <PhoneButton
          accessibilityLabel={t`Live screen`}
          ios="play.rectangle"
          android="videocam-outline"
          onPress={live}
        />
      </PhoneToolbar>
    </View>
  );
}

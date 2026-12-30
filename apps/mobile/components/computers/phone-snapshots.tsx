import { useLingui } from "@lingui/react/macro";
import { usePhoneTakeover } from "@rakazo/chat-ui/phone-takeover-preview";
import type { PhoneTakeoverAction, PhoneTakeoverScreenFrame } from "@rakazo/contracts";
import { phoneActionResult, phoneTakeoverScreenFrame } from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import type { PhoneConnection } from "../../lib/computers/phone-control";
import { PhoneControlLost } from "../../lib/computers/phone-control";
import { useSave } from "../../lib/query/query";
import { PhoneSnapshotControls } from "../cards/phone-snapshot-controls";
import { NativeActionButton } from "../native/native-action-button";
import { SettingsRow } from "../settings/settings-group";

export function PhoneSnapshots({ connection }: { connection: PhoneConnection }) {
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
    const next = phoneTakeoverScreenFrame.parse(
      await connection.json("phone-preview", {
        generation: held.current,
        bindingId: connection.bindingId,
      }),
    );
    if (mounted.current) setFrame(next);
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
  return (
    <View>
      <NativeActionButton
        fill
        label={takeover.opened ? t`Release control` : t`Take control`}
        disabled={busy}
        onPress={() => void run(takeover.opened ? release : open)}
      />
      {takeover.opened && (
        <PhoneSnapshotControls
          takeover={takeover}
          presentation={takeover.present({ data: frame, isFetching: busy, isError: !!error }, busy)}
          refresh={() => void run(refresh)}
          applyAction={(action) => void run(() => apply(action))}
        />
      )}
      {error && <SettingsRow title={error} />}
    </View>
  );
}

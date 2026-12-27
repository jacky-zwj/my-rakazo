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
import { Button, Label, Switch } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import type { RpcClient } from "../../lib/query/rpc";
import { Notice } from "../Notice";
import { PhoneTakeoverSurface } from "./PhoneTakeoverSurface";

export function PhoneTakeoverPreview({
  rpc,
  input,
}: {
  rpc: RpcClient;
  input: Omit<PhoneTakeoverPreviewInput, "interactive">;
}) {
  const { t } = useLingui();
  const switchId = useId();
  const takeover = usePhoneTakeover();
  const { opened, interactive, feedback } = takeover;
  const snapshotInput = { ...input, interactive };
  const queries = useSpaceQueries();
  const read = useQuery({
    queryKey: queries.threads.phoneTakeoverPreview.queryKey({ input: snapshotInput }),
    queryFn: ({ signal }) => rpc.threads.phoneTakeoverPreview(snapshotInput, { signal }),
    ...phoneSnapshotQueryOptions,
    enabled: opened,
  });
  const refresh = () => void read.refetch({ cancelRefetch: false });
  function settled(status: PhoneActionResult["status"]) {
    takeover.recordResult(status);
    refresh();
  }
  const save = useSave<PhoneTakeoverApplyInput, PhoneActionResult>({
    sensitive: true,
    save: (submission, client) => client.threads.phoneTakeoverApply(submission),
    onSaved: ({ status }) => settled(status),
    onFailed: () => settled("unknown"),
  });
  const { frame, controlFrame, busy, warning } = takeover.present(read, save.pending);
  function applyAction(action: PhoneTakeoverAction) {
    if (!busy && controlFrame) {
      takeover.recordResult();
      save.run({ ...input, frameId: controlFrame, action });
    }
  }
  return (
    <div className="mt-3 flex flex-col items-start gap-2">
      <Button
        variant="secondary"
        size="sm"
        disabled={busy}
        onClick={opened ? refresh : takeover.open}
      >
        {phoneSnapshotActionLabel(frame.status)}
      </Button>
      {opened && (
        <div className="flex items-center gap-2">
          <Switch
            id={switchId}
            checked={Boolean(interactive)}
            disabled={busy}
            onCheckedChange={takeover.setInteractive}
          />
          <Label htmlFor={switchId}>{phoneControlLabel()}</Label>
        </div>
      )}
      {feedback && <Notice tone="warning">{phoneControlFeedback(feedback)}</Notice>}
      {controlFrame && <p className="text-body-sm text-muted-foreground">{phoneControlHint()}</p>}
      {frame.status === "ready" && (
        <PhoneTakeoverSurface
          key={frame.frameId}
          frame={frame}
          onAction={controlFrame && !busy ? applyAction : undefined}
        />
      )}
      {warning && (
        <Notice tone="warning">
          {interactive ? phoneControlUnavailable() : phoneSnapshotUnavailable()}
        </Notice>
      )}
      {controlFrame && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="lg"
            disabled={busy}
            onClick={() => applyAction({ kind: "back" })}
          >
            {t`Phone back`}
          </Button>
          <Button
            variant="outline"
            size="lg"
            disabled={busy}
            onClick={() => applyAction({ kind: "home" })}
          >
            {t`Phone home`}
          </Button>
        </div>
      )}
    </div>
  );
}

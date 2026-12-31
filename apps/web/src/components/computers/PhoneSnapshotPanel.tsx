import { useLingui } from "@lingui/react/macro";
import {
  phoneSnapshotQueryOptions,
  usePhoneTakeover,
} from "@rakazo/chat-ui/phone-takeover-preview";
import type { PhoneActionResult, PhoneTakeoverScreenFrame } from "@rakazo/contracts";
import { PHONE_PROJECTION_ACTIVE } from "@rakazo/contracts";
import {
  phoneControlFeedback,
  phoneControlHint,
  phoneControlLabel,
  phoneControlUnavailable,
  phoneSnapshotActionLabel,
  phoneSnapshotUnavailable,
} from "@rakazo/i18n/approval-action";
import { bestEffort } from "@rakazo/logging/best-effort";
import { Button, Label, Switch } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useSave } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { PhoneTakeoverSurface } from "../messages/PhoneTakeoverSurface";
import { Notice } from "../Notice";

type Held = { deviceId: string; generation: number };

async function postPhoneControl(
  deviceId: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await fetch(`/api/devices/${deviceId}/phone-control`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const json = (await bestEffort("read the phone gateway response", response.json())) as
    | { error?: string }
    | undefined;
  if (!response.ok) throw new Error(json?.error ?? String(response.status));
  return json ?? {};
}

async function postManual(
  path: "phone-preview" | "phone-apply",
  deviceId: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<PhoneTakeoverScreenFrame | PhoneActionResult> {
  const response = await fetch(`/api/devices/${deviceId}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(15_000),
  });
  const json = (await bestEffort("read the phone gateway response", response.json())) as
    | { error?: string }
    | undefined;
  if (!response.ok) throw new Error(json?.error ?? String(response.status));
  return json as PhoneTakeoverScreenFrame | PhoneActionResult;
}

/** The bot panel's phone projection: a live snapshot with owner takeover controls. */
export function PhoneSnapshotPanel({ botId }: { botId: string }) {
  const { t } = useLingui();
  const switchId = useId();
  const binding = useQuery({
    queryKey: ["emulatorBindingForBot", botId],
    queryFn: () => rpc.devices.emulatorBindingForBot({ botId }),
    staleTime: 30_000,
  });
  const view = binding.data;
  const deviceId = view?.deviceId ?? null;
  const [held, setHeld] = useState<Held | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const takeover = usePhoneTakeover();
  const { interactive, feedback } = takeover;
  const ready =
    deviceId !== null && view?.state !== "gateway_unavailable" && view?.state !== "other_space";

  const change = useSave({
    save: async (on: boolean) => {
      if (!deviceId) throw new Error(t`Phone unavailable`);
      if (!on) {
        if (held)
          await postPhoneControl(deviceId, { action: "release", generation: held.generation });
        return null;
      }
      const { generation } = await postPhoneControl(deviceId, { action: "hold" });
      if (typeof generation !== "number") throw new Error(t`No control generation`);
      return { deviceId, generation };
    },
    onSaved: (next) => {
      setPreviewError(null);
      setHeld(next);
      if (next) takeover.open();
      else takeover.close();
    },
  });

  // Only a hold that is gone for good ends the projection; a busy phone or a failed capture
  // keeps it, and the next refresh recovers.
  function lostControl(reason: string) {
    return /phone control|not available for preview|outside the phone binding/i.test(reason);
  }
  // A capture the gateway refuses ends the hold: the reason stays visible and the switch
  // returns to off, so the owner decides whether to take control again.
  function releaseAfter(control: Held, reason: string) {
    setPreviewError(reason);
    setHeld(null);
    takeover.close();
    void bestEffort(
      "release the snapshot hold",
      postPhoneControl(control.deviceId, {
        action: "release",
        generation: control.generation,
      }),
    );
  }

  const preview = useQuery({
    queryKey: ["emulatorManualPreview", deviceId, held?.generation],
    queryFn: async ({ signal }): Promise<PhoneTakeoverScreenFrame | null> => {
      if (!held) return null;
      try {
        const frame = (await postManual(
          "phone-preview",
          held.deviceId,
          { generation: held.generation },
          signal,
        )) as PhoneTakeoverScreenFrame;
        setPreviewError(null);
        return frame;
      } catch (error) {
        // A request cancelled by the hold ending or a newer refresh is not a refusal.
        if (signal.aborted) return null;
        const reason = error instanceof Error ? error.message : String(error);
        if (reason === PHONE_PROJECTION_ACTIVE)
          releaseAfter(held, t`Close the projection on the target phone, then try again.`);
        else if (lostControl(reason)) releaseAfter(held, reason);
        else setPreviewError(reason);
        throw error;
      }
    },
    enabled: held !== null,
    ...phoneSnapshotQueryOptions,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  const refresh = () => void preview.refetch({ cancelRefetch: false });

  function settled(status: PhoneActionResult["status"]) {
    takeover.recordResult(status);
    refresh();
  }
  const [applying, setApplying] = useState(false);
  async function applyAction(
    action: Parameters<NonNullable<Parameters<typeof PhoneTakeoverSurface>[0]["onAction"]>>[0],
  ) {
    if (!held || applying) return;
    const controlFrame = interactive && preview.data?.frameId;
    if (!controlFrame) return;
    setApplying(true);
    takeover.recordResult();
    try {
      const result = (await postManual("phone-apply", held.deviceId, {
        generation: held.generation,
        frameId: controlFrame,
        action,
      })) as PhoneActionResult;
      settled(result.status);
    } catch {
      settled("unknown");
    } finally {
      setApplying(false);
    }
  }

  if (!view || !ready) return null;
  const busy = change.pending || applying;
  const frameStatus = takeover.present(
    { data: preview.data ?? null, isFetching: preview.isFetching, isError: preview.isError },
    applying,
  );

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex items-center gap-2">
        <Switch
          id={switchId}
          checked={held !== null}
          disabled={change.pending}
          onCheckedChange={(checked) => change.run(checked)}
        />
        <Label htmlFor={switchId}>{phoneControlLabel()}</Label>
      </div>
      {change.error && <Notice tone="error">{change.error.message}</Notice>}
      {previewError && <Notice tone="warning">{previewError}</Notice>}
      {held !== null && (
        <>
          <Button variant="secondary" size="sm" disabled={busy} onClick={refresh}>
            {phoneSnapshotActionLabel(frameStatus.frame.status)}
          </Button>
          <div className="flex items-center gap-2">
            <Switch
              id={`${switchId}-interactive`}
              checked={Boolean(interactive)}
              disabled={busy}
              onCheckedChange={(checked) => {
                takeover.setInteractive(checked);
                if (checked) refresh();
              }}
            />
            <Label htmlFor={`${switchId}-interactive`}>{phoneControlHint()}</Label>
          </div>
        </>
      )}
      {feedback && <Notice tone="warning">{phoneControlFeedback(feedback)}</Notice>}
      {frameStatus.controlFrame && (
        <p className="text-body-sm text-muted-foreground">{phoneControlHint()}</p>
      )}
      {frameStatus.frame.status === "ready" && (
        <PhoneTakeoverSurface
          key={frameStatus.frame.frameId}
          frame={frameStatus.frame}
          onAction={interactive && !applying ? (action) => void applyAction(action) : undefined}
        />
      )}
      {frameStatus.warning && (
        <Notice tone="warning">
          {interactive ? phoneControlUnavailable() : phoneSnapshotUnavailable()}
        </Notice>
      )}
      {frameStatus.controlFrame && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="lg"
            disabled={busy}
            onClick={() => void applyAction({ kind: "back" })}
          >
            {t`Phone back`}
          </Button>
          <Button
            variant="outline"
            size="lg"
            disabled={busy}
            onClick={() => void applyAction({ kind: "home" })}
          >
            {t`Phone home`}
          </Button>
        </div>
      )}
    </div>
  );
}

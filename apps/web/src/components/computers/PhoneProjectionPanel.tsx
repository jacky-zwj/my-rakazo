import { Trans } from "@lingui/react/macro";
import { usePhoneLive } from "@rakazo/chat-ui/phone-live-session";
import type { PhoneLiveKeys } from "@rakazo/chat-ui/phone-live-video";
import { PhoneVideo } from "@rakazo/chat-ui/phone-live-video";
import { Button, Disclosure } from "@rakazo/ui-web";
import { useRef, useState } from "react";
import { boundPhone, useBotPhoneBinding } from "../../lib/computers/bot-phone-binding";
import { PhoneSnapshotPanel } from "./PhoneSnapshotPanel";

export function PhoneProjectionPanel({ botId }: { botId: string }) {
  const binding = useBotPhoneBinding(botId);
  const view = binding.data;
  if (binding.isPending)
    return (
      <p role="status">
        <Trans>Connecting to phone…</Trans>
      </p>
    );
  const bound = boundPhone(view);
  return (
    <>
      {bound?.botId === botId &&
      view?.state !== "gateway_unavailable" &&
      view?.state !== "other_space" ? (
        <Projection key={bound.bindingId} deviceId={bound.deviceId} botId={botId} />
      ) : (
        <p role="status">
          <Trans>Phone unavailable</Trans>
        </p>
      )}
      {view?.botId === botId && view.appNames?.length ? (
        <Disclosure summary={<Trans>Bound apps</Trans>}>
          <ul>
            {view.appNames.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </>
  );
}

function Projection({ deviceId, botId }: { deviceId: string; botId: string }) {
  const [control, setControl] = useState(false);
  const [retry, setRetry] = useState(0);
  const [snapshots, setSnapshots] = useState(false);
  if (snapshots) return <PhoneSnapshotPanel botId={botId} />;
  return (
    <LivePhone
      key={`${control}:${retry}`}
      deviceId={deviceId}
      botId={botId}
      control={control}
      toggle={() => setControl(!control)}
      retry={() => setRetry(retry + 1)}
      snapshots={() => setSnapshots(true)}
    />
  );
}
function LivePhone({
  deviceId,
  botId,
  control,
  toggle,
  retry,
  snapshots,
}: {
  deviceId: string;
  botId: string;
  control: boolean;
  toggle: () => void;
  retry: () => void;
  snapshots: () => void;
}) {
  const keys = useRef<PhoneLiveKeys>(null);
  const { status, ...session } = usePhoneLive((sdp, signal) =>
    fetch(`/api/devices/${encodeURIComponent(deviceId)}/phone-live`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sdp, control, botId }),
      signal,
    }),
  );
  return (
    <div className="flex flex-col items-start gap-2">
      {(status === "connecting" || status === "live") && (
        <PhoneVideo
          keys={keys}
          control={control}
          {...session}
          className="max-h-[70vh] rounded-lg bg-black"
        />
      )}
      {status === "connecting" && (
        <p role="status">
          <Trans>Connecting to phone…</Trans>
        </p>
      )}
      {(status === "busy" || status === "failed" || status === "projection_active") && (
        <p role="status">
          {status === "busy" ? (
            <Trans>Phone is in use</Trans>
          ) : status === "projection_active" ? (
            <Trans>Close the projection on the target phone, then try again.</Trans>
          ) : (
            <Trans>Live phone screen unavailable</Trans>
          )}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {(status === "live" || control) && (
          <Button size="sm" onClick={toggle}>
            {control ? <Trans>Release control</Trans> : <Trans>Take control</Trans>}
          </Button>
        )}
        {control &&
          status === "live" &&
          (["back", "home"] as const).map((key) => (
            <Button key={key} variant="outline" size="sm" onClick={() => keys.current?.key(key)}>
              {key === "back" ? <Trans>Phone back</Trans> : <Trans>Phone home</Trans>}
            </Button>
          ))}
        {(status === "busy" || status === "failed" || status === "projection_active") && (
          <>
            <Button size="sm" onClick={retry}>
              <Trans>Retry</Trans>
            </Button>
            <Button variant="outline" size="sm" onClick={snapshots}>
              <Trans>Use snapshots</Trans>
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

import { Trans } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import { Button } from "@rakazo/ui-web";
import type { PointerEvent } from "react";
import { useEffect, useRef, useState } from "react";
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
  if (!bound || view?.state === "gateway_unavailable" || view?.state === "other_space")
    return (
      <p role="status">
        <Trans>Phone unavailable</Trans>
      </p>
    );
  return <LivePhone key={bound.deviceId + botId} deviceId={bound.deviceId} botId={botId} />;
}

function LivePhone({ deviceId, botId }: { deviceId: string; botId: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const input = useRef<RTCDataChannel | null>(null);
  const finger = useRef<number | null>(null);
  const [control, setControl] = useState(false);
  const [retry, setRetry] = useState(0);
  const [snapshots, setSnapshots] = useState(false);
  const [status, setStatus] = useState<"connecting" | "live" | "failed" | "busy">("connecting");

  const disconnect = useRef<(() => void) | null>(null);
  useTimeout(
    () => {
      setStatus("failed");
      disconnect.current?.();
    },
    status === "connecting" && !snapshots ? 30_000 : null,
    `${retry}:${control}`,
  );

  useEffect(() => {
    if (snapshots) return;
    const stop = new AbortController();
    let peer: RTCPeerConnection | undefined;
    const screen = video.current;
    function close() {
      if (stop.signal.aborted) return;
      disconnect.current = null;
      stop.abort();
      input.current = null;
      finger.current = null;
      peer?.close();
      if (screen) screen.srcObject = null;
    }
    disconnect.current = close;
    async function connect() {
      setStatus("connecting");
      const session = new RTCPeerConnection({ iceServers: [] });
      peer = session;
      const channel = session.createDataChannel("input");
      input.current = channel;
      channel.onopen = () => {
        if (!stop.signal.aborted && screen && !screen.paused && screen.readyState >= 2)
          setStatus("live");
      };
      channel.onclose = () => {
        if (control && !stop.signal.aborted) {
          setStatus("failed");
          close();
        }
      };
      session.addTransceiver("video", { direction: "recvonly" });
      session.ontrack = ({ track, receiver }) => {
        if ("jitterBufferTarget" in receiver) receiver.jitterBufferTarget = 0;
        if (screen && !stop.signal.aborted) screen.srcObject = new MediaStream([track]);
      };
      session.onconnectionstatechange = () => {
        if (session.connectionState === "failed" || session.connectionState === "disconnected") {
          if (!stop.signal.aborted) setStatus("failed");
          close();
        }
      };
      const offer = await session.createOffer();
      await session.setLocalDescription(offer);
      const res = await fetch(`/api/devices/${encodeURIComponent(deviceId)}/phone-live`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sdp: offer.sdp, botId, control }),
        signal: stop.signal,
      });
      stop.signal.throwIfAborted();
      if (res.status === 409) {
        setStatus("busy");
        close();
        return;
      }
      if (!res.ok || !res.body) throw new Error();
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) throw new Error();
        buffer += value;
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line.trim()) {
            const reply = JSON.parse(line);
            if (typeof reply.sdp !== "string") throw new Error();
            await session.setRemoteDescription({ type: "answer", sdp: reply.sdp });
          }
          newline = buffer.indexOf("\n");
        }
      }
    }
    void connect().catch(() => {
      if (!stop.signal.aborted) setStatus("failed");
      close();
    });
    return close;
  }, [deviceId, botId, control, retry, snapshots]);

  function touch(event: PointerEvent<HTMLVideoElement>, phase: "down" | "move" | "up" | "cancel") {
    const channel = input.current;
    const el = event.currentTarget;
    if (
      !control ||
      status !== "live" ||
      !event.isPrimary ||
      channel?.readyState !== "open" ||
      !el.videoWidth
    )
      return;
    const rect = el.getBoundingClientRect();
    const scale = Math.min(rect.width / el.videoWidth, rect.height / el.videoHeight);
    const width = el.videoWidth * scale,
      height = el.videoHeight * scale;
    const x = (event.clientX - rect.left - (rect.width - width) / 2) / width;
    const y = (event.clientY - rect.top - (rect.height - height) / 2) / height;
    const unit = (n: number) => Math.min(1, Math.max(0, n));
    if (phase === "down") {
      if (event.button !== 0 || x < 0 || x > 1 || y < 0 || y > 1) return;
      el.setPointerCapture(event.pointerId);
      finger.current = event.pointerId;
    }
    if (finger.current !== event.pointerId) return;
    if (phase === "up" || phase === "cancel") finger.current = null;
    if (phase === "move" && channel.bufferedAmount > 2048) return;
    channel.send(
      JSON.stringify({
        kind: "touch",
        phase,
        width: el.videoWidth,
        height: el.videoHeight,
        x: unit(x),
        y: unit(y),
      }),
    );
  }
  if (snapshots) return <PhoneSnapshotPanel botId={botId} />;
  return (
    <div className="flex flex-col items-start gap-2">
      <video
        ref={video}
        onPlaying={(e) => {
          if (
            e.currentTarget.srcObject &&
            disconnect.current &&
            (!control || input.current?.readyState === "open")
          )
            setStatus("live");
        }}
        autoPlay
        muted
        playsInline
        className={`max-h-[70vh] w-full rounded-lg bg-black object-contain ${control ? "touch-none" : ""}`}
        onPointerDown={(e) => touch(e, "down")}
        onPointerMove={(e) => touch(e, "move")}
        onPointerUp={(e) => touch(e, "up")}
        onPointerCancel={(e) => touch(e, "cancel")}
        onLostPointerCapture={(e) => touch(e, "cancel")}
      />
      {status === "connecting" && (
        <p role="status">
          <Trans>Connecting to phone…</Trans>
        </p>
      )}
      {(status === "busy" || status === "failed") && (
        <p role="status">
          {status === "busy" ? (
            <Trans>Phone is in use</Trans>
          ) : (
            <Trans>Live phone screen unavailable</Trans>
          )}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {(status === "live" || control) && (
          <Button
            size="sm"
            onClick={() => {
              setStatus("connecting");
              setControl(!control);
            }}
          >
            {control ? <Trans>Release control</Trans> : <Trans>Take control</Trans>}
          </Button>
        )}
        {control &&
          status === "live" &&
          (["back", "home"] as const).map((key) => (
            <Button
              key={key}
              variant="outline"
              size="sm"
              onClick={() => {
                if (input.current?.readyState === "open")
                  input.current.send(JSON.stringify({ kind: "key", key }));
              }}
            >
              {key === "back" ? <Trans>Phone back</Trans> : <Trans>Phone home</Trans>}
            </Button>
          ))}
        {(status === "busy" || status === "failed") && (
          <>
            <Button size="sm" onClick={() => setRetry(retry + 1)}>
              <Trans>Retry</Trans>
            </Button>
            <Button variant="outline" size="sm" onClick={() => setSnapshots(true)}>
              <Trans>Use snapshots</Trans>
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

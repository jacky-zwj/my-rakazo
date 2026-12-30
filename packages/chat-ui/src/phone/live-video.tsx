import type { PointerEvent, Ref } from "react";
import { useEffect, useImperativeHandle, useRef } from "react";

export type PhoneLiveKeys = { key: (key: "back" | "home") => void };
export type PhoneVideoProps = {
  control: boolean;
  answer: string;
  offer: (sdp: string) => Promise<void>;
  report: (live: boolean) => Promise<void>;
};
export function PhoneVideo({
  control,
  answer,
  offer,
  report,
  keys,
  className,
}: PhoneVideoProps & { keys?: Ref<PhoneLiveKeys>; className?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const input = useRef<RTCDataChannel | null>(null);
  const peer = useRef<RTCPeerConnection | null>(null);
  const finger = useRef<number | null>(null);
  const playing = useRef(false);
  const callbacks = useRef({ offer, report });
  callbacks.current = { offer, report };
  function ready() {
    if (playing.current && (!control || input.current?.readyState === "open"))
      void callbacks.current.report(true);
  }
  useImperativeHandle(
    keys,
    () => ({
      key(key) {
        if (control && playing.current && input.current?.readyState === "open")
          input.current.send(JSON.stringify({ kind: "key", key }));
      },
    }),
    [control],
  );
  useEffect(() => {
    const screen = video.current;
    let closed = false;
    let startupTimer: ReturnType<typeof setTimeout> | undefined;
    async function connect(retryCodecDiscovery = true): Promise<void> {
      const session = new RTCPeerConnection({ iceServers: [] });
      peer.current = session;
      const channel = session.createDataChannel("input");
      input.current = channel;
      channel.onopen = () => {
        if (!closed && playing.current && (!control || channel.readyState === "open"))
          void callbacks.current.report(true);
      };
      const fail = () => {
        if (!closed && peer.current === session) void callbacks.current.report(false);
      };
      channel.onclose = () => {
        if (control) fail();
      };
      session.onconnectionstatechange = () => {
        if (["failed", "disconnected"].includes(session.connectionState)) fail();
      };
      session.addTransceiver("video", { direction: "recvonly" });
      session.ontrack = ({ track, receiver }) => {
        if ("jitterBufferTarget" in receiver) receiver.jitterBufferTarget = 0;
        if (!closed && screen) screen.srcObject = new MediaStream([track]);
      };
      const offer = await session.createOffer();
      if (closed) return;
      await session.setLocalDescription(offer);
      if (closed) return;
      // A cold Android WebView can advertise only software codecs while MediaCodec starts.
      if (retryCodecDiscovery && !/a=rtpmap:\d+ H264\//i.test(offer.sdp ?? "")) {
        startupTimer = setTimeout(() => {
          peer.current = null;
          session.close();
          void connect(false).catch(unavailable);
        }, 1000);
        return;
      }
      // Signaling sends one offer. Include the candidates gathered on this network.
      const send = () => {
        clearTimeout(startupTimer);
        session.onicegatheringstatechange = null;
        const sdp = session.localDescription?.sdp;
        if (!closed && sdp) void callbacks.current.offer(sdp);
      };
      if (session.iceGatheringState === "complete") send();
      else {
        session.onicegatheringstatechange = () => {
          if (session.iceGatheringState === "complete") send();
        };
        startupTimer = setTimeout(send, 1500);
      }
    }
    function unavailable() {
      if (!closed) void callbacks.current.report(false);
    }
    void connect().catch(unavailable);
    return () => {
      closed = true;
      clearTimeout(startupTimer);
      playing.current = false;
      input.current = null;
      finger.current = null;
      peer.current?.close();
      peer.current = null;
      if (screen) screen.srcObject = null;
    };
  }, [control]);
  useEffect(() => {
    const session = peer.current;
    if (answer && session)
      void session.setRemoteDescription({ type: "answer", sdp: answer }).catch(() => {
        if (peer.current === session) void callbacks.current.report(false);
      });
  }, [answer]);
  function touch(event: PointerEvent<HTMLVideoElement>, phase: "down" | "move" | "up" | "cancel") {
    const channel = input.current;
    const el = event.currentTarget;
    if (
      !control ||
      !playing.current ||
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
  return (
    <video
      ref={video}
      onPlaying={() => {
        playing.current = true;
        ready();
      }}
      autoPlay
      muted
      playsInline
      className={className}
      style={{
        display: "block",
        width: "100%",
        height: "100%",
        objectFit: "contain",
        touchAction: control ? "none" : undefined,
      }}
      onPointerDown={(e) => touch(e, "down")}
      onPointerMove={(e) => touch(e, "move")}
      onPointerUp={(e) => touch(e, "up")}
      onPointerCancel={(e) => touch(e, "cancel")}
      onLostPointerCapture={(e) => touch(e, "cancel")}
    />
  );
}

import type { PhoneDisplayFrame, PhoneTakeoverAction } from "@rakazo/contracts";
import { phoneDisplayFrame } from "@rakazo/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";

type PhoneLiveStatus = "connecting" | "live" | "failed" | "busy" | "projection_active";

class ProjectionActive extends Error {}

/** The response stays open after the answer. EOF also ends the gateway's live lease. */
export async function readPhoneSignal(response: Response, onAnswer: (sdp: string) => void) {
  await readPhoneStream(response, 65536, (reply) => {
    if (typeof reply.sdp !== "string" || !reply.sdp) throw new Error("Invalid phone answer");
    onAnswer(reply.sdp);
  });
}

async function readPhoneStream(
  response: Response,
  maxLine: number,
  receive: (reply: Record<string, unknown>) => void,
) {
  if (!response.ok || !response.body) throw new Error("Phone stream unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let end = buffer.indexOf("\n");
      while (end !== -1) {
        const line = buffer.slice(0, end).trim();
        if (line) {
          if (line.length > maxLine) throw new Error("Invalid phone stream");
          const reply = JSON.parse(line);
          if (reply.error === "projection_active") throw new ProjectionActive();
          receive(reply);
        }
        buffer = buffer.slice(end + 1);
        end = buffer.indexOf("\n");
      }
      if (buffer.length > maxLine) throw new Error("Invalid phone answer");
    }
  } finally {
    reader.releaseLock();
  }
}

/** A refused takeover reconnects once as a viewer. Only an explicit action requests input again. */
export function usePhoneLiveMode() {
  const [mode, setMode] = useState<"view" | "busy_view" | "control" | "home">("view");
  const [attempt, setAttempt] = useState(0);
  const [gateway, setGateway] = useState(false);
  const control = mode === "control" || mode === "home";
  return {
    key: `${mode}:${attempt}:${gateway}`,
    gateway,
    fallback: () => setGateway(true),
    control,
    fromHome: mode === "home" || undefined,
    busyView: mode === "busy_view",
    denied: control ? () => setMode("busy_view") : undefined,
    toggle: () => setMode(control ? "view" : "control"),
    watch: () => setMode("view"),
    takeFromHome: () => {
      setMode("home");
      setAttempt((n) => n + 1);
    },
    retry: () => setAttempt((n) => n + 1),
  };
}

export function usePhoneLive(
  post: (sdp: string | null, signal: AbortSignal) => Promise<Response>,
  mode: ReturnType<typeof usePhoneLiveMode>,
  apply: (
    frameId: string,
    generation: number,
    action: PhoneTakeoverAction,
    signal: AbortSignal,
  ) => Promise<Response>,
) {
  const [status, setStatus] = useState<PhoneLiveStatus>("connecting");
  const [answer, setAnswer] = useState("");
  const [frame, setFrame] = useState<PhoneDisplayFrame | null>(null);
  const generation = useRef<number | undefined>(undefined);
  const sending = useRef(false);
  const active = useRef<AbortController | null>(null);
  const offered = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function finish(state: "failed" | "busy" | "projection_active") {
    if (!active.current || active.current.signal.aborted) return;
    clearTimeout(timer.current);
    setStatus(state);
    active.current.abort();
    if (state === "failed" && !mode.gateway) mode.fallback();
  }
  const startGateway = useEffectEvent(() => {
    if (mode.gateway) void offer(null);
  });
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    offered.current = false;
    timer.current = setTimeout(() => finish("failed"), 30000);
    startGateway();
    return () => {
      controller.abort();
      clearTimeout(timer.current);
    };
  }, []);
  async function offer(sdp: string | null) {
    const signal = active.current?.signal;
    if (!signal || signal.aborted || offered.current) return;
    offered.current = true;
    try {
      const response = await post(sdp, signal);
      if (signal.aborted) return;
      if (response.status === 409) {
        finish("busy");
        mode.denied?.();
        return;
      }
      if (sdp === null) {
        await readPhoneStream(response, 800_000, (reply) => {
          if (signal.aborted) return;
          const next = phoneDisplayFrame.parse(reply.frame);
          if (
            mode.control &&
            (!next.frameId ||
              typeof reply.generation !== "number" ||
              !Number.isSafeInteger(reply.generation) ||
              reply.generation < 1)
          )
            throw new Error("Missing phone control");
          generation.current = typeof reply.generation === "number" ? reply.generation : undefined;
          clearTimeout(timer.current);
          setFrame(next);
          setStatus("live");
        });
      } else {
        await readPhoneSignal(response, (answer) => {
          if (signal.aborted) return;
          clearTimeout(timer.current);
          timer.current = setTimeout(() => finish("failed"), 10_000);
          setAnswer(answer);
        });
      }
    } catch (error) {
      if (error instanceof ProjectionActive) {
        if (!signal.aborted) finish("projection_active");
        return;
      }
    }
    if (!signal.aborted) finish("failed");
  }
  async function report(live: boolean) {
    if (!active.current || active.current.signal.aborted) return;
    if (!live) {
      finish("failed");
      return;
    }
    clearTimeout(timer.current);
    setStatus("live");
  }
  async function act(action: PhoneTakeoverAction) {
    const signal = active.current?.signal;
    if (
      !mode.control ||
      !frame?.frameId ||
      !generation.current ||
      !signal ||
      signal.aborted ||
      sending.current
    )
      return;
    sending.current = true;
    try {
      const response = await apply(frame.frameId, generation.current, action, signal);
      if (!response.ok) throw new Error("Phone input unavailable");
      const result = await response.json();
      if (result.status !== "applied" && result.reason !== "stale_frame")
        throw new Error("Phone input unavailable");
    } catch {
      if (!signal.aborted) finish("failed");
    } finally {
      sending.current = false;
    }
  }
  return { status, frame, act, answer, offer, report };
}

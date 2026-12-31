import { useEffect, useRef, useState } from "react";

type PhoneLiveStatus = "connecting" | "live" | "failed" | "busy" | "projection_active";

class ProjectionActive extends Error {}

/** The response stays open after the answer. EOF also ends the gateway's live lease. */
export async function readPhoneSignal(response: Response, onAnswer: (sdp: string) => void) {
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
          const reply = JSON.parse(line);
          if (reply.error === "projection_active") throw new ProjectionActive();
          if (typeof reply.sdp !== "string" || !reply.sdp || reply.sdp.length > 65536)
            throw new Error("Invalid phone answer");
          onAnswer(reply.sdp);
        }
        buffer = buffer.slice(end + 1);
        end = buffer.indexOf("\n");
      }
      if (buffer.length > 65536) throw new Error("Invalid phone answer");
    }
  } finally {
    reader.releaseLock();
  }
}

export function usePhoneLive(post: (sdp: string, signal: AbortSignal) => Promise<Response>) {
  const [status, setStatus] = useState<PhoneLiveStatus>("connecting");
  const [answer, setAnswer] = useState("");
  const active = useRef<AbortController | null>(null);
  const offered = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function finish(state: "failed" | "busy" | "projection_active") {
    if (!active.current || active.current.signal.aborted) return;
    active.current.abort();
    clearTimeout(timer.current);
    setStatus(state);
  }
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    offered.current = false;
    timer.current = setTimeout(() => finish("failed"), 30000);
    return () => {
      controller.abort();
      clearTimeout(timer.current);
    };
  }, []);
  async function offer(sdp: string) {
    const signal = active.current?.signal;
    if (!signal || signal.aborted || offered.current) return;
    offered.current = true;
    try {
      const response = await post(sdp, signal);
      if (signal.aborted) return;
      if (response.status === 409) {
        finish("busy");
        return;
      }
      await readPhoneSignal(response, (sdp) => {
        if (!signal.aborted) setAnswer(sdp);
      });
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
  return { status, answer, offer, report };
}

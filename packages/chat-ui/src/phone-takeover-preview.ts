import type {
  PhoneActionResult,
  PhoneTakeoverAction,
  PhoneTakeoverScreenFrame,
} from "@rakazo/contracts";
import { useState } from "react";

export const phoneSnapshotQueryOptions = {
  gcTime: 0,
  staleTime: Infinity,
  retry: false,
  refetchOnMount: "always",
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

type SnapshotRead = {
  data?: PhoneTakeoverScreenFrame | null;
  isFetching: boolean;
  isError: boolean;
};

function phoneSnapshotPresentation(read: SnapshotRead, opened: boolean) {
  if (!opened) return { status: "idle" } as const;
  if (read.isFetching && !read.data) return { status: "loading" } as const;
  if (read.isError || read.data === null) return { status: "unavailable" } as const;
  if (!read.data) return { status: "idle" } as const;
  const { image, width, height, frameId } = read.data;
  return {
    status: "ready",
    uri: `data:image/png;base64,${image}`,
    width,
    height,
    frameId,
  } as const;
}

export function usePhoneTakeover() {
  const [mode, setMode] = useState<"closed" | "view" | "control">("closed");
  const [feedback, setFeedback] = useState<"unknown" | "not_applied">();
  const opened = mode !== "closed";
  const interactive: true | undefined = mode === "control" ? true : undefined;
  return {
    opened,
    interactive,
    feedback,
    open: () => setMode("view"),
    close() {
      setFeedback(undefined);
      setMode("closed");
    },
    setInteractive(checked: boolean) {
      setFeedback(undefined);
      setMode(checked ? "control" : "view");
    },
    recordResult(status?: PhoneActionResult["status"]) {
      setFeedback(status === "applied" ? undefined : status);
    },
    present(read: SnapshotRead, sending: boolean) {
      const frame = phoneSnapshotPresentation(read, opened);
      const controlFrame = interactive && frame.status === "ready" ? frame.frameId : undefined;
      return {
        frame,
        controlFrame,
        busy: (opened && read.isFetching) || sending,
        warning:
          frame.status === "unavailable" ||
          (interactive && frame.status === "ready" && !controlFrame),
      };
    },
  };
}

export const PHONE_DRAG_DISTANCE = 8;
type Point = { x: number; y: number };

export function phoneTakeoverGestureAction(
  start: Point,
  end: Point,
  width: number,
  height: number,
): PhoneTakeoverAction | undefined {
  if (![width, height].every((n) => Number.isFinite(n) && n > 0)) return;
  const point = ({ x, y }: Point) =>
    Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x < width && y >= 0 && y < height
      ? { x: Math.floor((x / width) * 1000), y: Math.floor((y / height) * 1000) }
      : undefined;
  const from = point(start);
  const to = point(end);
  if (!from || !to) return;
  return Math.hypot(end.x - start.x, end.y - start.y) >= PHONE_DRAG_DISTANCE
    ? { kind: "swipe", start: from, end: to }
    : { kind: "tap", point: to };
}

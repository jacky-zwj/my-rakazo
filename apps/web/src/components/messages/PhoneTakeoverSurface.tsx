import { useLingui } from "@lingui/react/macro";
import { phoneTakeoverGestureAction } from "@rakazo/chat-ui/phone-takeover-preview";
import type { PhoneTakeoverAction } from "@rakazo/contracts";
import type { PointerEvent } from "react";
import { useRef } from "react";

export function PhoneTakeoverSurface({
  live = false,
  frame,
  onAction,
}: {
  live?: boolean;
  frame: { uri: string; width: number; height: number };
  onAction?: (action: PhoneTakeoverAction) => void;
}) {
  const { t } = useLingui();
  const start = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  function finish(event: PointerEvent<HTMLImageElement>) {
    const first = start.current;
    start.current = null;
    if (!first || first.pointerId !== event.pointerId || !onAction) return;
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
    const action = phoneTakeoverGestureAction(
      { x: first.x - left, y: first.y - top },
      { x: event.clientX - left, y: event.clientY - top },
      width,
      height,
    );
    if (action) onAction(action);
  }

  return (
    <img
      src={frame.uri}
      alt={live ? t`Live screen` : t`Android emulator snapshot`}
      width={frame.width}
      height={frame.height}
      draggable={false}
      className={`h-auto max-h-96 w-auto max-w-full rounded-lg object-contain ring-1 ring-border ${onAction ? "touch-none cursor-crosshair select-none" : ""}`}
      onPointerDown={
        onAction
          ? (event) => {
              if (event.button !== 0 || !event.isPrimary) return;
              start.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
              event.currentTarget.setPointerCapture(event.pointerId);
            }
          : undefined
      }
      onPointerUp={onAction ? finish : undefined}
      onLostPointerCapture={() => {
        start.current = null;
      }}
    />
  );
}

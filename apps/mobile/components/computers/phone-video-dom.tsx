"use dom";

import type { PhoneLiveKeys, PhoneVideoProps } from "@rakazo/chat-ui/phone-live-video";
import { PhoneVideo } from "@rakazo/chat-ui/phone-live-video";
import type { DOMProps } from "expo/dom";
import { useDOMImperativeHandle } from "expo/dom";
import type { Ref } from "react";
import { useRef } from "react";

export default function PhoneVideoDom({
  ref,
  ...props
}: PhoneVideoProps & { ref?: Ref<{ back: () => void; home: () => void }>; dom?: DOMProps }) {
  const keys = useRef<PhoneLiveKeys>(null);
  useDOMImperativeHandle(
    ref ?? null,
    () => ({ back: () => keys.current?.key("back"), home: () => keys.current?.key("home") }),
    [],
  );
  return (
    <div
      style={{
        position: "fixed",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        background: "black",
        touchAction: "none",
        overscrollBehavior: "none",
        userSelect: "none",
        WebkitUserSelect: "none",
      }}
    >
      <PhoneVideo {...props} keys={keys} />
    </div>
  );
}

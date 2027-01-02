import { useLingui } from "@lingui/react/macro";
import {
  PHONE_DRAG_DISTANCE,
  phoneTakeoverGestureAction,
} from "@rakazo/chat-ui/phone-takeover-preview";
import type { PhoneTakeoverAction } from "@rakazo/contracts";
import { useMemo, useRef, useState } from "react";
import { Image, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";

const styles = StyleSheet.create({
  surface: { width: "100%" },
  image: { borderRadius: 12 },
});

export function PhoneTakeoverSurface({
  live = false,
  frame,
  onAction,
  fullscreen = false,
}: {
  live?: boolean;
  frame: { uri: string; width: number; height: number };
  fullscreen?: boolean;
  onAction?: (action: PhoneTakeoverAction) => void;
}) {
  const { t } = useLingui();
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  const heightLimit = fullscreen ? available.height : 360;
  const width = Math.min(available.width, (heightLimit * frame.width) / frame.height);
  const height = (width * frame.height) / frame.width;
  const handler = useRef(onAction);
  handler.current = onAction;
  const gestures = useMemo(
    () =>
      Gesture.Race(
        Gesture.Tap()
          .maxDistance(PHONE_DRAG_DISTANCE)
          .runOnJS(true)
          .onEnd(({ x, y }, success) => {
            if (!success) return;
            const action = phoneTakeoverGestureAction({ x, y }, { x, y }, width, height);
            if (action) handler.current?.(action);
          }),
        Gesture.Pan()
          .minDistance(PHONE_DRAG_DISTANCE)
          .maxPointers(1)
          .runOnJS(true)
          .onEnd(({ x, y, translationX, translationY }, success) => {
            if (!success) return;
            const action = phoneTakeoverGestureAction(
              { x: x - translationX, y: y - translationY },
              { x, y },
              width,
              height,
            );
            if (action?.kind === "swipe") handler.current?.(action);
          }),
      ),
    [width, height],
  );
  const image = (
    <Image
      accessibilityLabel={live ? t`Live screen` : t`Android emulator snapshot`}
      source={{ uri: frame.uri }}
      fadeDuration={live ? 0 : undefined}
      resizeMode="contain"
      style={[!fullscreen && styles.image, { width, height }]}
    />
  );
  return (
    <View
      style={
        fullscreen ? { flex: 1, alignItems: "center", justifyContent: "center" } : styles.surface
      }
      onLayout={({ nativeEvent: { layout } }) =>
        setAvailable({ width: layout.width, height: layout.height })
      }
    >
      {onAction ? <GestureDetector gesture={gestures}>{image}</GestureDetector> : image}
    </View>
  );
}

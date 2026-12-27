import { useLingui } from "@lingui/react/macro";
import {
  PHONE_DRAG_DISTANCE,
  phoneTakeoverGestureAction,
} from "@rakazo/chat-ui/phone-takeover-preview";
import type { PhoneTakeoverAction } from "@rakazo/contracts";
import { useState } from "react";
import { Image, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";

const styles = StyleSheet.create({
  surface: { width: "100%" },
  image: { borderRadius: 12 },
});

export function PhoneTakeoverSurface({
  frame,
  onAction,
}: {
  frame: { uri: string; width: number; height: number };
  onAction?: (action: PhoneTakeoverAction) => void;
}) {
  const { t } = useLingui();
  const [availableWidth, setAvailableWidth] = useState(0);
  const width = Math.min(availableWidth, (360 * frame.width) / frame.height);
  const height = (width * frame.height) / frame.width;
  const gestures = Gesture.Race(
    Gesture.Tap()
      .maxDistance(PHONE_DRAG_DISTANCE)
      .runOnJS(true)
      .onEnd(({ x, y }, success) => {
        if (!success) return;
        const action = phoneTakeoverGestureAction({ x, y }, { x, y }, width, height);
        if (action) onAction?.(action);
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
        if (action?.kind === "swipe") onAction?.(action);
      }),
  );
  const image = (
    <Image
      accessibilityLabel={t`Android emulator snapshot`}
      source={{ uri: frame.uri }}
      resizeMode="contain"
      style={[styles.image, { width, height }]}
    />
  );
  return (
    <View
      style={styles.surface}
      onLayout={({ nativeEvent }) => setAvailableWidth(nativeEvent.layout.width)}
    >
      {onAction ? <GestureDetector gesture={gestures}>{image}</GestureDetector> : image}
    </View>
  );
}

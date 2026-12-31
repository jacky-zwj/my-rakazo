import { typeScale } from "@rakazo/ui-tokens";
import type { ComponentProps, ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMobileTokens } from "../../lib/native/native";
import { GlassIconButton } from "../native/glass-icon-button";

export function PhoneButton(props: ComponentProps<typeof GlassIconButton>) {
  const tokens = useMobileTokens();
  return <GlassIconButton size={44} fallbackStyle={{ backgroundColor: tokens.card }} {...props} />;
}

export function PhoneToolbar({
  children,
  status,
  top = false,
}: {
  children: ReactNode;
  status?: string;
  top?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const tokens = useMobileTokens();
  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.overlay,
        {
          left: insets.left + 12,
          right: insets.right + 12,
        },
        top ? { top: insets.top + 8 } : { bottom: insets.bottom + 8 },
      ]}
    >
      {status ? (
        <Text
          pointerEvents="none"
          accessibilityLiveRegion="polite"
          style={[
            styles.status,
            {
              backgroundColor: tokens.card,
              color: tokens.foreground,
            },
          ]}
        >
          {status}
        </Text>
      ) : null}
      <View pointerEvents="box-none" style={[styles.row, top && styles.top]}>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { position: "absolute", gap: 6 },
  row: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  top: { justifyContent: "space-between" },
  status: {
    ...typeScale.secondary,
    alignSelf: "center",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
  },
});

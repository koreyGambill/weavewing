import { Pressable, View } from "react-native";
import { SymbolView } from "./AppSymbol";

export function NavigationArrow(props: {
  readonly direction: "left" | "right";
  readonly accessibilityLabel: string;
  readonly onPress?: (() => void) | undefined;
  readonly onLongPress?: (() => void) | undefined;
}) {
  const enabled = props.onPress !== undefined || props.onLongPress !== undefined;
  return (
    <Pressable
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      accessibilityHint={props.onLongPress ? "Hold to see recent chats" : undefined}
      accessibilityActions={
        props.onLongPress ? [{ name: "longpress", label: "Recent chats" }] : undefined
      }
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === "longpress") props.onLongPress?.();
      }}
      accessibilityState={{ disabled: !enabled }}
      disabled={!enabled}
      className="size-11 items-center justify-center"
      onPress={props.onPress}
      onLongPress={props.onLongPress}
    >
      <View
        pointerEvents="none"
        className="size-8 items-center justify-center rounded-full border border-header-border bg-glass-surface"
      >
        <SymbolView
          name={props.direction === "left" ? "chevron.left" : "chevron.right"}
          size={16}
          tintColorClassName={enabled ? "accent-header-foreground" : "accent-icon-subtle"}
        />
      </View>
    </Pressable>
  );
}

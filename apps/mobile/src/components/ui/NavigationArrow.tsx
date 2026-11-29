import { Pressable, View } from "react-native";
import { SymbolView } from "./AppSymbol";
import type { AppBarMenuItem } from "./AppBar.types";
import { Menu } from "./Menu";
import { findAppBarMenuItem, menuActionsFromAppBarItems } from "./menuActionItems";

const EMPTY_HISTORY = {
  id: "empty",
  title: "No other recent chats",
  attributes: { disabled: true },
};

export function NavigationArrow(props: {
  readonly direction: "left" | "right";
  readonly accessibilityLabel: string;
  readonly onPress?: (() => void) | undefined;
  readonly history?: readonly AppBarMenuItem[] | undefined;
}) {
  const history = props.history;
  const hasHistory = history !== undefined;
  const enabled = props.onPress !== undefined || (history?.length ?? 0) > 0;
  const button = (
    <Pressable
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      accessibilityHint={enabled && hasHistory ? "Hold to see recent chats" : undefined}
      accessibilityState={{ disabled: !enabled }}
      disabled={!enabled}
      className="size-11 items-center justify-center"
      onPress={props.onPress}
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
  return enabled && history ? (
    <Menu
      title="Recent chats"
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      shouldOpenOnLongPress
      actions={history.length > 0 ? menuActionsFromAppBarItems(history) : [EMPTY_HISTORY]}
      onPressAction={({ nativeEvent }) => findAppBarMenuItem(history, nativeEvent.event)?.onPress()}
    >
      {button}
    </Menu>
  ) : (
    button
  );
}

import { HeaderHeightContext } from "@react-navigation/elements";
import { useId, useState } from "react";
import { Platform, View } from "react-native";
import { FormSheet, ScreenStack, type HeaderBarButtonItemWithMenu } from "react-native-screens";
import { useResolveClassNames } from "uniwind";

import { IOS_NAV_BAR_HEIGHT } from "../../lib/layoutMetrics";
import { nativeHeaderScrollEdgeEffects } from "../../native/StackHeader";
import { formSheetDetents, fullHeightSheetDetents } from "../../native/sheet-surface";
import { NativeHeader, NativeScreen } from "../../native/ThemedScreenStack";

const HEADER_SCROLL_EDGE_EFFECTS = nativeHeaderScrollEdgeEffects(Platform.OS, Platform.Version);

export type { SheetProps } from "./Sheet.types";
import type { AppBarMenuItem } from "./AppBar.types";
import type { SheetProps } from "./Sheet.types";

const barMenuItems = (
  items: ReadonlyArray<AppBarMenuItem>,
): HeaderBarButtonItemWithMenu["menu"]["items"] =>
  items.map((item) => {
    const icon =
      item.icon === undefined
        ? {}
        : { icon: { type: "sfSymbol" as const, name: item.icon as never } };
    return "items" in item
      ? { type: "submenu", title: item.title, ...icon, items: barMenuItems(item.items) }
      : {
          type: "action",
          title: item.title,
          subtitle: item.subtitle,
          ...icon,
          onPress: item.onPress,
        };
  });

/** Native presentation. Scrollable children use automatic insets beneath the iOS header. */
export function Sheet(props: SheetProps) {
  const containerStyle = useResolveClassNames("bg-sheet");
  const screenId = useId();
  const [isOpen, setIsOpen] = useState(true);
  // The presenting screen's header height reaches the sheet through context, but the sheet sits
  // below the status bar under a bar of its own, so content measures against that one.
  const [headerHeight, setHeaderHeight] = useState(IOS_NAV_BAR_HEIGHT);
  const close = () => {
    if (!props.dismissDisabled) setIsOpen(false);
  };

  return (
    <FormSheet
      isOpen={isOpen && props.open !== false}
      detents={
        props.fullHeight
          ? fullHeightSheetDetents(0.9)
          : formSheetDetents(props.initialHeight ?? 0.5, 0.9)
      }
      prefersGrabberVisible
      preventNativeDismiss={props.dismissDisabled}
      // The header holds the close button, so the Duo needs no rail inside this sheet.
      prefersHorizontalBars
      nativeContainerStyle={containerStyle}
      onDismiss={props.onClose}
      onNativeDismiss={props.onClose}
    >
      {/* Flex children are not bounded by the FormSheet host, so pin to its edges. */}
      <View collapsable={false} className="absolute inset-0 bg-sheet">
        <ScreenStack style={{ flex: 1 }}>
          <NativeScreen
            activityState={2}
            enabled
            isNativeStack
            screenId={`app-sheet-${screenId}`}
            scrollEdgeEffects={HEADER_SCROLL_EDGE_EFFECTS}
            className="flex-1 bg-sheet"
            onHeaderHeightChange={(event) => setHeaderHeight(event.nativeEvent.headerHeight)}
          >
            <HeaderHeightContext value={headerHeight}>{props.children}</HeaderHeightContext>
            <NativeHeader
              hidden={props.hideBar === true}
              backgroundColor="rgba(0,0,0,0)"
              tintColorClassName="accent-foreground"
              hideBackButton
              hideShadow={false}
              title={props.title}
              titleColorClassName="accent-foreground"
              titleFontSize={18}
              titleFontWeight="800"
              translucent
              headerLeftBarButtonItems={
                props.onBack && props.backLabel
                  ? [
                      {
                        type: "button",
                        icon: { name: "chevron.left", type: "sfSymbol" },
                        accessibilityLabel: props.backLabel,
                        identifier: `app-sheet-back-${screenId}`,
                        disabled: props.dismissDisabled,
                        onPress: props.onBack,
                      },
                    ]
                  : []
              }
              headerRightBarButtonItems={[
                ...(props.action === undefined
                  ? []
                  : [
                      {
                        type: "button" as const,
                        icon: {
                          name:
                            typeof props.action.icon === "string"
                              ? props.action.icon
                              : props.action.icon.ios,
                          type: "sfSymbol" as const,
                        },
                        accessibilityLabel: props.action.accessibilityLabel,
                        identifier: `app-sheet-action-${screenId}`,
                        disabled: props.dismissDisabled,
                        onPress: props.action.onPress,
                      },
                    ]),
                ...(props.menu === undefined
                  ? []
                  : [
                      {
                        type: "menu" as const,
                        icon: {
                          name:
                            typeof props.menu.icon === "string"
                              ? props.menu.icon
                              : props.menu.icon.ios,
                          type: "sfSymbol" as const,
                        },
                        accessibilityLabel: props.menu.title,
                        identifier: `app-sheet-menu-${screenId}`,
                        disabled: props.dismissDisabled,
                        menu: { items: barMenuItems(props.menu.items) },
                      },
                    ]),
                {
                  type: "button",
                  icon: { name: "xmark", type: "sfSymbol" },
                  accessibilityLabel: `Close ${props.title}`,
                  identifier: `app-sheet-close-${screenId}`,
                  disabled: props.dismissDisabled,
                  onPress: close,
                },
              ]}
            />
          </NativeScreen>
        </ScreenStack>
      </View>
    </FormSheet>
  );
}

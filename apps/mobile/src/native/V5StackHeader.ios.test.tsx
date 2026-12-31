import type { NativeStackHeaderItem } from "@react-navigation/native-stack";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { StackHeaderConfigProps, StackHeaderMenuElementIOS } from "react-native-screens";
import { expect, it, vi } from "vite-plus/test";

const bridge = vi.hoisted(() => ({ ios: undefined as StackHeaderConfigProps["ios"] }));

vi.mock("react-native", () => ({ StyleSheet: { flatten: (style: unknown) => style } }));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardController: { dismiss: vi.fn() },
  useKeyboardState: () => false,
}));
vi.mock("../lib/useMobileNavigationTheme", () => ({
  useMobileNavigationTheme: () => ({ colors: { card: "white" } }),
}));
vi.mock("./native-layout-metrics", () => ({
  useDeviceType: () => "phone",
  useNativeLayoutMetrics: () => null,
}));
vi.mock("react-native-screens/experimental", () => ({
  ScrollToTopGuard: ({ children }: { children?: ReactNode }) => <div data-guard>{children}</div>,
}));
vi.mock("react-native-screens", () => ({
  Stack: {
    HeaderConfig: ({ ios }: StackHeaderConfigProps) => {
      bridge.ios = ios;
      return null;
    },
  },
}));

import { V5StackHeader } from "./V5StackHeader.ios";

it.each(["leadingItems", "trailingItems", "toolbarItems"] as const)(
  "updates native enabled state after permissions change in %s",
  (placement) => {
    bridge.ios = undefined;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = createRoot(document.createElement("div"));
    const onPress = () => {};
    try {
      for (const disabled of [true, false, undefined, true]) {
        const items: NativeStackHeaderItem[] = [
          { type: "button", label: "Files", disabled, onPress },
          {
            type: "menu",
            label: "Terminal",
            disabled,
            menu: { items: [{ type: "action", label: "Open terminal", onPress }] },
          },
        ];
        act(() =>
          root.render(
            <V5StackHeader
              canGoBack={false}
              options={{
                unstable_headerLeftItems: () => (placement === "leadingItems" ? items : []),
                unstable_headerRightItems: () => (placement === "trailingItems" ? items : []),
                unstable_headerToolbarItems: () => (placement === "toolbarItems" ? items : []),
              }}
            />,
          ),
        );
        const nativeItems = (bridge.ios as StackHeaderConfigProps["ios"])?.[placement];
        expect(nativeItems).toHaveLength(2);
        for (const item of nativeItems ?? []) {
          if (item.type !== "item" || "render" in item)
            throw new Error("Expected a native bar item");
          // RNSHeaderContentFactory sets UIBarButtonItem.enabled to !item.disabled.
          expect(!item.disabled).toBe(!disabled);
        }
      }
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);

/** Presses the action with this id in the header's current menus, as react-native-screens does. */
const tap = (id: string) => {
  const press = (elements: readonly StackHeaderMenuElementIOS[]): void => {
    for (const element of elements) {
      if (element.type === "menu") press(element.children ?? []);
      else if (element.id === id) element.onPress?.();
    }
  };
  press(menuElements());
};
const menuElements = (): readonly StackHeaderMenuElementIOS[] =>
  ((bridge.ios as StackHeaderConfigProps["ios"])?.trailingItems ?? []).flatMap((item) =>
    item.type === "item" && "menu" in item && item.menu ? [item.menu] : [],
  );
const actions = (elements = menuElements()): { id: string; title: string | undefined }[] =>
  elements.flatMap((element) =>
    element.type === "menu"
      ? actions(element.children ?? [])
      : [{ id: element.id, title: element.title }],
  );

it("runs the action an open menu showed after the menu changed, or none when it is gone", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const pressed: string[] = [];
  const action = (label: string, description?: string) => ({
    type: "action" as const,
    label,
    ...(description === undefined ? {} : { description }),
    onPress: () => pressed.push([label, description].filter(Boolean).join(" ")),
  });
  const render = (labels: string[], projects: string[]) =>
    act(() =>
      root.render(
        <V5StackHeader
          canGoBack={false}
          options={{
            unstable_headerRightItems: () => [
              {
                type: "menu",
                label: "More",
                menu: {
                  items: [
                    ...labels.map((label) => action(label)),
                    {
                      type: "submenu",
                      label: "Move to",
                      items: projects.map((project) => action("sample", project)),
                    },
                  ],
                },
              },
            ],
          }}
        />,
      ),
    );
  try {
    render(["Pin", "Flag", "Delete"], ["home", "work"]);
    const [pin, flag, , , work] = actions().map(({ id }) => id);
    expect(new Set(actions().map(({ id }) => id)).size).toBe(5);
    render(["Flag", "Delete"], ["work", "home"]);
    for (const id of [flag, pin, work]) tap(id!);
    expect(pressed).toEqual(["Flag", "sample work"]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps a tap on a button React draws in the bar from scrolling the page to its top", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        <V5StackHeader
          canGoBack={false}
          options={{
            unstable_headerLeftItems: () => [{ type: "custom", element: <button>Back</button> }],
          }}
        />,
      ),
    );
    const [item] = (bridge.ios as StackHeaderConfigProps["ios"])?.leadingItems ?? [];
    if (item?.type !== "item" || !("render" in item)) throw new Error("Expected a custom item");
    act(() => root.render(item.render?.()));
    expect(container.querySelector("[data-guard] > button")?.textContent).toBe("Back");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

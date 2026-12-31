import type { ParamListBase, StackNavigationState } from "@react-navigation/native";
import { act, createContext, useLayoutEffect, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Stack as NativeStack } from "react-native-screens";
import { expect, it, vi } from "vite-plus/test";

type ScreenProps = ComponentProps<typeof NativeStack.Screen>;
const screens = vi.hoisted(() => new Map<string, ScreenProps>());

vi.mock("react-native", () => ({
  StyleSheet: { flatten: (style: unknown) => style },
  View: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("react-native-screens", () => ({
  Stack: {
    Host: ({ children }: { children?: ReactNode }) => children,
    Screen: (props: ScreenProps) => {
      screens.set(props.screenKey, props);
      return props.children;
    },
  },
}));
vi.mock("@react-navigation/native", () => ({
  NavigationContext: createContext(undefined),
  NavigationRouteContext: createContext(undefined),
  usePreventRemoveContext: () => ({ preventedRoutes: {} }),
}));
vi.mock("@react-navigation/native-stack", () => ({ NativeStackView: () => null }));
vi.mock("./V5StackHeader.ios", () => ({ V5StackHeader: () => null }));
vi.mock("./NativeColumnContent.ios", () => ({
  NativeColumnContent: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("./NativeScrollViewMarker", () => ({
  NativeScrollEdgeEffectsContext: createContext(undefined),
}));

import { V5CardStackView, type V5StackViewProps } from "./createV5StackNavigator.ios";
import { WorkspaceSlotOptionsContext, useWorkspaceSlotOptions } from "./v5-workspace-context";

const home = { key: "home", name: "Home" };
const thread = { key: "thread", name: "Thread" };

function fire(key: string, event: "onWillAppear" | "onWillDisappear" | "onDidDisappear") {
  const handler = screens.get(key)?.[event] as (() => void) | undefined;
  if (!handler) throw new Error(`No ${event} for ${key}`);
  act(() => handler());
}

it("forgets native Back when a full-screen presentation covers the top card", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const state: StackNavigationState<ParamListBase> = {
    key: "stack",
    type: "stack",
    stale: false,
    index: 1,
    routeNames: ["Home", "Thread"],
    routes: [home, thread],
    preloadedRoutes: [],
  };
  const navigation = { getState: () => state, emit: vi.fn(), dispatch: vi.fn() };
  const descriptor = (route: typeof home) => ({
    route,
    navigation,
    options: {},
    render: () => null,
  });
  const onNativePopChange = vi.fn();
  const root = createRoot(document.createElement("div"));
  try {
    act(() =>
      root.render(
        <V5CardStackView
          {...({
            state,
            navigation,
            descriptors: { home: descriptor(home), thread: descriptor(thread) },
            describe: () => descriptor(home),
          } as unknown as V5StackViewProps)}
          onNativePopChange={onNativePopChange}
        />,
      ),
    );

    // A presentation covers the thread: nothing in the stack appears beneath it.
    fire("thread", "onWillDisappear");
    fire("thread", "onDidDisappear");
    expect(onNativePopChange).toHaveBeenLastCalledWith(null);

    // Native Back reveals Home, so the thread stays the card being popped.
    fire("thread", "onWillDisappear");
    fire("home", "onWillAppear");
    fire("thread", "onDidDisappear");
    expect(onNativePopChange).toHaveBeenLastCalledWith("thread");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("forgets a closed screen's header options, and keeps those of a screen that moves", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let slot!: ReturnType<typeof useWorkspaceSlotOptions>;
  const Screen = ({ title }: { readonly title: string }) => {
    const { set } = slot;
    useLayoutEffect(() => set(title, { title }), [set, title]);
    return null;
  };
  const navigation = { getState: () => state, emit: vi.fn(), dispatch: vi.fn() };
  const descriptor = (route: typeof home) => ({
    route,
    navigation,
    options: {},
    render: () => <Screen title={route.key} />,
  });
  let state = { key: "stack", index: 1, routes: [home, thread] };
  const Tab = ({ container }: { readonly container: string }) => {
    slot = useWorkspaceSlotOptions();
    return (
      <WorkspaceSlotOptionsContext value={slot}>
        <V5CardStackView
          key={container}
          {...({
            state,
            navigation,
            descriptors: Object.fromEntries(
              state.routes.map((route) => [route.key, descriptor(route)]),
            ),
            describe: () => descriptor(home),
          } as unknown as V5StackViewProps)}
        />
      </WorkspaceSlotOptionsContext>
    );
  };
  const root = createRoot(document.createElement("div"));
  try {
    act(() => root.render(<Tab container="phone" />));
    expect([...slot.byRoute.keys()]).toEqual(["home", "thread"]);

    // Such as when an iPad window changes its width.
    act(() => root.render(<Tab container="wide" />));
    expect([...slot.byRoute.keys()].sort()).toEqual(["home", "thread"]);

    state = { ...state, index: 0, routes: [home] };
    act(() => root.render(<Tab container="wide" />));
    act(() => screens.get("thread")!.onDismiss?.("thread"));
    expect([...slot.byRoute.keys()]).toEqual(["home"]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

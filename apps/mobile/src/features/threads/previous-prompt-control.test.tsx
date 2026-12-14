import { MessageId } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode; className?: string };
type PressableMockProps = Children & {
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: { busy?: boolean };
  onPress?: () => void;
  onLongPress?: () => void;
  onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
};

const harness = vi.hoisted(() => ({ glass: false }));

vi.mock("react-native", () => ({
  View: (props: Children) => <div className={props.className}>{props.children}</div>,
  Pressable: (props: PressableMockProps) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      aria-description={props.accessibilityHint}
      aria-busy={props.accessibilityState?.busy}
      onClick={props.onPress}
      onContextMenu={(event) => {
        event.preventDefault();
        props.onLongPress?.();
      }}
      ref={(element) => {
        if (element)
          (element as unknown as { a11yAction?: unknown }).a11yAction = props.onAccessibilityAction;
      }}
    >
      {props.children}
    </button>
  ),
  Text: (props: Children) => <span>{props.children}</span>,
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
}));
vi.mock("react-native-reanimated", () => {
  const AnimatedView = (props: Children) => <div>{props.children}</div>;
  const timing = { duration: () => timing, delay: () => timing, reduceMotion: () => timing };
  return {
    default: { View: AnimatedView, createAnimatedComponent: () => AnimatedView },
    Easing: { out: () => () => 0, cubic: () => 0 },
    FadeIn: timing,
    FadeOut: timing,
    ReduceMotion: { System: "system" },
    useAnimatedStyle: () => ({}),
    useReducedMotion: () => false,
    useSharedValue: (value: unknown) => ({ value, set: () => {}, get: () => value }),
    withTiming: (value: unknown) => value,
  };
});
vi.mock("expo-glass-effect", () => ({
  GlassView: (props: Children) => <div data-glass="view">{props.children}</div>,
  GlassContainer: (props: Children) => <div data-glass="container">{props.children}</div>,
}));
vi.mock("uniwind", () => ({ withUniwind: (component: unknown) => component }));
vi.mock("../../native/native-glass", () => ({
  get NATIVE_LIQUID_GLASS_SUPPORTED() {
    return harness.glass;
  },
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <span data-testid="spinner" />,
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: (props: { name: unknown }) => <span data-symbol={JSON.stringify(props.name)} />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: Children & { accessibilityRole?: string }) => (
    <span role={props.accessibilityRole}>{props.children}</span>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button
      type="button"
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/ControlPill", () => ({
  ControlPill: (props: { accessibilityLabel?: string; onPress?: () => void; icon?: string }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      data-icon={props.icon}
      onClick={props.onPress}
    />
  ),
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: (props: Children & { title: string }) => (
    <section aria-label={props.title}>{props.children}</section>
  ),
}));
vi.mock("../../components/ui/FitSheet", () => ({
  FitSheet: (props: Children) => <div>{props.children}</div>,
}));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => <span>now</span> }));
vi.mock("../browser/browser-preview-button", () => ({ BrowserPreviewButton: () => null }));
vi.mock("../devices/device-preview-button", () => ({ DevicePreviewButton: () => null }));
vi.mock("./thread-work-log", () => ({ ShimmeringWorkContent: () => null }));
vi.mock("./use-visible-second-clock", () => ({ useVisibleSecondClock: () => 0 }));

import { FloatingWorkingControl } from "./floating-working-control";
import { PreviousPromptButton, PreviousPromptSheet } from "./previous-prompt-control";

function mount(node: ReactNode) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(node));
  return {
    container,
    button: (label: string) =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`),
    labels: () =>
      [...container.querySelectorAll("button")].map((button) => button.getAttribute("aria-label")),
    rerender: (next: ReactNode) => act(() => root.render(next)),
    [Symbol.dispose]() {
      act(() => root.unmount());
    },
  };
}

beforeEach(() => {
  harness.glass = false;
});

describe("PreviousPromptButton", () => {
  it("steps back on tap and lists prompts on long press or the screen reader action", () => {
    const onPress = vi.fn();
    const onShowList = vi.fn();
    using view = mount(
      <PreviousPromptButton mode="idle" onPress={onPress} onShowList={onShowList} />,
    );
    const button = view.button("Previous prompt")!;
    expect(button.getAttribute("aria-description")).toBe("Long press to list your prompts");

    act(() => button.click());
    expect(onPress).toHaveBeenCalledTimes(1);
    act(() => button.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));
    expect(onShowList).toHaveBeenCalledTimes(1);

    const a11yAction = (
      button as unknown as {
        a11yAction: (event: { nativeEvent: { actionName: string } }) => void;
      }
    ).a11yAction;
    act(() => a11yAction({ nativeEvent: { actionName: "longpress" } }));
    expect(onShowList).toHaveBeenCalledTimes(2);
    act(() => a11yAction({ nativeEvent: { actionName: "activate" } }));
    expect(onPress).toHaveBeenCalledTimes(2);
  });

  it("names each state so the next tap's effect is clear", () => {
    const props = { onPress: () => {}, onShowList: () => {} };
    using view = mount(<PreviousPromptButton mode="searching" {...props} />);
    expect(view.button("Finding an earlier prompt")?.getAttribute("aria-busy")).toBe("true");
    view.rerender(<PreviousPromptButton mode="failed" {...props} />);
    expect(view.button("Couldn't load earlier prompts. Retry")?.textContent).toContain("Retry");
    view.rerender(<PreviousPromptButton mode="exhausted" {...props} />);
    expect(view.container.textContent).toContain("Keep looking");
    view.rerender(<PreviousPromptButton mode="start" {...props} />);
    expect(view.button("No earlier prompts in this thread")).not.toBeNull();
  });
});

describe("PreviousPromptSheet", () => {
  it("jumps to a chosen prompt and loads earlier ones, with retry after a failure", () => {
    const onSelect = vi.fn();
    const onLoadEarlier = vi.fn();
    const prompts = [
      { id: MessageId.make("u2"), text: "second\nprompt", createdAt: "2026-12-01T00:00:00.000Z" },
      { id: MessageId.make("u1"), text: "first", createdAt: "2026-12-01T00:00:00.000Z" },
    ];
    using view = mount(
      <PreviousPromptSheet
        prompts={prompts}
        onSelect={onSelect}
        onLoadEarlier={onLoadEarlier}
        loadStatus="idle"
        onClose={() => {}}
      />,
    );
    expect(view.container.textContent).toContain("second prompt");
    const rows = [...view.container.querySelectorAll("button")];
    act(() => rows[1]!.click());
    expect(onSelect).toHaveBeenCalledWith("u1");
    act(() => view.button("Load earlier prompts")!.click());
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);

    view.rerender(
      <PreviousPromptSheet
        prompts={prompts}
        onSelect={onSelect}
        onLoadEarlier={onLoadEarlier}
        loadStatus="failed"
        onClose={() => {}}
      />,
    );
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn't load earlier prompts.",
    );
    expect(view.button("Retry")).not.toBeNull();

    view.rerender(
      <PreviousPromptSheet
        prompts={prompts}
        onSelect={onSelect}
        onLoadEarlier={onLoadEarlier}
        loadStatus="exhausted"
        onClose={() => {}}
      />,
    );
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe(
      "No prompts in the pages just loaded.",
    );
    act(() => view.button("Keep looking")!.click());
    expect(onLoadEarlier).toHaveBeenCalledTimes(2);
  });
});

describe("FloatingWorkingControl previous prompt", () => {
  const base = {
    colorScheme: "light" as const,
    status: null,
    devicePreview: null,
    browserPreview: null,
    onScrollToEnd: () => {},
    agents: null,
    onOpenAgents: () => {},
    queuedCount: 0,
    onOpenQueue: () => {},
  };
  const previousPrompt = { mode: "idle" as const, onPress: () => {}, onShowList: () => {} };

  it.each([
    { glass: false, variant: "fallback" },
    { glass: true, variant: "glass" },
  ])("sits left of scroll to end only while scrolled back ($variant)", ({ glass }) => {
    harness.glass = glass;
    using view = mount(
      <FloatingWorkingControl {...base} showScrollToEnd previousPrompt={previousPrompt} />,
    );
    expect(view.labels()).toEqual(["Previous prompt", "Scroll to end"]);
    expect(view.button("Scroll to end")?.dataset.icon).toBe("chevron.down.2");
    const next = vi.fn();
    const bottom = vi.fn();
    for (const queuedCount of [0, 2]) {
      view.rerender(
        <FloatingWorkingControl
          {...base}
          queuedCount={queuedCount}
          showScrollToEnd
          previousPrompt={previousPrompt}
          onNextPrompt={next}
          onScrollToEnd={bottom}
        />,
      );
      expect(view.labels().slice(-3)).toEqual(["Previous prompt", "Next prompt", "Scroll to end"]);
      expect(view.button("Next prompt")?.dataset.icon).toBe("chevron.down");
      expect(view.button("Scroll to end")?.dataset.icon).toBe("chevron.down.2");
      act(() => view.button("Next prompt")!.click());
      act(() => view.button("Scroll to end")!.click());
    }
    expect(next).toHaveBeenCalledTimes(2);
    expect(bottom).toHaveBeenCalledTimes(2);

    view.rerender(
      <FloatingWorkingControl
        {...base}
        queuedCount={2}
        showScrollToEnd
        previousPrompt={previousPrompt}
      />,
    );
    const labels = view.labels();
    expect(labels.indexOf("Previous prompt")).toBe(labels.indexOf("Scroll to end") - 1);

    view.rerender(
      <FloatingWorkingControl
        {...base}
        queuedCount={2}
        showScrollToEnd={false}
        previousPrompt={previousPrompt}
      />,
    );
    expect(view.button("Previous prompt")).toBeNull();
  });
});

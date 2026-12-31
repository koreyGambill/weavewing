import { EnvironmentId, type ThreadQuestion } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const passThrough = vi.hoisted(() => (props: { children?: ReactNode }) => props.children);
vi.mock("react-native", () => ({
  Modal: (props: { children?: ReactNode }) => <dialog open>{props.children}</dialog>,
  Pressable: (props: {
    children?: ReactNode;
    accessibilityLabel?: string;
    onPress?: () => void;
    onLongPress?: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      onClick={props.onPress}
      onContextMenu={props.onLongPress}
    >
      {props.children}
    </button>
  ),
  ScrollView: passThrough,
  View: (props: {
    children?: ReactNode;
    className?: string;
    onLayout?: (event: { nativeEvent: { layout: { width: number } } }) => void;
  }) => (
    <div
      className={props.className}
      ref={() => props.onLayout?.({ nativeEvent: { layout: { width: 360 } } })}
    >
      {props.children}
    </div>
  ),
  useWindowDimensions: () => ({ height: 800 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: passThrough,
  SafeAreaView: passThrough,
}));
vi.mock("react-native-svg", () => ({ parse: (svg: string) => svg, SvgAst: () => <svg /> }));
vi.mock("react-native-svg/css", () => ({ inlineStyles: (node: unknown) => node }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: (props: { children?: ReactNode }) => <span>{props.children}</span>,
}));
vi.mock("../../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../../components/ui/Notice", () => ({ Notice: () => null }));
vi.mock("../../../components/ui/SheetHeader", () => ({
  SheetHeader: (props: { title: string; accessibilityLabel: string; onClose: () => void }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onClose}>
      {props.title}
    </button>
  ),
}));
vi.mock("../HtmlRenderWebView", () => ({
  useHtmlRenderPage: () => ({}),
  useHtmlRenderTheme: () => ({ appearance: "light", variables: { "--foreground": "#111" } }),
}));

import { VisualGridOptions } from "./VisualQuestionOptions";

it("enlarges a drawing that is held, and goes back, without choosing it", async () => {
  const question = {
    id: "Q1",
    prompt: "Which icon?",
    options: ["Star", "Moon"].map((label) => ({ id: label, label, description: "" })),
    recommendedOptionIds: [],
    multiSelect: false,
    visual: {
      grid: true,
      template: '<svg viewBox="0 0 24 24">{{mock}}</svg>',
      options: ["Star", "Moon"].map((optionId) => ({ optionId, drawing: "<circle r='4'/>" })),
    },
  } as unknown as ThreadQuestion;
  const onToggle = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <VisualGridOptions
        environmentId={EnvironmentId.make("env")}
        question={question}
        chosenOptionIds={[]}
        disabled={false}
        onToggle={onToggle}
      />,
    ),
  );
  const large = () => container.querySelector("dialog");
  expect(large()).toBeNull();
  await act(async () =>
    container
      .querySelector('[aria-label="Moon"]')!
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })),
  );
  expect(large()?.textContent).toBe("Moon");
  expect(large()?.querySelector("svg")).not.toBeNull();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Close drawing"]')!.click(),
  );
  expect(large()).toBeNull();
  expect(onToggle).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

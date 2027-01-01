import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const screen = vi.hoisted(() => ({ fontScale: 1 }));

vi.mock("react-native", () => ({
  Keyboard: { dismiss: () => {} },
  useWindowDimensions: () => screen,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ComposerToolbar", () => ({
  ComposerInlineControl: (props: {
    label: string;
    suffix?: ReactNode;
    accessibilityLabel?: string;
    onPress?: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel ?? props.label}
      onClick={props.onPress}
    >
      {props.label}
      {props.suffix}
    </button>
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: (props: { children?: ReactNode; title: string; open: boolean; onClose: () => void }) => (
    <section aria-label={props.title} data-open={props.open}>
      {props.children}
      <button type="button" aria-label="Dismiss sheet" onClick={props.onClose}>
        Dismiss sheet
      </button>
    </section>
  ),
}));
vi.mock("../../components/ui/FitSheet", () => ({
  FitSheet: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({ label, description }: { label: string; description?: string }) => (
    <div>
      {label}
      {description}
    </div>
  ),
}));
vi.mock("../../components/ui/ListRow", () => ({
  ListRow: (props: { label: string; description: string; onPress: () => void }) => (
    <button type="button" aria-label={props.label} onClick={props.onPress}>
      {props.description}
    </button>
  ),
}));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: () => null }));

import { ComposerLocationControl } from "./ComposerLocationControl";

it("reveals the working location and dismisses it before opening a draft picker", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const path = "/work/checkouts/project-with-a-long-name/feature-worktree";
  const chooseMachine = vi.fn();
  try {
    await act(() =>
      root.render(
        <ComposerLocationControl
          project="Project"
          machine="Build Mac"
          path={path}
          onChooseMachine={chooseMachine}
        />,
      ),
    );

    expect(host.textContent).not.toContain(path);
    await act(() => host.querySelector("button")?.click());
    const details = host.querySelector('[aria-label="Location"]');
    expect(details?.textContent ?? "").toContain(path);
    expect(details?.textContent ?? "").toContain("Build Mac");

    await act(() => details?.querySelector<HTMLButtonElement>('[aria-label="Machine"]')?.click());
    expect(details?.getAttribute("data-open")).toBe("false");
    expect(chooseMachine).not.toHaveBeenCalled();

    await act(() =>
      details?.querySelector<HTMLButtonElement>('[aria-label="Dismiss sheet"]')?.click(),
    );
    expect(host.querySelector('[aria-label="Location"]')).toBeNull();
    expect(chooseMachine).toHaveBeenCalledOnce();
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("leaves the line to the project at the largest text, and still says the rest", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = async (fontScale: number) => {
    screen.fontScale = fontScale;
    await act(() =>
      root.render(
        <ComposerLocationControl
          key={fontScale}
          project="Project"
          machine="Build Mac"
          path={null}
          machineKind="laptop"
          branch="main"
        />,
      ),
    );
    return host.querySelector("button")!;
  };
  try {
    expect((await show(1)).textContent).toBe("Projectmain");
    const largest = await show(3.6);
    expect(largest.textContent).toBe("Project");
    expect(largest.getAttribute("aria-label")).toBe("Location, Project, Build Mac, main");
  } finally {
    screen.fontScale = 1;
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

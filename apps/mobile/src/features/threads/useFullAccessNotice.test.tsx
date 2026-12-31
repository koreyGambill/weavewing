import {
  AuthStandardClientScopes,
  DEFAULT_SERVER_SETTINGS,
  type RuntimeMode,
} from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { act, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const mocks = await vi.hoisted(async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    save: vi.fn(),
    supervise: vi.fn(),
    session: Atom.make<object>({}),
    phase: Atom.make("connected"),
    config: Atom.make<object>({}),
    threads: Atom.make<ReadonlyArray<object>>([]),
    catalog: Atom.make({ isReady: true, entries: new Map([["env-1", {}]]) }),
    Atom,
  };
});
type Layout = (event: { nativeEvent: { layout: { height: number } } }) => void;
const layouts = vi.hoisted(() => ({ report: (_height: number): void => {} }));
vi.mock("react-native", () => ({
  View: (props: { children: ReactNode; style?: object; onLayout?: Layout }) => {
    const { onLayout } = props;
    if (onLayout) layouts.report = (height) => onLayout({ nativeEvent: { layout: { height } } });
    return <div style={props.style}>{props.children}</div>;
  },
  ScrollView: ({ children }: { children: ReactNode }) => <div data-scrolls="">{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; onPress: () => void }) => (
    <button onClick={props.onPress}>{props.label}</button>
  ),
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: (props: { message: string }) => <p>{props.message}</p>,
}));
vi.mock("../../connection/catalog", () => ({
  environmentCatalog: { catalogValueAtom: mocks.catalog },
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: {
    presentationsAtom: mocks.Atom.make(
      (get) => new Map([["env-1", { connection: { phase: get(mocks.phase) } }]]),
    ),
  },
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    configValueAtom: () => mocks.config,
    updateSettings: "save",
  },
}));
vi.mock("../../state/threads", () => ({
  environmentThreadShells: { threadShellsAtom: mocks.threads },
  threadEnvironment: { setRuntimeMode: "supervise" },
}));
vi.mock("../../state/session", () => ({
  environmentSession: { sessionStateAtom: () => mocks.session },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => (command === "supervise" ? mocks.supervise : mocks.save),
}));

import { appAtomRegistry } from "../../state/atom-registry";
import { RegistryContext } from "@effect/atom-react";
import { FullAccessNoticeRoom, useFullAccessNotice } from "./useFullAccessNotice";

function Screen({ provider }: { provider: object }) {
  const [mode, setMode] = useState<RuntimeMode>("full-access");
  const notice = useFullAccessNotice({
    environmentId: "env-1" as never,
    projectId: null,
    runtimeMode: mode,
    provider: provider as never,
    onRuntimeModeChange: setMode,
  });
  return (
    <>
      <i>{mode}</i>
      {notice}
    </>
  );
}

const operates = { authenticated: true, scopes: AuthStandardClientScopes };

function open(awaitsFirstMessage: boolean, provider: object = {}, label = "Studio") {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.save.mockReset().mockResolvedValue(AsyncResult.success({}));
  mocks.supervise.mockReset().mockResolvedValue(AsyncResult.success({}));
  appAtomRegistry.set(mocks.session, AsyncResult.success(operates));
  appAtomRegistry.set(mocks.threads, [
    {
      id: "stored",
      environmentId: "env-1",
      itemCount: 0,
      latestRun: null,
      runtimeMode: "full-access",
    },
  ]);
  appAtomRegistry.set(mocks.config, {
    environment: { environmentId: "env-1", label },
    settings: DEFAULT_SERVER_SETTINGS,
    ...(awaitsFirstMessage ? { awaitsFirstMessage } : {}),
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <Screen provider={provider} />
      </RegistryContext.Provider>,
    ),
  );
  return {
    container,
    text: () => container.textContent,
    press: (label: string) =>
      act(async () =>
        [...container.querySelectorAll("button")]
          .find((button) => button.textContent === label)!
          .click(),
      ),
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}
const saved = () => mocks.save.mock.calls.map(([{ input }]) => input.patch);

const explained = { fullAccessExplained: true };

it("makes this thread, new ones and those on the computer ask first, and says so", async () => {
  using screen = open(true);
  expect(screen.text()).toContain("The agent doesn't ask first.");
  expect(screen.text()).toContain("on Studio.");
  await screen.press("Ask me first");
  expect(screen.text()).toContain("approval-required");
  expect(screen.text()).toContain("This thread and new ones are Supervised now.");
  expect(saved()).toEqual([{ defaultRuntimeMode: "approval-required" }, explained]);
  expect(mocks.supervise).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({ threadId: "stored", onlyIfUnused: true }),
    }),
  );
});

it("goes away with Keep and changes no permission", async () => {
  using screen = open(true);
  await screen.press("Keep");
  expect(screen.text()).toBe("full-access");
  expect(saved()).toEqual([explained]);
  expect(mocks.supervise).not.toHaveBeenCalled();
});

it.each(["save", "supervise"] as const)("names the computer when a %s fails", async (step) => {
  using screen = open(true);
  mocks[step].mockResolvedValue(AsyncResult.fail(new Error("offline")));
  await screen.press("Ask me first");
  expect(screen.text()).toContain("Could not change everything on Studio.");
  expect(screen.text()).toContain("Ask me first");
  expect(saved()).not.toContainEqual(explained);
});

it("offers no question that the agent cannot ask", () => {
  using screen = open(true, { displayName: "Cursor", asksForApproval: false });
  expect(screen.text()).toContain("Cursor can't ask.");
  expect(screen.text()).not.toContain("Ask me first");
  expect(screen.text()).toContain("Close");
});

it("never shows where somebody has written, or while a computer is not connected", () => {
  using withThreads = open(false);
  expect(withThreads.text()).toBe("full-access");
  appAtomRegistry.set(mocks.phase, "offline");
  using disconnected = open(true);
  expect(disconnected.text()).toBe("full-access");
  appAtomRegistry.set(mocks.phase, "connected");
});

it("offers nothing to a connection that may not save the answer", () => {
  using screen = open(true);
  expect(screen.text()).toContain("Ask me first");
  act(() => appAtomRegistry.set(mocks.session, AsyncResult.success({ ...operates, scopes: [] })));
  expect(screen.text()).toBe("full-access");
});

it("scrolls a long text and keeps the buttons outside of it", () => {
  using screen = open(true, {}, "A-very-long-computer-name-that-wraps-over-several-lines.local");
  const scrolling = screen.container.querySelector("[data-scrolls]")!;
  expect(scrolling.textContent).toContain("A-very-long-computer-name");
  expect(scrolling.querySelector("button")).toBeNull();
  expect(screen.container.querySelectorAll("button")).toHaveLength(2);
});

it("takes the room between the header and the message box, however tall it wants to be", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  // 500 points of screen, of which the message box and its line take 200.
  const show = (noticeHeight: number) =>
    act(() => {
      root.render(
        <FullAccessNoticeRoom viewportHeight={500} composerHeight={200 + noticeHeight}>
          notice
        </FullAccessNoticeRoom>,
      );
      if (noticeHeight > 0) layouts.report(noticeHeight);
    });
  for (const height of [0, 640, 300]) {
    show(height);
    show(height);
    expect((container.firstElementChild as HTMLElement).style.maxHeight).toBe("300px");
  }
  act(() => root.unmount());
});

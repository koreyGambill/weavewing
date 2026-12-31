import { DEFAULT_SERVER_SETTINGS, type RuntimeMode } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { act, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const mocks = await vi.hoisted(async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    save: vi.fn(),
    phase: Atom.make("connected"),
    config: Atom.make<object>({}),
    threads: Atom.make<ReadonlyArray<object>>([]),
    allowed: Atom.make(true),
    catalog: Atom.make({ isReady: true, entries: new Map([["env-1", {}]]) }),
    Atom,
  };
});
vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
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
    updateSettings: { permissionAtom: () => mocks.allowed },
  },
}));
vi.mock("../../state/threads", () => ({
  environmentThreadShells: { threadShellsAtom: mocks.threads },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.save }));

import { appAtomRegistry } from "../../state/atom-registry";
import { RegistryContext } from "@effect/atom-react";
import { useFullAccessNotice } from "./useFullAccessNotice";

function Screen() {
  const [mode, setMode] = useState<RuntimeMode>("full-access");
  const { notice, onSent } = useFullAccessNotice({
    projectId: null,
    runtimeMode: mode,
    provider: {} as never,
    onRuntimeModeChange: setMode,
  });
  return (
    <>
      <i>{mode}</i>
      {notice}
      <button onClick={onSent}>Send</button>
    </>
  );
}

function open(awaitsFirstMessage: boolean) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.save.mockReset().mockResolvedValue(AsyncResult.success({}));
  appAtomRegistry.set(mocks.config, {
    environment: { environmentId: "env-1" },
    settings: DEFAULT_SERVER_SETTINGS,
    ...(awaitsFirstMessage ? { awaitsFirstMessage } : {}),
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <Screen />
      </RegistryContext.Provider>,
    ),
  );
  return {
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

it("makes this thread and new ones ask first, and says so", async () => {
  using screen = open(true);
  expect(screen.text()).toContain("The agent doesn't ask first.");
  await screen.press("Ask me first");
  expect(screen.text()).toContain("approval-required");
  expect(screen.text()).toContain("Agents now ask first, in this thread and in new ones.");
  expect(saved()).toEqual([{ fullAccessExplained: true, defaultRuntimeMode: "approval-required" }]);
});

it.each(["Keep", "Send"])("goes away with %s and changes no permission", async (label) => {
  using screen = open(true);
  await screen.press(label);
  expect(screen.text()).toBe("full-accessSend");
  expect(saved()).toEqual([{ fullAccessExplained: true }]);
});

it("says when only this thread could be changed", async () => {
  using screen = open(true);
  mocks.save.mockResolvedValue(AsyncResult.fail(new Error("offline")));
  await screen.press("Ask me first");
  expect(screen.text()).toContain("approval-required");
  expect(screen.text()).toContain("New threads could not be changed.");
});

it("never shows where somebody has written, or while a computer is not connected", () => {
  using withThreads = open(false);
  expect(withThreads.text()).toBe("full-accessSend");
  appAtomRegistry.set(mocks.phase, "offline");
  using disconnected = open(true);
  expect(disconnected.text()).toBe("full-accessSend");
  appAtomRegistry.set(mocks.phase, "connected");
});

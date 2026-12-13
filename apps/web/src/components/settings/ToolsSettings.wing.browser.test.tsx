import { act, render } from "../../../test/render";
import { RegistryContext } from "@effect/atom-react";
import type { WingToolsView } from "@weave/client-runtime/state/server";
import { type Atom, AtomRegistry } from "effect/reactivity";
import { type KeyboardEventHandler, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

const state = vi.hoisted(() => ({
  recheck: vi.fn(),
  view: null as unknown as Atom.Writable<WingToolsView>,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  state.view = Atom.make<WingToolsView>({
    kind: "ready",
    status: { bitwing: { state: "on", version: "v1.4.0" } },
  });
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, wingTools: (() => state.view) as never },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.recheck) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentsWithScope: (() => new Set(["env-a"])) as never,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => {
    const environments = [
      {
        environmentId: "env-a",
        label: "laptop",
        serverConfig: { environment: { capabilities: { agentTools: true, wingTools: true } } },
      },
    ];
    return {
      scope: { kind: "all" },
      search: {},
      environments,
      connectedEnvironments: environments,
      targets: [],
      target: null,
    };
  }) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsPageContainer: (({ children }: { children: ReactNode }) => children) as never,
  SettingsSection: (({ children }: { children: ReactNode }) => children) as never,
  SettingsRow: (({
    title,
    description,
    control,
    children,
    onKeyDown,
  }: {
    title: ReactNode;
    description: ReactNode;
    control: ReactNode;
    children: ReactNode;
    onKeyDown?: KeyboardEventHandler;
  }) => (
    <div onKeyDown={onKeyDown}>
      <h3>{title}</h3>
      <p>{description}</p>
      {control}
      {children}
    </div>
  )) as never,
}));

import { ToolsSettings } from "./ToolsSettings";

const tools = (registry: AtomRegistry.AtomRegistry) => (
  <RegistryContext.Provider value={registry}>
    <ToolsSettings tab="wing" onTabChange={() => {}} />
  </RegistryContext.Provider>
);

it("backs out of turning Bitwing off with Escape without closing Settings", async () => {
  await using screen = await render(tools(AtomRegistry.make()));
  const toggle = screen.getByRole("switch", { name: "Bitwing on laptop" });
  const outside = vi.fn();
  document.addEventListener("keydown", outside);
  await userEvent.click(toggle);
  await expect
    .element(screen.getByRole("group", { name: "Turn off Bitwing on laptop" }))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect
    .element(screen.getByRole("group", { name: "Turn off Bitwing on laptop" }))
    .not.toBeInTheDocument();
  expect(outside).not.toHaveBeenCalled();
  await expect.element(toggle).toHaveFocus();
  await expect.element(toggle).toBeChecked();
  document.removeEventListener("keydown", outside);
});

it("closes the confirmation when Bitwing turns off elsewhere", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(tools(registry));
  const toggle = screen.getByRole("switch", { name: "Bitwing on laptop" });
  await userEvent.click(toggle);
  await expect
    .element(screen.getByRole("group", { name: "Turn off Bitwing on laptop" }))
    .toBeVisible();
  await act(() =>
    registry.set(state.view, {
      kind: "ready",
      status: { bitwing: { state: "off", version: "v1.4.0" } },
    }),
  );
  await expect
    .element(screen.getByRole("group", { name: "Turn off Bitwing on laptop" }))
    .not.toBeInTheDocument();
  await expect.element(toggle).not.toBeChecked();
});

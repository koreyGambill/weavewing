import { act, render } from "../../../test/render";
import { RegistryContext } from "@effect/atom-react";
import type { WingToolsView } from "@weave/client-runtime/state/server";
import { type Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

// Two machines: laptop may change settings, desk may only read them.
const state = vi.hoisted(() => ({
  recheck: vi.fn(),
  writers: new Set(["env-a"]),
  views: {} as Record<string, Atom.Writable<WingToolsView>>,
  allowed: null as unknown as Atom.Atom<boolean>,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const on: WingToolsView = {
    kind: "ready",
    status: { bitwing: { state: "on", version: "v1.4.0" } },
  };
  state.views = { "env-a": Atom.make<WingToolsView>(on), "env-b": Atom.make<WingToolsView>(on) };
  state.allowed = Atom.make(true);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      wingTools: ((environmentId: string) => state.views[environmentId]) as never,
      refreshWingTools: {
        ...actual.serverEnvironment.refreshWingTools,
        permissionAtom: () => state.allowed,
      },
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.recheck) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentsWithScope: (() => new Set(state.writers)) as never,
  useEnvironmentScope: () => false,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => null,
  usePrimaryEnvironment: () => null,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: () => new Map(),
}));
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useClearScopedSettings: () => vi.fn(),
  useClearProjectOverrides: () => vi.fn(),
}));
// The scope picker above the page is not under test and needs the project list.
vi.mock(import("./SettingsScopeSentence"), async (original) => ({
  ...(await original()),
  SettingsScopeSentence: (() => null) as never,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => {
  const environments = [
    { environmentId: "env-a", label: "laptop" },
    { environmentId: "env-b", label: "desk" },
  ].map((environment) => ({
    ...environment,
    serverConfig: { environment: { capabilities: { agentTools: true, wingTools: true } } },
  }));
  const scope = {
    scope: { kind: "all", environmentIds: ["env-a", "env-b"] },
    search: {},
    environments,
    connectedEnvironments: environments,
    targets: [],
    target: null,
  };
  return {
    ...(await original()),
    useSettingsScope: (() => scope) as never,
    useOptionalSettingsScope: (() => scope) as never,
  };
});

import { ToolsSettings } from "./ToolsSettings";

const tools = (registry: AtomRegistry.AtomRegistry) => (
  <RegistryContext.Provider value={registry}>
    <ToolsSettings tab="wing" onTabChange={() => {}} />
  </RegistryContext.Provider>
);
const confirmation = "Turn off Bitwing on laptop";

it("lets each machine's own permissions decide, and keeps Check again usable when read-only", async () => {
  await using screen = await render(tools(AtomRegistry.make()));
  await expect.element(screen.getByRole("switch", { name: "Bitwing on laptop" })).toBeEnabled();
  await expect.element(screen.getByRole("switch", { name: "Bitwing on desk" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Check again for Bitwing on desk" }));
  expect(state.recheck).toHaveBeenCalledWith({ environmentId: "env-b", input: {} });
});

it("backs out of turning Bitwing off with Escape without closing Settings", async () => {
  await using screen = await render(tools(AtomRegistry.make()));
  const toggle = screen.getByRole("switch", { name: "Bitwing on laptop" });
  const outside = vi.fn();
  document.addEventListener("keydown", outside);
  await userEvent.click(toggle);
  await expect.element(screen.getByRole("group", { name: confirmation })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("group", { name: confirmation })).not.toBeInTheDocument();
  expect(outside).not.toHaveBeenCalled();
  await expect.element(toggle).toHaveFocus();
  await expect.element(toggle).toBeChecked();
  document.removeEventListener("keydown", outside);
});

it("forgets an open confirmation once Bitwing turns off elsewhere, even after it turns back on", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(tools(registry));
  const toggle = screen.getByRole("switch", { name: "Bitwing on laptop" });
  await userEvent.click(toggle);
  await expect.element(screen.getByRole("group", { name: confirmation })).toBeVisible();
  const turn = (next: "on" | "off") =>
    act(() =>
      registry.set(state.views["env-a"]!, {
        kind: "ready",
        status: { bitwing: { state: next, version: "v1.4.0" } },
      }),
    );
  await turn("off");
  await expect.element(toggle).not.toBeChecked();
  await expect.element(screen.getByRole("group", { name: confirmation })).not.toBeInTheDocument();
  await turn("on");
  await expect.element(toggle).toBeChecked();
  await expect.element(screen.getByRole("group", { name: confirmation })).not.toBeInTheDocument();
});

it("cancels an open confirmation when the machine loses write access", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(tools(registry));
  const toggle = screen.getByRole("switch", { name: "Bitwing on laptop" });
  const confirm = screen.getByRole("group", { name: confirmation });
  await userEvent.click(toggle);
  await expect.element(confirm).toBeVisible();
  state.writers.delete("env-a");
  try {
    await screen.rerender(tools(registry));
    await expect.element(toggle).toBeDisabled();
    await expect.element(confirm).not.toBeInTheDocument();
  } finally {
    state.writers.add("env-a");
  }
  await screen.rerender(tools(registry));
  await expect.element(toggle).toBeEnabled();
  await expect.element(confirm).not.toBeInTheDocument();
});

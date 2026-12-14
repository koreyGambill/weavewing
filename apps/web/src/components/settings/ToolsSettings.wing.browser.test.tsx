import { act, render } from "../../../test/render";
import { RegistryContext } from "@effect/atom-react";
import type { WingToolsView } from "@weave/client-runtime/state/server";
import { type Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

// Two machines: laptop may change settings, desk may only read them.
const state = vi.hoisted(() => ({
  // Every command succeeds unless a test says otherwise.
  recheck: vi.fn(async (_input: unknown): Promise<unknown> => ({
    _tag: "Success",
    value: undefined,
  })),
  toast: vi.fn(),
  writers: new Set(["env-a"]),
  scope: "all" as "all" | "project",
  views: {} as Record<string, Atom.Writable<WingToolsView>>,
  allowed: null as unknown as Atom.Atom<boolean>,
  denied: null as unknown as Atom.Atom<boolean>,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const on: WingToolsView = {
    kind: "ready",
    status: { bitwing: { state: "on", version: "v1.4.0" } },
    installs: true,
  };
  state.views = { "env-a": Atom.make<WingToolsView>(on), "env-b": Atom.make<WingToolsView>(on) };
  state.allowed = Atom.make(true);
  state.denied = Atom.make(false);
  // Only laptop's connection may manage providers, which installing and removing need.
  const manage = (environmentId: string) =>
    environmentId === "env-a" ? state.allowed : state.denied;
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      wingTools: ((environmentId: string) => state.views[environmentId]) as never,
      refreshWingTools: {
        ...actual.serverEnvironment.refreshWingTools,
        permissionAtom: () => state.allowed,
      },
      installWingTool: {
        ...actual.serverEnvironment.installWingTool,
        permissionAtom: manage as never,
      },
      removeWingTool: {
        ...actual.serverEnvironment.removeWingTool,
        permissionAtom: manage as never,
      },
      approveWingToolLedger: {
        ...actual.serverEnvironment.approveWingToolLedger,
        permissionAtom: manage as never,
      },
    },
  };
});
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: state.toast } };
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
  const scope = () => ({
    scope: {
      kind: state.scope,
      environmentIds: ["env-a", "env-b"],
      members: environments.map(({ environmentId }) => ({
        environmentId,
        id: "project",
        workspaceRoot: "/work/project",
      })),
    },
    search: {},
    environments,
    connectedEnvironments: environments,
    targets: [],
    target: null,
  });
  return {
    ...(await original()),
    useSettingsScope: scope as never,
    useOptionalSettingsScope: scope as never,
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
        installs: true,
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

const show = (registry: AtomRegistry.AtomRegistry, bitwing: Record<string, unknown>) =>
  act(() => {
    for (const view of Object.values(state.views)) {
      registry.set(view, { kind: "ready", status: { bitwing }, installs: true } as WingToolsView);
    }
  });

it("offers to install Bitwing only where the connection may manage providers", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(tools(registry));
  await show(registry, { state: "missing", install: { state: "available" } });
  state.recheck.mockClear();
  await userEvent.click(screen.getByRole("button", { name: "Install Bitwing on laptop" }));
  expect(state.recheck).toHaveBeenCalledWith({
    environmentId: "env-a",
    input: { tool: "bitwing" },
  });
  await expect
    .element(screen.getByRole("button", { name: "Install Bitwing on desk" }))
    .not.toBeInTheDocument();
});

it("asks before removing Weavewing's copy, and Escape keeps it", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(tools(registry));
  await show(registry, { state: "off", version: "v0.0.0", managed: "in-use" });
  const removeButton = screen.getByRole("button", { name: "Remove Weavewing's Bitwing on laptop" });
  const confirm = screen.getByRole("group", { name: "Remove Weavewing's Bitwing on laptop" });
  state.recheck.mockClear();
  await userEvent.click(removeButton);
  await expect.element(confirm).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(confirm).not.toBeInTheDocument();
  await expect.element(removeButton).toHaveFocus();
  expect(state.recheck).not.toHaveBeenCalled();
  await userEvent.click(removeButton);
  await userEvent.click(confirm.getByRole("button", { name: "Remove" }));
  expect(state.recheck).toHaveBeenCalledWith({
    environmentId: "env-a",
    input: { tool: "bitwing" },
  });
  await expect
    .element(screen.getByRole("button", { name: "Remove Weavewing's Bitwing on desk" }))
    .not.toBeInTheDocument();
});

it("closes an open removal confirmation when a project is selected", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(tools(registry));
  await show(registry, { state: "off", version: "v0.0.0", managed: "in-use" });
  const removeButton = screen.getByRole("button", { name: "Remove Weavewing's Bitwing on laptop" });
  const confirm = screen.getByRole("group", { name: "Remove Weavewing's Bitwing on laptop" });
  await userEvent.click(removeButton);
  await expect.element(confirm).toBeVisible();
  state.scope = "project";
  try {
    await screen.rerender(tools(registry));
    await expect.element(confirm).not.toBeInTheDocument();
    await expect.element(removeButton).not.toBeInTheDocument();
  } finally {
    state.scope = "all";
  }
  await screen.rerender(tools(registry));
  await expect.element(confirm).not.toBeInTheDocument();
});

it("asks before Weavewing's copy opens the ledger, and Cancel leaves it untouched", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(tools(registry));
  const ledger = (key: string) => ({
    state: "on",
    version: "v0.0.0",
    managed: "in-use",
    ledger: { state: "needs-approval", location: "~/.bitwing/bitwing.db", exists: true, key },
  });
  await show(registry, ledger("k1"));
  const review = screen.getByRole("button", { name: "Review Bitwing ledger use on laptop" });
  const prompt = screen.getByRole("group", {
    name: "Allow Weavewing's Bitwing on laptop to open the ledger",
  });
  await expect
    .element(screen.getByRole("button", { name: "Review Bitwing ledger use on desk" }))
    .not.toBeInTheDocument();
  state.recheck.mockClear();
  await userEvent.click(review);
  await expect.element(prompt.getByText(/may upgrade/)).toBeVisible();
  await userEvent.click(prompt.getByRole("button", { name: "Cancel" }));
  await expect.element(prompt).not.toBeInTheDocument();
  await expect.element(review).toHaveFocus();
  expect(state.recheck).not.toHaveBeenCalled();
  // A ledger that changes while the prompt is open closes it unanswered.
  await userEvent.click(review);
  await expect.element(prompt).toBeVisible();
  await show(registry, ledger("k2"));
  await expect.element(prompt).not.toBeInTheDocument();
  expect(state.recheck).not.toHaveBeenCalled();
  await userEvent.click(review);
  await userEvent.click(prompt.getByRole("button", { name: "Allow" }));
  expect(state.recheck).toHaveBeenCalledWith({
    environmentId: "env-a",
    input: { tool: "bitwing", key: "k2" },
  });
});

it("says why creating a ledger failed instead of closing silently", async () => {
  const registry = AtomRegistry.make();
  await using screen = await render(tools(registry));
  await show(registry, {
    state: "on",
    version: "v0.0.0",
    managed: "in-use",
    ledger: { state: "missing", location: "~/.bitwing/bitwing.db", exists: false, key: "k3" },
  });
  const { AsyncResult } = await import("effect/reactivity");
  const Cause = await import("effect/Cause");
  const { WingToolLifecycleError } = await import("@weave/contracts");
  state.toast.mockClear();
  state.recheck.mockResolvedValueOnce(
    AsyncResult.failure(
      Cause.fail(new WingToolLifecycleError({ reason: "ledger-create-failed", message: "" })),
    ),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Review Bitwing ledger use on laptop" }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Create ledger" }));
  await vi.waitFor(() =>
    expect(state.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        description: "Weavewing's Bitwing could not create the ledger, so nothing changed.",
      }),
    ),
  );
});

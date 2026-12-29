import { render } from "../../../test/render";
import { DEFAULT_UNIFIED_SETTINGS } from "@weave/contracts/settings";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import type { ScopedSettingsPatch } from "./scopedSettings";

const state = vi.hoisted(() => ({
  scope: "all",
  chosen: [] as readonly string[],
  updateSettings: vi.fn<(patch: ScopedSettingsPatch) => void>(),
}));

const MACHINES = [
  { environmentId: "maple", label: "Maple", capabilities: { gitStarter: true } },
  { environmentId: "birch", label: "Birch", capabilities: { gitStarter: true } },
  { environmentId: "cedar", label: "Cedar", capabilities: { fastWorktreeCheckout: true } },
  { environmentId: "willow", label: "Willow", capabilities: {} },
  {
    environmentId: "asleep",
    label: "Asleep",
    phase: "offline",
    capabilities: { gitStarter: true },
  },
].map(({ capabilities, phase = "connected", ...machine }) => ({
  ...machine,
  displayUrl: null,
  connection: { phase },
  serverConfig: { environment: { capabilities } },
}));
let available: readonly string[] = [];
const named = (ids: readonly string[]) =>
  MACHINES.filter(({ environmentId }) => ids.includes(environmentId));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: named(available) })) as never,
}));
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: (() => DEFAULT_UNIFIED_SETTINGS) as never,
  useScopedSettingsMixed: () => false,
  useUpdateScopedSettings: () => state.updateSettings,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    scope: { kind: state.scope, environmentIds: [] },
    connectedEnvironments: named(state.chosen),
    targets: [],
  })) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  // Only the row under test: the others need a router and stored settings.
  SettingsRow: (({ id, title, control }: { id?: string; title: ReactNode; control: ReactNode }) =>
    id === "git-starter" || id === "worktree-fast-checkout" ? (
      <div>
        <h3>{title}</h3>
        {control}
      </div>
    ) : null) as never,
  SettingsPageContainer: (({ children }: { children: ReactNode }) => children) as never,
  SettingsSection: (({ children }: { children: ReactNode }) => children) as never,
}));

import { LabsSettingsPanel } from "./LabsSettingsPanel";

const gitRow = page.getByRole("heading", { name: "Faster Git start (trial)" });
const checkoutRow = page.getByRole("heading", { name: "Fast worktree checkout" });
const mode = page.getByRole("combobox", { name: "Faster Git start" });

function choose(scope: string, all: readonly string[], chosen = all) {
  available = all;
  state.scope = scope;
  state.chosen = chosen;
  state.updateSettings.mockClear();
}

it("changes the Git trial where every chosen machine can run it", async () => {
  choose("all", ["maple", "birch"]);
  await using _screen = await render(<LabsSettingsPanel />);
  await userEvent.click(mode);
  await userEvent.click(page.getByRole("option", { name: "Compare" }));
  expect(state.updateSettings.mock.calls).toEqual([[{ gitStarter: "compare" }]]);
});

it("hides a row no connected machine can use", async () => {
  choose("all", ["willow", "asleep"], ["willow"]);
  await using _screen = await render(<LabsSettingsPanel />);
  await expect.element(gitRow).not.toBeInTheDocument();
  await expect.element(checkoutRow).not.toBeInTheDocument();
});

it.each([
  { scope: "all", chosen: ["maple", "cedar", "willow"], reason: "Works on Linux only." },
  { scope: "environment", chosen: ["willow"], reason: "Works on Linux only." },
  { scope: "project", chosen: ["maple"], reason: "Not set per project." },
])("offers the machine for each row in scope $scope", async ({ scope, chosen, reason }) => {
  choose(scope, ["maple", "cedar", "willow"], chosen);
  await using screen = await render(<LabsSettingsPanel />);
  await expect.element(gitRow).toBeVisible();
  await expect.element(checkoutRow).toBeVisible();
  await expect.element(page.getByText(reason)).toBeVisible();
  await expect.element(page.getByText("Works on macOS only.")).toBeVisible();
  await expect.element(mode).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Show for Maple" }));
  await vi.waitFor(() =>
    expect(screen.router!.state.location).toMatchObject({
      search: { machine: "maple" },
      hash: "git-starter",
    }),
  );
  await userEvent.click(page.getByRole("button", { name: "Show for Cedar" }));
  await vi.waitFor(() =>
    expect(screen.router!.state.location).toMatchObject({
      search: { machine: "cedar" },
      hash: "worktree-fast-checkout",
    }),
  );
});

it("lets the user pick among several machines", async () => {
  choose("all", ["maple", "birch", "willow"]);
  await using screen = await render(<LabsSettingsPanel />);
  await userEvent.click(page.getByRole("button", { name: "Show for" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Birch" }));
  await vi.waitFor(() =>
    expect(screen.router!.state.location.search).toMatchObject({ machine: "birch" }),
  );
});

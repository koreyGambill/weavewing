import { render } from "../../../test/render";
import { DEFAULT_SERVER_SETTINGS, EnvironmentId } from "@weave/contracts";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import { resolveSettingsScope } from "./settingsScope";

const environment = (id: string, disabledGuideTopics: readonly string[]) => ({
  environmentId: EnvironmentId.make(id),
  label: id,
  connection: { phase: "connected" as const },
  serverConfig: { settings: { ...DEFAULT_SERVER_SETTINGS, disabledGuideTopics } },
});

const state = vi.hoisted(() => ({
  environments: [] as ReturnType<typeof environment>[],
  runPlan: vi.fn(),
}));

vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    scope: resolveSettingsScope({}, [], state.environments),
    environments: state.environments,
    targets: state.environments.map((entry) => ({ settings: entry.serverConfig.settings })),
  })) as never,
}));
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useRunScopedPlan: () => state.runPlan,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsRow: ({ title, description, control }) => (
    <div>
      <h3>{title}</h3>
      <p>{description}</p>
      {control}
    </div>
  ),
  SettingsSection: (({ children }: { children: ReactNode }) => children) as never,
}));

import { AgentGuideSettings } from "./AgentGuideSettings";

it("shows each topic's own state and switches one topic per environment", async () => {
  state.environments = [environment("Laptop", ["design-choices"]), environment("Server", [])];
  await render(<AgentGuideSettings />);

  const pages = page.getByRole("switch", { name: "Agent guide: Inline pages" });
  await expect.element(pages).toBeChecked();
  await expect.element(page.getByText("Design choices")).toBeVisible();
  await expect
    .element(page.getByRole("switch", { name: "Agent guide: Design choices" }))
    .not.toBeChecked();

  await userEvent.click(pages);
  const [environments, planner] = state.runPlan.mock.lastCall!;
  expect(
    planner(environments).serverWrites.map(
      ({ label, patch }: { label: string; patch: unknown }) => [label, patch],
    ),
  ).toEqual([
    ["Laptop", { disabledGuideTopics: ["design-choices", "pages"] }],
    ["Server", { disabledGuideTopics: ["pages"] }],
  ]);
});

import { render } from "../../../test/render";
import { DEFAULT_UNIFIED_SETTINGS } from "@weave/contracts/settings";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import type { ScopedSettingsPatch } from "./scopedSettings";

const state = vi.hoisted(() => ({
  offered: [] as boolean[],
  updateSettings: vi.fn<(patch: ScopedSettingsPatch) => void>(),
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
    scope: { kind: "all", environmentIds: [] },
    connectedEnvironments: state.offered.map((gitStarter) => ({
      serverConfig: { environment: { capabilities: gitStarter ? { gitStarter } : {} } },
    })),
    targets: [],
  })) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  // Only the row under test: the others need a router and stored settings.
  SettingsRow: (({ id, title, control }: { id?: string; title: ReactNode; control: ReactNode }) =>
    id === "git-starter" ? (
      <div>
        <h3>{title}</h3>
        {control}
      </div>
    ) : null) as never,
  SettingsPageContainer: (({ children }: { children: ReactNode }) => children) as never,
  SettingsSection: (({ children }: { children: ReactNode }) => children) as never,
}));

import { LabsSettingsPanel } from "./LabsSettingsPanel";

it("offers the Git trial only where every chosen machine can run it", async () => {
  const row = page.getByRole("heading", { name: "Faster Git start (trial)" });
  for (const offered of [[], [false], [true, false]]) {
    state.offered = offered;
    await using _hidden = await render(<LabsSettingsPanel />);
    await expect.element(row).not.toBeInTheDocument();
  }
  state.offered = [true, true];
  await using _shown = await render(<LabsSettingsPanel />);
  await expect.element(row).toBeVisible();
  await userEvent.click(page.getByRole("combobox", { name: "Faster Git start" }));
  await userEvent.click(page.getByRole("option", { name: "Compare for a week" }));
  expect(state.updateSettings.mock.calls).toEqual([[{ gitStarter: "compare" }]]);
});

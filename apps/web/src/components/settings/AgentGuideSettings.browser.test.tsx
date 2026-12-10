import { render } from "../../../test/render";
import { DEFAULT_UNIFIED_SETTINGS } from "@weave/contracts/settings";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import type { ScopedSettingsPatch } from "./scopedSettings";

const state = vi.hoisted(() => ({
  disabled: [] as ReadonlyArray<string>,
  updateSettings: vi.fn<(patch: ScopedSettingsPatch) => void>(),
}));

vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: (() => ({
    ...DEFAULT_UNIFIED_SETTINGS,
    disabledGuideTopics: state.disabled,
  })) as never,
  useScopedSettingsMixed: () => false,
  useUpdateScopedSettings: () => state.updateSettings,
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

it("turns a guide topic off and back on without touching the others", async () => {
  state.disabled = [];
  const screen = await render(<AgentGuideSettings />);
  state.updateSettings.mockReset().mockImplementation((patch) => {
    state.disabled = patch.disabledGuideTopics ?? state.disabled;
    void screen.rerender(<AgentGuideSettings />);
  });

  await expect.element(page.getByText("Design choices")).toBeVisible();
  const pages = page.getByRole("switch", { name: "Agent guide: Inline pages" });
  await expect.element(pages).toBeChecked();

  await userEvent.click(pages);
  expect(state.updateSettings).toHaveBeenLastCalledWith({ disabledGuideTopics: ["pages"] });
  await expect.element(pages).not.toBeChecked();
  await expect
    .element(page.getByRole("switch", { name: "Agent guide: Design choices" }))
    .toBeChecked();

  await userEvent.click(pages);
  expect(state.updateSettings).toHaveBeenLastCalledWith({ disabledGuideTopics: [] });
  await expect.element(pages).toBeChecked();
});

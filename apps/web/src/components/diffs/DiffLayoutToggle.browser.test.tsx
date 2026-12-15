import { DEFAULT_CLIENT_SETTINGS, type ClientSettings, type DiffLayout } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const settings = vi.hoisted(() => ({
  layout: "stacked" as DiffLayout,
  update: (_patch: Partial<ClientSettings>) => {},
}));

vi.mock("~/hooks/useSettings", () => ({
  useClientSettings: (select: (value: ClientSettings) => unknown) =>
    select({ ...DEFAULT_CLIENT_SETTINGS, diffLayout: settings.layout }),
  updateClientSettings: async (patch: Partial<ClientSettings>) => settings.update(patch),
}));

import { DiffLayoutToggle } from "./DiffLayoutToggle";

function setup(layout: DiffLayout) {
  const update = vi.fn();
  settings.layout = layout;
  settings.update = update;
  return update;
}

it.each([
  ["stacked", "Switch to split view", "split"],
  ["split", "Switch to stacked view", "stacked"],
] as const)("from the %s layout, one button switches to the other", async (from, label, to) => {
  const update = setup(from);
  await using _screen = await render(<DiffLayoutToggle />);

  await page.getByRole("button", { name: label }).click();

  expect(update).toHaveBeenCalledWith({ diffLayout: to });
});

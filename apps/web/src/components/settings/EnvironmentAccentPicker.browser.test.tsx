import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import { page } from "vite-plus/test/browser";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { EnvironmentAccentEdge } from "../EnvironmentAccent";
import { EnvironmentAccentPicker } from "./EnvironmentAccentPicker";

describe("EnvironmentAccentPicker", () => {
  it("sets, changes and clears an environment's color, and rows follow it", async () => {
    const previous = getClientSettings();
    using _settings = { [Symbol.dispose]: () => __setClientSettingsForTests(previous) };
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      environmentAccents: { "env-other": "Red" },
    });
    await using screen = await render(
      <div>
        <EnvironmentAccentPicker environmentId="env-work" environmentLabel="Work laptop" />
        <div data-testid="row" className="relative h-9">
          <EnvironmentAccentEdge environmentId="env-work" />
        </div>
      </div>,
    );
    const row = screen.getByTestId("row");
    expect(row.element().querySelector("[data-environment-accent]")).toBeNull();

    await screen.getByRole("button", { name: "Color: None for Work laptop" }).click();
    await page.getByRole("menuitemradio", { name: "Teal" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Color: Teal for Work laptop" }))
      .toBeVisible();
    expect(row.element().querySelector('[data-environment-accent="Teal"]')).not.toBeNull();

    await screen.getByRole("button", { name: "Color: Teal for Work laptop" }).click();
    await page.getByRole("menuitemradio", { name: "Pink" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Color: Pink for Work laptop" }))
      .toBeVisible();

    await screen.getByRole("button", { name: "Color: Pink for Work laptop" }).click();
    await page.getByRole("menuitemradio", { name: "None" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Color: None for Work laptop" }))
      .toBeVisible();
    expect(row.element().querySelector("[data-environment-accent]")).toBeNull();
    expect(getClientSettings().environmentAccents).toEqual({ "env-other": "Red" });
  });
});

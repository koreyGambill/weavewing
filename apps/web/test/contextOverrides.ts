import type { Locator } from "vite-plus/test/browser";

/** Switches the Context view inside `panel` to its Overrides tab, as a user would. */
export async function showContextOverrides(panel: Locator) {
  await panel.getByRole("tab", { name: "Overrides", exact: true }).click();
}

import type { Locator } from "vite-plus/test/browser";

/** Switches the Context view inside `panel` to its Instructions tab, as a user would. */
export async function showContextInstructions(panel: Locator) {
  await panel.getByRole("tab", { name: "Instructions", exact: true }).click();
}

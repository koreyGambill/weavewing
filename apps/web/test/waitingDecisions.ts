import { expect } from "vite-plus/test";
import { page, type Locator } from "vite-plus/test/browser";

/**
 * Switches the Collaboration view inside `panel` to its Decisions tab, through the tab list on a
 * wide panel or the tab menu on a narrow one, as a user would.
 */
export async function showWaitingDecisions(panel: Locator) {
  const picker = panel.getByRole("button", { name: /^Collaboration tabs: / });
  const tab = panel.getByRole("tab", { name: /^Decisions/ });
  await expect.element(panel.getByRole("tabpanel").first()).toBeInTheDocument();
  const button = picker.query();
  if (button === null || button.getBoundingClientRect().width === 0) {
    await tab.click();
    return;
  }
  await picker.click();
  await page.getByRole("menuitemradio", { name: /^Decisions/ }).click();
}

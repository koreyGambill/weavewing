import { expect } from "vite-plus/test";
import { page, type Locator } from "vite-plus/test/browser";

import { useWaitingToolStore } from "../src/components/questions/waitingToolState";
import { act } from "./render";

/**
 * Switches the Waiting view inside `panel` to its Decisions tab, through the tab list on a wide
 * panel or the tab menu on a narrow one. Waiting shows only Decisions until an environment's
 * settings turn waiting cards on, so there the tab is chosen as a click on it would.
 */
export async function showWaitingDecisions(panel: Locator) {
  const picker = panel.getByRole("button", { name: /^Waiting tabs: / });
  const tab = panel.getByRole("tab", { name: /^Decisions/ });
  await expect.element(panel.getByRole("tabpanel").first()).toBeInTheDocument();
  const button = picker.query();
  if (button === null || button.getBoundingClientRect().width === 0) {
    await tab.click();
    return;
  }
  if (button.getAttribute("aria-label")?.startsWith("Waiting tabs: Decisions")) {
    await act(() => useWaitingToolStore.setState({ tab: "decisions" }));
    return;
  }
  await picker.click();
  await page.getByRole("menuitemradio", { name: /^Decisions/ }).click();
}

import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// Load ChatView before the test timeout starts.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { dropThreadContext } from "./threadContextDrag";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

it("opens Send later with Alt+Shift+Enter in the chat being written in", async () => {
  await page.viewport(1400, 800);
  const first = threadWithHistory("send-later-first", 1);
  const second = threadWithHistory("send-later-second", 1);
  using _environment = installFakeEnvironment([first, second], {
    acceptCommands: true,
    scheduledMessages: true,
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const editors = screen.getByTestId("composer-editor");
  await expect.element(editors).toBeVisible();
  const tile = document.querySelector("[data-tile-content]")!.getBoundingClientRect();
  dropThreadContext({ x: tile.right - 20, y: tile.top + tile.height / 3 }, [
    { environmentId: ENVIRONMENT_ID, threadId: second.id, title: "Second" },
  ]);
  await expect.poll(() => editors.elements().length).toBe(2);

  const menu = page.getByRole("menu", { name: "Send later" });
  const middle = () => {
    const box = menu.element().getBoundingClientRect();
    return box.left + box.width / 2;
  };
  for (const editor of editors.elements()) {
    await userEvent.click(editor);
    await userEvent.keyboard("Ask again{Alt>}{Shift>}{Enter}{/Shift}{/Alt}");
    await expect.element(menu).toBeVisible();
    const own = editor.closest("[data-tile-content]")!.getBoundingClientRect();
    expect(middle()).toBeGreaterThan(own.left);
    expect(middle()).toBeLessThan(own.right);
    expect(editor.textContent).toBe("Ask again");
    await userEvent.keyboard("{Escape}");
    await expect.element(menu).not.toBeInTheDocument();
  }

  // Outside a message box the keys belong to whatever has the focus.
  (document.activeElement as HTMLElement | null)?.blur();
  await userEvent.keyboard("{Alt>}{Shift>}{Enter}{/Shift}{/Alt}");
  await expect.element(menu).not.toBeInTheDocument();
});

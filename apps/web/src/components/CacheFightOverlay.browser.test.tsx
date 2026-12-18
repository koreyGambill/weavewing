import "../index.css";
import { RunId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../test/render";
import { cacheFightPresentation, dismissCacheFight, showCacheFight } from "../cacheFight";
import { readBrowserClientSettings } from "../clientPersistenceStorage";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { CacheFightOverlay } from "./CacheFightOverlay";

it("renders both winners and pauses dismissal while confirming whether to turn fights off", async () => {
  const previous = getClientSettings();
  using _settings = { [Symbol.dispose]: () => __setClientSettingsForTests(previous) };
  __setClientSettingsForTests({ ...previous, cacheFightEnabled: true });
  const keepWorking = vi.fn();
  // The application-level portal needs no route or environment connection.
  await using screen = await render(
    <>
      <button onClick={keepWorking}>Keep working</button>
      <CacheFightOverlay />
    </>,
    { router: false },
  );
  using _timers = fakeTimers();
  using _fight = { [Symbol.dispose]: dismissCacheFight };
  const show = (cachedShare: number) =>
    act(() => {
      const fight = cacheFightPresentation({
        runId: RunId.make("round"),
        provider: "claudeAgent",
        firstTurn: true,
        cachedShare,
        idleMs: null,
      });
      if (fight === null) throw new Error("The first cache round must be shown.");
      showCacheFight(fight);
    });

  await show(0.84);
  await expect.element(page.getByText("You win the cache")).toBeInTheDocument();
  expect(document.querySelector('[data-fighter="user"]')?.getAttribute("data-won")).toBe("true");
  await screen.getByRole("button", { name: "Keep working" }).click({ force: true });
  expect(keepWorking).toHaveBeenCalledOnce();

  await act(() => vi.advanceTimersByTime(6_000));
  await page.getByRole("button", { name: "Turn off" }).click({ force: true });
  await expect.element(page.getByRole("group", { name: "Turn off cache fights?" })).toBeVisible();
  await act(() => vi.advanceTimersByTime(10_000));
  await expect.element(page.getByRole("button", { name: "Keep", exact: true })).toBeVisible();
  expect(getClientSettings().cacheFightEnabled).toBe(true);
  await act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(page.getByRole("group", { name: "Turn off cache fights?" }).query()).toBeNull();
  expect(page.getByText("You win the cache").query()).not.toBeNull();
  await act(() => vi.advanceTimersByTime(7_200));
  expect(page.getByText("You win the cache").query()).toBeNull();

  await show(0.11);
  await expect.element(page.getByText("Claude takes the cache")).toBeInTheDocument();
  expect(document.querySelector('[data-fighter="provider"]')?.getAttribute("data-won")).toBe(
    "true",
  );
  await page.getByRole("button", { name: "Turn off" }).click({ force: true });
  await page.getByRole("button", { name: "Keep", exact: true }).click({ force: true });
  expect(getClientSettings().cacheFightEnabled).toBe(true);
  await page.getByRole("button", { name: "Turn off" }).click({ force: true });
  await page
    .getByRole("group", { name: "Turn off cache fights?" })
    .getByRole("button", { name: "Turn off" })
    .click({ force: true });
  expect(getClientSettings().cacheFightEnabled).toBe(false);
  expect(page.getByText("Claude takes the cache").query()).toBeNull();
  await vi.waitFor(() => expect(readBrowserClientSettings()?.cacheFightEnabled).toBe(false));
});

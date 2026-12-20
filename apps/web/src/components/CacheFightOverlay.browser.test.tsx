import "../index.css";
import { RunId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../test/render";
import { cacheFightPresentation, dismissCacheFight, showCacheFight } from "../cacheFight";
import { readBrowserClientSettings } from "../clientPersistenceStorage";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { CacheFightOverlay } from "./CacheFightOverlay";

it("lets clicks through, closes one fight, and pauses dismissal while confirming whether to turn fights off", async () => {
  const previous = getClientSettings();
  using _settings = { [Symbol.dispose]: () => __setClientSettingsForTests(previous) };
  __setClientSettingsForTests({ ...previous, cacheFightEnabled: true });
  const keepWorking = vi.fn();
  // The application-level portal needs no route or environment connection.
  await using screen = await render(
    <>
      <button className="fixed inset-0 m-auto size-fit" onClick={keepWorking}>
        Keep working
      </button>
      <CacheFightOverlay />
    </>,
    { router: false },
  );
  // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- Playwright needs real animation frames for pointer actionability.
  using _timers = fakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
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

  const clickVisibleButton = (locator: Locator) => {
    const button = locator.element();
    const { x, y, width, height } = button.getBoundingClientRect();
    const hit = document.elementFromPoint(x + width / 2, y + height / 2)?.closest("button");
    expect(hit).toBe(button);
    if (!(hit instanceof HTMLButtonElement) || hit.disabled) {
      throw new Error("The button must accept pointer input.");
    }
    return act(() => hit.click());
  };

  // CSS animations run on real time, so jump the result panel's reveal to its end.
  const revealResult = () =>
    act(() => {
      for (const animation of document.getAnimations()) {
        if (
          animation instanceof CSSAnimation &&
          animation.animationName === "cache-fight-caption"
        ) {
          animation.finish();
        }
      }
    });

  const startedAt = vi.getMockedSystemTime()!.getTime();
  await show(0.84);
  await expect.element(page.getByText("You win the cache")).toBeInTheDocument();
  expect(document.querySelector('[data-fighter="user"]')?.getAttribute("data-won")).toBe("true");
  await clickVisibleButton(screen.getByRole("button", { name: "Keep working" }));
  expect(keepWorking).toHaveBeenCalledOnce();

  await act(() => vi.advanceTimersByTime(6_000));
  const turnOff = page.getByRole("button", { name: "Turn off" });
  expect(turnOff.query()).toBeNull();
  await revealResult();
  const pausedAt = vi.getMockedSystemTime()!.getTime();
  await clickVisibleButton(turnOff);
  await expect.element(page.getByRole("group", { name: "Turn off cache fights?" })).toBeVisible();
  const keep = page.getByRole("button", { name: "Keep", exact: true });
  await expect.element(keep).toHaveFocus();
  await act(() => vi.advanceTimersByTime(10_000));
  await expect.element(keep).toBeVisible();
  expect(getClientSettings().cacheFightEnabled).toBe(true);
  await userEvent.keyboard("{Escape}");
  expect(page.getByRole("group", { name: "Turn off cache fights?" }).query()).toBeNull();
  const remaining = 7_200 - (pausedAt - startedAt);
  expect(remaining).toBeGreaterThan(0);
  await act(() => vi.advanceTimersByTime(remaining - 1));
  expect(page.getByText("You win the cache").query()).not.toBeNull();
  await act(() => vi.advanceTimersByTime(1));
  expect(page.getByText("You win the cache").query()).toBeNull();

  await show(0.84);
  const close = page.getByRole("button", { name: "Close", exact: true });
  await clickVisibleButton(close);
  expect(close.query()).toBeNull();
  expect(page.getByText("You win the cache").query()).toBeNull();
  expect(getClientSettings().cacheFightEnabled).toBe(true);

  await show(0.11);
  await expect.element(page.getByText("Claude takes the cache")).toBeInTheDocument();
  expect(document.querySelector('[data-fighter="provider"]')?.getAttribute("data-won")).toBe(
    "true",
  );
  await revealResult();
  await clickVisibleButton(page.getByRole("button", { name: "Turn off" }));
  await clickVisibleButton(keep);
  expect(getClientSettings().cacheFightEnabled).toBe(true);
  await clickVisibleButton(page.getByRole("button", { name: "Turn off" }));
  await clickVisibleButton(
    page
      .getByRole("group", { name: "Turn off cache fights?" })
      .getByRole("button", { name: "Turn off" }),
  );
  expect(getClientSettings().cacheFightEnabled).toBe(false);
  expect(page.getByText("Claude takes the cache").query()).toBeNull();
  await vi.waitFor(() => expect(readBrowserClientSettings()?.cacheFightEnabled).toBe(false));
});

it("places the fight in the chat column's wider free margin and centers it when the column narrows", async () => {
  const previous = getClientSettings();
  using _settings = { [Symbol.dispose]: () => __setClientSettingsForTests(previous) };
  __setClientSettingsForTests({ ...previous, cacheFightEnabled: true });
  // Headless Chromium applies the size but does not always fire `resize`, so the test sends it.
  const resizeWindow = async (width: number, height: number) => {
    await page.viewport(width, height);
    await act(() => window.dispatchEvent(new Event("resize")));
  };
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1400, 900);
  const workspace = (dockedCard: boolean) => (
    <>
      <div data-chat-column="route" className="fixed inset-0">
        <div data-chat-composer-stack className="mx-auto h-full w-full max-w-[400px]" />
      </div>
      {dockedCard ? (
        <aside data-side-area="pinned" className="fixed inset-y-0 right-0 w-[400px]" />
      ) : null}
      <CacheFightOverlay />
    </>
  );
  // The application-level portal needs no route or environment connection.
  await using screen = await render(workspace(false), { router: false });
  using _fight = { [Symbol.dispose]: dismissCacheFight };
  await act(() => {
    const fight = cacheFightPresentation({
      runId: RunId.make("placed"),
      provider: "claudeAgent",
      firstTurn: true,
      cachedShare: 0.84,
      idleMs: null,
    });
    if (fight === null) throw new Error("The first cache round must be shown.");
    showCacheFight(fight);
  });
  await expect.element(page.getByText("You win the cache")).toBeInTheDocument();
  const content = document.querySelector("[data-chat-composer-stack]")!.getBoundingClientRect();
  const fightBox = () => document.querySelector(".cache-fight-round")!.getBoundingClientRect();

  const placed = fightBox();
  expect(placed.left).toBeGreaterThanOrEqual(content.right + 16);
  expect(placed.left + placed.width / 2).toBeCloseTo((content.right + 1400) / 2, 0);
  expect(placed.top + placed.height / 2).toBeCloseTo(450, 0);

  await screen.rerender(workspace(true));
  await resizeWindow(1400, 900);
  const card = document.querySelector("[data-side-area]")!.getBoundingClientRect();
  const beside = fightBox();
  expect(beside.right).toBeLessThanOrEqual(content.left - 16);
  expect(beside.left + beside.width / 2).toBeCloseTo(content.left / 2, 0);
  expect(beside.right).toBeLessThan(card.left);

  await resizeWindow(900, 900);
  const centered = fightBox();
  expect(centered.left + centered.width / 2).toBeCloseTo(450, 0);
  expect(centered.top + centered.height / 2).toBeCloseTo(450, 0);
});

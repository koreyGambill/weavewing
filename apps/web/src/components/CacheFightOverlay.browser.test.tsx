import "../index.css";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { EnvironmentId, RunId, ThreadId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../test/render";
import {
  cacheFightPresentation,
  closeCacheFight,
  dismissCacheFight,
  showCacheFight,
} from "../cacheFight";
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

// Headless Chromium applies the size but does not always fire `resize`, so tests send it.
async function resizeWindow(width: number, height: number) {
  await page.viewport(width, height);
  await act(() => window.dispatchEvent(new Event("resize")));
}

function showFirstRound(thread?: { environmentId: EnvironmentId; threadId: ThreadId }) {
  return act(() => {
    const fight = cacheFightPresentation({
      runId: RunId.make("placed"),
      provider: "claudeAgent",
      firstTurn: true,
      cachedShare: 0.84,
      idleMs: null,
    });
    if (fight === null) throw new Error("The first cache round must be shown.");
    showCacheFight(thread === undefined ? fight : { ...fight, thread });
  });
}

async function placementFixture(ui: (variant: string) => React.ReactElement, variant: string) {
  const previous = getClientSettings();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using stack = new AsyncDisposableStack();
  stack.defer(() => __setClientSettingsForTests(previous));
  stack.defer(() => page.viewport(viewport.width, viewport.height));
  __setClientSettingsForTests({ ...previous, cacheFightEnabled: true });
  await page.viewport(1400, 900);
  // The application-level portal needs no route or environment connection.
  const screen = stack.use(await render(ui(variant), { router: false }));
  stack.defer(dismissCacheFight);
  const owned = stack.move();
  return { screen, [Symbol.asyncDispose]: () => owned.disposeAsync() };
}

const fightBox = () => document.querySelector(".cache-fight-round")!.getBoundingClientRect();
const centerOf = (box: DOMRect) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 });

it("places the fight in the chat column's wider free margin and centers it when it would not fit", async () => {
  const workspace = (variant: string) => (
    <>
      <div
        data-chat-column="route"
        className={
          variant === "bottom tile" ? "fixed inset-x-0 bottom-[10px] h-[180px]" : "fixed inset-0"
        }
      >
        <div data-chat-composer-stack className="mx-auto h-full w-full max-w-[400px]" />
      </div>
      {variant === "docked card" ? (
        <aside data-side-area="pinned" className="fixed inset-y-0 right-0 w-[400px]" />
      ) : null}
      <CacheFightOverlay />
    </>
  );
  await using fixture = await placementFixture(workspace, "full");
  await showFirstRound();
  await expect.element(page.getByText("You win the cache")).toBeInTheDocument();
  const content = document.querySelector("[data-chat-composer-stack]")!.getBoundingClientRect();

  const placed = fightBox();
  expect(placed.left).toBeGreaterThanOrEqual(content.right + 16);
  expect(centerOf(placed).x).toBeCloseTo((content.right + 1400) / 2, 0);
  expect(centerOf(placed).y).toBeCloseTo(450, 0);

  await fixture.screen.rerender(workspace("docked card"));
  await resizeWindow(1400, 900);
  const card = document.querySelector("[data-side-area]")!.getBoundingClientRect();
  const beside = fightBox();
  expect(beside.right).toBeLessThanOrEqual(content.left - 16);
  expect(centerOf(beside).x).toBeCloseTo(content.left / 2, 0);
  expect(beside.right).toBeLessThan(card.left);

  await resizeWindow(900, 900);
  expect(centerOf(fightBox()).x).toBeCloseTo(450, 0);
  expect(centerOf(fightBox()).y).toBeCloseTo(450, 0);

  // The fight is taller than a short bottom tile, so placing it there would push it off screen.
  await fixture.screen.rerender(workspace("bottom tile"));
  await resizeWindow(1400, 900);
  const reachable = fightBox();
  expect(reachable.top).toBeGreaterThanOrEqual(0);
  expect(reachable.bottom).toBeLessThanOrEqual(900);
  expect(centerOf(reachable).x).toBeCloseTo(700, 0);
  expect(centerOf(reachable).y).toBeCloseTo(450, 0);
});

it("places the fight beside the triggering thread's pane unless that pane is scrolled out of view", async () => {
  const thread = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("side") };
  const workspace = () => (
    <>
      <div data-chat-column="route" className="fixed inset-0">
        <div data-chat-composer-stack className="mx-auto h-full w-full max-w-[400px]" />
      </div>
      <div data-testid="scroller" className="fixed top-0 left-0 h-[600px] w-[1000px] overflow-auto">
        <div className="h-[2000px]" />
        <div data-chat-column="pane" className="h-[500px]">
          <div
            data-chat-composer-stack
            data-chat-composer-thread={scopedThreadKey(thread)}
            className="ml-[100px] h-full w-[200px]"
          />
        </div>
      </div>
      <CacheFightOverlay />
    </>
  );
  await using _fixture = await placementFixture(workspace, "");
  const route = document
    .querySelector('[data-chat-column="route"] [data-chat-composer-stack]')!
    .getBoundingClientRect();

  await showFirstRound(thread);
  await expect.element(page.getByText("You win the cache")).toBeInTheDocument();
  expect(centerOf(fightBox()).x).toBeCloseTo((route.right + 1400) / 2, 0);

  await act(() => closeCacheFight());
  const scroller = document.querySelector<HTMLElement>('[data-testid="scroller"]')!;
  scroller.scrollTop = scroller.scrollHeight;
  const pane = document.querySelector('[data-chat-column="pane"]')!.getBoundingClientRect();
  const paneContent = document
    .querySelector('[data-chat-column="pane"] [data-chat-composer-stack]')!
    .getBoundingClientRect();
  await showFirstRound(thread);
  await expect.element(page.getByText("You win the cache")).toBeInTheDocument();
  expect(centerOf(fightBox()).x).toBeCloseTo((paneContent.right + pane.right) / 2, 0);
  expect(centerOf(fightBox()).y).toBeCloseTo((pane.top + pane.bottom) / 2, 0);
});

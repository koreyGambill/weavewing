import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  MessageId,
  NodeId,
  CommentId,
  RunId,
  TurnItemId,
  RunAttemptId,
  ProviderThreadId,
  ThreadId,
  threadQuestionCitationSource,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import { htmlPageCitationSource } from "@weave/shared/assistantCitations";
import { messageRevealNavigation } from "~/lib/assistantCitationNavigation";
import { AppRoot } from "~/AppRoot";
import appCss from "~/index.css?inline";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
// The diff panel loads lazily too, and its first transform has timed out the first test to open it.
import "~/components/DiffPanel";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { startMainAppLocationTracking } from "~/components/sidebar/mainAppLocation";
import { startWorkspaceFocus } from "~/lib/workspaceFocus";
import { usePromptStashStore } from "~/promptStashStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { useThreadContextSidebarStore } from "~/threadContextSidebarStore";
import { useWaitingToolStore } from "./questions/waitingToolState";
import { useToolSidebarStore } from "../toolSidebarStore";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";
import {
  ENVIRONMENT_ID,
  assistantItem,
  dispatchedCommands,
  emitThreadEvent,
  goOffline,
  installFakeEnvironment,
  runningRun,
  threadWithHistory,
  userItem,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

it("Enter on an empty prompt resumes an interrupted thread", async () => {
  const history = threadWithHistory("interrupted", 1);
  const interruptedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [interruptedRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: interruptedRun.id }),
    ),
  );
});

it("opening a thread or returning to the window on a touch tablet does not focus the composer", async () => {
  const realMatchMedia = window.matchMedia.bind(window);
  using _touch = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query) => realMatchMedia(query === "(pointer: coarse)" ? "all" : query));
  const first = threadWithHistory("thread-29469-a", 1);
  const second = threadWithHistory("thread-29469-b", 1);
  using _environment = installFakeEnvironment([first, second]);
  // iPad Pro 11 in landscape: the desktop layout, above max-sm.
  await page.viewport(1194, 834);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const composer = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${first.id}.`)).toBeVisible();

  // Fake frames hold the next thread entry's focus frame until the test advances it.
  using _timers = fakeTimers();
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: second.id },
    }),
  );
  await expect.element(page.getByText(`Answer 0 for ${second.id}.`)).toBeVisible();
  vi.advanceTimersToNextFrame();
  // Focusing the editor raises the on-screen keyboard, which shrinks the page on iPadOS.
  expect(document.activeElement).not.toBe(composer.element());

  // ChatView waits two frames after window focus before refocusing the composer.
  window.dispatchEvent(new FocusEvent("focus"));
  vi.advanceTimersToNextFrame();
  vi.advanceTimersToNextFrame();
  expect(document.activeElement).not.toBe(composer.element());
});

// Stopping short depends on which rows are measured on the way, so one thread can hide it.
it.each([0, 1, 2, 3])(
  "End reaches the last message past rows that were never measured (thread %i)",
  async (n) => {
    await using viewport = new AsyncDisposableStack();
    const initialSize = { width: window.innerWidth, height: window.innerHeight };
    viewport.defer(() => page.viewport(initialSize.width, initialSize.height));
    await page.viewport(1280, 800);
    const paragraphs = [2, 30, 5, 60, 12, 3, 45];
    const history = threadWithHistory(`end-key-${n}`, 40);
    const thread = {
      ...history,
      items: history.items.map((item, index) =>
        item.type === "assistant_message"
          ? { ...item, text: "A paragraph.\n\n".repeat(paragraphs[index % paragraphs.length]!) }
          : item,
      ),
    };
    using _environment = installFakeEnvironment([thread], { httpShell: true });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    await using _app = await render(
      <div style={{ height: 800 }}>
        <style>{appCss}</style>
        <AppRoot router={router} />
      </div>,
      { router: false },
    );
    const scroller = () => document.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    const fromEnd = () => scroller().scrollHeight - scroller().clientHeight - scroller().scrollTop;

    const first = page.getByText(`${thread.id}: question 0`, { exact: true });
    const last = page.getByText(`${thread.id}: question 39`, { exact: true });
    await expect.element(last).toBeVisible();
    // The list keeps its rows transparent and undoes scrolls until it has opened at the end.
    await vi.waitFor(() => {
      const row = last.element().closest("[data-timeline-row-id]");
      expect(row?.checkVisibility({ opacityProperty: true })).toBe(true);
      expect(scroller().scrollTop).toBeGreaterThan(1_000);
      expect(fromEnd()).toBeLessThan(2);
    });

    // Home would measure rows on its way up; a jump leaves them at their estimated height.
    scroller().dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true }));
    scroller().scrollTop = 0;
    await expect.element(first).toBeInViewport();
    scroller().focus();
    await userEvent.keyboard("{End}");
    await vi.waitFor(() => {
      expect(last.query()).not.toBeNull();
      expect(fromEnd()).toBeLessThan(2);
    });
  },
);

// oxlint-disable-next-line weave/no-test-timeout-or-unreasoned-skip -- drawing seven chats before the check is work, not a hidden wait, and takes two seconds each on a busy machine
it("a mounted thread view lets go of the thread structures it has replaced", async () => {
  // Items are shared with the fixture, so a reopen's snapshot also carries the earlier updates.
  const history = threadWithHistory("updated", 3);
  const items = [...history.items];
  const updated = { ...history, items };
  const other = threadWithHistory("other", 3);
  using _environment = installFakeEnvironment([updated, other], {
    rewindToReply: true,
    httpShell: true,
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${other.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const open = async (threadId: ThreadId, text: string) => {
    await act(() =>
      router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ENVIRONMENT_ID, threadId },
      }),
    );
    await expect.element(page.getByText(text).first()).toBeVisible();
  };
  const structureAtom = environmentThreadDetails.quietThreadAtom(
    scopeThreadRef(ENVIRONMENT_ID, updated.id),
  );

  // Collect six replacements across three visits to also exercise switching away.
  const shown: Array<WeakRef<object>> = [];
  await expect.element(page.getByText("Answer 2 for other.").first()).toBeVisible();
  for (let round = 0; round < 6; round++) {
    if (round % 2 === 0) {
      await open(updated.id, round === 0 ? "Answer 2 for updated." : `Update ${round - 1}.`);
    }
    const update = assistantItem(
      updated.id,
      RunId.make("updated-run-2"),
      `updated-update-${round}`,
      6 + round,
      `Update ${round}.`,
    );
    items.push(update);
    await act(() => emitThreadEvent(updated.id, { type: "turn-item.updated", payload: update }));
    await expect.element(page.getByText(`Update ${round}.`)).toBeVisible();
    shown.push(new WeakRef(appAtomRegistry.get(structureAtom)!.projection));
    if (round % 2 === 1) await open(other.id, "Answer 2 for other.");
  }
  // The thread keeps its latest structure, and the timeline may remember the one before it.
  // Undelivered browser work, such as resize notifications, can hold a replaced structure
  // through one collection. A forced collection takes about half a second on a loaded
  // machine, so waitFor's default second can end before one check finishes.
  await vi.waitFor(
    async () => {
      await cdp().send("HeapProfiler.collectGarbage");
      const kept = shown
        .slice(0, -2)
        .flatMap((structure, round) => (structure.deref() ? [round] : []));
      expect(kept).toEqual([]);
    },
    { timeout: 5_000 },
  );
}, 60_000);

const REWIND_REASONS = {
  busy: "Finish the current turn and queued work before rewinding.",
  last: "There is no later conversation to move.",
  earlier: "Rewind to here needs the provider's saved conversation.",
  offline: "Reconnect to this environment to rewind.",
};

/** A chat of two turns, and a check of what each reply's rewind button gives as its reason. */
async function openRewindReasons(name: string) {
  const thread = threadWithHistory(name, 2);
  const cleanup = new AsyncDisposableStack();
  cleanup.use(installFakeEnvironment([thread], { rewindToReply: true, httpShell: true }));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  cleanup.use(await render(<AppRoot router={router} />, { router: false }));
  const live = runningRun(thread.id, "live-run", 3, "live-user");
  return {
    startTurn: () =>
      act(async () => {
        await emitThreadEvent(thread.id, { type: "run.created", payload: live });
        await emitThreadEvent(thread.id, {
          type: "turn-item.updated",
          payload: userItem(thread.id, live.id, "live-user", 4, "Continue"),
        });
      }),
    endTurn: () =>
      act(async () => {
        await emitThreadEvent(thread.id, {
          type: "turn-item.updated",
          payload: assistantItem(thread.id, live.id, "live-assistant", 5, "All done."),
        });
        await emitThreadEvent(thread.id, {
          type: "run.updated",
          payload: { ...live, status: "completed", completedAt: live.startedAt },
        });
      }),
    expectReasons: async (...reasons: ReadonlyArray<string>) => {
      const buttons = page.getByRole("button", { name: "Rewind to here", exact: true });
      await expect.element(buttons.nth(reasons.length - 1)).toBeInTheDocument();
      for (const [reply, reason] of reasons.entries()) {
        // A banner that comes or goes can move the button from under the pointer, so try again then.
        await vi.waitFor(
          async () => {
            await userEvent.unhover(buttons.nth(reply));
            await userEvent.hover(buttons.nth(reply));
            const shown = page.getByText(reason, { exact: true });
            await expect.element(shown, { timeout: 1_500 }).toBeVisible();
          },
          { timeout: 10_000 },
        );
        await userEvent.unhover(buttons.nth(reply));
        await expect.element(page.getByText(reason, { exact: true })).not.toBeInTheDocument();
      }
    },
    [Symbol.asyncDispose]: () => cleanup.disposeAsync(),
  };
}

it("each reply says why it cannot be rewound to, also while a turn runs", async () => {
  await using chat = await openRewindReasons("rewind-reasons-running");
  await chat.expectReasons(REWIND_REASONS.earlier, REWIND_REASONS.last);
  await chat.startTurn();
  await chat.expectReasons(REWIND_REASONS.busy, REWIND_REASONS.busy);
});

it("the reply that was the last one gives another reason once a later turn has ended", async () => {
  await using chat = await openRewindReasons("rewind-reasons-ended");
  await chat.startTurn();
  await chat.endTurn();
  await chat.expectReasons(REWIND_REASONS.earlier, REWIND_REASONS.earlier, REWIND_REASONS.last);
});

it("each reply says that rewinding needs the connection once it drops", async () => {
  await using chat = await openRewindReasons("rewind-reasons-offline");
  await chat.expectReasons(REWIND_REASONS.earlier);
  using _offline = await act(() => goOffline());
  await chat.expectReasons(REWIND_REASONS.offline, REWIND_REASONS.offline);
});

/** A thread whose last question is long enough to fold, with a short answer below it. */
function threadEndingInLongMessage(name: string) {
  const history = threadWithHistory(name, 6);
  const text = Array.from({ length: 60 }, (_, line) => `Line ${line} of a long message`).join(
    "\n\n",
  );
  return {
    ...history,
    items: history.items.map((item) =>
      item.type === "user_message" && item.id === `${name}-user-5` ? { ...item, text } : item,
    ),
  };
}

const timelineScroller = () => document.querySelector(".messages-timeline-scroll")!;

const timelineFromEnd = () => {
  const { scrollHeight, clientHeight, scrollTop } = timelineScroller();
  return scrollHeight - clientHeight - scrollTop;
};

/** Waits until the list has opened at its end; until then its rows are transparent. */
async function expectOpenedAtEnd(threadId: ThreadId) {
  const answer = page.getByText(`Answer 5 for ${threadId}.`);
  await expect.element(answer).toBeVisible();
  await vi.waitFor(() => {
    expect(answer.element().checkVisibility({ opacityProperty: true })).toBe(true);
    expect(timelineFromEnd()).toBeLessThan(2);
  });
}

/** Opens the first thread in the whole app, with its styles, at the end. */
async function openTimelineAtEnd(threads: ReadonlyArray<{ readonly id: ThreadId }>) {
  const viewport = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(1280, 800);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
  );
  await router.load();
  viewport.use(
    await render(
      <div style={{ height: 800 }}>
        <style>{appCss}</style>
        <AppRoot router={router} />
      </div>,
      { router: false },
    ),
  );
  await expectOpenedAtEnd(threads[0]!.id);
  return Object.assign(viewport, { router });
}

/** Starts a run in the thread; each call to the result grows its answer to that many lines. */
async function startAnswer(threadId: ThreadId, userMessageId = `${threadId}-new-user`) {
  const active = runningRun(threadId, `${threadId}-new`, 7, userMessageId);
  await act(() => emitThreadEvent(threadId, { type: "run.created", payload: active }));
  return async (...lengths: ReadonlyArray<number>) => {
    for (const lines of lengths) {
      const text = Array.from({ length: lines }, (_, line) => `New line ${line}`).join("\n\n");
      const answer = assistantItem(threadId, active.id, `${threadId}-answer`, 100, text, true);
      await act(() => emitThreadEvent(threadId, { type: "turn-item.updated", payload: answer }));
    }
    await expect
      .element(page.getByText(`New line ${lengths.at(-1)! - 1}`, { exact: true }))
      .toBeInViewport();
  };
}

it("unfolding a long message at the end moves nothing, and folding it follows new answers", async () => {
  const thread = threadEndingInLongMessage("unfold");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  const message = () => [...document.querySelectorAll("[data-user-message-body]")].at(-1)!;
  const before = message().getBoundingClientRect().top;

  await page.getByRole("button", { name: "Show full message" }).click();
  await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(1_000));
  expect(message().getBoundingClientRect().top).toBeCloseTo(before, 0);

  await page.getByRole("button", { name: "Show less" }).click();
  await vi.waitFor(() => expect(timelineFromEnd()).toBeLessThan(2));
  const grow = await startAnswer(thread.id);
  await grow(20, 40, 60);
});

it("follows a quote or Mark of another thread's question to its card, not to a message", async () => {
  const first = threadWithHistory("question-link-from", 6);
  const second = threadWithHistory("question-link-to", 6);
  using _environment = installFakeEnvironment([first, second]);
  await using app = await openTimelineAtEnd([first]);
  useWaitingToolStore.setState(useWaitingToolStore.getInitialState());
  const source = threadQuestionCitationSource("Q7");
  await act(() => app.router.navigate(messageRevealNavigation(ENVIRONMENT_ID, second.id, source)));
  await expect.element(page.getByText(`Answer 5 for ${second.id}.`)).toBeVisible();
  // The chat does not hold this card, so it opens in Collaboration once the chat is laid out,
  // which takes a while on a busy computer.
  await vi.waitFor(
    () =>
      expect(useWaitingToolStore.getState().openChoice).toMatchObject({
        questionId: "Q7",
        thread: { threadId: second.id },
      }),
    { timeout: 10_000 },
  );
});

it("follows a quote of an artifact's page to the artifact", async () => {
  const thread = threadWithHistory("page-link", 6);
  using _environment = installFakeEnvironment([thread]);
  await using app = await openTimelineAtEnd([thread]);
  const show = vi.spyOn(useThreadContextSidebarStore.getState(), "show");
  using _show = { [Symbol.dispose]: () => show.mockRestore() };
  const source = htmlPageCitationSource({ kind: "artifact", id: "plan", title: "Plan" });
  await act(() => app.router.navigate(messageRevealNavigation(ENVIRONMENT_ID, thread.id, source)));
  await vi.waitFor(() =>
    expect(show).toHaveBeenCalledWith(
      "links",
      expect.objectContaining({
        section: "links:artifacts",
        artifactId: "plan",
        thread: expect.objectContaining({ threadId: thread.id }),
      }),
    ),
  );
});

it.each([
  ["Scroll to end", 0],
  ["a sent message", 4],
  ["a sent message", null],
] as const)("%s follows the next answer (after a jump to answer %s)", async (how, jump) => {
  const thread = threadWithHistory(`after-jump-${how.replaceAll(" ", "-")}-${jump}`, 6);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using app = await openTimelineAtEnd([thread]);
  if (jump !== null) {
    const target = MessageId.make(`${thread.id}-assistant-${jump}`);
    await act(() =>
      app.router.navigate(messageRevealNavigation(ENVIRONMENT_ID, thread.id, target)),
    );
    // The chat glides there first, which takes close to a second even on a computer with time.
    await vi.waitFor(
      () =>
        expect(document.querySelector("[data-citation-highlighted]")?.textContent).toContain(
          `Answer ${jump}`,
        ),
      { timeout: 10_000 },
    );
    expect(timelineFromEnd()).toBeGreaterThan(50);
  }

  let sent = `${thread.id}-new-user`;
  if (how === "Scroll to end") {
    await page.getByRole("button", { name: /^Scroll to end/ }).click();
    await vi.waitFor(() => expect(timelineFromEnd()).toBeLessThan(2));
  } else {
    await userEvent.click(page.getByTestId("composer-editor"));
    await userEvent.keyboard("Next question{Enter}");
    await vi.waitFor(() => {
      const command = dispatchedCommands().find(({ type }) => type === "message.dispatch");
      expect(command).toBeDefined();
      sent = (command as { readonly messageId: string }).messageId;
    });
  }
  const grow = await startAnswer(thread.id, sent);
  await act(() =>
    emitThreadEvent(thread.id, {
      type: "turn-item.updated",
      payload: userItem(thread.id, RunId.make(`${thread.id}-new`), sent, 99, "Next question"),
    }),
  );
  await expect.element(page.getByText("Next question", { exact: true })).toBeInViewport();
  await grow(5, 20, 40, 60);
});

it("follows an answer that outgrows the view right after the message was sent", async () => {
  const thread = threadWithHistory("quick-answer", 6);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openTimelineAtEnd([thread]);
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("Next question{Enter}");
  const sent = await vi.waitFor(() => {
    const command = dispatchedCommands().find(({ type }) => type === "message.dispatch");
    if (command?.type !== "message.dispatch") throw new Error("No message was sent");
    return command.messageId;
  });
  const grow = await startAnswer(thread.id, sent);
  await grow(60);
  await grow(80);
});

/** Where each frame shows a row, from the first that has it; null for a frame that has lost it. */
function recordRow(matches: (row: Element) => boolean) {
  const tops: Array<number | null> = [];
  let recording = true;
  const record = () => {
    if (!recording) return;
    const shown = [...document.querySelectorAll("[data-timeline-row-id]")].findLast(matches);
    if (shown) tops.push(Math.round(shown.getBoundingClientRect().top));
    else if (tops.length > 0) tops.push(null);
    // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- records where each frame shows the row; the tests wait on the record
    requestAnimationFrame(record);
  };
  // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- records where each frame shows the row; the tests wait on the record
  requestAnimationFrame(record);
  return {
    tops,
    more: async () => {
      const enough = tops.length + 8;
      // A busy computer draws fewer than nine frames in the usual second.
      await vi.waitFor(() => expect(tops.length).toBeGreaterThan(enough), { timeout: 5_000 });
    },
    [Symbol.dispose]: () => void (recording = false),
  };
}

it("keeps a sent message in every frame until its answer starts", async () => {
  const thread = threadWithHistory("stays", 6);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openTimelineAtEnd([thread]);
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("Next question");
  using frames = recordRow((row) => row.textContent?.includes("Next question") === true);
  await userEvent.keyboard("{Enter}");
  const sent = await vi.waitFor(() => {
    const command = dispatchedCommands().find(({ type }) => type === "message.dispatch");
    if (command?.type !== "message.dispatch") throw new Error("No message was sent");
    return command.messageId;
  });
  await expect.element(page.getByText("Next question", { exact: true })).toBeInViewport();
  await frames.more();
  // The server writes the run, the message and its row one after another, each its own event.
  const run = runningRun(thread.id, `${thread.id}-new`, 7, sent);
  await act(() =>
    emitThreadEvent(thread.id, { type: "run.created", payload: { ...run, status: "starting" } }),
  );
  await frames.more();
  const row = userItem(thread.id, run.id, sent, 99, "Next question");
  await act(() =>
    emitThreadEvent(thread.id, {
      type: "message.updated",
      payload: {
        id: sent,
        threadId: thread.id,
        runId: run.id,
        nodeId: null,
        role: "user",
        text: "Next question",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: run.requestedAt,
        updatedAt: run.requestedAt,
      },
    }),
  );
  await frames.more();
  await act(() => emitThreadEvent(thread.id, { type: "turn-item.updated", payload: row }));
  await frames.more();
  expect(frames.tops).not.toContain(null);
  // Following the end only ever moves it up.
  expect(frames.tops).toEqual(frames.tops.toSorted((a, b) => b! - a!));
  await expect
    .poll(() => page.getByText("Next question", { exact: true }).elements().length)
    .toBe(1);
});

it("keeps every letter typed into an edit while its waiting message goes out", async () => {
  using _stash = { [Symbol.dispose]: () => usePromptStashStore.setState({ entries: [] }) };
  const thread = threadWithHistory("typed-through", 6);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openTimelineAtEnd([thread]);
  await startAnswer(thread.id);
  const messageId = MessageId.make(`${thread.id}-waiting`);
  const waiting = runningRun(thread.id, `${thread.id}-waiting`, 8, messageId);
  const queued = { ...waiting, status: "queued" as const, queuePosition: 1 };
  await act(() => emitThreadEvent(thread.id, { type: "run.created", payload: queued }));
  await act(() =>
    emitThreadEvent(thread.id, {
      type: "message.updated",
      payload: {
        id: messageId,
        threadId: thread.id,
        runId: waiting.id,
        nodeId: null,
        role: "user",
        text: "Check the refunds",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: waiting.requestedAt,
        updatedAt: waiting.requestedAt,
      },
    }),
  );
  const editor = page.getByTestId("composer-editor");
  const shown = () =>
    editor
      .element()
      .textContent?.replace(/[\s\u200b\ufeff]+/g, " ")
      .trim();
  await userEvent.click(editor);
  await userEvent.keyboard("Other draft");
  await page.getByRole("button", { name: "Edit queued message" }).click();
  await expect.poll(shown).toBe("Check the refunds");
  await expect.element(editor).toHaveFocus();

  await userEvent.keyboard(" for orders");
  await act(() => emitThreadEvent(thread.id, { type: "run.updated", payload: waiting }));
  await userEvent.keyboard(" over 100{Enter} today");

  const edited = "Check the refunds for orders over 100 today";
  await expect.poll(shown).toBe(edited);
  await expect
    .poll(() => usePromptStashStore.getState().entries.map(({ prompt }) => prompt), {
      timeout: 5_000,
    })
    .toEqual([edited]);
  await expect.poll(shown).toBe("Other draft");
  // Nothing here proves that the agent has the message, so the notice does not say so.
  await expect
    .element(page.getByText("Your message left the queue before you saved your edit").first())
    .toBeVisible();
  expect(dispatchedCommands().filter(({ type }) => !type.startsWith("thread.visit"))).toEqual([]);
});

it("keeps the working line while late news of the previous turn arrives", async () => {
  const thread = threadWithHistory("late-news", 6);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openTimelineAtEnd([thread]);
  await userEvent.click(page.getByTestId("composer-editor"));
  using frames = recordRow(
    (row) => row.getAttribute("data-timeline-row-id") === "working-indicator-row",
  );
  await userEvent.keyboard("Next question{Enter}");
  const sent = await vi.waitFor(() => {
    const command = dispatchedCommands().find(({ type }) => type === "message.dispatch");
    if (command?.type !== "message.dispatch") throw new Error("No message was sent");
    return command.messageId;
  });
  await frames.more();
  // Such as a removed queued message or the rest of a thread that was still loading.
  const previous = thread.runs.at(-1)!;
  await act(() =>
    emitThreadEvent(thread.id, {
      type: "run.updated",
      payload: { ...previous, completedAt: DateTime.add(previous.completedAt!, { seconds: 5 }) },
    }),
  );
  await frames.more();
  await startAnswer(thread.id, sent);
  await frames.more();
  expect(frames.tops).not.toContain(null);
});

it("opening a comment at the end still follows the next answer", async () => {
  const thread = threadWithHistory("marker", 6);
  using _environment = installFakeEnvironment([thread], { comments: true });
  await using _app = await openTimelineAtEnd([thread]);
  const text = "Answer 5 for marker.";
  const at = "2026-03-17T19:12:28.000Z";
  await act(() =>
    emitThreadEvent(thread.id, {
      type: "comment.updated",
      payload: {
        id: CommentId.make("C1"),
        threadId: thread.id,
        anchor: {
          kind: "message",
          messageId: MessageId.make("marker-assistant-5"),
          text,
          start: 0,
          end: text.length,
          prefix: "",
          suffix: "",
        },
        state: "open",
        check: { state: "off", forkThreadId: null, updatedAt: at },
        note: null,
        revisedAt: null,
        createdAt: at,
        updatedAt: at,
      },
    }),
  );
  const marker = page.getByRole("button", { name: "Comment #1" });
  await marker.click();
  await expect.element(marker).toHaveAttribute("aria-expanded", "true");
  const grow = await startAnswer(thread.id);
  await grow(20, 40, 60);
});

it("pressing a fold twice in a row at the end still follows the next answer", async () => {
  const thread = threadEndingInLongMessage("double-click");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  page.getByRole("button", { name: "Show full message" }).element().focus();
  await userEvent.keyboard("{Enter}{Enter}");
  await expect
    .element(page.getByRole("button", { name: "Show full message" }))
    .toHaveAttribute("aria-expanded", "false");
  const grow = await startAnswer(thread.id);
  await grow(20, 40, 60);
});

it("an unfolded message that shrinks again leaves the reader following the next answer", async () => {
  const thread = threadEndingInLongMessage("shrinking-fold");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  await page.getByRole("button", { name: "Show full message" }).click();
  await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(1_000));
  // A busy browser keeps the page tall for some frames after the list has laid out less.
  const leftover = document.createElement("div");
  leftover.style.height = `${timelineScroller().scrollHeight}px`;
  timelineScroller().append(leftover);
  const long = thread.items.find((item) => item.id === "shrinking-fold-user-5")!;
  await act(() =>
    emitThreadEvent(thread.id, {
      type: "turn-item.updated",
      payload: { ...long, type: "user_message", text: "Shorter now" } as typeof long,
    }),
  );
  await expect.element(page.getByText("Shorter now", { exact: true })).toBeVisible();
  let laidOut = 0;
  await vi.waitFor(() => {
    laidOut += 1;
    expect(laidOut).toBeGreaterThan(5);
  });
  leftover.remove();
  await expectSettledAtEnd();
  const grow = await startAnswer(thread.id);
  await grow(20, 40, 60);
});

it("unfolding a message while an answer streams keeps the answer in view", async () => {
  const thread = threadEndingInLongMessage("streaming-fold");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  const grow = await startAnswer(thread.id);
  await grow(2);
  page.getByRole("button", { name: "Show full message" }).element().focus({ preventScroll: true });
  await userEvent.keyboard("{Enter}");
  await grow(20, 40, 60);
});

/** How far from its end the thread stood in each painted frame that showed its text. */
function recordShownPlaces() {
  const places: number[] = [];
  const painted = new MessageChannel();
  painted.port1.onmessage = () => {
    const rows = document.querySelectorAll(".messages-timeline-scroll [data-timeline-row-id]");
    if ([...rows].some((row) => row.checkVisibility({ opacityProperty: true })))
      places.push(Math.round(timelineFromEnd()));
  };
  let recording = true;
  const next = () => {
    if (!recording) return;
    painted.port2.postMessage(null);
    // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- reads each frame after it was painted; the test waits on the thread itself
    requestAnimationFrame(next);
  };
  // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- reads each frame after it was painted; the test waits on the thread itself
  requestAnimationFrame(next);
  return {
    places,
    [Symbol.dispose]: () => {
      recording = false;
      painted.port1.close();
    },
  };
}

it("shows a thread that is there at once only at its end, as after a start", async () => {
  const thread = threadEndingInLongMessage("saved-copy");
  using _environment = installFakeEnvironment([thread]);
  await using app = await openTimelineAtEnd([thread]);
  // Back from the start page the thread is still in memory, as its saved copy is after a start.
  await act(() => app.router.navigate({ href: "/" }));
  await vi.waitFor(() => expect(document.querySelector(".messages-timeline-scroll")).toBeNull());
  using shown = recordShownPlaces();
  await act(() => app.router.navigate({ href: `/${ENVIRONMENT_ID}/${thread.id}` }));
  await expectOpenedAtEnd(thread.id);
  await expectSettledAtEnd();
  expect(shown.places.length).toBeGreaterThan(0);
  expect(shown.places.filter((fromEnd) => fromEnd > 1)).toEqual([]);
});

it("unfolding a message and leaving at once opens the next thread at its end", async () => {
  const left = threadEndingInLongMessage("left-fold");
  const next = threadEndingInLongMessage("next-fold");
  using _environment = installFakeEnvironment([left, next]);
  await using app = await openTimelineAtEnd([left]);
  await page.getByRole("button", { name: "Show full message" }).click();
  await act(() => app.router.navigate({ href: `/${ENVIRONMENT_ID}/${next.id}` }));
  await expectOpenedAtEnd(next.id);
  const grow = await startAnswer(next.id);
  await grow(20, 40, 60);
});

/** Ends in a turn with a superseded attempt and two groups of commands, all folded. */
function threadEndingInFolds(name: string) {
  const history = threadWithHistory(name, 6);
  const run = history.runs.at(-1)!;
  const [question, answer] = history.items.slice(-2);
  if (answer?.type !== "assistant_message") throw new Error("The history ends in an answer");
  const attempt = (ordinal: number, status: "superseded" | "completed") => ({
    id: RunAttemptId.make(`${name}-attempt-${ordinal}`),
    runId: run.id,
    attemptOrdinal: ordinal,
    rootNodeId: NodeId.make(`${name}-node-${ordinal}`),
    providerInstanceId: run.providerInstanceId,
    providerThreadId: ProviderThreadId.make(`${name}-provider`),
    providerTurnId: null,
    reason: ordinal === 1 ? ("initial" as const) : ("steering_restart" as const),
    status,
    startedAt: null,
    completedAt: null,
  });
  const attempts = [attempt(1, "superseded"), attempt(2, "completed")];
  const say = (id: string, ordinal: number, text: string, of: number) => ({
    ...answer,
    id: TurnItemId.make(`${name}-${id}`),
    messageId: MessageId.make(`${name}-${id}`),
    nodeId: attempts[of]!.rootNodeId,
    ordinal,
    text,
  });
  const { messageId: _message, text: _text, streaming: _streaming, ...base } = answer;
  const commands = (group: string, from: number) =>
    Array.from({ length: 6 }, (_, index) => ({
      ...base,
      id: TurnItemId.make(`${name}-${group}-${index}`),
      nodeId: attempts[1]!.rootNodeId,
      ordinal: from + index,
      type: "command_execution" as const,
      input: `run ${group} ${index}`,
      output: Array.from({ length: 8 }, (_, line) => `Output ${line}`).join("\n"),
    }));
  return {
    ...history,
    attempts,
    items: [
      ...history.items.slice(0, -2),
      question!,
      say("first-try", 20, "A first try.\n\n".repeat(10), 0),
      say("start", 21, "Starting again.", 1),
      ...commands("early", 22),
      say("middle", 30, "Half way.", 1),
      ...commands("late", 31),
      say("answer", 40, answer.text, 1),
    ],
  };
}

/** Waits until the list stays at its end; after a fold it settles in a few steps. */
async function expectSettledAtEnd() {
  let settled = 0;
  await vi.waitFor(
    () => {
      settled = timelineFromEnd() < 2 ? settled + 1 : 0;
      expect(settled).toBeGreaterThan(5);
    },
    // On a busy computer six looks alone can take longer than the usual second.
    { timeout: 10_000 },
  );
}

const lastFold = (name: RegExp) => {
  const folds = [...timelineScroller().querySelectorAll<HTMLElement>("[aria-expanded]")];
  const fold = folds.findLast((each) => name.test(each.ariaLabel ?? each.textContent ?? ""));
  if (!fold) throw new Error(`No fold matches ${name}`);
  return fold;
};

/** Lets the list settle, then scrolls to its end as a reader would. */
async function scrollTimelineToEnd() {
  timelineScroller().dispatchEvent(new WheelEvent("wheel", { deltaY: 400, bubbles: true }));
  await vi.waitFor(() => {
    timelineScroller().scrollTop = timelineScroller().scrollHeight;
    expect(timelineFromEnd()).toBeLessThan(2);
  });
}

it.each([
  { fold: "a turn", name: /^Worked for/, inside: [] },
  { fold: "an attempt", name: /Cut off by a steer/, inside: [/^Worked for/] },
  { fold: "a group of commands", name: /^Ran 6 commands/, inside: [/^Worked for/] },
  { fold: "a command", name: /run late 5/, inside: [/^Worked for/, /^Ran 6 commands/] },
])(
  "opening and closing $fold at the end moves nothing and follows the next answer",
  async ({ fold, name, inside }) => {
    const thread = threadEndingInFolds(`folds-${fold.replaceAll(" ", "-")}`);
    using _environment = installFakeEnvironment([thread]);
    await using _app = await openTimelineAtEnd([thread]);
    for (const outer of inside) {
      await page.elementLocator(lastFold(outer)).click();
      await expect.poll(() => lastFold(outer).ariaExpanded).toBe("true");
      await scrollTimelineToEnd();
      // Content that opens is too tall for a frame, so the end reached in it is not the last one.
      await expectSettledAtEnd();
    }
    const press = async (input: "mouse" | "keyboard", expanded: "true" | "false") => {
      const top = lastFold(name).getBoundingClientRect().top;
      lastFold(name).focus({ preventScroll: true });
      if (input === "keyboard") await userEvent.keyboard("{Enter}");
      // Near its top edge, because an open command shows its output below.
      else await page.elementLocator(lastFold(name)).click({ position: { x: 40, y: 8 } });
      await expect.poll(() => lastFold(name).ariaExpanded).toBe(expanded);
      return top;
    };

    for (const input of ["mouse", "keyboard"] as const) {
      const top = await press(input, "true");
      await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(2));
      expect(lastFold(name).getBoundingClientRect().top).toBeCloseTo(top, 0);
      await press(input, "false");
      await vi.waitFor(() => expect(timelineFromEnd()).toBeLessThan(2));
    }
    lastFold(name).focus({ preventScroll: true });
    await userEvent.keyboard("{Enter}{Enter}");
    await expectSettledAtEnd();
    const grow = await startAnswer(thread.id);
    await grow(20, 40, 60);
  },
);

/** Presses the fold, and runs `then` in the task in which it closes, before anything is laid out. */
async function closeFold(fold: HTMLElement, then: () => void) {
  const closed = new Promise<void>((resolve) => {
    const observer = new MutationObserver(() => {
      if (fold.isConnected && fold.ariaExpanded === "true") return;
      observer.disconnect();
      then();
      resolve();
    });
    observer.observe(timelineScroller(), { attributes: true, childList: true, subtree: true });
  });
  await act(() => {
    fold.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    fold.click();
  });
  await closed;
}

it.each(["before the fold has closed", "as the fold closes"])(
  "follows an answer that has grown %s, so that no look at the list finds its end",
  async (moment) => {
    const name = /^Worked for/;
    const thread = threadEndingInFolds(`fold-and-answer-${moment.replaceAll(" ", "-")}`);
    using _environment = installFakeEnvironment([thread]);
    await using _app = await openTimelineAtEnd([thread]);
    await page.elementLocator(lastFold(name)).click({ position: { x: 40, y: 8 } });
    await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(100));

    const active = runningRun(thread.id, `${thread.id}-new`, 7, `${thread.id}-new-user`);
    const text = Array.from({ length: 60 }, (_, line) => `New line ${line}`).join("\n\n");
    const payload = assistantItem(
      thread.id,
      active.id,
      `${thread.id}-next-answer`,
      100,
      text,
      true,
    );
    const question = userItem(thread.id, active.id, `${thread.id}-new-user`, 90, "And now?");
    const answer = () => {
      emitThreadEvent(thread.id, { type: "run.created", payload: active });
      emitThreadEvent(thread.id, { type: "turn-item.updated", payload: question });
      emitThreadEvent(thread.id, { type: "turn-item.updated", payload });
    };
    const fold = lastFold(name);
    if (moment === "before the fold has closed") {
      await act(() => {
        fold.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
        fold.click();
        answer();
      });
    } else await closeFold(fold, answer);
    await expect.element(page.getByText("New line 59", { exact: true })).toBeInViewport();
    await expectSettledAtEnd();
  },
);

it.each(["was opened and closed", "was closed, opened and closed"])(
  "follows an answer that unfolds the turn again right after it %s",
  async (pressed) => {
    const thread = threadEndingInFolds(`unfolds-again-${pressed.length}`);
    using _environment = installFakeEnvironment([thread]);
    await using _app = await openTimelineAtEnd([thread]);
    await page.elementLocator(lastFold(/^Worked for/)).click({ position: { x: 40, y: 8 } });
    await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(100));
    // Without a message from the reader, the new run counts to the turn before it.
    const active = runningRun(thread.id, `${thread.id}-new`, 7, `${thread.id}-new-user`);
    if (pressed.startsWith("was closed")) {
      // Before a frame has passed in which the chat could follow again.
      await closeFold(lastFold(/^Worked for/), () => lastFold(/^Worked for/).click());
      await expect.poll(() => lastFold(/^Worked for/).ariaExpanded).toBe("true");
    }
    await closeFold(lastFold(/^Worked for/), () =>
      emitThreadEvent(thread.id, { type: "run.created", payload: active }),
    );
    await (
      await startAnswer(thread.id)
    )(20, 40, 60);
  },
);

/** Scrolls up by less than what still counts as being at the end, so only the movement tells. */
function scrollUpALittle() {
  const scroller = timelineScroller();
  scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -30, bubbles: true }));
  scroller.scrollTop -= 30;
}

it.each(["right after closing a turn", "without touching a fold"])(
  "leaves a reader in place who scrolls up a little %s, and says that an answer grows below",
  async (when) => {
    const name = /^Worked for/;
    const thread = threadEndingInFolds(`scroll-${when.replaceAll(" ", "-")}`);
    using _environment = installFakeEnvironment([thread]);
    await using _app = await openTimelineAtEnd([thread]);
    if (when === "right after closing a turn") {
      await page.elementLocator(lastFold(name)).click({ position: { x: 40, y: 8 } });
      await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(100));
      await closeFold(lastFold(name), scrollUpALittle);
    } else {
      await expectSettledAtEnd();
      await act(scrollUpALittle);
    }
    await vi.waitFor(() => expect(timelineFromEnd()).toBeLessThan(40));
    const { top } = lastFold(name).getBoundingClientRect();
    const active = runningRun(thread.id, `${thread.id}-new`, 7, `${thread.id}-new-user`);
    const text = Array.from({ length: 60 }, (_, line) => `New line ${line}`).join("\n\n");
    await act(() => {
      emitThreadEvent(thread.id, { type: "run.created", payload: active });
      for (const payload of [
        userItem(thread.id, active.id, `${thread.id}-new-user`, 90, "And now?"),
        assistantItem(thread.id, active.id, `${thread.id}-next-answer`, 100, text, true),
      ])
        emitThreadEvent(thread.id, { type: "turn-item.updated", payload });
    });
    await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(1_000));
    await expect.element(page.getByRole("button", { name: /^Scroll to end/ })).toBeEnabled();
    expect(lastFold(name).getBoundingClientRect().top).toBeCloseTo(top, 0);
  },
);

it("says that an answer grows below when a turn was opened at the end, and keeps the reader's place", async () => {
  const thread = threadEndingInFolds("open-and-answer");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  await page.elementLocator(lastFold(/^Worked for/)).click({ position: { x: 40, y: 8 } });
  await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(100));
  const fold = lastFold(/^Worked for/);
  const { top } = fold.getBoundingClientRect();
  const active = runningRun(thread.id, `${thread.id}-new`, 7, `${thread.id}-new-user`);
  const text = Array.from({ length: 60 }, (_, line) => `New line ${line}`).join("\n\n");
  await act(() => {
    emitThreadEvent(thread.id, { type: "run.created", payload: active });
    for (const payload of [
      userItem(thread.id, active.id, `${thread.id}-new-user`, 90, "And now?"),
      assistantItem(thread.id, active.id, `${thread.id}-next-answer`, 100, text, true),
    ])
      emitThreadEvent(thread.id, { type: "turn-item.updated", payload });
  });
  await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(1_000));
  const toEnd = page.getByRole("button", { name: /^Scroll to end/ });
  await expect.element(toEnd).toBeVisible();
  expect(lastFold(/^Worked for/).getBoundingClientRect().top).toBeCloseTo(top, 0);
  await toEnd.click();
  await expect.element(page.getByText("New line 59", { exact: true })).toBeInViewport();
});

it("follows again when the reader comes back to a thread in which they opened a turn", async () => {
  const thread = threadEndingInFolds("open-and-return");
  const other = threadEndingInLongMessage("open-and-return-other");
  using _environment = installFakeEnvironment([thread, other]);
  await using app = await openTimelineAtEnd([thread]);
  using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(app.router) };
  await act(() => app.router.invalidate());
  await page.elementLocator(lastFold(/^Worked for/)).click({ position: { x: 40, y: 8 } });
  await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(100));
  await act(() => app.router.navigate({ href: `/${ENVIRONMENT_ID}/${other.id}` }));
  await expectOpenedAtEnd(other.id);
  await act(() => app.router.navigate({ href: `/${ENVIRONMENT_ID}/${thread.id}` }));
  await expect.element(page.getByText(/open-and-return/).first()).toBeInTheDocument();
  await expectSettledAtEnd();
  const grow = await startAnswer(thread.id);
  await grow(20, 40, 60);
});

it("follows a growing answer once the reader goes to the end from a turn they opened", async () => {
  const thread = threadEndingInFolds("open-and-go-to-end");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  await page.elementLocator(lastFold(/^Worked for/)).click({ position: { x: 40, y: 8 } });
  await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(100));
  const active = runningRun(thread.id, `${thread.id}-new`, 7, `${thread.id}-new-user`);
  await act(() => emitThreadEvent(thread.id, { type: "run.created", payload: active }));
  const answer = (lines: number) => {
    const text = Array.from({ length: lines }, (_, line) => `New line ${line}`).join("\n\n");
    return act(() =>
      emitThreadEvent(thread.id, {
        type: "turn-item.updated",
        payload: assistantItem(thread.id, active.id, `${thread.id}-answer`, 100, text, true),
      }),
    );
  };
  await answer(20);
  const toEnd = page.getByRole("button", { name: /^Scroll to end/ });
  await expect.element(toEnd).toBeEnabled();
  (toEnd.element() as HTMLElement).click();
  for (let lines = 25; lines <= 100; lines += 5) await answer(lines);
  await expect.element(page.getByText("New line 99", { exact: true })).toBeInViewport();
});

it("follows again after the scrollbar went to the bottom at once from a turn opened further up", async () => {
  const thread = threadEndingInFolds("scrollbar-to-end");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  const scroller = timelineScroller();
  await act(() => {
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
    scroller.scrollTop -= 300;
  });
  await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(200));
  const before = scroller.scrollHeight;
  await act(() => lastFold(/^Worked for/).click());
  await vi.waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(before));
  const { right, top } = scroller.getBoundingClientRect();
  const bar = { bubbles: true, button: 0, pointerId: 1, clientX: right - 2, clientY: top + 300 };
  await act(() => {
    scroller.dispatchEvent(new PointerEvent("pointerdown", bar));
    scroller.scrollTop = scroller.scrollHeight;
  });
  await act(() => window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 })));
  await expectSettledAtEnd();
  await (
    await startAnswer(thread.id)
  )(20, 40, 60);
});

it("leaves a reader alone who takes the scrollbar up while the list is behind a growing answer", async () => {
  const thread = threadWithHistory("scrollbar-up", 6);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  const active = runningRun(thread.id, `${thread.id}-new`, 7, `${thread.id}-new-user`);
  await act(() => emitThreadEvent(thread.id, { type: "run.created", payload: active }));
  const say = (lines: number) => {
    const text = Array.from({ length: lines }, (_, line) => `New line ${line}`).join("\n\n");
    const answer = assistantItem(thread.id, active.id, `${thread.id}-answer`, 100, text, true);
    return act(() => emitThreadEvent(thread.id, { type: "turn-item.updated", payload: answer }));
  };
  await say(5);
  await expectSettledAtEnd();
  const scroller = timelineScroller();
  const { right, top } = scroller.getBoundingClientRect();
  const bar = { bubbles: true, button: 0, pointerId: 1, clientX: right - 2, clientY: top + 300 };
  // In the task in which the answer has grown, before the list moves after it.
  const behind = new Promise<number>((resolve) => {
    const size = new ResizeObserver(() => {
      if (timelineFromEnd() < 100) return;
      size.disconnect();
      resolve(timelineFromEnd());
      scroller.dispatchEvent(new PointerEvent("pointerdown", bar));
    });
    size.observe(scroller.firstElementChild!);
  });
  await say(30);
  expect(await behind).toBeGreaterThan(100);
  await act(() => {
    scroller.scrollTop -= 200;
  });
  await act(() => window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 })));
  const place = scroller.scrollTop;
  await say(50);
  await say(70);
  await expect.element(page.getByRole("button", { name: /^Scroll to end/ })).toBeEnabled();
  expect(scroller.scrollTop).toBeCloseTo(place, -1);
});

it("keeps Scroll to end off while it follows a long answer on a slow computer", async () => {
  const thread = threadEndingInFolds("slow-computer");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  const active = runningRun(thread.id, `${thread.id}-new`, 7, `${thread.id}-new-user`);
  await act(() => emitThreadEvent(thread.id, { type: "run.created", payload: active }));
  const button = page.getByRole("button", { name: /^Scroll to end/ });
  await expect.element(button).toBeDisabled();
  let lit = 0;
  const changes = new MutationObserver(() => {
    const { disabled, ariaDisabled } = button.element() as HTMLButtonElement;
    if (!disabled && ariaDisabled !== "true") lit += 1;
  });
  changes.observe(button.element(), { attributes: true });
  for (let lines = 10; lines <= 120; lines += 10) {
    const text = Array.from({ length: lines }, (_, line) => `New line ${line}`).join("\n\n");
    const answer = assistantItem(thread.id, active.id, `${thread.id}-answer`, 100, text, true);
    await act(() => emitThreadEvent(thread.id, { type: "turn-item.updated", payload: answer }));
    // The page is busy before the list can move, for longer than a list that stopped gets.
    // oxlint-disable-next-line weave/no-wall-clock-in-tests -- stalls the page on purpose; no result depends on the time
    const began = performance.now();
    // oxlint-disable-next-line weave/no-wall-clock-in-tests -- stalls the page on purpose; no result depends on the time
    while (performance.now() - began < 300);
  }
  await expectSettledAtEnd();
  changes.disconnect();
  expect(lit).toBe(0);
});

it.each(["a turn", "plain text", "the output of a command"])(
  "a press on %s while the list is behind a growing answer",
  async (pressed) => {
    const thread = threadEndingInFolds(`press-${pressed.replaceAll(" ", "-")}`);
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    await using _app = await openTimelineAtEnd([thread]);
    const { grow } = await askInThread(thread.id);
    await grow(4);
    if (pressed === "the output of a command")
      for (const fold of [/^Worked for/, /^Ran 6 commands/, /run late 5/]) {
        await act(() => lastFold(fold).click());
        await expect.poll(() => lastFold(fold).ariaExpanded).toBe("true");
        await expectSettledAtEnd();
      }
    const target = {
      "a turn": () => lastFold(/^Worked for/),
      "plain text": () => page.getByText("New line 1", { exact: true }).element(),
      // It lies in the command's row, which is a button.
      "the output of a command": () =>
        lastFold(/run late 5/).querySelector<HTMLElement>("[data-opened-content] *")!,
    }[pressed]!();
    const scroller = timelineScroller();
    // With real presses, in the task in which the answer has grown, before the list moves after it.
    const behind = new Promise<number>((resolve) => {
      const size = new ResizeObserver(() => {
        if (timelineFromEnd() < 100) return;
        size.disconnect();
        resolve(timelineFromEnd());
        target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        target.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
        target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      size.observe(scroller.firstElementChild!);
    });
    const run = RunId.make(`${thread.id}-new`);
    const text = Array.from({ length: 30 }, (_, line) => `New line ${line}`).join("\n\n");
    const payload = assistantItem(thread.id, run, `${thread.id}-answer`, 100, text, true);
    await act(() => emitThreadEvent(thread.id, { type: "turn-item.updated", payload }));
    expect(await behind).toBeGreaterThan(100);
    if (pressed === "a turn") {
      await expect.poll(() => lastFold(/^Worked for/).ariaExpanded).toBe("true");
      await grow(40, 60);
    } else {
      const toEnd = page.getByRole("button", { name: /^Scroll to end/ });
      await expect.element(toEnd).toBeEnabled();
      await expect.element(target).toBeInViewport();
    }
  },
);

it.each(["Scroll to end", "the minimap"])(
  "%s shows the last line when rows on the way were never drawn",
  async (way) => {
    // No turn here has a line for its work yet, so the list can only guess how tall those are.
    const thread = threadWithHistory(`far-${way.replaceAll(" ", "-")}`, 6);
    const command = threadEndingInFolds("sample").items.find(
      (item) => item.type === "command_execution",
    )!;
    using _environment = installFakeEnvironment([thread]);
    await using _app = await openTimelineAtEnd([thread]);
    await act(() => {
      timelineScroller().dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
      timelineScroller().scrollTop -= 300;
    });
    await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(200));
    const text = (name: string, lines: number) =>
      Array.from({ length: lines }, (_, line) => `${name} line ${line}`).join("\n\n");
    for (const turn of [0, 1, 2]) {
      const run = runningRun(thread.id, `far-end-${turn}`, 7 + turn, `far-end-user-${turn}`);
      const at = 100 + turn * 10;
      await act(() => {
        emitThreadEvent(thread.id, { type: "run.created", payload: run });
        for (const payload of [
          userItem(thread.id, run.id, `far-end-user-${turn}`, at, "And now?"),
          assistantItem(
            thread.id,
            run.id,
            `far-end-first-${turn}`,
            at + 1,
            text("First", turn === 2 ? 1 : 45),
            false,
          ),
          {
            ...command,
            id: TurnItemId.make(`far-end-command-${turn}`),
            runId: run.id,
            nodeId: null,
            ordinal: at + 2,
          },
          assistantItem(
            thread.id,
            run.id,
            `far-end-last-${turn}`,
            at + 3,
            text("Last", turn === 2 ? 1 : 20),
            false,
          ),
        ])
          emitThreadEvent(thread.id, { type: "turn-item.updated", payload });
        const completed = { ...run, status: "completed" as const, completedAt: run.requestedAt };
        emitThreadEvent(thread.id, { type: "run.updated", payload: completed });
      });
    }
    const toEnd = page.getByRole("button", { name: /^Scroll to end/ });
    await expect.element(toEnd).toBeEnabled();
    if (way === "Scroll to end") await toEnd.click();
    else {
      const strip = [...document.querySelectorAll<HTMLElement>("[data-minimap-strip]")].at(-1)!;
      const { left, top, height } = strip.getBoundingClientRect();
      const at = { bubbles: true, clientX: left + 2, clientY: top + height / 2 };
      await act(() => strip.closest("button")!.dispatchEvent(new MouseEvent("click", at)));
    }
    await expectSettledAtEnd();
    const box = page.getByTestId("composer-editor").element().getBoundingClientRect();
    const last = page.getByText("Last line 0", { exact: true }).last().element();
    expect(last.getBoundingClientRect().bottom).toBeLessThan(box.top);
  },
);

it("says that the end is away after a reload further up, and leaves the reader there", async () => {
  const thread = threadWithHistory("reload-far-up", 6);
  using _environment = installFakeEnvironment([thread]);
  {
    await using _before = await openTimelineAtEnd([thread]);
    await act(() => {
      timelineScroller().dispatchEvent(new WheelEvent("wheel", { deltaY: -900, bubbles: true }));
      timelineScroller().scrollTop -= 900;
    });
    await expect.element(page.getByRole("button", { name: /^Scroll to end/ })).toBeEnabled();
  }
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _after = await render(
    <div style={{ height: 800 }}>
      <style>{appCss}</style>
      <AppRoot router={router} />
    </div>,
    { router: false },
  );
  await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(300), { timeout: 10_000 });
  await expect.element(page.getByRole("button", { name: /^Scroll to end/ })).toBeEnabled();
  const place = timelineScroller().scrollTop;
  const active = runningRun(thread.id, `${thread.id}-new`, 7, `${thread.id}-new-user`);
  await act(() => emitThreadEvent(thread.id, { type: "run.created", payload: active }));
  for (const lines of [20, 40, 60]) {
    const text = Array.from({ length: lines }, (_, line) => `New line ${line}`).join("\n\n");
    const payload = assistantItem(thread.id, active.id, `${thread.id}-answer`, 100, text, true);
    await act(() => emitThreadEvent(thread.id, { type: "turn-item.updated", payload }));
  }
  await vi.waitFor(() => expect(timelineFromEnd()).toBeGreaterThan(1_500));
  expect(timelineScroller().scrollTop).toBeCloseTo(place, -1);
});

it("switches Scroll to end off after a jump from far up to the last message", async () => {
  const thread = threadWithHistory("jump-to-last", 6);
  using _environment = installFakeEnvironment([thread]);
  await using app = await openTimelineAtEnd([thread]);
  await act(() => {
    timelineScroller().dispatchEvent(new WheelEvent("wheel", { deltaY: -1_200, bubbles: true }));
    timelineScroller().scrollTop = 0;
  });
  const toEnd = page.getByRole("button", { name: /^Scroll to end/ });
  await expect.element(toEnd).toBeEnabled();
  const last = MessageId.make(`${thread.id}-assistant-5`);
  await act(() => app.router.navigate(messageRevealNavigation(ENVIRONMENT_ID, thread.id, last)));
  await expectSettledAtEnd();
  await expect.element(toEnd).toBeDisabled();
});

/** A running answer at the end of a thread; each call sets how many lines it has. */
async function startPlainAnswer(threadId: ThreadId) {
  const active = runningRun(threadId, `${threadId}-new`, 7, `${threadId}-new-user`);
  await act(() => emitThreadEvent(threadId, { type: "run.created", payload: active }));
  return (lines: number) => {
    const text = Array.from({ length: lines }, (_, line) => `New line ${line}`).join("\n\n");
    const payload = assistantItem(threadId, active.id, `${threadId}-answer`, 100, text, true);
    return act(() => emitThreadEvent(threadId, { type: "turn-item.updated", payload }));
  };
}

/** A list near its end starts to follow by itself once it has rested for a moment. */
async function letListRest() {
  let looks = 0;
  await vi.waitFor(
    () => {
      looks += 1;
      expect(looks).toBeGreaterThan(20);
    },
    { timeout: 5_000 },
  );
}

/** Moves the chat as a wheel or trackpad does: first the event, then the scroll. */
const wheelBy = (deltaY: number) =>
  act(() => {
    timelineScroller().dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
    timelineScroller().scrollTop += deltaY;
  });

/** Moves the chat down by a finger, or up with a negative distance. */
const touchBy = (distance: number) =>
  act(() => {
    const target = timelineScroller().querySelector("[data-timeline-row-id]")!;
    const at = (clientY: number) => [new Touch({ identifier: 1, target, clientX: 300, clientY })];
    for (const [type, y] of [
      ["touchstart", 300],
      ["touchmove", 300 - distance],
    ] as const)
      target.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: at(y) }));
    timelineScroller().scrollTop += distance;
  });

it.each([
  [5, "wheel"],
  [30, "wheel"],
  [10, "finger"],
] as const)(
  "leaves a reader %s px above the end by %s while an answer grows, gets shorter and grows again",
  async (up, by) => {
    const thread = threadEndingInFolds(`small-scroll-${up}`);
    using _environment = installFakeEnvironment([thread]);
    await using _app = await openTimelineAtEnd([thread]);
    const say = await startPlainAnswer(thread.id);
    await say(6);
    await expectSettledAtEnd();
    await (by === "wheel" ? wheelBy : touchBy)(-up);
    const place = timelineScroller().scrollTop;
    // The button shows that the chat has noticed each change.
    const toEnd = page.getByRole("button", { name: /^Scroll to end/ });
    await say(10);
    await expect.element(toEnd).toBeEnabled();
    await say(6);
    await expect.element(toEnd).toBeDisabled();
    await letListRest();
    await say(40);
    await expect.element(toEnd).toBeEnabled();
    expect(timelineScroller().scrollTop).toBeCloseTo(place, 0);
  },
);

it.each([
  ["comes down to 30 px above the end", [-200, 100, 70]],
  ["runs on at the end", [-200, 150, 50, 20, 10, 4, 1]],
] as const)("follows again when a reader %s", async (_how, steps) => {
  const thread = threadEndingInFolds(`comes-down-${steps.length}`);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  const say = await startPlainAnswer(thread.id);
  await say(6);
  await expectSettledAtEnd();
  for (const step of steps) await wheelBy(step);
  await vi.waitFor(() => expect(timelineFromEnd()).toBeLessThan(31));
  for (const lines of [20, 40, 60]) await say(lines);
  await expect.element(page.getByText("New line 59", { exact: true })).toBeInViewport();
});

it("follows again when a reader drags the scrollbar up from the end and back in one go", async () => {
  const thread = threadEndingInFolds("bar-up-and-back");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  const say = await startPlainAnswer(thread.id);
  await say(12);
  await expectSettledAtEnd();
  const scroller = timelineScroller();
  const { right, top } = scroller.getBoundingClientRect();
  const bar = { bubbles: true, button: 0, pointerId: 1, clientX: right - 2, clientY: top + 300 };
  await act(() => scroller.dispatchEvent(new PointerEvent("pointerdown", bar)));
  for (const step of [-100, -100, 80, 130]) {
    const before = scroller.scrollTop;
    const scrolled = new Promise((resolve) =>
      scroller.addEventListener("scroll", resolve, { once: true }),
    );
    await act(() => {
      scroller.scrollTop += step;
    });
    if (scroller.scrollTop !== before) await scrolled;
  }
  await act(() => window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 })));
  for (const lines of [20, 40, 60]) await say(lines);
  await expect.element(page.getByText("New line 59", { exact: true })).toBeInViewport();
});

it("a press on text keeps its place also when the list is only a little behind", async () => {
  const thread = threadEndingInFolds("press-little-behind");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  const say = await startPlainAnswer(thread.id);
  await say(6);
  await expectSettledAtEnd();
  const text = page.getByText("New line 1", { exact: true }).element();
  const behind = new Promise<number>((resolve) => {
    const size = new ResizeObserver(() => {
      const fromEnd = timelineFromEnd();
      if (fromEnd < 3) return;
      size.disconnect();
      resolve(fromEnd);
      text.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    size.observe(timelineScroller().firstElementChild!);
  });
  await say(7);
  expect(await behind).toBeLessThan(40);
  await say(40);
  await expect.element(page.getByRole("button", { name: /^Scroll to end/ })).toBeEnabled();
  await expect.element(text).toBeInViewport();
});

it.each([5, 20, 60, 200, "press"] as const)(
  "holds the text being read in a growing answer taller than the window: %s",
  async (how) => {
    const thread = threadEndingInFolds(`tall-answer-${how}`);
    using _environment = installFakeEnvironment([thread]);
    await using _app = await openTimelineAtEnd([thread]);
    const say = await startPlainAnswer(thread.id);
    await say(60);
    await expectSettledAtEnd();
    const text = page.getByText("New line 50", { exact: true }).element();
    const onScreen = () => text.getBoundingClientRect().top;
    let place = Number.NaN;
    if (how === "press") {
      const pressed = new Promise<void>((resolve) => {
        const size = new ResizeObserver(() => {
          if (timelineFromEnd() < 3) return;
          size.disconnect();
          text.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
          place = onScreen();
          resolve();
        });
        size.observe(timelineScroller().firstElementChild!);
      });
      await say(61);
      await pressed;
    } else {
      await wheelBy(-how);
      place = onScreen();
    }
    for (const lines of [70, 80, 90]) {
      const before = timelineFromEnd();
      await say(lines);
      await expect.poll(timelineFromEnd).toBeGreaterThan(before + 200);
      expect(onScreen()).toBeCloseTo(place, 0);
    }
  },
);

/** Presses, drags and releases the real mouse, at places in the page. */
async function dragMouse(...places: ReadonlyArray<readonly [x: number, y: number]>) {
  const frame = window.frameElement?.getBoundingClientRect();
  const mouse = (
    type: "mousePressed" | "mouseMoved" | "mouseReleased",
    [x, y]: (typeof places)[0],
  ) =>
    cdp().send("Input.dispatchMouseEvent", {
      type,
      x: x + (frame?.left ?? 0),
      y: y + (frame?.top ?? 0),
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
    });
  await mouse("mousePressed", places[0]!);
  for (const place of places.slice(1)) await mouse("mouseMoved", place);
  return () => mouse("mouseReleased", places.at(-1)!);
}

it.each(["a double-click on a word", "a drag over a line", "a drag to above the view"])(
  "leaves a reader alone who selects text at the end by %s",
  async (how) => {
    const thread = threadEndingInFolds(`selects-by-${how.replaceAll(" ", "-")}`);
    using _environment = installFakeEnvironment([thread]);
    await using _app = await openTimelineAtEnd([thread]);
    const say = await startPlainAnswer(thread.id);
    await say(30);
    await expectSettledAtEnd();
    const line = page.getByText("New line 26", { exact: true });
    const { left, top } = line.element().getBoundingClientRect();
    const start = timelineScroller().scrollTop;
    if (how.startsWith("a double-click"))
      await userEvent.dblClick(line, { position: { x: 8, y: 8 } });
    else {
      const above = timelineScroller().getBoundingClientRect().top - 30;
      const far = how.endsWith("above the view");
      const release = await dragMouse(
        [left + 60, top + 8],
        [left + 30, top + 8],
        [left + 4, far ? above : top + 8],
      );
      try {
        if (far) await expect.poll(() => timelineScroller().scrollTop).toBeLessThan(start - 200);
      } finally {
        await release();
      }
    }
    expect(getSelection()!.toString().trim()).not.toBe("");
    await letListRest();
    const seen = page.getByText(how.endsWith("above the view") ? "New line 8" : "New line 20", {
      exact: true,
    });
    const onScreen = () => seen.element().getBoundingClientRect().top;
    const place = onScreen();
    await say(50);
    await letListRest();
    expect(onScreen()).toBeCloseTo(place, 0);
    await expect.element(page.getByRole("button", { name: /^Scroll to end/ })).toBeEnabled();
  },
);

it("goes on following when the app selects text itself, also after a click", async () => {
  const thread = threadEndingInFolds("app-selects");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  const say = await startPlainAnswer(thread.id);
  await say(30);
  await expectSettledAtEnd();
  const line = page.getByText("New line 26", { exact: true });
  await userEvent.click(line);
  const reported = new Promise((resolve) =>
    document.addEventListener("selectionchange", resolve, { once: true }),
  );
  getSelection()!.selectAllChildren(line.element());
  await reported;
  await say(50);
  await expect.element(page.getByText("New line 49", { exact: true })).toBeInViewport();
});

it("leaves a reader alone who moves up with Shift+Tab before an answer begins", async () => {
  const thread = threadEndingInFolds("tabs-up");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTimelineAtEnd([thread]);
  await expectSettledAtEnd();
  const scroller = timelineScroller();
  const start = scroller.scrollTop;
  const last = [...scroller.querySelectorAll<HTMLElement>("button, a[href]")].findLast(
    (each) => each.checkVisibility() && each.tabIndex >= 0,
  )!;
  last.focus({ preventScroll: true });
  for (let presses = 0; presses < 20 && scroller.scrollTop > start - 100; presses += 1)
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  expect(scroller.scrollTop).toBeLessThan(start - 100);
  const focused = document.activeElement!;
  expect(scroller.contains(focused)).toBe(true);
  await letListRest();
  const place = focused.getBoundingClientRect().top;
  const say = await startPlainAnswer(thread.id);
  for (const lines of [3, 20, 40]) await say(lines);
  await letListRest();
  expect(focused.getBoundingClientRect().top).toBeCloseTo(place, 0);
});

/** Sends a question at the end of the thread; each call to `grow` lengthens its running answer. */
async function askInThread(threadId: ThreadId) {
  const send = async (text: string, nth: number) => {
    await userEvent.click(page.getByTestId("composer-editor"));
    await userEvent.keyboard(`${text}{Enter}`);
    return vi.waitFor(() => {
      const command = dispatchedCommands().filter(({ type }) => type === "message.dispatch")[nth];
      if (command?.type !== "message.dispatch") throw new Error("No message was sent");
      return command;
    });
  };
  const first = await send("First question", 0);
  const grow = await startAnswer(threadId, first.messageId);
  const run = RunId.make(`${threadId}-new`);
  const question = userItem(threadId, run, first.messageId, 90, "First question");
  await act(() => emitThreadEvent(threadId, { type: "turn-item.updated", payload: question }));
  return { send, grow };
}

it("goes on following an answer when an older turn is opened during it", async () => {
  const thread = threadEndingInFolds("open-during-answer");
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openTimelineAtEnd([thread]);
  const { grow } = await askInThread(thread.id);
  await grow(4);
  await act(() => lastFold(/^Worked for/).click());
  await expect.poll(() => lastFold(/^Worked for/).ariaExpanded).toBe("true");
  await grow(20, 40, 60);
});

it("a message that waits for the answer leads back to the end from an older turn", async () => {
  const thread = threadEndingInFolds("send-from-older-turn");
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openTimelineAtEnd([thread]);
  await act(() =>
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      followUpBehavior: "queue",
    }),
  );
  const { send, grow } = await askInThread(thread.id);
  await grow(20, 40);
  timelineScroller().dispatchEvent(new WheelEvent("wheel", { deltaY: -900, bubbles: true }));
  timelineScroller().scrollTop -= 900;
  await expect.element(page.getByRole("button", { name: /^Scroll to end/ })).toBeEnabled();
  await page.elementLocator(lastFold(/^Worked for/)).click({ position: { x: 40, y: 8 } });
  await expect.poll(() => lastFold(/^Worked for/).ariaExpanded).toBe("true");
  expect((await send("Second question", 1)).dispatchMode?.type).toBe("queue_after_active");
  await expectSettledAtEnd();
  await grow(60);
});

/** A running answer with messages waiting behind it, and a film of every frame drawn since. */
async function answerWithWaitingMessages(name: string, waiting: number) {
  const thread = threadWithHistory(name, 6);
  const stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([thread]));
  stack.use(await openTimelineAtEnd([thread]));
  const active = runningRun(thread.id, `${name}-new`, 7, `${name}-new-user`);
  const say = (text: string) =>
    act(() =>
      emitThreadEvent(thread.id, {
        type: "turn-item.updated",
        payload: assistantItem(thread.id, active.id, `${name}-answer`, 100, text, true),
      }),
    );
  await act(() => emitThreadEvent(thread.id, { type: "run.created", payload: active }));
  await say("Start.");
  for (let index = 0; index < waiting; index += 1) {
    const run = runningRun(thread.id, `${name}-wait-${index}`, 8 + index, `${name}-wait-${index}`);
    const payload = { ...run, status: "queued" as const, queuePosition: index + 1 };
    await act(() => emitThreadEvent(thread.id, { type: "run.created", payload }));
  }
  const message = await vi.waitFor(() => {
    const found = timelineScroller().querySelectorAll("[data-thread-queue] li");
    expect(found.length).toBe(waiting);
    return found[found.length - 1]!;
  });
  await expectSettledAtEnd();
  const frames: Array<{ bottom: number; fromEnd: number }> = [];
  let filming = true;
  stack.defer(() => void (filming = false));
  const film = () => {
    if (!filming) return;
    const drawn = new IntersectionObserver(([entry]) => {
      drawn.disconnect();
      if (!filming) return;
      frames.push({
        bottom: Math.round(entry!.boundingClientRect.bottom),
        fromEnd: Math.round(timelineFromEnd()),
      });
    });
    drawn.observe(message);
    // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- records what each frame drew; the tests wait on the record
    requestAnimationFrame(film);
  };
  film();
  await vi.waitFor(() => expect(frames.length).toBeGreaterThan(2));
  return {
    frames,
    rest: frames.at(-1)!.bottom,
    message,
    say,
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

const CODE_BLOCK = `Start.\n\n\`\`\`ts\n${"const value = compute();\n".repeat(14)}\`\`\``;

it("keeps a waiting message in place while a block of the answer glides in behind it", async () => {
  await using answer = await answerWithWaitingMessages("waiting-in-place", 1);
  const scroller = timelineScroller();
  const scrollTo = scroller.scrollTo.bind(scroller) as (to: ScrollToOptions) => void;
  const moves: Array<{ behavior: ScrollBehavior | undefined; distance: number }> = [];
  using _scrollTo = vi.spyOn(scroller, "scrollTo").mockImplementation(((to: ScrollToOptions) => {
    moves.push({
      behavior: to.behavior,
      distance: Math.abs((to.top ?? scroller.scrollTop) - scroller.scrollTop),
    });
    scrollTo(to);
  }) as typeof scroller.scrollTo);
  await answer.say(CODE_BLOCK);
  // Drawn below the view first, so the answer has a way to go.
  await vi.waitFor(() => expect(answer.frames.some(({ fromEnd }) => fromEnd > 200)).toBe(true));
  await expectSettledAtEnd();
  expect(new Set(answer.frames.map(({ bottom }) => bottom))).toEqual(new Set([answer.rest]));
  // Asked of the browser, because a busy computer can draw the whole glide in a few frames.
  // The list jumps up to 50 pixels when a glide ends beside its target.
  const long = moves.filter(({ distance }) => distance > 50);
  expect(new Set(long.map(({ behavior }) => behavior))).toEqual(new Set(["smooth"]));
});

it("takes a waiting message along when the reader scrolls up from the end", async () => {
  await using answer = await answerWithWaitingMessages("waiting-scrolled", 1);
  timelineScroller().dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
  timelineScroller().scrollTop -= 200;
  await vi.waitFor(() =>
    expect(Math.round(answer.message.getBoundingClientRect().bottom)).toBe(answer.rest + 200),
  );
});

it("lets the end of the chat move along where a theme makes the surface translucent", async () => {
  await using answer = await answerWithWaitingMessages("waiting-translucent", 1);
  const surface = timelineScroller().closest<HTMLElement>(".bg-background")!;
  surface.style.backgroundColor = "rgb(20 40 60 / 50%)";
  // The surface is read when the end or the view changes its size.
  await page.viewport(1280, 780);
  await answer.say(CODE_BLOCK);
  await vi.waitFor(() =>
    expect(Math.max(...answer.frames.map(({ bottom }) => bottom))).toBeGreaterThan(
      answer.rest + 200,
    ),
  );
});

it("lets a tall end of the chat move along, so that it does not cover the answer", async () => {
  await using answer = await answerWithWaitingMessages("waiting-tall", 3);
  await answer.say(CODE_BLOCK);
  await vi.waitFor(() =>
    expect(Math.max(...answer.frames.map(({ bottom }) => bottom))).toBeGreaterThan(
      answer.rest + 200,
    ),
  );
  await expectSettledAtEnd();
  expect(Math.round(answer.message.getBoundingClientRect().bottom)).toBe(answer.rest);
});

it("selecting a side-chat tab focuses that side chat's composer", async () => {
  const parent = threadWithHistory("focus-parent", 1);
  // Side chats stay in the shell while the server trims older settled top-level rows.
  const sideChat = (name: string) => ({
    ...threadWithHistory(name, 1),
    sideChatOf: parent.id,
    olderSettled: true as const,
  });
  const side = sideChat("focus-side");
  const otherSide = sideChat("focus-other-side");
  await page.viewport(1400, 900);
  using _environment = installFakeEnvironment([parent, side, otherSide]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  useRightPanelStore.getState().openSideChat(parentRef, otherSide.id);
  useRightPanelStore.getState().openSideChat(parentRef, side.id);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${parent.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _focus = { [Symbol.dispose]: startWorkspaceFocus() };
  const mainEditor = screen.getByRole("textbox", { name: `Message ${parent.title}`, exact: true });
  const sideEditor = screen.getByRole("textbox", { name: `Message ${side.title}`, exact: true });
  await expect.element(sideEditor).toBeVisible();
  await userEvent.click(mainEditor);
  await userEvent.keyboard("main draft");

  await userEvent.click(screen.getByRole("tab", { name: otherSide.title, exact: true }));
  const otherEditor = screen.getByRole("textbox", {
    name: `Message ${otherSide.title}`,
    exact: true,
  });
  await expect.element(otherEditor).toHaveFocus();
  await userEvent.keyboard("other draft");
  await expect.element(otherEditor).toHaveTextContent("other draft");

  await userEvent.click(screen.getByRole("tab", { name: side.title, exact: true }));
  await expect.element(sideEditor).toHaveFocus();
  await expect.element(mainEditor).toHaveTextContent("main draft");
});

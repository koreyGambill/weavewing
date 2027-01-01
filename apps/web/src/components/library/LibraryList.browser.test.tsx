import {
  type LibraryEntry,
  type LibrarySearchInput,
  type LibrarySearchResult,
  type LinksOccurrencesInput,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  type ThreadId,
  type ThreadMark,
  ThreadMarksError,
  type ThreadWorkspace,
  WS_METHODS,
  XwingEnvironmentId,
} from "@weave/contracts";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { flushSync } from "react-dom";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  answerRpc,
  emitThreadShell,
  ENVIRONMENT_ID,
  type FakeDriver,
  goOffline,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { act } from "../../../test/render";
import { emptyWorkspace, mountApp } from "../ToolSidebar.testkit";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { useToolSidebarStore } from "../../toolSidebarStore";
import {
  librarySearchOf,
  openLibrarySearch,
  resetLibrarySearchForTests,
} from "./librarySearchStore";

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

// Which thread a pull request is looked up from, and which one it opens beside.
const opened = vi.hoisted(() => ({ from: "", beside: "" }));
vi.mock(import("../../lib/openPullRequestLink"), async (original) => ({
  ...(await original()),
  useOpenPrLink: (source, panel) => (event) => {
    event.preventDefault();
    opened.from = `${source?.environmentId} ${source?.threadId}`;
    opened.beside = `${panel?.environmentId} ${panel?.threadId}`;
    return true;
  },
}));

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const PAGE = 50;
const thread = threadWithHistory("library", 1);
const elsewhere = threadWithHistory("library-elsewhere", 1);

const plan = (n: number): LibraryEntry => ({
  key: `artifact:${n}`,
  kind: "artifact",
  title: `Plan ${n}`,
  at: new Date(Date.UTC(2026, 10, 2, 12) - n * 60_000).toISOString(),
  threadId: elsewhere.id,
  threadTitle: "Where the plans were made",
  artifactId: `plan-${n}`,
});

/** A hundred plans in two pages; any typed text answers with one entry named after it. */
const answer = (input: LibrarySearchInput): LibrarySearchResult =>
  input.query !== undefined
    ? {
        entries: [{ ...plan(0), title: `Found ${input.query}` }],
        nextCursor: null,
        reached: null,
        looking: false,
      }
    : {
        entries: Array.from({ length: PAGE }, (_, n) => plan(input.cursor ? PAGE + n : n)),
        nextCursor: input.cursor ? null : "second",
        reached: input.cursor ? null : plan(PAGE - 1).at,
        looking: false,
      };

async function mountSearch(
  respond: (input: LibrarySearchInput) => Effect.Effect<LibrarySearchResult>,
  width = 1280,
  server: true | "older" = true,
) {
  await using fixtures = new AsyncDisposableStack();
  resetLibrarySearchForTests();
  fixtures.defer(resetLibrarySearchForTests);
  // Never within the call, as over a connection: an answer already there is asked for again.
  fixtures.use(
    answerRpc(WS_METHODS.librarySearch, (input: LibrarySearchInput) =>
      Effect.andThen(
        Effect.promise(() => Promise.resolve()),
        Effect.suspend(() => respond(input)),
      ),
    ),
  );
  fixtures.use(
    answerRpc(WS_METHODS.threadWorkspaceGet, (input: { readonly threadId: ThreadId }) =>
      Effect.succeed({
        ...emptyWorkspace,
        threadId: input.threadId,
        artifacts: Array.from({ length: 2 * PAGE }, (_, n) => ({
          id: `plan-${n}`,
          title: `Plan ${n}`,
          format: "markdown" as const,
          versions: [
            {
              version: 1,
              title: `Plan ${n}`,
              format: "markdown" as const,
              content: `The body of plan ${n}`,
              createdAt: plan(n).at,
              answers: {},
              questions: [],
            },
          ],
        })),
      } satisfies ThreadWorkspace),
    ),
  );
  const { stack, screen, router } = await mountApp(
    [thread, elsewhere],
    width,
    undefined,
    undefined,
    undefined,
    server,
  );
  fixtures.use(stack);
  await act(() => openLibrarySearch());
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  return {
    panel,
    results: panel.getByRole("list", { name: "Results" }),
    field: panel.getByRole("searchbox", { name: "Search the Library" }),
    router,
    fixtures: fixtures.move(),
  };
}

const namedFile: LibraryEntry = {
  key: "file:source-guide",
  kind: "file",
  title: "Source guide",
  at: plan(0).at,
  threadId: elsewhere.id,
  threadTitle: elsewhere.title,
  target: "source-guide.md",
};

it.each([1280, 390])(
  "opens a source file and restores the Library search on Back at %i px",
  async (width) => {
    using _metadata = answerRpc(WS_METHODS.filesystemGetMetadata, () =>
      Effect.succeed({ entries: [{ kind: "file" as const }] }),
    );
    const { field, results, fixtures, router } = await mountSearch(
      (input) =>
        Effect.succeed({
          entries: input.query === "guide" ? [namedFile] : [],
          nextCursor: null,
          reached: null,
          looking: false,
        }),
      width,
    );
    await using _app = fixtures;
    await field.fill("guide");
    const result = results.getByRole("link", { name: namedFile.title });
    await expect.element(result).toBeVisible();
    await act(() => (result.element() as HTMLElement).focus());
    await expect.element(result).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("tab", { name: "source-guide.md", exact: true }))
      .toBeVisible();
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${elsewhere.id}`);

    await act(() => router.history.back());
    await expect.element(field).toHaveValue("guide");
    await expect.element(result).toBeVisible();
  },
);

it.each([
  [1280, false],
  [1280, true],
  [390, true],
])(
  "shows a file of this thread beside the Library or in its place at %i px, pinned: %s",
  async (width, isPinned) => {
    using _metadata = answerRpc(WS_METHODS.filesystemGetMetadata, () =>
      Effect.succeed({ entries: [{ kind: "file" as const }] }),
    );
    const file = { ...namedFile, threadId: thread.id, threadTitle: thread.title };
    const { panel, field, results, fixtures, router } = await mountSearch(
      () => Effect.succeed({ entries: [file], nextCursor: null, reached: null, looking: false }),
      width,
    );
    await using _app = fixtures;
    if (isPinned) await act(() => useToolSidebarStore.getState().dispatch({ type: "pin" }));
    await field.fill("guide");
    await userEvent.click(results.getByRole("link", { name: file.title }));
    const tab = page.getByRole("tab", { name: "source-guide.md", exact: true });
    await expect.element(tab).toBeVisible();
    const staysBeside = isPinned && width > 1000;
    if (staysBeside) {
      const tile = tab.element().closest("[data-tile-id], section")!;
      await vi.waitFor(() =>
        expect(tile.getBoundingClientRect().right).toBeLessThanOrEqual(
          panel.element().getBoundingClientRect().left + 1,
        ),
      );
      return;
    }
    await expect.element(panel).not.toBeInTheDocument();
    await act(() => router.history.back());
    await expect.element(field).toHaveValue("guide");
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${thread.id}`);
  },
);

it("explains a missing file and goes to the source conversation", async () => {
  using _metadata = answerRpc(WS_METHODS.filesystemGetMetadata, () =>
    Effect.succeed({ entries: [null] }),
  );
  const { results, fixtures, router } = await mountSearch(() =>
    Effect.succeed({ entries: [namedFile], nextCursor: null, reached: null, looking: false }),
  );
  await using _app = fixtures;
  await userEvent.click(results.getByRole("link", { name: namedFile.title }));
  await expect
    .element(page.getByText("The file is no longer available in the source workspace."))
    .toBeVisible();
  await expect
    .poll(() => router.state.location.pathname)
    .toBe(`/${ENVIRONMENT_ID}/${elsewhere.id}`);
});

it("opens another thread's artifact over the list and comes back to the same place", async () => {
  const { panel, results, field, fixtures } = await mountSearch((input) =>
    Effect.succeed(answer(input)),
  );
  await using _app = fixtures;
  await expect.element(field).toHaveFocus();
  await expect.element(results.getByRole("button", { name: "Plan 0", exact: true })).toBeVisible();

  const list = results.element();
  list.scrollTop = list.scrollHeight;
  // Nearing the end asks for the second page.
  const later = results.getByRole("button", { name: "Plan 70", exact: true });
  await expect.element(later).toBeInTheDocument();
  later.element().scrollIntoView({ block: "center" });
  const place = list.scrollTop;
  expect(place).toBeGreaterThan(0);
  await vi.waitFor(() => expect(list.scrollTop).toBe(place));
  await userEvent.click(later);
  await expect.element(panel.getByText("The body of plan 70")).toBeVisible();

  const back = panel.getByRole("button", { name: "Back to results" });
  await expect.element(back).toHaveFocus();
  await userEvent.click(back);
  await expect.element(later).toHaveFocus();
  await expect.element(later).toBeInViewport();
  expect(results.element().scrollTop).toBeCloseTo(place, -1);
});

/** Reports a place out of view only with the next one in view, as a busy browser does. */
function reportPlacesTogether() {
  const Actual = window.IntersectionObserver;
  vi.stubGlobal(
    "IntersectionObserver",
    class extends Actual {
      constructor(report: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        const waiting: IntersectionObserverEntry[] = [];
        super((entries, observer) => {
          waiting.push(...entries);
          if (entries.some((entry) => entry.isIntersecting)) report(waiting.splice(0), observer);
        }, options);
      }
    },
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  /** Resolves once the places as they are now have been reported. */
  return (element: Element) => new Promise((resolve) => new Actual(resolve).observe(element));
}

it("loads the next page when a busy browser reports the places before and after a scroll at once", async () => {
  const reported = reportPlacesTogether();
  const { results, fixtures } = await mountSearch((input) => Effect.succeed(answer(input)));
  await using _app = fixtures;
  await expect.element(results.getByRole("button", { name: "Plan 0", exact: true })).toBeVisible();
  await reported(results.element());

  const list = results.element();
  list.scrollTop = list.scrollHeight;
  await expect
    .element(results.getByRole("button", { name: "Plan 70", exact: true }))
    .toBeInTheDocument();
});

it("loads a picture's preview when a busy browser reports the places before and after a scroll at once", async () => {
  const reported = reportPlacesTogether();
  // One that loads, since a picture that fails to is taken out again at once.
  const preview = "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=";
  using _asset = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: preview, expiresAt: 0 }),
  );
  const picture: LibraryEntry = {
    key: "picture:last",
    kind: "picture",
    title: "The last picture",
    at: plan(PAGE).at,
    threadId: elsewhere.id,
    threadTitle: elsewhere.title,
    attachmentId: "picture-last" as never,
  };
  const { results, fixtures } = await mountSearch((input) =>
    Effect.succeed({
      ...answer(input),
      entries: [...answer(input).entries, picture],
      nextCursor: null,
    }),
  );
  await using _app = fixtures;
  await expect.element(results.getByRole("button", { name: "Plan 0", exact: true })).toBeVisible();
  await reported(results.element());
  expect(results.element().querySelector("img")).toBeNull();

  const list = results.element();
  list.scrollTop = list.scrollHeight;
  await vi.waitFor(() => expect(list.querySelector("img")?.src).toBe(preview));
});

it("tries a failed preview again when its row or its computer is back, and never by itself", async () => {
  const preview = "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=";
  let isThere = false;
  let addresses = 0;
  using _asset = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.sync(() => ({
      relativeUrl: isThere ? preview : `data:image/gif;base64,gone${++addresses}`,
      expiresAt: 0,
    })),
  );
  const picture: LibraryEntry = {
    key: "picture:first",
    kind: "picture",
    title: "The first picture",
    at: plan(0).at,
    threadId: elsewhere.id,
    threadTitle: elsewhere.title,
    attachmentId: "picture-first" as never,
  };
  let tries = 0;
  const watch = new MutationObserver((changes) => {
    for (const { addedNodes } of changes)
      for (const node of addedNodes) if (node instanceof HTMLImageElement) tries += 1;
  });
  onTestFinished(() => watch.disconnect());
  const { field, results, fixtures } = await mountSearch(({ query, ...all }) =>
    Effect.succeed({
      ...answer(all),
      entries: [...(query === undefined ? [] : [picture]), ...answer(all).entries],
      nextCursor: null,
    }),
  );
  await using _app = fixtures;
  await expect.element(results.getByRole("button", { name: "Plan 0", exact: true })).toBeVisible();
  const list = results.element();
  // The list alone, since project icons ask for addresses too.
  watch.observe(list, { childList: true, subtree: true });
  await field.fill("picture");
  const row = results.getByRole("button", { name: "The first picture" });
  await expect.element(row).toBeVisible();
  const isShown = () =>
    new Promise<boolean>((resolve) =>
      new IntersectionObserver(([place]) => resolve(place!.isIntersecting)).observe(row.element()),
    );
  const failsOnce = async (count: number) => {
    await vi.waitFor(() => {
      expect(tries).toBe(count);
      expect(list.querySelector("img")).toBeNull();
    });
    expect(await isShown()).toBe(true);
    expect(tries).toBe(count);
  };
  await failsOnce(1);

  list.scrollTop = list.scrollHeight;
  expect(await isShown()).toBe(false);
  expect(tries).toBe(1);
  list.scrollTop = 0;
  await failsOnce(2);

  const offline = await goOffline();
  isThere = true;
  offline[Symbol.dispose]();
  await vi.waitFor(() => expect(list.querySelector("img")?.src).toBe(preview));
});

it("keeps the reader's place in a redraw right after a scroll, and starts a new search at the top", async () => {
  const { field, results, fixtures } = await mountSearch(({ query, ...all }) =>
    Effect.succeed({
      ...answer(all),
      entries: answer(all).entries.map((entry) => ({
        ...entry,
        title: query === undefined ? entry.title : `${query} ${entry.title}`,
      })),
      nextCursor: null,
    }),
  );
  await using _app = fixtures;
  await expect.element(results.getByRole("button", { name: "Plan 0", exact: true })).toBeVisible();
  const list = results.element();
  // The browser reports a scroll in the next frame; this redraw comes before it.
  const scrollAndRedraw = (top: number, showsEveryPin: boolean) => {
    list.scrollTop = top;
    flushSync(() => librarySearchOf(null).store.setState({ showsEveryPin }));
    expect(list.scrollTop).toBe(top);
  };
  scrollAndRedraw(600, true);
  await vi.waitFor(() => expect(librarySearchOf(null).store.getState().scrollTop).toBe(600));
  expect(list.scrollTop).toBe(600);
  scrollAndRedraw(900, false);

  await field.fill("new");
  await expect.element(results.getByRole("button", { name: "new Plan 0" })).toBeVisible();
  expect(results.element()).toBe(list);
  expect(list.scrollTop).toBe(0);
});

it("shows only the answer to the text in the field, whichever arrives last", async () => {
  let answerSlow: (result: LibrarySearchResult) => void = () => {};
  const slow = new Promise<LibrarySearchResult>((resolve) => {
    answerSlow = resolve;
  });
  const { panel, results, field, fixtures } = await mountSearch((input) =>
    input.query === "slow" ? Effect.promise(() => slow) : Effect.succeed(answer(input)),
  );
  await using _app = fixtures;
  await expect.element(results.getByRole("button", { name: "Plan 0", exact: true })).toBeVisible();
  await userEvent.fill(field, "slow");
  // The earlier rows stay while the next answer is under way.
  await expect.element(results).toHaveAttribute("aria-busy", "true");
  await expect.element(results.getByRole("button", { name: "Plan 0", exact: true })).toBeVisible();
  await userEvent.fill(field, "quick");
  await expect.element(results.getByRole("button", { name: "Found quick" })).toBeVisible();
  await act(async () => answerSlow(answer({ query: "slow" })));
  await expect.element(results.getByRole("button", { name: "Found quick" })).toBeVisible();
  await expect.element(panel.getByText("Found slow")).not.toBeInTheDocument();
});

it.each([false, true])(
  "sorts in what the server finds later, or says so once the focus is in the list: %s",
  async (focused) => {
    let asked = 0;
    let finish: () => void = () => {};
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { panel, results, fixtures } = await mountSearch(() => {
      asked += 1;
      const looking = asked === 1;
      return Effect.as(looking ? Effect.void : Effect.promise(() => finished), {
        entries: looking ? [plan(1)] : [plan(0), plan(1)],
        nextCursor: null,
        reached: null,
        looking,
      });
    });
    await using _app = fixtures;
    const older = results.getByRole("button", { name: "Plan 1", exact: true });
    const newer = results.getByRole("button", { name: "Plan 0", exact: true });
    await expect.element(older).toBeVisible();
    if (focused) await act(() => (older.element() as HTMLElement).focus());
    const looking = panel.getByText(
      "Still going through your messages and documents, so some things may be missing.",
    );
    await expect.element(looking).toBeVisible();
    await vi.waitFor(() => expect(asked).toBe(2));
    await act(() => finish());
    if (focused) {
      await expect.element(panel.getByText("1 more result has arrived.")).toBeVisible();
      await expect.element(newer).not.toBeInTheDocument();
      await userEvent.click(panel.getByRole("button", { name: "Show", exact: true }));
    }
    await expect.element(newer).toBeVisible();
    await expect.element(panel.getByText("more result", { exact: false })).not.toBeInTheDocument();
    await expect.element(looking).not.toBeInTheDocument();
    expect(asked).toBe(2);
  },
);

it("goes on through empty pages until it finds something, and stops when replaced or closed", async () => {
  const asked: Array<string | undefined> = [];
  let started = 0;
  let stopped = 0;
  const { panel, results, field, fixtures } = await mountSearch((input) => {
    if (input.query === undefined) return Effect.succeed(answer(input));
    if (input.query === "endless") {
      started += 1;
      return Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => (stopped += 1))));
    }
    asked.push(input.cursor);
    const n = Number(input.cursor ?? 0);
    return Effect.succeed({
      entries: n === 3 ? [{ ...plan(9), title: "Found rare" }] : [],
      nextCursor: n === 3 ? null : `${n + 1}`,
      reached: n === 3 ? null : plan(n).at,
      looking: false,
    } satisfies LibrarySearchResult);
  });
  await using _app = fixtures;
  await userEvent.fill(field, "rare");
  await expect.element(results.getByRole("button", { name: "Found rare" })).toBeVisible();
  expect(asked).toEqual([undefined, "1", "2", "3"]);

  await userEvent.fill(field, "endless");
  await vi.waitFor(() => expect(started).toBe(1));
  await userEvent.fill(field, "rare");
  await vi.waitFor(() => expect(stopped).toBe(1));
  // The same words again are a search of their own.
  await expect.element(results).not.toHaveAttribute("aria-busy");

  await userEvent.fill(field, "endless");
  await vi.waitFor(() => expect(started).toBe(2));
  await userEvent.click(panel.getByRole("button", { name: "Close side panel" }));
  await vi.waitFor(() => expect(stopped).toBe(2));
});

const here: LibraryEntry = {
  ...plan(1),
  key: "artifact:here",
  title: "The plan of this thread",
  threadId: thread.id,
  threadTitle: thread.title,
  version: PositiveInt.make(3),
  unansweredQuestions: NonNegativeInt.make(2),
};
const page1 = (entries: ReadonlyArray<LibraryEntry>, questions = 0): LibrarySearchResult => ({
  entries: [...entries],
  nextCursor: null,
  reached: null,
  looking: false,
  unanswered: {
    documents: NonNegativeInt.make(questions === 0 ? 0 : 1),
    questions: NonNegativeInt.make(questions),
  },
});

it("switches between this thread and all, and offers what the others have", async () => {
  const asked: LibrarySearchInput[] = [];
  const { panel, results, field, fixtures } = await mountSearch((input) => {
    asked.push(input);
    const all = input.query === "refund" ? [plan(2), plan(3)] : [here, plan(2)];
    return Effect.succeed(
      page1(
        all.filter((entry) => !input.threadId || (entry === here && input.query === undefined)),
      ),
    );
  });
  await using _app = fixtures;
  const scope = (name: string) => panel.getByRole("button", { name, exact: true });
  // The command that finds something anywhere opens on all threads.
  await expect.element(scope("All threads")).toHaveAttribute("aria-pressed", "true");
  await expect.element(results.getByRole("button", { name: "Plan 2", exact: true })).toBeVisible();
  await expect.element(results.getByText("Where the plans were made").first()).toBeVisible();

  await userEvent.click(scope("This thread"));
  await expect.element(results.getByRole("button", { name: here.title })).toBeVisible();
  await expect
    .element(results.getByRole("button", { name: "Plan 2", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(results.getByText("Version 3")).toBeVisible();
  expect(asked.at(-1)).toMatchObject({ threadId: thread.id, pullRequestsApart: true });

  await field.fill("refund");
  await expect.element(panel.getByText("Nothing in this thread matches “refund”.")).toBeVisible();
  await userEvent.click(panel.getByRole("button", { name: "Show 2 from all threads" }));
  await expect.element(results.getByRole("button", { name: "Plan 3", exact: true })).toBeVisible();
  await expect.element(field).toHaveValue("refund");
});

it("says at the end of this thread's results how many more the others have", async () => {
  const everywhere = [{ ...here, threadId: elsewhere.id }, plan(2), plan(3)];
  let next: string | null = null;
  const asked: LibrarySearchInput[] = [];
  const { panel, results, field, fixtures } = await mountSearch((input) =>
    Effect.sync(() => {
      asked.push(input);
      return input.threadId === undefined
        ? { ...page1(everywhere), nextCursor: next, reached: next && plan(3).at }
        : page1([here]);
    }),
  );
  await using _app = fixtures;
  await userEvent.click(panel.getByRole("button", { name: "This thread", exact: true }));
  await expect.element(results.getByText(here.title)).toBeVisible();
  asked.length = 0;
  await field.fill("plan");
  // The one of this thread is among them.
  await expect
    .element(results.getByRole("button", { name: "2 more in all threads" }))
    .toBeVisible();
  expect(asked.map(({ threadId }) => threadId)).toEqual([thread.id, undefined]);

  // Counting them all would take a request for each page.
  next = "second";
  asked.length = 0;
  await field.fill("the plan");
  const more = results.getByRole("button", { name: "2+ more in all threads" });
  await expect.element(more).toBeVisible();
  expect(asked).toHaveLength(2);
  next = null;
  await userEvent.click(more);
  await expect.element(results.getByText("Plan 3", { exact: true })).toBeVisible();
  await expect.element(field).toHaveValue("the plan");
  await expect.element(results.getByText(/more in all threads/)).not.toBeInTheDocument();
});

it("says nothing about other threads that have no more, or without words", async () => {
  const { panel, results, field, fixtures } = await mountSearch((input) =>
    Effect.succeed(page1(input.query === undefined ? [here, plan(2)] : [here])),
  );
  await using _app = fixtures;
  await userEvent.click(panel.getByRole("button", { name: "This thread", exact: true }));
  await expect.element(results.getByText("Plan 2", { exact: true })).toBeVisible();
  await expect.element(results.getByText(/more in all threads/)).not.toBeInTheDocument();
  await field.fill("plan");
  await expect.element(results.getByText("Plan 2", { exact: true })).not.toBeInTheDocument();
  await expect.element(results.getByText(/more in all threads/)).not.toBeInTheDocument();
});

it("offers the search in all threads when their first page holds only what is listed", async () => {
  const { panel, results, field, fixtures } = await mountSearch((input) =>
    Effect.succeed(
      input.threadId === undefined && input.query !== undefined && input.cursor === undefined
        ? { ...page1([here]), nextCursor: "second", reached: here.at }
        : page1([here]),
    ),
  );
  await using _app = fixtures;
  await userEvent.click(panel.getByRole("button", { name: "This thread", exact: true }));
  await field.fill("plan");
  await expect
    .element(results.getByRole("button", { name: "Search all threads", exact: true }))
    .toBeVisible();
});

it("opens on this thread, and leaves its words behind with the thread", async () => {
  const { panel, field, fixtures, router } = await mountSearch(() => Effect.succeed(page1([here])));
  await using _app = fixtures;
  expect(librarySearchOf("a new tile").store.getState().scope).toBe("thread");
  await userEvent.click(panel.getByRole("button", { name: "This thread", exact: true }));
  await field.fill("plan");
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: elsewhere.id },
    }),
  );
  await act(() =>
    useThreadContextSidebarStore.getState().show("links", { section: "links:everything" }),
  );
  await expect.element(field).toHaveValue("");
  await expect
    .element(panel.getByRole("button", { name: "This thread", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
});

it("filters by kind with counts, and to the documents whose questions wait", async () => {
  const asked: LibrarySearchInput[] = [];
  using _counts = answerRpc(WS_METHODS.libraryCounts, () =>
    Effect.succeed({
      artifact: 2,
      page: 1,
      picture: 0,
      file: 4,
      link: 0,
      "pull-request": 5,
      ticket: 0,
    }),
  );
  const { panel, results, fixtures } = await mountSearch((input) => {
    asked.push(input);
    return Effect.succeed(page1(input.unanswered ? [here] : [here, plan(2)], 2));
  });
  await using _app = fixtures;
  await userEvent.click(panel.getByRole("button", { name: "Kinds: Everything" }));
  const choice = (name: string) => page.getByRole("menuitemcheckbox", { name });
  await expect.element(choice("Documents 3")).toBeVisible();
  await expect.element(choice("Pull requests 5")).toBeVisible();
  // It lists what is related to this thread, so all threads have none.
  await expect.element(choice("Related threads")).not.toBeInTheDocument();
  await userEvent.click(choice("Documents 3"));
  await vi.waitFor(() => expect(asked.at(-1)!.kinds).toEqual(["artifact", "page"]));
  await userEvent.keyboard("{Escape}");

  const waiting = panel.getByRole("button", { name: "2 questions in documents wait for you" });
  await userEvent.click(waiting);
  await expect.element(waiting).toHaveAttribute("aria-pressed", "true");
  await expect.element(results.getByText("2 questions to answer")).toBeInTheDocument();
  await expect
    .element(results.getByRole("button", { name: "Plan 2", exact: true }))
    .not.toBeInTheDocument();
  expect(asked.at(-1)!.unanswered).toBe(true);
  await userEvent.click(waiting);
  await expect.element(results.getByRole("button", { name: "Plan 2", exact: true })).toBeVisible();
});

it("copies every result shown, and keeps a tile's search apart from the panel's", async () => {
  const { panel, results, fixtures } = await mountSearch(() =>
    Effect.succeed(page1([namedFile, { ...namedFile, key: "other", target: "docs/hours.md" }])),
  );
  await using _app = fixtures;
  const written = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  fixtures.defer(() => written.mockRestore());
  await expect.element(results.getByRole("link").first()).toBeVisible();
  await userEvent.click(panel.getByRole("button", { name: "Library options" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Copy the 2 shown" }));
  await vi.waitFor(() =>
    expect(written).toHaveBeenCalledWith(
      "Source guide: source-guide.md\nSource guide: docs/hours.md",
    ),
  );
  expect(librarySearchOf("a tile").store.getState()).toMatchObject({ scope: "thread", rows: [] });
  expect(librarySearchOf(null).store.getState().scope).toBe("all");
});

it("lists what a thread itself holds where its server cannot search it yet", async () => {
  const { panel, results, fixtures } = await mountSearch(
    () => Effect.succeed(page1([plan(2)])),
    1280,
    "older",
  );
  await using _app = fixtures;
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () =>
    Effect.succeed([
      {
        url: "https://example.com/hours",
        name: "Opening hours in January",
        service: "Web",
        timestamp: plan(1).at,
        description: "",
      },
    ] satisfies ThreadMark[]),
  );
  await userEvent.click(panel.getByRole("button", { name: "This thread", exact: true }));
  await expect.element(panel.getByText(/must be updated first/)).toBeVisible();
  await expect
    .element(results.getByRole("link", { name: "Opening hours in January" }))
    .toBeVisible();
});

it("still searches an older server in all threads, and says what it lacks", async () => {
  const asked: LibrarySearchInput[] = [];
  const { panel, results, fixtures } = await mountSearch(
    (input) => {
      asked.push(input);
      return Effect.succeed({
        entries: [plan(2)],
        nextCursor: null,
        reached: null,
        looking: false,
      });
    },
    1280,
    "older",
  );
  await using _app = fixtures;
  await expect
    .element(panel.getByText(/needs an update for tickets, pull requests and counts/))
    .toBeVisible();
  await expect.element(results.getByRole("button", { name: "Plan 2", exact: true })).toBeVisible();
  expect(asked.at(-1)).toEqual({ kinds: ["artifact", "page", "picture", "file", "link"] });
  const before = asked.length;
  await userEvent.click(panel.getByRole("button", { name: "This thread", exact: true }));
  await expect.element(panel.getByText(/must be updated first/)).toBeVisible();
  expect(asked).toHaveLength(before);
});

it("never shows another thread's results under this thread while the answer is under way", async () => {
  let answerThread: () => void = () => {};
  const slow = new Promise<void>((resolve) => {
    answerThread = resolve;
  });
  const { panel, results, fixtures } = await mountSearch((input) =>
    input.threadId === undefined
      ? Effect.succeed(page1([plan(2)]))
      : Effect.as(
          Effect.promise(() => slow),
          page1([here]),
        ),
  );
  await using _app = fixtures;
  const other = results.getByRole("button", { name: "Plan 2", exact: true });
  await expect.element(other).toBeVisible();
  await userEvent.click(panel.getByRole("button", { name: "This thread", exact: true }));
  await expect.element(other).not.toBeInTheDocument();
  await expect.element(panel.getByText("Searching…")).toBeVisible();
  await act(async () => answerThread());
  await expect.element(results.getByRole("button", { name: here.title })).toBeVisible();
});

it.each(["newest", "oldest"])(
  "lets an answered document go on the way back from it, %s first",
  async (order) => {
    let isAnswered = false;
    const { panel, results, fixtures } = await mountSearch(() =>
      Effect.sync(() =>
        isAnswered
          ? page1([])
          : page1([{ ...plan(3), unansweredQuestions: here.unansweredQuestions! }], 2),
      ),
    );
    await using _app = fixtures;
    await act(() => librarySearchOf(null).store.setState({ oldest: order === "oldest" }));
    await userEvent.click(panel.getByRole("button", { name: /questions in documents wait/ }));
    const asking = results.getByRole("button", { name: "Plan 3", exact: true });
    await userEvent.click(asking);
    await expect.element(panel.getByText("The body of plan 3")).toBeVisible();
    isAnswered = true;
    await userEvent.click(panel.getByRole("button", { name: "Back to results" }));
    await expect.element(asking).not.toBeInTheDocument();
    await expect
      .element(panel.getByText("Every question in a document has its answer."))
      .toBeVisible();
  },
);

const endRun = (name: string) =>
  emitThreadShell({
    ...threadWithHistory(name, 2),
    shell: { latestRunCompletedAt: DateTime.makeUnsafe(plan(0).at) },
  });

const menuOf = async (title: string, item: string) => {
  const more = page.getByRole("button", { name: `More for ${title}`, exact: true });
  await act(() => (more.element() as HTMLElement).focus());
  await userEvent.keyboard("{Enter}");
  await page.getByRole("menuitem", { name: item, exact: true }).click();
};

it("says how a pull request stands, and lists every mention under all its addresses", async () => {
  const pullRequest: LibraryEntry = {
    ...plan(1),
    key: "pull-request:github.com/acme/orders#58",
    kind: "pull-request",
    title: "Warn drivers #58",
    target: "https://github.com/acme/orders/pull/58",
    mentions: PositiveInt.make(2),
    linkKeys: ["url:58", "url:58/files"],
    pullRequest: {
      host: "github.com",
      repository: "acme/orders",
      number: PositiveInt.make(58),
      state: "merged",
      headBranch: "warn-drivers",
    },
  };
  const asked: LinksOccurrencesInput[] = [];
  using _mentions = answerRpc(WS_METHODS.linksOccurrences, (input: LinksOccurrencesInput) => {
    asked.push(input);
    return Effect.succeed({
      occurrences: [
        {
          source: {
            threadId: elsewhere.id,
            threadTitle: `Told by ${input.key}`,
            messageId: MessageId.make(input.key),
            runId: null,
            role: "user" as const,
            occurredAt: plan(1).at,
          },
        },
      ],
      nextCursor: null,
      indexing: false,
    });
  });
  const { results, fixtures } = await mountSearch(() => Effect.succeed(page1([pullRequest])));
  await using _app = fixtures;
  await expect.element(results.getByText("Merged", { exact: true })).toBeVisible();
  const mentions = results.getByRole("button", { name: "2 mentions" });
  await userEvent.click(mentions);
  await expect
    .element(results.getByRole("link", { name: "Told by url:58", exact: true }))
    .toBeVisible();
  await expect.element(results.getByRole("link", { name: "Told by url:58/files" })).toBeVisible();
  expect(new Set(asked.map(({ scope, key }) => `${scope._tag} ${key}`))).toEqual(
    new Set(["all url:58", "all url:58/files"]),
  );
  await userEvent.click(mentions);
  await expect
    .element(results.getByRole("link", { name: "Told by url:58", exact: true }))
    .not.toBeInTheDocument();

  const written = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  fixtures.defer(() => written.mockRestore());
  await menuOf("Warn drivers #58", "Copy branch");
  await vi.waitFor(() => expect(written).toHaveBeenLastCalledWith("warn-drivers"));
  await menuOf("Warn drivers #58", "Copy acme/orders#58");
  await vi.waitFor(() => expect(written).toHaveBeenLastCalledWith("acme/orders#58"));
});

it("leaves a narrow row of all threads to its thread's name, and names the folder with more room", async () => {
  const file = { ...namedFile, target: "docs/guides/source-guide.md" };
  const { panel, results, fixtures } = await mountSearch(() => Effect.succeed(page1([file])));
  await using _app = fixtures;
  const folder = results.getByText("docs/guides", { exact: true });
  await expect.element(results.getByText(elsewhere.title)).toBeVisible();
  await expect.element(folder).not.toBeVisible();
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 480 }));
  await expect.element(folder).toBeVisible();
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 300 }));
  await userEvent.click(panel.getByRole("button", { name: "This thread", exact: true }));
  await expect.element(folder).toBeVisible();
});

it("copies a document's text, and a file's path with its lines", async () => {
  using _link = answerRpc(WS_METHODS.sourceControlFileLink, () =>
    Effect.succeed({ _tag: "Unavailable" as const, reason: "not-repository" as const }),
  );
  const file: LibraryEntry = {
    ...namedFile,
    range: { line: PositiveInt.make(12), endLine: PositiveInt.make(20) },
  };
  const { results, fixtures } = await mountSearch(() => Effect.succeed(page1([plan(4), file])));
  await using _app = fixtures;
  const written = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  fixtures.defer(() => written.mockRestore());
  await expect.element(results.getByText("L12–20")).toBeVisible();
  // The icon of a Markdown file, not of any file.
  await vi.waitFor(() =>
    expect(results.element().querySelector("[data-icon-token]")).toHaveAttribute(
      "data-icon-token",
      "markdown",
    ),
  );
  await menuOf("Plan 4", "Copy content");
  await vi.waitFor(() => expect(written).toHaveBeenLastCalledWith("The body of plan 4"));
  await menuOf("Plan 4", "Copy ID");
  await vi.waitFor(() => expect(written).toHaveBeenLastCalledWith("plan-4"));
  await menuOf(file.title, "Copy path and lines");
  await vi.waitFor(() => expect(written).toHaveBeenLastCalledWith("source-guide.md:12–20"));
  // What its Git host could do is said once, not on four grey lines.
  const more = page.getByRole("button", { name: `More for ${file.title}` });
  await act(() => (more.element() as HTMLElement).focus());
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Not in a Git repository with a remote")).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: /Open on/ })).not.toBeInTheDocument();
});

it("limits the list to a time range, says so, and takes custom days", async () => {
  const asked: LibrarySearchInput[] = [];
  const dated = (title: string, day: string): LibraryEntry => ({
    ...plan(1),
    key: title,
    title,
    at: new Date(`${day}T12:00:00`).toISOString(),
  });
  const all = [dated("On the third", "2026-11-03"), dated("On the first", "2026-11-01")];
  const { panel, results, fixtures } = await mountSearch((input) => {
    asked.push(input);
    return Effect.succeed(
      page1(
        all.filter(
          ({ at }) =>
            (input.since === undefined || at >= input.since) &&
            (input.until === undefined || at < input.until),
        ),
      ),
    );
  });
  await using _app = fixtures;
  const third = results.getByRole("button", { name: "On the third" });
  const first = results.getByRole("button", { name: "On the first" });
  const choose = async (name: string) => {
    await userEvent.click(panel.getByRole("button", { name: "Library options" }));
    await userEvent.click(page.getByRole("menuitemradio", { name }));
    await userEvent.keyboard("{Escape}");
  };
  const range = panel.getByRole("group", { name: "Time range" });
  const since = async (name: string) => {
    const before = asked.length;
    await choose(name);
    await expect.element(range.getByText(name)).toBeVisible();
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(before), { timeout: 5_000 });
    return Date.parse(asked.at(-1)!.since!);
  };
  const [month, week] = [await since("Last 30 days"), await since("Last 7 days")];
  expect(Math.round((week - month) / 86_400_000)).toBe(23);
  await choose("Custom range");
  await range.getByLabelText("From").fill("2026-11-02");
  await range.getByLabelText("Until").fill("2026-11-03");
  await vi.waitFor(() =>
    expect(asked.at(-1)).toMatchObject({
      since: new Date("2026-11-02T00:00:00").toISOString(),
      until: new Date("2026-11-04T00:00:00").toISOString(),
    }),
  );
  await expect.element(third).toBeVisible();
  await expect.element(first).not.toBeInTheDocument();
  // A range that ends before it starts holds nothing, and asks for nothing.
  const before = asked.length;
  await range.getByLabelText("Until").fill("2026-10-01");
  await expect.element(range.getByText("The range ends before it starts")).toBeVisible();
  await expect.element(third).not.toBeInTheDocument();
  await userEvent.click(panel.getByRole("button", { name: "Library options" }));
  await expect
    .element(page.getByRole("menuitem", { name: /^Copy the/ }))
    .toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard("{Escape}");
  expect(asked).toHaveLength(before);
  await range.getByLabelText("Until").fill("2026-11-03");
  await expect.element(third).toBeVisible();
  await userEvent.click(range.getByRole("button", { name: "Show all time" }));
  await vi.waitFor(() => expect(asked.at(-1)!.since).toBeUndefined());
  await expect.element(range).not.toBeInTheDocument();
});

it("counts the last day back from a later search, not from when it was chosen", async () => {
  const asked: LibrarySearchInput[] = [];
  const { panel, field, fixtures } = await mountSearch((input) => {
    asked.push(input);
    return Effect.succeed(page1([plan(0)]));
  });
  await using _app = fixtures;
  const chosenAt = Date.UTC(2026, 11, 9, 12);
  using clock = vi.spyOn(Date, "now").mockReturnValue(chosenAt);
  await userEvent.click(panel.getByRole("button", { name: "Library options" }));
  await userEvent.click(page.getByRole("menuitemradio", { name: "Last day" }));
  await userEvent.keyboard("{Escape}");
  const day = 86_400_000;
  const askedDaysBack = (now: number) =>
    Math.round((now - Date.parse(asked.at(-1)!.since ?? "")) / day);
  await vi.waitFor(() => expect(askedDaysBack(chosenAt)).toBe(1));
  const { since } = asked.at(-1)!;
  // A moment later the pages still belong to the same search.
  await userEvent.fill(field, "plan");
  await vi.waitFor(() => expect(asked.at(-1)).toMatchObject({ query: "plan", since }));

  const later = chosenAt + 3 * day;
  clock.mockReturnValue(later);
  await userEvent.fill(field, "plans");
  await vi.waitFor(() => expect(asked.at(-1)!.query).toBe("plans"));
  expect(askedDaysBack(later)).toBe(1);
});

it("looks again when a run ends, and moves no row", async () => {
  const link: LibraryEntry = {
    ...here,
    key: "url:hours",
    kind: "link",
    title: "example.com/hours",
    target: "https://example.com/hours",
  };
  let name = "Opening hours";
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () =>
    Effect.sync(() => [
      { url: link.target!, name, service: "Web", timestamp: plan(1).at, description: "" },
    ]),
  );
  const newer = { ...here, key: "artifact:newer", title: "A newer plan", at: plan(0).at };
  let entries = [link, here];
  let questions = 0;
  const { panel, results, fixtures } = await mountSearch(() =>
    Effect.sync(() => page1(entries, questions)),
  );
  await using _app = fixtures;
  await userEvent.click(panel.getByRole("button", { name: "This thread", exact: true }));
  const row = results.getByRole("link", { name: "Opening hours", exact: true });
  await expect.element(row).toBeVisible();
  await act(() => (row.element() as HTMLElement).focus());
  const { top } = row.element().getBoundingClientRect();

  name = "Opening hours in January";
  entries = [newer, link, here];
  questions = 2;
  await endRun("library");
  await expect.element(panel.getByText("1 more result has arrived.")).toBeVisible();
  const renamed = results.getByRole("link", { name: "Opening hours in January" });
  await expect.element(renamed).toBeVisible();
  expect(renamed.element().getBoundingClientRect().top).toBe(top);
  await userEvent.click(panel.getByRole("button", { name: "Show", exact: true }));
  await expect.element(results.getByRole("button", { name: "A newer plan" })).toBeVisible();
  await expect.element(panel.getByText("2 questions in documents wait for you")).toBeVisible();
});

it("looks again in all threads when a run ends in another one", async () => {
  let entries = [plan(1)];
  const { panel, results, fixtures } = await mountSearch(() => Effect.sync(() => page1(entries)));
  await using _app = fixtures;
  const row = results.getByRole("button", { name: "Plan 1", exact: true });
  await expect.element(row).toBeVisible();
  await act(() => (row.element() as HTMLElement).focus());
  entries = [plan(0), plan(1)];
  await endRun("library-elsewhere");
  await expect.element(panel.getByText("1 more result has arrived.")).toBeVisible();
});

it("says that a thread's own links could not be read, and reads them again", async () => {
  let isBroken = true;
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () =>
    Effect.suspend(() =>
      isBroken
        ? Effect.fail(new ThreadMarksError({ message: "The marks are unreadable." }))
        : Effect.succeed([]),
    ),
  );
  const { panel, fixtures } = await mountSearch(() => Effect.succeed(page1([here])));
  await using _app = fixtures;
  await userEvent.click(panel.getByRole("button", { name: "This thread", exact: true }));
  const told = panel.getByText("Could not load this thread's own links.");
  await expect.element(told).toBeVisible();
  isBroken = false;
  await userEvent.click(panel.getByRole("button", { name: "Retry" }));
  await expect.element(told).not.toBeInTheDocument();
});

it("calls a link what the agent named it, and lists the thread's environments", async () => {
  const link: LibraryEntry = {
    ...here,
    key: "url:hours",
    kind: "link",
    title: "example.com/hours",
    target: "https://example.com/hours",
  };
  const { panel, results, fixtures } = await mountSearch(() => Effect.succeed(page1([link])));
  await using _app = fixtures;
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () =>
    Effect.succeed([
      {
        url: "https://example.com/hours",
        name: "Opening hours in January",
        service: "Web",
        timestamp: plan(1).at,
        description: "When each shop opens",
      },
      {
        url: "xwing-environment:0000abcd",
        name: "The orders environment",
        service: "Xwing",
        timestamp: plan(2).at,
        description: "",
        link: {
          type: "xwing_environment" as const,
          xwingEnvironmentId: XwingEnvironmentId.make("0000abcd"),
        },
      },
    ] satisfies ThreadMark[]),
  );
  await expect.element(results.getByRole("link", { name: "example.com/hours" })).toBeVisible();
  await userEvent.click(panel.getByRole("button", { name: "This thread", exact: true }));
  await expect
    .element(results.getByRole("link", { name: "Opening hours in January" }))
    .toBeVisible();
  await expect.element(results.getByText("When each shop opens")).toBeVisible();
  await expect.element(results.getByText("example.com", { exact: true })).toBeVisible();
  await userEvent.click(results.getByRole("button", { name: "The orders environment" }));
  await vi.waitFor(() => expect(useToolSidebarStore.getState().view).toBe("work-map"));
});

it("looks a pull request up on the computer it was found on, and opens it beside this thread", async () => {
  const url = "https://gitlab.com/acme/orders/-/merge_requests/12";
  const found: LibraryEntry = {
    ...plan(1),
    key: "mr",
    kind: "pull-request",
    title: "Lock orders",
    target: url,
  };
  const { results, fixtures } = await mountSearch(() => Effect.succeed(page1([found])));
  await using _app = fixtures;
  await userEvent.click(results.getByRole("link", { name: "Lock orders" }));
  expect(opened).toEqual({
    from: `${ENVIRONMENT_ID} ${elsewhere.id}`,
    beside: `${ENVIRONMENT_ID} ${thread.id}`,
  });
});

it("lists a merge request once that the thread links and a message names by another page", async () => {
  const url = "https://gitlab.com/Acme/orders/-/merge_requests/12";
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () =>
    Effect.succeed([
      { url, name: "Lock orders", service: "Web", timestamp: plan(1).at, description: "" },
    ] satisfies ThreadMark[]),
  );
  const found: LibraryEntry = {
    ...here,
    key: "pull-request:gitlab.com/acme/orders#12",
    kind: "pull-request",
    title: "orders#12",
    target: `${url}/diffs`,
    pullRequest: { host: "gitlab.com", repository: "acme/orders", number: PositiveInt.make(12) },
  };
  const { panel, results, fixtures } = await mountSearch(() => Effect.succeed(page1([found])));
  await using _app = fixtures;
  await userEvent.click(panel.getByRole("button", { name: "This thread", exact: true }));
  await expect.element(results.getByRole("link", { name: "Lock orders" })).toBeVisible();
  expect(results.getByRole("listitem").elements()).toHaveLength(1);
});

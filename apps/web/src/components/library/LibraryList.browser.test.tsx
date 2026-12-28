import {
  type LibraryEntry,
  type LibrarySearchInput,
  type LibrarySearchResult,
  NonNegativeInt,
  PositiveInt,
  type ThreadId,
  type ThreadWorkspace,
  WS_METHODS,
} from "@weave/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  answerRpc,
  ENVIRONMENT_ID,
  type FakeDriver,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { act } from "../../../test/render";
import { emptyWorkspace, mountApp } from "../ToolSidebar.testkit";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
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

it("explains a missing file and shows the source conversation", async () => {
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
  await expect.element(page.getByRole("tab", { name: elsewhere.title })).toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${thread.id}`);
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
  await userEvent.click(panel.getByRole("tab", { name: "Links", exact: true }).first());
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
  await vi.waitFor(() => expect(written).toHaveBeenCalledWith("source-guide.md\ndocs/hours.md"));
  expect(librarySearchOf("a tile").store.getState()).toMatchObject({ scope: "thread", rows: [] });
  expect(librarySearchOf(null).store.getState().scope).toBe("all");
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

it("lets an answered document go when the reader comes back from it", async () => {
  let isAnswered = false;
  const { panel, results, fixtures } = await mountSearch(() =>
    Effect.sync(() =>
      isAnswered
        ? page1([])
        : page1([{ ...plan(3), unansweredQuestions: here.unansweredQuestions! }], 2),
    ),
  );
  await using _app = fixtures;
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
});

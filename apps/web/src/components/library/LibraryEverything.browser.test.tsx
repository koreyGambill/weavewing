import {
  type LibraryEntry,
  type LibrarySearchInput,
  type LibrarySearchResult,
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
import { openLibrarySearch, resetLibrarySearchForTests } from "./librarySearchStore";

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
  const { stack, screen, router } = await mountApp([thread, elsewhere], width);
  fixtures.use(stack);
  await act(() => openLibrarySearch());
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  return {
    panel,
    results: panel.getByRole("list", { name: "Results" }),
    field: panel.getByRole("searchbox", { name: "Search everything agents made" }),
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

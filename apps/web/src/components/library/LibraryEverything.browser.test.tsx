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
import { userEvent } from "vite-plus/test/browser";

import { answerRpc, type FakeDriver, threadWithHistory } from "../../../test/fakeEnvironment";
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

const PAGE = 30;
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

/** Sixty plans in two pages; any typed text answers with one entry named after it. */
const answer = (input: LibrarySearchInput): LibrarySearchResult =>
  input.query !== undefined
    ? {
        entries: [{ ...plan(0), title: `Found ${input.query}` }],
        nextCursor: null,
        indexing: false,
      }
    : {
        entries: Array.from({ length: PAGE }, (_, n) => plan(input.cursor ? PAGE + n : n)),
        nextCursor: input.cursor ? null : "second",
        indexing: false,
      };

async function mountSearch(respond: (input: LibrarySearchInput) => unknown) {
  await using fixtures = new AsyncDisposableStack();
  resetLibrarySearchForTests();
  fixtures.defer(resetLibrarySearchForTests);
  fixtures.use(answerRpc(WS_METHODS.librarySearch, respond as (input: never) => unknown));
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
  const { stack, screen } = await mountApp([thread, elsewhere], 1280);
  fixtures.use(stack);
  await act(() => openLibrarySearch());
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  return {
    panel,
    results: panel.getByRole("list", { name: "Results" }),
    field: panel.getByRole("searchbox", { name: "Search everything agents made" }),
    fixtures: fixtures.move(),
  };
}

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
  const later = results.getByRole("button", { name: "Plan 40", exact: true });
  await expect.element(later).toBeInTheDocument();
  later.element().scrollIntoView({ block: "center" });
  const place = list.scrollTop;
  expect(place).toBeGreaterThan(0);
  await vi.waitFor(() => expect(list.scrollTop).toBe(place));
  await userEvent.click(later);
  await expect.element(panel.getByText("The body of plan 40")).toBeVisible();

  await userEvent.click(panel.getByRole("button", { name: "Back to results" }));
  await expect.element(later).toBeInViewport();
  expect(results.element().scrollTop).toBeCloseTo(place, -1);
});

it("shows only the answer to the text in the field, whichever arrives last", async () => {
  const slow = Promise.withResolvers<LibrarySearchResult>();
  const { panel, results, field, fixtures } = await mountSearch((input) =>
    input.query === "slow" ? Effect.promise(() => slow.promise) : Effect.succeed(answer(input)),
  );
  await using _app = fixtures;
  await expect.element(results.getByRole("button", { name: "Plan 0", exact: true })).toBeVisible();
  await userEvent.fill(field, "slow");
  // The earlier rows stay while the next answer is under way.
  await expect.element(results).toHaveAttribute("aria-busy", "true");
  await expect.element(results.getByRole("button", { name: "Plan 0", exact: true })).toBeVisible();
  await userEvent.fill(field, "quick");
  await expect.element(results.getByRole("button", { name: "Found quick" })).toBeVisible();
  await act(async () => slow.resolve(answer({ query: "slow" })));
  await expect.element(results.getByRole("button", { name: "Found quick" })).toBeVisible();
  await expect.element(panel.getByText("Found slow")).not.toBeInTheDocument();
});

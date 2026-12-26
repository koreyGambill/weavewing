import { EnvironmentId, type LibrarySearchResult, ThreadId } from "@weave/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const requests: Array<{
  readonly environmentId: string;
  readonly cursor: string | undefined;
  readonly answer: (result: LibrarySearchResult) => void;
  readonly fail: () => void;
}> = [];

vi.mock("@weave/client-runtime/state/runtime", async (original) => ({
  ...(await original<object>()),
  executeAtomQuery: (
    _registry: unknown,
    target: { readonly environmentId: string; readonly input: { readonly cursor?: string } },
  ) =>
    new Promise((resolve) => {
      requests.push({
        environmentId: target.environmentId,
        cursor: target.input.cursor,
        answer: (value) => resolve({ _tag: "Success", value }),
        fail: () => resolve({ _tag: "Failure" }),
      });
    }),
}));
// A list this short is full after two pages.
vi.mock("@weave/client-runtime/state/library", async (original) => ({
  ...(await original<object>()),
  LIBRARY_PAGE_ROWS: 4,
}));
vi.mock("../../state/orchestration", () => ({
  orchestrationEnvironment: { librarySearch: (target: unknown) => target },
}));

import {
  holdLibraryRows,
  loadMoreLibrary,
  refreshLibrary,
  resetLibrarySearchForTests,
  retryLibrary,
  searchLibrary,
  showLateLibraryRows,
  stopLibrarySearch,
  useLibrarySearchStore,
} from "./librarySearchStore";

const desk = EnvironmentId.make("desk");
const laptop = EnvironmentId.make("laptop");

const answer = async (
  environmentId: string,
  minutes: ReadonlyArray<number>,
  nextCursor: string | null = null,
) => {
  const index = requests.findIndex((request) => request.environmentId === environmentId);
  const [request] = requests.splice(index, 1);
  request!.answer({
    entries: minutes.map((minute) => ({
      key: `${minute}`,
      kind: "file",
      title: `${minute}`,
      at: `2026-11-02T10:${minute}:00.000Z`,
      threadId: ThreadId.make("thread"),
      threadTitle: "Thread",
    })),
    nextCursor,
    reached: nextCursor === null ? null : `2026-11-02T10:${minutes.at(-1)}:00.000Z`,
    looking: false,
  });
  await vi.advanceTimersByTimeAsync(0);
};
const shown = () => {
  const { rows, late } = useLibrarySearchStore.getState();
  return { rows: rows.map(({ key }) => key), late };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  requests.length = 0;
  resetLibrarySearchForTests();
  searchLibrary("", "all", [desk, laptop]);
});

afterEach(() => {
  resetLibrarySearchForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows the first rows once every computer answered, or after 300 ms", async () => {
  await answer(desk, [40]);
  await vi.advanceTimersByTimeAsync(299);
  expect(shown()).toEqual({ rows: [], late: 0 });
  await vi.advanceTimersByTimeAsync(1);
  expect(shown()).toEqual({ rows: ["40"], late: 0 });

  searchLibrary("other", "all", [desk, laptop]);
  requests.splice(0, 1);
  await answer(desk, [30]);
  await answer(laptop, [35]);
  expect(shown()).toEqual({ rows: ["35", "30"], late: 0 });
});

it("sorts a slower computer's rows in for two seconds after the first ones", async () => {
  await vi.advanceTimersByTimeAsync(1_000);
  await answer(desk, [40, 20]);
  await vi.advanceTimersByTimeAsync(1_999);
  await answer(laptop, [50, 30]);
  expect(shown()).toEqual({ rows: ["50", "40", "30", "20"], late: 0 });
});

it("shows what was made since when the list opens again", async () => {
  await answer(desk, [40, 20]);
  await answer(laptop, [30]);
  stopLibrarySearch();
  searchLibrary("", "all", [desk, laptop]);
  // What was here shows at once, without waiting.
  expect(shown()).toEqual({ rows: ["40", "30", "20"], late: 0 });
  await answer(desk, [50, 40, 20]);
  await answer(laptop, [30]);
  expect(shown()).toEqual({ rows: ["50", "40", "30", "20"], late: 0 });
  expect(requests).toEqual([]);
});

it("keeps the reader's place when the list opens again, and counts what was made since", async () => {
  await answer(desk, [40, 20]);
  await answer(laptop, [30]);
  useLibrarySearchStore.setState({ scrollTop: 120 });
  stopLibrarySearch();
  searchLibrary("", "all", [desk, laptop]);
  await answer(desk, [50, 40, 20]);
  await answer(laptop, [30]);
  expect(shown()).toEqual({ rows: ["40", "30", "20"], late: 1 });
});

it("asks each computer once more on a refresh, and not twice at the same time", async () => {
  await answer(desk, [40]);
  await answer(laptop, [30]);
  await vi.advanceTimersByTimeAsync(2_000);
  refreshLibrary();
  refreshLibrary();
  expect(requests).toHaveLength(2);
  await answer(desk, [50, 40]);
  await answer(laptop, [30]);
  expect(shown()).toEqual({ rows: ["40", "30"], late: 1 });
});

const askedFor = () => requests.map(({ cursor }) => cursor ?? "newest");

/** Two of three pages are here and fill the list, which then opens again. */
async function openAgainWithTwoPages(scrollTop = 0) {
  resetLibrarySearchForTests();
  requests.length = 0;
  searchLibrary("", "all", [desk]);
  await answer(desk, [50, 40], "page 2");
  await answer(desk, [30, 20], "page 3");
  expect(askedFor()).toEqual([]);
  await vi.advanceTimersByTimeAsync(2_000);
  useLibrarySearchStore.setState({ scrollTop });
  stopLibrarySearch();
  searchLibrary("", "all", [desk]);
  expect(shown()).toEqual({ rows: ["50", "40", "30", "20"], late: 0 });
  expect(askedFor()).toEqual(["newest"]);
}

it("goes on after the pages already here when the newest one meets them", async () => {
  await openAgainWithTwoPages();
  await answer(desk, [55, 50], "newer page 2");
  expect(shown().rows).toEqual(["55", "50", "40", "30", "20"]);
  loadMoreLibrary();
  expect(askedFor()).toEqual(["page 3"]);
  await answer(desk, [15, 10]);
  expect(shown().rows).toEqual(["55", "50", "40", "30", "20", "15", "10"]);
  expect(askedFor()).toEqual([]);
});

it("starts over when more was made since than the newest page holds", async () => {
  await openAgainWithTwoPages();
  await answer(desk, [59, 58], "after 58");
  // Rows from before would hide that something between is missing.
  expect(shown().rows).toEqual(["59", "58"]);
  expect(askedFor()).toEqual(["after 58"]);
  await answer(desk, [57, 50], "after 50");
  expect(shown().rows).toEqual(["59", "58", "57", "50"]);
});

it("starts over only on request while the reader is further down", async () => {
  await openAgainWithTwoPages(120);
  await answer(desk, [59, 58], "after 58");
  expect(shown()).toEqual({ rows: ["50", "40", "30", "20"], late: 2 });
  showLateLibraryRows();
  expect(shown()).toEqual({ rows: ["59", "58"], late: 0 });
  expect(askedFor()).toEqual(["after 58"]);
});

it("asks for the newest again when a refresh failed", async () => {
  await openAgainWithTwoPages();
  requests.splice(0, 1)[0]!.fail();
  await vi.advanceTimersByTimeAsync(0);
  expect(useLibrarySearchStore.getState().sources.get(desk)?.status).toBe("failed");
  retryLibrary();
  expect(askedFor()).toEqual(["newest"]);
  await answer(desk, [55, 50], "newer page 2");
  expect(shown().rows).toEqual(["55", "50", "40", "30", "20"]);
  expect(useLibrarySearchStore.getState().sources.get(desk)?.status).toBe("idle");
});

it("asks for the newest before older pages when the list opens again unfilled", async () => {
  resetLibrarySearchForTests();
  requests.length = 0;
  searchLibrary("", "all", [desk]);
  await answer(desk, [50, 40], "page 2");
  stopLibrarySearch();
  requests.length = 0;
  searchLibrary("", "all", [desk]);
  expect(askedFor()).toEqual(["newest"]);
  await answer(desk, [55, 50], "newer page 2");
  expect(shown().rows).toEqual(["55", "50", "40"]);
  expect(askedFor()).toEqual(["page 2"]);
});

it.each(["two seconds are over", "the reader touched the list"])(
  "only counts them once %s",
  async (reason) => {
    await answer(desk, [40, 20]);
    await vi.advanceTimersByTimeAsync(300);
    if (reason === "the reader touched the list") holdLibraryRows();
    else await vi.advanceTimersByTimeAsync(2_000);
    await answer(laptop, [50, 30, 10]);
    expect(shown()).toEqual({ rows: ["40", "20", "10"], late: 2 });
  },
);

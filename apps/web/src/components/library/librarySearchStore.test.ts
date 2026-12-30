import {
  EnvironmentId,
  type LibrarySearchInput,
  type LibrarySearchResult,
  ThreadId,
} from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const requests: Array<{
  readonly environmentId: string;
  readonly cursor: string | undefined;
  readonly input: LibrarySearchInput;
  readonly answer: (result: LibrarySearchResult) => void;
  readonly fail: () => void;
}> = [];

vi.mock("@weave/client-runtime/state/runtime", async (original) => ({
  ...(await original<object>()),
  executeAtomQuery: (
    _registry: unknown,
    target: { readonly environmentId: string; readonly input: LibrarySearchInput },
  ) =>
    new Promise((resolve) => {
      requests.push({
        environmentId: target.environmentId,
        cursor: target.input.cursor,
        input: target.input,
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
  createLibrarySearch,
  type LibraryQuestion,
  librarySearchOf,
  olderInput,
  resetLibrarySearchForTests,
} from "./librarySearchStore";

const library = createLibrarySearch();
const { store } = library;
const everything: LibraryQuestion = {
  text: "",
  kinds: ["file"],
  thread: null,
  oldest: false,
  unanswered: false,
  bounds: {},
};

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
  const { rows, late } = store.getState();
  return { rows: rows.map(({ key }) => key), late };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  requests.length = 0;
  library.reset();
  library.search(everything, [desk, laptop]);
});

afterEach(() => {
  library.reset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows the first rows once every computer answered, or after 300 ms", async () => {
  await answer(desk, [40]);
  await vi.advanceTimersByTimeAsync(299);
  expect(shown()).toEqual({ rows: [], late: 0 });
  await vi.advanceTimersByTimeAsync(1);
  expect(shown()).toEqual({ rows: ["40"], late: 0 });

  library.search({ ...everything, text: "other" }, [desk, laptop]);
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
  library.stop();
  library.search(everything, [desk, laptop]);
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
  store.setState({ scrollTop: 120 });
  library.stop();
  library.search(everything, [desk, laptop]);
  await answer(desk, [50, 40, 20]);
  await answer(laptop, [30]);
  expect(shown()).toEqual({ rows: ["40", "30", "20"], late: 1 });
});

it("asks each computer once more on a refresh, and not twice at the same time", async () => {
  await answer(desk, [40]);
  await answer(laptop, [30]);
  await vi.advanceTimersByTimeAsync(2_000);
  library.refresh();
  library.refresh();
  expect(requests).toHaveLength(2);
  await answer(desk, [50, 40]);
  await answer(laptop, [30]);
  expect(shown()).toEqual({ rows: ["40", "30"], late: 1 });
});

const askedFor = () => requests.map(({ cursor }) => cursor ?? "newest");

/** Two of three pages are here and fill the list, which then opens again. */
async function openAgainWithTwoPages(scrollTop = 0) {
  library.reset();
  requests.length = 0;
  library.search(everything, [desk]);
  await answer(desk, [50, 40], "page 2");
  await answer(desk, [30, 20], "page 3");
  expect(askedFor()).toEqual([]);
  await vi.advanceTimersByTimeAsync(2_000);
  store.setState({ scrollTop });
  library.stop();
  library.search(everything, [desk]);
  expect(shown()).toEqual({ rows: ["50", "40", "30", "20"], late: 0 });
  expect(askedFor()).toEqual(["newest"]);
}

it("goes on after the pages already here when the newest one meets them", async () => {
  await openAgainWithTwoPages();
  await answer(desk, [55, 50], "newer page 2");
  expect(shown().rows).toEqual(["55", "50", "40", "30", "20"]);
  library.loadMore();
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
  library.showLate();
  expect(shown()).toEqual({ rows: ["59", "58"], late: 0 });
  expect(askedFor()).toEqual(["after 58"]);
});

it("asks for the newest again when a refresh failed", async () => {
  await openAgainWithTwoPages();
  requests.splice(0, 1)[0]!.fail();
  await vi.advanceTimersByTimeAsync(0);
  expect(store.getState().sources.get(desk)?.status).toBe("failed");
  library.retry();
  expect(askedFor()).toEqual(["newest"]);
  await answer(desk, [55, 50], "newer page 2");
  expect(shown().rows).toEqual(["55", "50", "40", "30", "20"]);
  expect(store.getState().sources.get(desk)?.status).toBe("idle");
});

it("asks for the newest before older pages when the list opens again unfilled", async () => {
  library.reset();
  requests.length = 0;
  library.search(everything, [desk]);
  await answer(desk, [50, 40], "page 2");
  library.stop();
  requests.length = 0;
  library.search(everything, [desk]);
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
    if (reason === "the reader touched the list") library.hold();
    else await vi.advanceTimersByTimeAsync(2_000);
    await answer(laptop, [50, 30, 10]);
    expect(shown()).toEqual({ rows: ["40", "20", "10"], late: 2 });
  },
);

it("keeps what an offline computer had, goes on with the others, and asks again once it is back", async () => {
  await answer(desk, [40, 20], "desk page 2");
  library.search(everything, [laptop], [desk]);
  await answer(laptop, [50, 30]);
  // Its next page may hold more, which must not hold up the rest.
  expect(shown().rows).toEqual(["50", "40", "30", "20"]);
  expect(requests).toEqual([]);
  library.search(everything, [desk, laptop]);
  expect(requests.map(({ environmentId, cursor }) => [environmentId, cursor])).toEqual([
    ["desk", undefined],
  ]);
  await answer(desk, [55, 40], "desk page 2");
  expect(shown().rows).toEqual(["55", "50", "40", "30", "20"]);
});

it("lists the oldest first, page after page, and does not look for newer things", async () => {
  library.search({ ...everything, oldest: true }, [desk, laptop]);
  requests.splice(0, 2);
  await answer(desk, [10, 30], "page 2");
  await answer(laptop, [20, 40]);
  // What comes after 30 could still be on the first computer's next page.
  expect(shown().rows).toEqual(["10", "20", "30"]);
  await answer(desk, [35, 50]);
  expect(shown().rows).toEqual(["10", "20", "30", "35", "40", "50"]);
  library.refresh();
  expect(requests).toEqual([]);
});

it("asks an older server only for what it knows, and lists its answer with the others", async () => {
  requests.length = 0;
  const question: LibraryQuestion = { ...everything, text: "plan", kinds: ["link", "ticket"] };
  library.search(question, [desk, laptop], [], [laptop]);
  expect(requests.map(({ input }) => input)).toEqual([
    { query: "plan", kinds: ["link", "ticket"], pullRequestsApart: true },
    { query: "plan", kinds: ["link"] },
  ]);
  await answer(desk, [40]);
  await answer(laptop, [50]);
  expect(shown().rows).toEqual(["50", "40"]);
  // It would answer these as if nothing had been asked.
  const thread = scopeThreadRef(laptop, ThreadId.make("thread"));
  for (const other of [
    { thread },
    { oldest: true },
    { unanswered: true },
    { kinds: ["ticket"] as const },
  ])
    expect(olderInput({ ...question, ...other })).toBeNull();
});

it("does not let a slow computer's next page hold back what another one sent", async () => {
  await answer(laptop, [50], "laptop page 2");
  await answer(desk, [40, 30, 20]);
  expect(shown().rows).toEqual(["50"]);
  await vi.advanceTimersByTimeAsync(299);
  expect(shown().rows).toEqual(["50"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(shown().rows).toEqual(["50", "40", "30", "20"]);
  library.hold();
  await answer(laptop, [45, 10]);
  expect(shown()).toEqual({ rows: ["50", "40", "30", "20", "10"], late: 1 });
});

it("asks for the oldest again when told to, and drops what is gone in place", async () => {
  library.search({ ...everything, oldest: true }, [desk]);
  requests.splice(0, requests.length);
  library.reset();
  library.search({ ...everything, oldest: true }, [desk]);
  await answer(desk, [10, 20, 30]);
  library.hold();
  library.askAgain();
  expect(requests).toHaveLength(1);
  await answer(desk, [10, 30]);
  expect(shown()).toEqual({ rows: ["10", "30"], late: 0 });
});

it("keeps the kinds a tile shows over a reload, and starts its text anew", () => {
  const kindsOf = (tile: string) => {
    const { kinds, text } = librarySearchOf(tile, "links:artifacts").store.getState();
    return { kinds, text };
  };
  expect(kindsOf("tile a")).toEqual({ kinds: ["document"], text: "" });
  librarySearchOf("tile a").store.setState({ kinds: ["file"], text: "orders" });
  librarySearchOf("tile b", "links:artifacts").store.setState({ kinds: [] });
  resetLibrarySearchForTests(true);
  expect(kindsOf("tile a")).toEqual({ kinds: ["file"], text: "" });
  expect(kindsOf("tile b")).toEqual({ kinds: [], text: "" });
  expect(kindsOf("tile c")).toEqual({ kinds: ["document"], text: "" });
  resetLibrarySearchForTests();
});

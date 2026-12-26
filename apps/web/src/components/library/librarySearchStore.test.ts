import { EnvironmentId, type LibrarySearchResult, ThreadId } from "@weave/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const requests: Array<{
  readonly environmentId: string;
  readonly answer: (result: LibrarySearchResult) => void;
}> = [];

vi.mock("@weave/client-runtime/state/runtime", async (original) => ({
  ...(await original<object>()),
  executeAtomQuery: (_registry: unknown, target: { readonly environmentId: string }) =>
    new Promise((resolve) => {
      requests.push({
        environmentId: target.environmentId,
        answer: (value) => resolve({ _tag: "Success", value }),
      });
    }),
}));
vi.mock("../../state/orchestration", () => ({
  orchestrationEnvironment: { librarySearch: (target: unknown) => target },
}));

import {
  holdLibraryRows,
  refreshLibrary,
  resetLibrarySearchForTests,
  searchLibrary,
  stopLibrarySearch,
  useLibrarySearchStore,
} from "./librarySearchStore";

const desk = EnvironmentId.make("desk");
const laptop = EnvironmentId.make("laptop");

const answer = async (environmentId: string, minutes: ReadonlyArray<number>) => {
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
    nextCursor: null,
    reached: null,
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

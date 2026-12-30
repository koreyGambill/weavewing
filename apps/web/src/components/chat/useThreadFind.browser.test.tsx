import { EnvironmentId, RunId, ThreadId } from "@weave/contracts";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import {
  attachThreadFindTimeline,
  closeThreadFind,
  openThreadFind,
  setThreadFindQuery,
} from "./threadFindStore";
import { useThreadFind } from "./useThreadFind";

interface Input {
  readonly start?: { readonly entryId: string };
  readonly offset?: number;
  readonly index?: number;
}

const server = vi.hoisted(() => {
  const given = new Map<string, unknown>();
  const answers = {
    answer: (_input: Input): unknown => null,
    /** One request keeps its answer, as the query store does. */
    read(input: Input) {
      const key = JSON.stringify(input);
      const known = given.get(key) ?? answers.answer(input);
      given.set(key, known);
      return known;
    },
  };
  return answers;
});
vi.mock("~/state/orchestration", () => ({
  orchestrationEnvironment: { threadFindProgressive: (target: unknown) => target },
}));
vi.mock("~/state/entities", () => ({ useThreadProjection: () => null }));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: (target: { input: Input } | null) => {
    const data = target && server.read(target.input);
    return { data, error: null, isPending: data === null, refresh: () => {} };
  },
}));

const THREAD = {
  environmentId: EnvironmentId.make("environment-local"),
  threadId: ThreadId.make("thread-find-number"),
};
const runId = RunId.make("run-1");
const at = (entryId: string, startIndex: number) => ({ entryId, runId, startIndex, count: 1 });

const threadKey = scopedThreadKey(THREAD);

function Find() {
  const { barProps, timelineProps } = useThreadFind({
    thread: THREAD,
    enabled: true,
    progressive: true,
  });
  const { counts, end } = barProps;
  return (
    <>
      <output>
        {counts ? `${counts.above} above, ${counts.visible} here, ${counts.below} below` : "none"}
        {end ? `, ${end.side} ${end.pushes}` : ""}
        {`, at ${timelineProps.activeFindMatch?.entryId ?? "nothing"}`}
      </output>
      <button type="button" onClick={barProps.onUp}>
        Up
      </button>
      <button type="button" onClick={barProps.onDown}>
        Down
      </button>
      <button type="button" onClick={() => barProps.onJump("first")}>
        First
      </button>
    </>
  );
}

const ENTRIES = ["a", "b", "c", "d"];
const match = (index: number) => ({ entryId: ENTRIES[index] ?? "", runId, occurrence: 0 });

/** Answers as the server does: from `start` on, `offset` further, and over again at either end. */
function answerLikeServer(input: Input) {
  const from = input.start ? ENTRIES.indexOf(input.start.entryId) : 0;
  const count = ENTRIES.length;
  const activeIndex = input.index ?? (from + (input.offset ?? 0) + count) % count;
  return {
    snapshotSequence: 1,
    totalMatches: count,
    activeIndex,
    match: match(activeIndex),
    navigation: ENTRIES.map(at),
  };
}

/** Shows the entries from `first` to before `end`; the thread ends after the last one. */
function showing(first: number, end: number) {
  return attachThreadFindTimeline({
    threadKey,
    navigate: () => {},
    readViewEnd: () =>
      end < ENTRIES.length ? { entryId: ENTRIES[end] ?? "", occurrence: 0 } : undefined,
    readVisible: () => ENTRIES.slice(first, end).map((entryId) => ({ entryId, occurrence: 0 })),
    isAtOrAfter: (found, start) => ENTRIES.indexOf(found.entryId) >= ENTRIES.indexOf(start.entryId),
  });
}

function type(query: string) {
  closeThreadFind();
  openThreadFind(threadKey);
  setThreadFindQuery(threadKey, query);
}

it("stops at the last match, and goes up from it to the nearest one", async () => {
  server.answer = answerLikeServer;
  const detach = showing(4, 4);
  type("needle");
  await using screen = await render(<Find />);
  const says = screen.getByRole("status");
  await expect.element(says).toHaveTextContent("4 above, 0 here, 0 below, at nothing");
  await screen.getByText("Down").click();
  await screen.getByText("Down").click();
  await expect.element(says).toHaveTextContent("4 above, 0 here, 0 below, last 2, at nothing");
  await screen.getByText("Up").click();
  await expect.element(says).toHaveTextContent("3 above, 0 here, 0 below, at d");
  detach();
});

it("counts nothing above when the server started over at the last match", async () => {
  server.answer = answerLikeServer;
  const detach = showing(0, 0);
  type("needle");
  await using screen = await render(<Find />);
  const says = screen.getByRole("status");
  await expect.element(says).toHaveTextContent("0 above, 0 here, 4 below, at nothing");
  await screen.getByText("Up").click();
  await expect.element(says).toHaveTextContent("0 above, 0 here, 4 below, first 1, at nothing");
  await screen.getByText("Down").click();
  await expect.element(says).toHaveTextContent("0 above, 0 here, 3 below, at a");
  detach();
});

it.each([
  { key: "Down", reached: "1 above, 0 here, 2 below, at b" },
  { key: "Up", reached: "2 above, 0 here, 1 below, at c" },
])("goes to a match on screen first: $key", async ({ key, reached }) => {
  server.answer = answerLikeServer;
  const detach = showing(1, 3);
  type("needle");
  await using screen = await render(<Find />);
  const says = screen.getByRole("status");
  await expect.element(says).toHaveTextContent("1 above, 2 here, 1 below, at nothing");
  await screen.getByText(key, { exact: true }).click();
  await expect.element(says).toHaveTextContent(reached);
  detach();
});

it("jumps from the end to the first match of the thread", async () => {
  server.answer = answerLikeServer;
  const detach = showing(4, 4);
  type("needle");
  await using screen = await render(<Find />);
  await screen.getByText("First").click();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("0 above, 0 here, 3 below, at a");
  detach();
});

it("takes a step made while the server still counts once it has counted", async () => {
  server.answer = () => null;
  const detach = showing(4, 4);
  type("needle");
  await using screen = await render(<Find />);
  await screen.getByText("Up").click();
  const says = screen.getByRole("status");
  await expect.element(says).toHaveTextContent("none, at nothing");
  server.answer = answerLikeServer;
  await screen.rerender(<Find />);
  await expect.element(says).toHaveTextContent("3 above, 0 here, 0 below, at d");
  detach();
});

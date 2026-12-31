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
    asked: [] as string[],
    forget: () => given.clear(),
    answer: (_input: Input): unknown => null,
    fails: (_request: string): boolean => false,
    retried: [] as string[],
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
  orchestrationEnvironment: {
    threadFindProgressive: (target: object) => target,
    threadFindNearest: (target: object) => ({ ...target, onlyNearest: true }),
  },
}));
vi.mock("~/state/entities", () => ({ useThreadProjection: () => null }));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: (target: { input: Input; onlyNearest?: boolean } | null) => {
    const data = target && server.read(target.input);
    const request = `${target?.onlyNearest ? "nearest" : "count"} ${target?.input.start?.entryId ?? "end"}`;
    if (target) server.asked.push(request);
    return {
      data,
      error: target && server.fails(request) ? "The environment request failed." : null,
      isPending: data === null,
      refresh: () => {
        server.retried.push(request);
        server.forget();
      },
    };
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
  const { counts, end, status } = barProps;
  return (
    <>
      <output>
        {counts ? `${counts.above} above, ${counts.here} here, ${counts.below} below` : "none"}
        {end ? `, ${end.side} ${end.pushes}` : ""}
        {`, at ${timelineProps.activeFindMatch?.entryId ?? "nothing"}`}
      </output>
      <p>{`Status: ${status ?? "done"}`}</p>
      <button type="button" onClick={barProps.onRetry}>
        Retry
      </button>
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
    readView: () => {
      const below =
        end < ENTRIES.length ? { entryId: ENTRIES[end] ?? "", occurrence: 0 } : undefined;
      const visible = ENTRIES.slice(first, end).map((entryId) => ({ entryId, occurrence: 0 }));
      return { visible, end: below, start: below };
    },
    isAtOrAfter: (found, start) => ENTRIES.indexOf(found.entryId) >= ENTRIES.indexOf(start.entryId),
  });
}

function type(query: string) {
  closeThreadFind();
  openThreadFind(threadKey);
  setThreadFindQuery(threadKey, query);
}

it.each([
  { state: "counted", before: "4 above, 0 here, 0 below", there: "3 above, 0 here, 0 below" },
  { state: "still counting", before: "none", there: "none" },
])(
  "goes down to the match above when none lies below, and only once pressed: $state",
  async ({ state, before, there }) => {
    server.answer = (input) => {
      if (state === "counted") return answerLikeServer(input);
      return input.start ? early(2, null) : early(3, null);
    };
    let detach = showing(4, 4);
    type(state);
    await using screen = await render(<Find />);
    const says = screen.getByRole("status");
    await expect.element(says).toHaveTextContent(`${before}, at nothing`);
    await screen.getByText("Down").click();
    await expect.element(says).toHaveTextContent(`${there}, at d`);
    detach();
    detach = showing(3, 4);
    // From the last match, down is an end and never turns back.
    await screen.getByText("Down").click();
    await expect.element(says).toHaveTextContent(`${there}, last 1, at d`);
    detach();
  },
);

it("stops at the last match, and goes up from it to the nearest one", async () => {
  server.answer = answerLikeServer;
  let detach = showing(4, 4);
  type("needle");
  await using screen = await render(<Find />);
  const says = screen.getByRole("status");
  await expect.element(says).toHaveTextContent("4 above, 0 here, 0 below, at nothing");
  await screen.getByText("Up").click();
  await expect.element(says).toHaveTextContent("3 above, 0 here, 0 below, at d");
  detach();
  detach = showing(3, 4);
  await screen.getByText("Down").click();
  await screen.getByText("Down").click();
  await expect.element(says).toHaveTextContent("3 above, 0 here, 0 below, last 2, at d");
  await screen.getByText("Up").click();
  await expect.element(says).toHaveTextContent("2 above, 0 here, 1 below, at c");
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

it("moves by one with each step, also through matches folded away between two on screen", async () => {
  // The server names only the 17 entries around the match it was asked for.
  const total = 60;
  const names = Array.from({ length: total }, (_, index) => `e${index}`);
  server.answer = (input) => {
    const from = input.start ? names.indexOf(input.start.entryId) : 0;
    const activeIndex = input.index ?? (from + (input.offset ?? 0) + total) % total;
    const near = Array.from({ length: 17 }, (_, i) => (activeIndex + i - 8 + total) % total);
    return {
      snapshotSequence: 1,
      totalMatches: total,
      activeIndex,
      match: { entryId: names[activeIndex], runId, occurrence: 0 },
      navigation: near.map((index) => at(names[index] ?? "", index)),
    };
  };
  const place = (index: number) => ({ entryId: names[index] ?? "", occurrence: 0 });
  // On screen are 10, 11 and 40; 12 to 39 are in folded work between them.
  const detach = attachThreadFindTimeline({
    threadKey,
    navigate: () => {},
    readView: () => ({
      visible: [place(10), place(11), place(40)],
      end: place(41),
      start: place(41),
    }),
    isAtOrAfter: () => false,
  });
  type("folded");
  await using screen = await render(<Find />);
  const says = screen.getByRole("status");
  await expect.element(says).toHaveTextContent("10 above, 31 here, 19 below, at nothing");
  for (let index = 10; index < 24; index += 1) {
    await screen.getByText("Down").click();
    await expect
      .element(says)
      .toHaveTextContent(`${index} above, 0 here, ${total - 1 - index} below, at e${index}`);
  }
  for (let index = 22; index > 8; index -= 1) {
    await screen.getByText("Up").click();
    await expect
      .element(says)
      .toHaveTextContent(`${index} above, 0 here, ${total - 1 - index} below, at e${index}`);
  }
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
  type("unanswered");
  await using screen = await render(<Find />);
  await screen.getByText("Up").click();
  const says = screen.getByRole("status");
  await expect.element(says).toHaveTextContent("none, at nothing");
  server.answer = answerLikeServer;
  await screen.rerender(<Find />);
  await expect.element(says).toHaveTextContent("3 above, 0 here, 0 below, at d");
  detach();
});

/** What the server sends before it has counted. */
const early = (above?: number | null, below?: number | null) => ({
  complete: false,
  snapshotSequence: 1,
  totalMatches: 0,
  activeIndex: 0,
  match: null,
  nearest: {
    ...(above === undefined ? {} : { above: above === null ? null : match(above) }),
    ...(below === undefined ? {} : { below: below === null ? null : match(below) }),
  },
});

it("goes to the nearest match while the server still counts, and on from there", async () => {
  // Nothing is on screen between b and c.
  server.answer = (input) => {
    if (input.start?.entryId === "b") return early(0, 2);
    return input.start?.entryId === "a" ? early(null, 1) : early(1, 2);
  };
  const detach = showing(2, 2);
  type("early");
  await using screen = await render(<Find />);
  const says = screen.getByRole("status");
  await expect.element(says).toHaveTextContent("none, at nothing");
  await screen.getByText("Up").click();
  await expect.element(says).toHaveTextContent("none, at b");
  await screen.getByText("Up").click();
  await screen.getByText("Up").click();
  await expect.element(says).toHaveTextContent("none, first 1, at a");
  detach();
});

it("waits with an arrow until the nearest match that way is certain", async () => {
  server.answer = () => early(undefined, 2);
  const detach = showing(2, 2);
  type("waits");
  await using screen = await render(<Find />);
  const says = screen.getByRole("status");
  await screen.getByText("Up").click();
  await expect.element(says).toHaveTextContent("none, at nothing");
  server.forget();
  server.answer = () => early(1, 2);
  await screen.rerender(<Find />);
  await expect.element(says).toHaveTextContent("none, at b");
  detach();
});

it("leaves it to the counts when work below the screen comes before the next message", async () => {
  // The screen ends before c, but the server can only be asked from the message d.
  const detach = attachThreadFindTimeline({
    threadKey,
    navigate: () => {},
    readView: () => ({
      visible: [],
      end: { entryId: "c", occurrence: 0 },
      start: { entryId: "d", occurrence: 0 },
    }),
    isAtOrAfter: (found, start) => ENTRIES.indexOf(found.entryId) >= ENTRIES.indexOf(start.entryId),
  });
  server.answer = () => early(2, 3);
  type("between");
  await using screen = await render(<Find />);
  const says = screen.getByRole("status");
  await screen.getByText("Up").click();
  await expect.element(says).toHaveTextContent("none, at nothing");
  server.forget();
  server.answer = answerLikeServer;
  await screen.rerender(<Find />);
  await expect.element(says).toHaveTextContent("1 above, 0 here, 2 below, at b");
  detach();
});

it("keeps the first count of a word going while the reader steps", async () => {
  let counted = false;
  server.answer = (input) => (counted ? answerLikeServer(input) : early(1, 2));
  const detach = showing(2, 2);
  type("goes on");
  await using screen = await render(<Find />);
  const says = screen.getByRole("status");
  await screen.getByText("Up").click();
  await expect.element(says).toHaveTextContent("none, at b");
  server.asked.length = 0;
  await screen.rerender(<Find />);
  // One request counts, from where the word was typed. The step asks for its nearest matches only.
  expect(new Set(server.asked)).toEqual(new Set(["count c", "nearest b"]));
  counted = true;
  server.forget();
  await screen.rerender(<Find />);
  await expect.element(says).toHaveTextContent("1 above, 0 here, 2 below, at b");
  detach();
});

it("counts on from the reader's match when the first count fails after a step", async () => {
  let failing: readonly string[] = [];
  let counted = false;
  server.fails = (request) => failing.includes(request);
  server.answer = (input) => (counted ? answerLikeServer(input) : early(1, 2));
  const detach = showing(2, 2);
  type("fails");
  await using screen = await render(<Find />);
  const says = screen.getByRole("status");
  await screen.getByText("Up").click();
  await expect.element(says).toHaveTextContent("none, at b");
  failing = ["count c"];
  server.asked.length = 0;
  await screen.rerender(<Find />);
  await vi.waitFor(() => expect(server.asked).toContain("count b"));
  await expect.element(screen.getByText("Status: loading")).toBeVisible();
  // That count can fail too. Then the bar says so, and Retry asks for the count, not for a step.
  failing = ["count c", "count b"];
  await screen.rerender(<Find />);
  await expect.element(screen.getByText("Status: error")).toBeVisible();
  failing = ["count c"];
  counted = true;
  server.retried.length = 0;
  await screen.getByText("Retry").click();
  expect(server.retried).toEqual(["count b"]);
  await screen.rerender(<Find />);
  await expect.element(says).toHaveTextContent("1 above, 0 here, 2 below, at b");
  server.fails = () => false;
  detach();
});

it("shows no end for a word before it is certain that there is a match", async () => {
  server.answer = () => early(null, undefined);
  const detach = showing(2, 2);
  type("nowhere");
  await using screen = await render(<Find />);
  const says = screen.getByRole("status");
  await screen.getByText("Up").click();
  await expect.element(says).toHaveTextContent("none, at nothing");
  server.forget();
  server.answer = () => early(null, null);
  await screen.rerender(<Find />);
  await expect.element(says).toHaveTextContent("none, at nothing");
  // With a match the other way, there is an end here.
  server.forget();
  server.answer = () => early(null, 2);
  await screen.rerender(<Find />);
  await expect.element(says).toHaveTextContent("none, first 1, at nothing");
  detach();
});

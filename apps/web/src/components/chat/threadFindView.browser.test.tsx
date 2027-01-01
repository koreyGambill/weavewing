import type { LegendListRef } from "@legendapp/list/react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@weave/contracts";
import { countThreadSearchOccurrences } from "@weave/shared/threadSearch";
import { createRef, useState, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { MessagesTimeline } from "./MessagesTimeline";
import {
  closeThreadFind,
  openThreadFind,
  setThreadFindQuery,
  useThreadFindStore,
} from "./threadFindStore";
import { useThreadFind } from "./useThreadFind";
import { useThreadFindPositionReader } from "./useThreadFindPositionReader";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];
interface Input {
  readonly query: string;
  readonly start?: { readonly entryId: string; readonly occurrence: number };
  readonly offset?: number;
  readonly index?: number;
}

const server = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  answer: (_input: Input): unknown => null,
  counting: false,
}));
vi.mock("~/state/orchestration", () => ({
  // It counts either way, as a server does that cannot tell the nearest matches early.
  orchestrationEnvironment: {
    threadFindProgressive: (target: unknown) => target,
    threadFindNearest: (target: unknown) => target,
  },
}));
vi.mock("~/state/entities", async (original) => ({
  ...(await original<object>()),
  useThreadProjection: () => null,
}));
vi.mock("~/state/query", async (original) => ({
  ...(await original<object>()),
  useEnvironmentQuery: (target: { input?: Input } | null) => {
    const input = target?.input;
    if (!input || typeof input.query !== "string" || server.counting)
      return { data: null, error: null, isPending: true, refresh: () => {} };
    const key = JSON.stringify(input);
    if (!server.answers.has(key)) server.answers.set(key, server.answer(input));
    return { data: server.answers.get(key), error: null, isPending: false, refresh: () => {} };
  },
}));

const environmentId = EnvironmentId.make("environment-local");
// The timeline remembers what was open in a thread, so each test has its own.
const openTest = { thread: { environmentId, threadId: ThreadId.make("find-view-0") }, count: 0 };
const CREATED_AT = "2026-03-17T19:12:28.000Z";
const FILLER = "A quiet line about the orders of the day. ".repeat(12);

function message(id: string, role: "user" | "assistant", text: string, runId: RunId): Entry {
  return {
    id,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role,
      text,
      runId,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
    },
  };
}

function step(id: string, runId: RunId, work: { command: string } | { thought: string }): Entry {
  const shared = { id, createdAt: CREATED_AT, runId, toolLifecycleStatus: "completed" };
  return {
    id,
    kind: "work",
    createdAt: CREATED_AT,
    entry:
      "command" in work
        ? {
            ...shared,
            label: work.command,
            command: work.command,
            tone: "tool",
            itemType: "command_execution",
          }
        : {
            ...shared,
            label: "Thinking",
            detail: work.thought,
            tone: "info",
            itemType: "reasoning",
          },
  } as unknown as Entry;
}

/** Counts as the server does: a message by its words, a step once; 17 entries around the match. */
function serve(entries: readonly Entry[]) {
  server.answers.clear();
  server.counting = false;
  server.answer = ({ query, start, offset = 0, index }) => {
    let startIndex = 0;
    const documents = entries.flatMap((entry) => {
      const text =
        entry.kind === "message"
          ? entry.message.text
          : entry.kind === "work"
            ? (entry.entry.command ?? entry.entry.detail ?? "")
            : "";
      const words = countThreadSearchOccurrences(text, query);
      const count = entry.kind === "work" ? Math.min(1, words) : words;
      // A step without the word is unknown to the server; a message is not.
      if (entry.kind === "work" && count === 0) return [];
      const document = { entryId: entry.id, runId: RunId.make("run"), count, startIndex };
      startIndex += count;
      return [document];
    });
    const totalMatches = startIndex;
    const from = documents.find(({ entryId }) => entryId === start?.entryId);
    const asked = from ? from.startIndex + Math.min(start?.occurrence ?? 0, from.count) : 0;
    const wrap = (value: number, size: number) => ((value % size) + size) % size;
    const activeIndex =
      totalMatches === 0
        ? 0
        : (index ?? wrap((asked >= totalMatches ? 0 : asked) + offset, totalMatches));
    const named = documents.filter(({ count }) => count > 0);
    const at = named.findIndex(
      (entry) => activeIndex >= entry.startIndex && activeIndex < entry.startIndex + entry.count,
    );
    const found = named[at];
    return {
      snapshotSequence: 1,
      totalMatches,
      activeIndex,
      match: found
        ? {
            entryId: found.entryId,
            runId: found.runId,
            occurrence: activeIndex - found.startIndex,
          }
        : null,
      navigation:
        named.length <= 17
          ? named
          : Array.from({ length: 17 }, (_, near) => named[wrap(at + near - 8, named.length)]),
    };
  };
}

const baseProps = {
  isWorking: false,
  latestRun: null,
  turnDiffSummaries: [],
  runs: [],
  onOpenTurnDiff: () => {},
  onOpenThread: () => {},
  onForkFromRun: async () => {},
  supportsConversationRollback: false,
  onRevertToTurnCount: () => {},
  isRevertingCheckpoint: false,
  onImageExpand: () => {},
  activeThreadEnvironmentId: environmentId,
  markdownCwd: undefined,
  resolvedTheme: "light",
  timestampFormat: "locale",
  workspaceRoot: undefined,
  anchorMessageId: null,
  onAnchorReady: () => {},
  onAnchorSizeChanged: () => {},
  contentInsetEndAdjustment: 0,
  emptyPlaceholderInset: 0,
  onIsAtEndChange: () => {},
  liveFollowEnabled: false,
} satisfies Partial<TimelineProps>;

function Chat(props: {
  readonly entries: readonly Entry[];
  readonly thread: typeof openTest.thread;
  readonly listRef: TimelineProps["listRef"];
  readonly history?: NonNullable<TimelineProps["historyControls"]>;
}) {
  const { barProps, timelineProps } = useThreadFind({
    thread: props.thread,
    enabled: true,
    progressive: true,
  });
  const { counts, end } = barProps;
  return (
    <>
      <output data-testid="says">
        {counts ? `${counts.above} above, ${counts.here} here, ${counts.below} below` : "none"}
        {end ? `, ${end.side}` : ""}
        {`, at ${timelineProps.activeFindMatch?.entryId ?? "nothing"}`}
      </output>
      <button type="button" onClick={barProps.onUp}>
        Go up
      </button>
      <button type="button" onClick={barProps.onDown}>
        Go down
      </button>
      <MessagesTimeline
        {...baseProps}
        {...timelineProps}
        listRef={props.listRef}
        routeThreadKey={scopedThreadKey(props.thread)}
        timelineEntries={[...props.entries]}
        historyControls={props.history}
      />
    </>
  );
}

function startTest() {
  closeThreadFind();
  openTest.count += 1;
  openTest.thread = { environmentId, threadId: ThreadId.make(`find-view-${openTest.count}`) };
}

async function show(entries: readonly Entry[], height = 500) {
  startTest();
  serve(entries);
  const listRef = createRef<LegendListRef | null>();
  const container = document.createElement("div");
  container.style.cssText = `height: ${height}px; width: 900px; display: flex; flex-direction: column;`;
  const screen = await render(
    <Chat entries={entries} listRef={listRef} thread={openTest.thread} />,
    { container },
  );
  const viewport = await vi.waitFor(() => {
    const node = listRef.current?.getScrollableNode();
    expect(node).toBeTruthy();
    return node!;
  });
  return {
    screen,
    container,
    viewport,
    listRef,
    says: screen.getByTestId("says"),
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
}

const find = (query: string) => {
  const threadKey = scopedThreadKey(openTest.thread);
  openThreadFind(threadKey);
  setThreadFindQuery(threadKey, query);
};

/** Scrolls until `element` ends `past` pixels below the lower edge of the view. */
async function putAcrossTheEdge(viewport: HTMLElement, element: () => Element, past: number) {
  await vi.waitFor(() => {
    const over = element().getBoundingClientRect().bottom - viewport.getBoundingClientRect().bottom;
    viewport.scrollTop += over - past;
    expect(
      Math.abs(
        element().getBoundingClientRect().bottom - viewport.getBoundingClientRect().bottom - past,
      ),
    ).toBeLessThan(2);
  });
}

const run = RunId.make("run");
const stepIn = (container: Element, id: string) =>
  container.querySelector(`[data-work-entry-id="${id}"]`)!;

async function openWork(screen: Awaited<ReturnType<typeof show>>["screen"], group?: RegExp) {
  await userEvent.click(screen.getByRole("button", { name: /^Worked for/ }));
  if (group) await userEvent.click(screen.getByRole("button", { name: group }));
}

it("counts a step below the edge of an open group as below, and goes down to it", async () => {
  const steps = Array.from({ length: 30 }, (_, index) =>
    step(`step-${index}`, run, {
      command: index === 24 ? "look for marmalade" : `check part ${index}`,
    }),
  );
  await using shown = await show([
    message("ask", "user", "Where is it?", run),
    ...steps,
    message("reply", "assistant", "Found it.", run),
  ]);
  const { screen, container, viewport, says } = shown;
  await openWork(screen, /^Ran 30 commands/);
  await vi.waitFor(() => expect(stepIn(container, "step-24")).not.toBeNull());
  await putAcrossTheEdge(viewport, () => stepIn(container, "step-12"), 8);
  find("marmalade");
  await expect.element(says).toHaveTextContent("0 above, 0 here, 1 below, at nothing");
  await screen.getByText("Go down").click();
  await expect.element(says).toHaveTextContent("0 above, 0 here, 0 below, at step-24");
});

it("goes to a step an open group shows without scrolling the group", async () => {
  const steps = Array.from({ length: 30 }, (_, index) =>
    step(`step-${index}`, run, {
      command: index % 9 === 8 ? "look for marmalade" : `check part ${index}`,
    }),
  );
  await using shown = await show([
    message("ask", "user", "Where is it?", run),
    ...steps,
    message("reply", "assistant", "Found it.", run),
  ]);
  const { screen, container, viewport, says } = shown;
  await openWork(screen, /^Ran 30 commands/);
  await vi.waitFor(() => expect(stepIn(container, "step-8")).not.toBeNull());
  const top = () => Math.round(stepIn(container, "step-8").getBoundingClientRect().top);
  // The group shows its first twelve steps; the matches in 17 and 26 are scrolled out of it.
  find("marmalade");
  await expect.element(says).toHaveTextContent("0 above, 1 here, 2 below, at nothing");
  // The list still glides for a moment after the group opened.
  let last = NaN;
  await vi.waitFor(
    () => {
      const from = last;
      last = viewport.scrollTop;
      expect(last).toBe(from);
    },
    { interval: 100 },
  );
  const before = top();
  await screen.getByText("Go down").click();
  await expect.element(says).toHaveTextContent("0 above, 0 here, 2 below, at step-8");
  expect(top()).toBe(before);
  await screen.getByText("Go down").click();
  await expect.element(says).toHaveTextContent("1 above, 0 here, 1 below, at step-17");
});

it("counts a closed group under the view as below, however many steps it holds", async () => {
  const steps = Array.from({ length: 40 }, (_, index) =>
    step(`step-${index}`, run, { command: `stir marmalade ${index}` }),
  );
  await using shown = await show([
    message("ask", "user", "Is the marmalade done?", run),
    message("note", "assistant", FILLER.repeat(6), run),
    ...steps,
    message("reply", "assistant", FILLER.repeat(6), run),
  ]);
  const { screen, container, viewport, says } = shown;
  await openWork(screen);
  const note = () => container.querySelector('[data-timeline-row-id="note"]')!;
  await vi.waitFor(() => {
    viewport.scrollTop = 0;
    expect(note()).not.toBeNull();
  });
  await putAcrossTheEdge(viewport, note, 0);
  find("marmalade");
  await expect.element(says).toHaveTextContent("1 above, 0 here, 40 below, at nothing");
  await screen.getByText("Go down").click();
  await expect.element(says).toHaveTextContent("1 above, 0 here, 39 below, at step-0");
});

it("steps over a thought that has the word twice", async () => {
  await using shown = await show([
    message("ask", "user", "Is the marmalade done?", run),
    message("note", "assistant", FILLER.repeat(8), run),
    step("thought", run, { thought: "Marmalade needs time. This marmalade is not done." }),
    message("reply", "assistant", "Not yet.", run),
  ]);
  const { screen, container, viewport, says } = shown;
  await openWork(screen, /^Thinking/);
  await vi.waitFor(() => expect(stepIn(container, "thought").textContent).toContain("needs time"));
  viewport.scrollTop = viewport.scrollHeight;
  find("marmalade");
  await expect.element(says).toHaveTextContent("1 above, 1 here, 0 below, at nothing");
  await screen.getByText("Go up").click();
  await expect.element(says).toHaveTextContent("1 above, 0 here, 0 below, at thought");
  await screen.getByText("Go up").click();
  await expect.element(says).toHaveTextContent("0 above, 0 here, 1 below, at ask");
});

it.each([
  { chat: "stands still", by: 0 },
  // Then the place is another one than the count began from.
  { chat: "moves meanwhile", by: 300 },
])(
  "takes presses in both directions in their order once it has counted, in a chat that $chat",
  async ({ by }) => {
    const entries = Array.from({ length: 12 }, (_, index) =>
      message(
        `m${index}`,
        index % 2 === 0 ? "user" : "assistant",
        index === 5 || index === 6 ? FILLER.repeat(4) : `Marmalade ${index}. ${FILLER}`,
        RunId.make(`run-${Math.floor(index / 2)}`),
      ),
    );
    await using shown = await show(entries, 260);
    const { screen, container, viewport, says } = shown;
    await vi.waitFor(() => {
      viewport.scrollTop = viewport.scrollHeight / 2;
      expect(container.querySelector('[data-timeline-row-id="m5"]')).not.toBeNull();
    });
    await putAcrossTheEdge(
      viewport,
      () => container.querySelector('[data-timeline-row-id="m5"]')!,
      0,
    );
    server.counting = true;
    find("marmalade");
    await expect.element(says).toHaveTextContent("none, at nothing");
    await act(() => {
      viewport.scrollTop += by;
    });
    for (const way of ["Go down", "Go up"]) await screen.getByText(way).click();
    server.counting = false;
    await screen.rerender(
      <Chat entries={[...entries]} listRef={shown.listRef} thread={openTest.thread} />,
    );
    // Down to m7, and from there up to m4.
    await expect.element(says).toHaveTextContent("4 above, 0 here, 5 below, at m4");
  },
);

/** A view that only its reader watches: the chat's own list goes to its end as it shrinks. */
function PlainView(props: { readonly entries: readonly Entry[]; readonly inset: number }) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [navigate] = useState(() => () => {});
  const [rows] = useState(() =>
    props.entries.flatMap((entry) => (entry.kind === "message" ? [{ ...entry }] : [])),
  );
  useThreadFindPositionReader({
    threadKey: scopedThreadKey(openTest.thread),
    navigate,
    timelineViewportElement: viewport,
    findFoldRunIds: null,
    timelineEntries: props.entries,
    latestRun: null,
    runningRunId: null,
    isWorking: false,
    runlessWorkActive: false,
    toolCallVisibility: "showAll",
    rows: rows as unknown as Parameters<typeof useThreadFindPositionReader>[0]["rows"],
    contentInsetEndAdjustment: props.inset,
  });
  return (
    <div ref={setViewport} data-testid="view" style={{ height: 400, overflowY: "auto" }}>
      {rows.map(({ id, message: { text } }) => (
        <div key={id} data-timeline-row-id={id} style={{ height: 100 }}>
          <p data-thread-find-text>{text}</p>
        </div>
      ))}
    </div>
  );
}

it("reads the view again when it shrinks or the composer covers more of it", async () => {
  startTest();
  const entries = Array.from({ length: 6 }, (_, index) =>
    message(`m${index}`, "user", index === 2 ? "The marmalade is done." : "Quiet.", run),
  );
  await using screen = await render(<PlainView entries={entries} inset={0} />);
  const lastBelow = () => {
    const { place } = useThreadFindStore.getState();
    return place.kind === "view" ? [place.seen !== null, place.end?.entryId] : null;
  };
  find("marmalade");
  expect(lastBelow()).toEqual([true, "m4"]);
  await screen.rerender(<PlainView entries={entries} inset={100} />);
  await vi.waitFor(() => expect(lastBelow()).toEqual([true, "m3"]));
  (screen.getByTestId("view").element() as HTMLElement).style.height = "200px";
  await vi.waitFor(() => expect(lastBelow()).toEqual([false, "m1"]));
});

it("stays where it is when the reader stops on the way to a far match, or closes find", async () => {
  startTest();
  const far = message("far", "assistant", "Here is the marmalade.", run);
  const near = Array.from({ length: 20 }, (_, index) =>
    message(`near-${index}`, "assistant", `Reply ${index}. ${"More words. ".repeat(60)}`, run),
  );
  serve([far, ...near]);
  const listRef = createRef<LegendListRef | null>();
  const container = document.createElement("div");
  container.style.cssText = "height: 500px; width: 900px; display: flex; flex-direction: column;";
  const onLoadEarlier = vi.fn(() => new Promise<unknown>(() => {}));
  const onStopJump = vi.fn();
  const chat = (loads: boolean) => (
    <Chat
      entries={near}
      listRef={listRef}
      thread={openTest.thread}
      history={{
        hasMoreHistory: true,
        historyCursor: "older",
        loading: loads,
        error: null,
        jump: loads ? { throughEntryId: "far", turnsAway: 1430, turnsLeft: 715 } : undefined,
        onLoadEarlier,
        onStopJump,
      }}
    />
  );
  await using screen = await render(chat(false), { container });
  const says = screen.getByTestId("says");
  find("marmalade");
  await expect.element(says).toHaveTextContent("1 above, 0 here, 0 below, at nothing");
  const place = () =>
    Math.round(
      container.querySelector('[data-timeline-row-id="near-19"]')!.getBoundingClientRect().top,
    );
  const before = place();

  await screen.getByText("Go up").click();
  await vi.waitFor(() => expect(onLoadEarlier.mock.calls).toEqual([["far"]]));
  await screen.rerender(chat(true));
  await expect.element(screen.getByText("Going 1,430 turns back…")).toBeVisible();
  await expect.element(screen.getByText("50%")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  expect(onStopJump).toHaveBeenCalledWith("far");
  await expect.element(says).toHaveTextContent("1 above, 0 here, 0 below, at nothing");
  await screen.rerender(chat(false));
  expect(place()).toBe(before);
  expect(onLoadEarlier).toHaveBeenCalledOnce();

  await screen.getByText("Go up").click();
  await vi.waitFor(() => expect(onLoadEarlier).toHaveBeenCalledTimes(2));
  await screen.rerender(chat(true));
  onStopJump.mockClear();
  closeThreadFind();
  await vi.waitFor(() => expect(onStopJump).toHaveBeenCalledWith("far"));
});

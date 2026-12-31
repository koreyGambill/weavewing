import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { act, type ReactNode, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type Request = { readonly start?: { entryId: string; occurrence: number }; offset?: number };

const harness = vi.hoisted(() => ({
  jumps: [] as string[],
  scrollTo: (_id: string) => {},
  landed: () => {},
  search: (_input: unknown): unknown => null,
  answers: new Map<string, { value: unknown }>(),
  /** Set while the server is still counting. */
  counting: false,
  /** What a server that answers before its counts sends meanwhile, and what it has been asked. */
  early: null as ((input: unknown) => unknown) | null,
  asked: [] as string[],
  earlyAnswers: new Map<string, unknown>(),
  bumps: 0,
}));

vi.mock("expo-haptics", () => ({
  notificationAsync: async () => void (harness.bumps += 1),
  NotificationFeedbackType: { Warning: "warning" },
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: (props: { children?: ReactNode; onPress: () => void }) => (
    <button type="button" onClick={props.onPress}>
      {props.children}
    </button>
  ),
  AccessibilityInfo: { announceForAccessibility: () => undefined },
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/IconButton", () => ({
  IconButton: (props: { accessibilityLabel: string; disabled?: boolean; onPress: () => void }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.accessibilityLabel}
    </button>
  ),
}));
vi.mock("../../components/ui/SearchField", () => ({
  SearchField: (props: { onChangeText: (text: string) => void }) => (
    <button type="button" onClick={() => props.onChangeText("release")}>
      type
    </button>
  ),
}));
vi.mock("../../state/orchestration", () => ({
  orchestrationEnvironment: {
    threadFind: ({ input }: { input: unknown }) => input,
    threadFindProgressive: ({ input }: { input: object }) => ({ ...input, as: "count" }),
    threadFindNearest: ({ input }: { input: object }) => ({ ...input, as: "nearest" }),
  },
}));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => ({ threadFindProgressive: harness.early !== null }),
}));
vi.mock("../../state/queries", () => ({ useDebouncedValue: (value: unknown) => value }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (input: (Request & { as?: string }) | null) => {
    if (input?.as !== undefined) {
      const asked = `${input.as} ${input.start?.entryId ?? "end"}`;
      if (!harness.asked.includes(asked)) harness.asked.push(asked);
    }
    const key = JSON.stringify(input);
    // What has been counted stays so while the server counts from another place.
    const counting = input?.as === "count" && harness.counting && !harness.answers.has(key);
    if (input?.as === "nearest" || counting) {
      if (!harness.earlyAnswers.has(key)) harness.earlyAnswers.set(key, harness.early!(input));
      const data = harness.earlyAnswers.get(key);
      // Asked for the nearest matches alone, the server ends with them.
      const successResult = input.as === "nearest" ? { value: data } : null;
      return { data, successResult, error: null, refresh: () => {} };
    }
    if (input !== null && !harness.answers.has(key))
      harness.answers.set(key, { value: harness.search(input) });
    const answer =
      harness.counting && input?.as === undefined ? null : (harness.answers.get(key) ?? null);
    return {
      data: answer?.value ?? null,
      successResult: answer,
      error: null,
      // Another request keeps the answer it has.
      refresh: () => harness.answers.delete(key),
    };
  },
}));
vi.mock("./threadMessageJump", () => ({
  finishThreadMessageJump: () => {},
  pendingThreadMessageJump: () => null,
  subscribeThreadMessageJump: (listener: () => void) => {
    harness.landed = listener;
    return () => {};
  },
  requestThreadMessageJump: (_key: string, id: string) => {
    harness.jumps.push(id);
    harness.scrollTo(id);
    harness.landed();
  },
}));

import { appAtomRegistry } from "../../state/atom-registry";
import {
  closeThreadFind,
  openThreadFind,
  openThreadFindOnQuery,
  noteThreadFindScroll,
  setThreadFindQuery,
  useThreadFindOpen,
  useThreadFindState,
} from "./threadFind";
import {
  landOnThreadFindMatch,
  THREAD_END_VIEW,
  THREAD_FIND_CLEARANCE,
  threadFindRowOffset,
  threadFindShares,
} from "./threadFindPosition";
import { ThreadFindBar } from "./ThreadFindBar";

/** Counts one match for each of `entries` from where the request starts, as the server does. */
function matchesIn(entries: readonly string[], names = true) {
  return ({ start, offset = 0 }: Request) => {
    const from = start === undefined ? 0 : thread.indexOf(start.entryId);
    const before = entries.filter((id) => thread.indexOf(id) < from).length;
    const total = entries.length;
    const activeIndex = total === 0 ? 0 : (((before + offset) % total) + total) % total;
    const entryId = entries[activeIndex];
    return {
      totalMatches: total,
      activeIndex,
      match: entryId === undefined ? null : { entryId, runId: null, occurrence: 0 },
      ...(names && {
        navigation: entries
          .map((id, startIndex) => ({ entryId: id, runId: null, startIndex, count: 1 }))
          .slice(Math.max(0, activeIndex - 8), activeIndex + 9),
      }),
    };
  };
}

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("chat");
const thread = Array.from({ length: 30 }, (_, index) => `m${index}`);
const ROW = 100;
const texts = new Map<string, string>();
let unmount = async () => {};

let atNamedMatch = () => {};
/** Runs `atNamedMatch` when the bar has a new match, but has not asked to go there yet. */
function AtNamedMatch() {
  const place = useThreadFindState("env:chat")?.place;
  const match = place?.kind === "match" ? place.match : null;
  useLayoutEffect(() => {
    if (match !== null) atNamedMatch();
  }, [match]);
  return null;
}

/** Shows `rows` a hundred pixels each, with three of them on screen from `firstShown` on. */
async function render(
  rows: ReadonlyArray<{ type: string; id: string }>,
  firstShown: string,
  sizes?: { readonly tops: readonly number[]; readonly heights: readonly number[] },
) {
  const topOf = (row: number) => sizes?.tops[row] ?? row * ROW;
  const heightOf = (row: number) => sizes?.heights[row] ?? ROW;
  const drawn = new Set<number>();
  const draw = () => {
    const top = topOf(screen.first) + screen.scrolled;
    for (const row of rows.keys())
      if (topOf(row) < top + screen.height && topOf(row) + heightOf(row) > top) drawn.add(row);
  };
  const container = document.createElement("div");
  const root = createRoot(container);
  const screen = {
    first: rows.findIndex(({ id }) => id === firstShown),
    scrolled: 0,
    height: 3 * ROW,
  };
  harness.scrollTo = (id) => {
    const row = rows.findIndex((entry) => entry.id === id);
    if (row !== -1) screen.first = row;
    screen.scrolled = 0;
    draw();
  };
  const list = {
    anchorVisibleContent: () => ({ key: rows[screen.first]!.id, offset: screen.scrolled }),
    getState: () => ({
      data: rows,
      scrollLength: screen.height + THREAD_FIND_CLEARANCE,
      indexByKey: (key: string) => rows.findIndex(({ id }) => id === key),
      // The bar covers what is above the first row.
      positionByKey: (key: string) =>
        topOf(rows.findIndex(({ id }) => id === key)) - THREAD_FIND_CLEARANCE,
      positionAtIndex: topOf,
      // As in the real list, a row has a height only once it has been drawn.
      sizeAtIndex: (index: number) => (drawn.has(index) ? heightOf(index) : undefined),
    }),
  };
  draw();
  let keyboard = 0;
  const show = (feed: readonly string[]) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <ThreadFindBar
            environmentId={environmentId}
            threadId={threadId}
            feed={
              feed.map((id) => ({
                type: "message",
                id,
                message: { text: texts.get(id) ?? "" },
              })) as never
            }
            listRef={{ current: list as never }}
            top={0}
            coveredTop={0}
            coveredBottom={() => keyboard}
            keyboardCover={keyboard}
          />
          <AtNamedMatch />
        </RegistryContext.Provider>,
      ),
    );
  await show(thread);
  unmount = () => act(async () => root.unmount());
  const press = (label: string) =>
    act(async () =>
      [...container.querySelectorAll("button")].find((it) => it.textContent === label)!.click(),
    );
  const scrollTo = async (id: string) => {
    screen.first = rows.findIndex((row) => row.id === id);
    screen.scrolled = 0;
    draw();
    await act(async () => {
      noteThreadFindScroll("env:chat");
      await vi.advanceTimersByTimeAsync(200);
    });
  };
  /** Puts the place `top` of the thread at the top of a screen `height` high. */
  const place = async (top: number, height: number) => {
    screen.scrolled = top - topOf(screen.first);
    screen.height = height;
    draw();
    await act(async () => {
      noteThreadFindScroll("env:chat");
      await vi.advanceTimersByTimeAsync(200);
    });
  };
  /** Covers the lower `height` of the screen, as an open keyboard does. */
  const coverWithKeyboard = async (height: number) => {
    keyboard = height;
    await show(thread);
  };
  return { container, press, scrollTo, show, place, coverWithKeyboard };
}

const messages = thread.map((id) => ({ type: "message", id }));

beforeEach(() => void vi.useFakeTimers());
afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  harness.jumps.length = 0;
  harness.answers.clear();
  harness.counting = false;
  harness.early = null;
  harness.asked.length = 0;
  harness.earlyAnswers.clear();
  harness.bumps = 0;
  atNamedMatch = () => {};
  texts.clear();
});

it("counts from what is on screen while typing, and leaves the thread where it is", async () => {
  harness.search = matchesIn(["m1", "m5", "m11", "m12", "m20"]) as never;
  const { container, press } = await render(messages, "m10");
  expect(container.textContent).toBe("");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  expect(container.textContent).toContain("2 above · 2 here · 1 below");
  expect(harness.jumps).toEqual([]);
});

it("goes to a match on screen first, without scrolling, and then on to the next", async () => {
  harness.search = matchesIn(["m1", "m11", "m12", "m20"]) as never;
  const { container, press } = await render(messages, "m10");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  await press("Match below");
  expect(container.textContent).toContain("1 above · 2 below");
  await press("Match below");
  expect(harness.jumps).toEqual([]);
  await press("Match below");
  expect(container.textContent).toContain("3 above · 0 below");
  expect(harness.jumps).toEqual(["m20"]);
});

it("goes up from the screen to the nearest match above", async () => {
  harness.search = matchesIn(["m1", "m5", "m20"]) as never;
  const { press } = await render(messages, "m10");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  await press("Match above");
  expect(harness.jumps).toEqual(["m5"]);
});

it("stays at a match the closing keyboard still covers, and goes on from it", async () => {
  harness.search = matchesIn(["m1", "m5", "m20"]) as never;
  const { container, press, scrollTo, coverWithKeyboard } = await render(messages, "m10");
  await coverWithKeyboard(2 * ROW);
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  await press("Match above");
  expect(harness.jumps).toEqual(["m5"]);
  // The list comes to rest with the match in its middle, under a keyboard that is still going away.
  await scrollTo("m4");
  expect(container.textContent).toContain("1 above · 1 below");
  await coverWithKeyboard(0);
  await press("Match above");
  expect(harness.jumps).toEqual(["m5", "m1"]);
});

it("still goes to a match when the scrolling before it comes to rest in between", async () => {
  harness.search = matchesIn(["m1", "m5", "m20"]) as never;
  const { container, press } = await render(messages, "m10");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  await press("Match below");
  await press("Match below");
  atNamedMatch = () => {
    noteThreadFindScroll("env:chat");
    vi.advanceTimersByTime(200);
  };
  await press("Go to the first");
  expect(harness.jumps).toEqual(["m20", "m1"]);
  expect(container.textContent).toContain("0 above · 2 below");
});

it("counts again when the keyboard uncovers more of the thread", async () => {
  harness.search = matchesIn(["m1", "m12"]) as never;
  const { container, press, coverWithKeyboard } = await render(messages, "m10");
  await coverWithKeyboard(ROW);
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  expect(container.textContent).toContain("1 above · 1 below");
  await coverWithKeyboard(0);
  expect(container.textContent).toContain("1 above · 1 here · 0 below");
});

it("stops at the last match with a bump, and offers the first", async () => {
  harness.search = matchesIn(["m1", "m5"]) as never;
  const { container, press } = await render(messages, "m10");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  expect(container.textContent).toContain("2 above · 0 below");
  await press("Match below");
  expect(harness.jumps).toEqual([]);
  expect(harness.bumps).toBe(1);
  await press("Go to the first");
  expect(harness.jumps).toEqual(["m1"]);
  expect(container.textContent).toContain("0 above · 1 below");
});

it("counts nothing above when the server started over at the last match", async () => {
  harness.search = matchesIn(["m20", "m21"]) as never;
  const { container, press } = await render(messages, "m10");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  expect(container.textContent).toContain("0 above · 2 below");
});

it("counts a match folded away where its fold stands", async () => {
  harness.search = matchesIn(["m3", "m20"]) as never;
  // The turn from m2 to m8 is folded below the reader's message m1.
  const rows = [...messages.slice(0, 2), { type: "run-fold", id: "fold" }, ...messages.slice(9)];
  const { container, press, scrollTo } = await render(rows, "m0");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  expect(container.textContent).toContain("1 above · 1 below");
  await scrollTo("m12");
  expect(container.textContent).toContain("1 above · 1 below");
  await press("Match above");
  expect(harness.jumps).toEqual(["m3"]);
});

it("counts from the screen again after the reader has scrolled away from a match", async () => {
  harness.search = matchesIn(["m1", "m5", "m20", "m25"]) as never;
  const { container, press, scrollTo } = await render(messages, "m10");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  await press("Match below");
  await scrollTo("m19");
  expect(container.textContent).toContain("2 above · 1 below");
  await scrollTo("m7");
  expect(container.textContent).toContain("2 above · 2 below");
  await press("Match above");
  expect(harness.jumps).toEqual(["m20", "m5"]);
});

it("takes presses made while the server still counts in their order", async () => {
  harness.search = matchesIn(["m1", "m5", "m20", "m22", "m25"]) as never;
  const { press, show } = await render(messages, "m10");
  await act(async () => openThreadFind("env:chat"));
  harness.counting = true;
  await press("type");
  for (const label of ["Match below", "Match below", "Match above"]) await press(label);
  expect(harness.jumps).toEqual([]);
  harness.counting = false;
  await show([...thread]);
  expect(harness.jumps).toEqual(["m22", "m20"]);
});

/** What the server says of `entries` before it has counted them. */
const nearestIn =
  (entries: readonly string[]) =>
  ({ start, offset = 0 }: Request) => {
    const from = start === undefined ? thread.length : thread.indexOf(start.entryId);
    const spot = (entryId: string | undefined) =>
      entryId === undefined ? null : { entryId, runId: null, occurrence: 0 };
    return {
      complete: false,
      totalMatches: 0,
      activeIndex: 0,
      match: null,
      nearest: {
        above: spot(entries.findLast((id) => thread.indexOf(id) < from)),
        // The match the search starts at is neither, unless it starts at the end of the screen.
        below: spot(entries.find((id) => thread.indexOf(id) >= from + (offset === -1 ? 0 : 1))),
      },
    };
  };

it("goes to the nearest match while the server still counts, and counts the word only once", async () => {
  const entries = ["m1", "m5", "m20", "m25"];
  harness.search = matchesIn(entries) as never;
  harness.early = nearestIn(entries) as never;
  harness.counting = true;
  const { container, press, show } = await render(messages, "m10");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  expect(container.textContent).toContain("Searching…");
  await press("Match above");
  await press("Match above");
  expect(harness.jumps).toEqual(["m5", "m1"]);
  // Nothing further up is an end, also before the counts.
  await press("Match above");
  expect(harness.bumps).toBe(1);
  expect(harness.jumps).toHaveLength(2);
  expect(harness.asked).toEqual(["count m13", "nearest m5", "nearest m1"]);
  // The counts come in for the place the reader has gone on to.
  harness.counting = false;
  await show([...thread]);
  expect(container.textContent).toContain("0 above · 3 below");
});

it("shows no number from before a new message at the next step", async () => {
  harness.early = nearestIn([]) as never;
  harness.search = matchesIn(["m1", "m5", "m20"]) as never;
  const { container, press, show } = await render(messages, "m10");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  await press("Match above");
  expect(container.textContent).toContain("1 above · 1 below");
  harness.search = matchesIn(["m1", "m5", "m20", "m29"]) as never;
  await show([...thread]);
  await act(async () => vi.advanceTimersByTimeAsync(400));
  await show([...thread]);
  expect(container.textContent).toContain("1 above · 2 below");
  // The server still counts from the next place.
  harness.counting = true;
  await press("Match above");
  expect(container.textContent).toContain("0 above · 3 below");
});

it("waits for the counts when a match on screen can come before the nearest one", async () => {
  const entries = ["m5", "m11", "m12", "m20"];
  harness.search = matchesIn(entries) as never;
  harness.early = nearestIn(entries) as never;
  harness.counting = true;
  const { container, press, show } = await render(messages, "m10");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  await press("Match below");
  expect(harness.jumps).toEqual([]);
  expect(container.textContent).toContain("Searching…");
  harness.counting = false;
  await show([...thread]);
  // The first of the two on screen, without scrolling.
  expect(container.textContent).toContain("1 above · 2 below");
  expect(harness.jumps).toEqual([]);
});

it("calls nothing an end before the server knows whether the word is there at all", async () => {
  harness.search = matchesIn([]) as never;
  harness.early = nearestIn([]) as never;
  harness.counting = true;
  const { container, press, show } = await render(messages, "m10");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  await press("Match above");
  expect(harness.bumps).toBe(0);
  harness.counting = false;
  await show([...thread]);
  expect(harness.bumps).toBe(0);
  expect(container.textContent).toContain("No matches");
});

it("changes the counts with new messages, never the place", async () => {
  harness.search = matchesIn(["m1", "m11"]) as never;
  const { container, press, show } = await render(messages, "m10");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  await press("Match below");
  expect(container.textContent).toContain("1 above · 0 below");
  harness.search = matchesIn(["m1", "m11", "m29"]) as never;
  await show([...thread]);
  await act(async () => vi.advanceTimersByTimeAsync(400));
  await show([...thread]);
  expect(container.textContent).toContain("1 above · 1 below");
  expect(harness.jumps).toEqual([]);
});

it("works with a server that names only the match it was asked for", async () => {
  harness.search = matchesIn(["m1", "m5", "m20", "m25"], false) as never;
  const { container, press } = await render(messages, "m10");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  expect(container.textContent).toContain("2 above · 2 below");
  await press("Match below");
  await press("Match below");
  await press("Match above");
  expect(harness.jumps).toEqual(["m20", "m25", "m20"]);
});

it("says when there is no match", async () => {
  harness.search = matchesIn([]) as never;
  const { container } = await render(messages, "m10");
  await act(async () => openThreadFindOnQuery("env:chat", { query: "zebra" }));
  expect(container.textContent).toContain("No matches. Searches messages, not tool output");
});

it("goes on from the message a list search opened, without opening it twice", async () => {
  harness.search = matchesIn(["m2", "m4"]) as never;
  openThreadFindOnQuery("env:chat", {
    query: "release",
    start: { entryId: "m2", occurrence: 0 },
  });
  const { container, press } = await render(messages, "m1");
  expect(container.textContent).toContain("0 above · 1 below");
  expect(harness.jumps).toEqual([]);
  await press("Match below");
  expect(harness.jumps).toEqual(["m4"]);
});

const paragraph = (text: string) => `${text} ${"It was a calm day. ".repeat(6)}`;
/** 24 paragraphs, with the word in the 3rd, 10th, 17th and 23rd. */
const longText = Array.from({ length: 24 }, (_, index) =>
  paragraph([2, 9, 16, 22].includes(index) ? "The release is out." : "Nothing new."),
).join("\n\n");

/** A long message with four matches between two short ones; the last one holds a match too. */
async function renderLong() {
  texts.set("long", longText);
  const rows = ["before", "long", "after"].map((id) => ({ type: "message", id }));
  harness.search = (({ start, offset = 0 }: Request) => {
    const from =
      start === undefined || start.entryId === "before"
        ? 0
        : start.entryId === "long"
          ? Math.min(start.occurrence, 4)
          : 4;
    const activeIndex = (((from + offset) % 5) + 5) % 5;
    const last = activeIndex === 4;
    return {
      totalMatches: 5,
      activeIndex,
      match: {
        entryId: last ? "after" : "long",
        runId: null,
        occurrence: last ? 0 : activeIndex,
      },
      navigation: [
        { entryId: "long", runId: null, startIndex: 0, count: 4 },
        { entryId: "after", runId: null, startIndex: 4, count: 1 },
      ],
    };
  }) as never;
  const view = await render(rows, "long", { tops: [0, 100, 2100], heights: [100, 2000, 100] });
  await view.show(["before", "long", "after"]);
  return view;
}

it("counts and steps inside a message longer than the screen by where each match stands", async () => {
  const { container, press, place } = await renderLong();
  // The matches stand about 190, 770, 1360 and 1860 down the message. Its end is on screen.
  await place(1700, 390);
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  expect(container.textContent).toContain("3 above · 1 here · 1 below");
  await press("Match above");
  expect(harness.jumps).toEqual([]);
  expect(container.textContent).toContain("3 above · 1 below");
  await press("Match above");
  expect(harness.jumps).toEqual(["long"]);
  expect(container.textContent).toContain("2 above · 2 below");
});

it("counts and goes to matches in rows that were never drawn, above and below", async () => {
  harness.search = matchesIn(["m3", "m11", "m20", "m25"]) as never;
  const { container, press } = await render(messages, "m10");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  expect(container.textContent).toContain("1 above · 1 here · 2 below");
  await press("Match below");
  await press("Match below");
  await press("Match below");
  expect(harness.jumps).toEqual(["m20", "m25"]);
  await press("Match below");
  await press("Go to the first");
  expect(harness.jumps).toEqual(["m20", "m25", "m3"]);
});

it("counts a match at the edge of the screen as here, and scrolls when going to it", async () => {
  const { container, press, place } = await renderLong();
  // The estimate puts the third match a little above the screen. It can be off by a few lines.
  await place(1500, 300);
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  expect(container.textContent).toContain("2 above · 1 here · 2 below");
  await press("Match above");
  expect(harness.jumps).toEqual(["long"]);
});

it("places matches by what text, code and tables take", () => {
  const shares = threadFindShares(longText, "Release");
  [2, 9, 16, 22].forEach((index, at) => expect(shares[at]).toBeCloseTo((index + 0.15) / 24, 1));

  // Forty lines of code of 23 between two paragraphs of 92: a long line of it does not wrap.
  const code = ["```ts", ...Array.from({ length: 40 }, () => "x".repeat(200)), "```"].join("\n");
  const [before, after] = threadFindShares(
    `${paragraph("A release.")}\n\n${code}\n\n${paragraph("A release.")}`,
    "release",
  );
  expect(before).toBeLessThan(0.05);
  expect(after).toBeGreaterThan(0.88);
  expect(after).toBeLessThan(0.95);

  const [inTable] = threadFindShares("| a | b |\n|---|---|\n| c | d |\n| release | e |", "release");
  expect(inTable).toBeCloseTo(5 / 6, 2);
  expect(threadFindShares("[a lantern](https://example.com/lantern)", "lantern")).toHaveLength(1);
});

it("lands on the match in a long message the list measures only after drawing it", async () => {
  vi.useRealTimers();
  let size: number | undefined;
  const offsets: number[] = [];
  const list = {
    getState: () => ({ sizeAtIndex: () => size }),
    scrollToIndex: async ({ viewOffset }: { viewOffset: number }) => {
      offsets.push(viewOffset);
      requestAnimationFrame(() => (size = 2000));
    },
  };
  await landOnThreadFindMatch({
    list: list as never,
    index: 0,
    feed: [{ type: "message", id: "long", message: { text: longText } }] as never,
    query: "release",
    match: { entryId: "long", occurrence: 2 },
    room: () => 400,
    cancelled: new AbortController().signal,
  });
  expect(offsets).toHaveLength(2);
  expect(offsets[0]).toBe(THREAD_FIND_CLEARANCE);
  // The third match stands in the 17th of 24 paragraphs.
  expect(THREAD_FIND_CLEARANCE + 200 - offsets[1]!).toBeCloseTo((2000 * 16.15) / 24, -2);
});

it("brings a match to the middle of the screen, and a short message from its start", () => {
  expect(threadFindRowOffset(100, 0.5, 400)).toBe(THREAD_FIND_CLEARANCE);
  // The list does not know the height of a row it never drew: from the start, until it does.
  expect(threadFindRowOffset(undefined, 0.5, 400)).toBe(THREAD_FIND_CLEARANCE);
  expect(threadFindRowOffset(2000, 0.5, 400)).toBe(THREAD_FIND_CLEARANCE + 200 - 1000);
});

it("tells the rest of the chat once that its own search is open, not at each letter", async () => {
  const seen: Array<boolean> = [];
  function Chat() {
    seen.push(useThreadFindOpen("env:chat"));
    return null;
  }
  const root = createRoot(document.createElement("div"));
  unmount = () => act(async () => root.unmount());
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <Chat />
      </RegistryContext.Provider>,
    ),
  );
  await act(async () => openThreadFind("env:other"));
  expect(seen).toEqual([false]);
  await act(async () => openThreadFind("env:chat"));
  await act(async () => setThreadFindQuery("env:chat", "re", THREAD_END_VIEW));
  await act(async () => setThreadFindQuery("env:chat", "release", THREAD_END_VIEW));
  await act(async () => closeThreadFind("env:chat"));
  expect(seen).toEqual([false, true, false]);
});

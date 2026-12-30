import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type Request = { readonly start?: { entryId: string; occurrence: number }; offset?: number };

const harness = vi.hoisted(() => ({
  jumps: [] as string[],
  scrollTo: (_id: string) => {},
  search: (_input: unknown): unknown => null,
  answers: new Map<string, unknown>(),
  /** Set while the server is still counting. */
  counting: false,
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
  orchestrationEnvironment: { threadFind: ({ input }: { input: unknown }) => input },
}));
vi.mock("../../state/queries", () => ({ useDebouncedValue: (value: unknown) => value }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (input: unknown) => {
    const key = JSON.stringify(input);
    if (input !== null && !harness.answers.has(key))
      harness.answers.set(key, { value: harness.search(input) });
    const answer = harness.counting ? null : (harness.answers.get(key) ?? null);
    return { successResult: answer, error: null, refresh: () => harness.answers.clear() };
  },
}));
vi.mock("./threadMessageJump", () => ({
  pendingThreadMessageJump: () => null,
  requestThreadMessageJump: (_key: string, id: string) => {
    harness.jumps.push(id);
    harness.scrollTo(id);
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
} from "./threadFind";
import {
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

/** Shows `rows` a hundred pixels each, with three of them on screen from `firstShown` on. */
async function render(
  rows: ReadonlyArray<{ type: string; id: string }>,
  firstShown: string,
  sizes?: { readonly tops: readonly number[]; readonly heights: readonly number[] },
) {
  const topOf = (row: number) => sizes?.tops[row] ?? row * ROW;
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
      sizeAtIndex: (index: number) => sizes?.heights[index] ?? ROW,
    }),
  };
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
            coveredBottom={() => 0}
          />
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
    await act(async () => {
      noteThreadFindScroll("env:chat");
      await vi.advanceTimersByTimeAsync(200);
    });
  };
  /** Puts the place `top` of the thread at the top of a screen `height` high. */
  const place = async (top: number, height: number) => {
    screen.scrolled = top - topOf(screen.first);
    screen.height = height;
    await act(async () => {
      noteThreadFindScroll("env:chat");
      await vi.advanceTimersByTimeAsync(200);
    });
  };
  return { container, press, scrollTo, show, place };
}

const messages = thread.map((id) => ({ type: "message", id }));

beforeEach(() => void vi.useFakeTimers());
afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  harness.jumps.length = 0;
  harness.answers.clear();
  harness.counting = false;
  harness.bumps = 0;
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

it("counts and steps inside a message longer than the screen by where each match stands", async () => {
  // Four lines of the message in twenty hold the word: about 60, 210, 310 and 460 of its 500 pixels.
  const lines = Array.from({ length: 20 }, (_, line) =>
    [2, 8, 12, 18].includes(line) ? "the release is out" : "nothing to see",
  );
  texts.set("long", lines.join("\n"));
  const rows = ["before", "long", "after"].map((id) => ({ type: "message", id }));
  const tops = [0, 100, 600];
  const heights = [100, 500, 100];
  harness.search = (({ start, offset = 0 }: Request) => {
    const order = ["before", "long", "after"];
    const from =
      start === undefined || start.entryId === "before"
        ? 0
        : start.entryId === "long"
          ? Math.min(start.occurrence, 4)
          : 4;
    const activeIndex = (((from + offset) % 5) + 5) % 5;
    return {
      totalMatches: 5,
      activeIndex,
      match:
        activeIndex < 4
          ? { entryId: "long", runId: null, occurrence: activeIndex }
          : { entryId: order[2], runId: null, occurrence: 0 },
      navigation: [
        { entryId: "long", runId: null, startIndex: 0, count: 4 },
        { entryId: "after", runId: null, startIndex: 4, count: 1 },
      ],
    };
  }) as never;
  const { container, press, show, place } = await render(rows, "long", { tops, heights });
  await show(["before", "long", "after"]);
  // The end of the message is on screen, with its last match and nothing of what follows.
  await place(430, 150);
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

it("places a match in a message by the lines the text wraps to", () => {
  const long = `${"word ".repeat(27)}\n\nThe lantern was lit.`;
  const [share] = threadFindShares(long, "Lantern");
  expect(share).toBeGreaterThan(0.7);
  expect(threadFindShares("[a lantern](https://example.com/lantern)", "lantern")).toHaveLength(1);
  // A short message shows from its start, a long one from a little above the match.
  expect(threadFindRowOffset(100, 0.5)).toBe(THREAD_FIND_CLEARANCE);
  expect(threadFindRowOffset(2000, 0.5)).toBe(THREAD_FIND_CLEARANCE + 120 - 1000);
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

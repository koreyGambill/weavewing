import type { LegendListRef } from "@legendapp/list/react";
import { EnvironmentId, MessageId, RunId } from "@weave/contracts";
import { createRef, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { MessagesTimeline } from "./MessagesTimeline";
import { openThreadFind, useThreadFindStore } from "./threadFindStore";

const loadWork = vi.hoisted(() =>
  vi.fn(async (_request: unknown) => ({ _tag: "Success", value: { _tag: "loaded" } })),
);
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => loadWork }));

const CREATED_AT = "2026-03-17T19:12:28.000Z";
const TURNS = 24;
const STEPS = 60;

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

function message(id: string, role: "user" | "assistant", text: string, runId: RunId): Entry {
  return {
    id: `entry-${id}`,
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

function step(id: string, runId: RunId, deferredWork?: object): Entry {
  const command = `check part ${id}`;
  return {
    id,
    kind: "work",
    createdAt: CREATED_AT,
    entry: {
      id,
      createdAt: CREATED_AT,
      runId,
      label: command,
      command,
      tone: "tool",
      itemType: "command_execution",
      toolLifecycleStatus: "completed",
      projectedItem: {
        sourceItemId: id,
        item: {
          id,
          type: "command_execution",
          input: command,
          runId,
          status: "completed",
          deferredWork,
        },
      },
    },
  } as unknown as Entry;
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
  activeThreadEnvironmentId: EnvironmentId.make("environment-local"),
  markdownCwd: undefined,
  resolvedTheme: "light",
  timestampFormat: "locale",
  workspaceRoot: undefined,
  anchorMessageId: null,
  onAnchorReady: () => {},
  onAnchorSizeChanged: () => {},
  contentInsetEndAdjustment: 120,
  emptyPlaceholderInset: 0,
  onIsAtEndChange: () => {},
} satisfies Partial<TimelineProps>;

/** Every turn's work is folded; the loaded turn also has its steps from `loadedFrom` on. */
function timeline(loadedTurn?: number, loadedFrom = 0): Entry[] {
  return Array.from({ length: TURNS }, (_, turn) => {
    const runId = RunId.make(`run-${turn}`);
    return [
      message(`question-${turn}`, "user", `Question ${turn}`, runId),
      step(
        `${turn}-start`,
        runId,
        turn === loadedTurn && loadedFrom === 0
          ? undefined
          : { cursor: "folded", itemCount: STEPS, lastOrdinal: STEPS },
      ),
      message(`note-${turn}`, "assistant", "Checking every part now.", runId),
      ...(turn === loadedTurn
        ? Array.from({ length: STEPS - loadedFrom }, (_, index) =>
            step(`${turn}-${index + loadedFrom}`, runId),
          )
        : []),
      message(
        `reply-${turn}`,
        "assistant",
        "A reply that wraps over several lines. ".repeat(4 + ((turn * 7) % 20)),
        runId,
      ),
    ];
  }).flat();
}

it("loads a folded step, scrolls to it once, and moves on inside its open group", async () => {
  const listRef = createRef<LegendListRef | null>();
  const element = (turn: number | undefined, found?: string, navigation = 0, loadedFrom = 0) => (
    <MessagesTimeline
      {...baseProps}
      listRef={listRef}
      routeThreadKey="environment-local:find-work"
      liveFollowEnabled={found === undefined}
      timelineEntries={timeline(turn, loadedFrom)}
      {...(found === undefined
        ? {}
        : {
            findOpen: true,
            findExpanded: true,
            findQuery: "part",
            findNavigationId: navigation,
            activeFindMatch: { entryId: found, runId: RunId.make("run-8"), occurrence: 0 },
          })}
    />
  );
  const container = document.createElement("div");
  container.style.cssText = "height: 700px; width: 900px; display: flex; flex-direction: column;";
  await using screen = await render(element(undefined), { container });
  const viewport = listRef.current!.getScrollableNode()!;
  await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(1000));

  const scrolls = new Set<number>();
  viewport.addEventListener("scroll", () => scrolls.add(Math.round(viewport.scrollTop)));
  // Rows above can shrink while the reader waits at the end; a corrected jump lands twice.
  const landings = () =>
    [...scrolls].filter((top) => Math.abs(top - viewport.scrollTop) < 2000).length;
  const landed = (id: string) =>
    vi.waitFor(() => {
      const row = container.querySelector(`[data-work-entry-id="${id}"]`);
      expect(row).not.toBeNull();
      const bounds = viewport.getBoundingClientRect();
      expect(row!.getBoundingClientRect().top).toBeGreaterThanOrEqual(bounds.top + 90);
      expect(row!.getBoundingClientRect().bottom).toBeLessThanOrEqual(bounds.bottom - 120);
      const [marked] = CSS.highlights.get("weave-thread-find-active") ?? [];
      expect(row!.contains((marked as Range).startContainer)).toBe(true);
    });

  openThreadFind("environment-local:find-work");
  const failed = { _tag: "Success", value: { _tag: "error" } };
  let failOlder = () => {};
  const older = new Promise<typeof failed>((resolve) => {
    failOlder = () => resolve(failed);
  });
  loadWork.mockReturnValueOnce(older);
  await screen.rerender(element(undefined, "8-45", 7));
  await vi.waitFor(() => expect(loadWork).toHaveBeenCalledOnce());
  loadWork.mockResolvedValueOnce(failed);
  await screen.rerender(element(undefined, "8-45", 0));
  await vi.waitFor(() => expect(useThreadFindStore.getState().unopenedNavigationId).toBe(0));
  failOlder();
  await older;
  expect(useThreadFindStore.getState().unopenedNavigationId).toBe(0);
  loadWork.mockClear();

  await screen.rerender(element(undefined, "8-45", 1));
  await vi.waitFor(() => expect(loadWork).toHaveBeenCalledOnce());
  expect(loadWork.mock.calls[0]![0]).toMatchObject({ input: { workAnchorId: "8-start" } });
  expect(scrolls.size).toBe(0);

  // The work comes in pages, newest first, and the group's first step changes with each.
  await screen.rerender(element(8, "8-45", 1, 40));
  await screen.rerender(element(8, "8-45", 1, 20));
  expect(container.querySelector('[data-work-entry-id="8-45"]')).toBeNull();
  await screen.rerender(element(8, "8-45", 1));
  await landed("8-45");
  // The row stands in place before the browser reports the scroll, a while before on a busy machine.
  await vi.waitFor(() => expect(landings()).toBe(1));

  await screen.rerender(element(8, "8-58", 2));
  await landed("8-58");
  await screen.rerender(element(8, "8-2", 3));
  await landed("8-2");
  await vi.waitFor(() => expect(landings()).toBe(1));

  const group = screen.getByRole("button", { name: `Ran ${STEPS} commands` });
  await group.click();
  await expect.element(group).toHaveAttribute("aria-expanded", "false");
});

it("marks the word in a long thought when its group holds only thoughts", async () => {
  const runId = RunId.make("run-thoughts");
  const thought = (id: string, detail: string) =>
    ({
      id,
      kind: "work",
      createdAt: CREATED_AT,
      entry: {
        id,
        createdAt: CREATED_AT,
        runId,
        label: "Thinking",
        detail,
        tone: "info",
        itemType: "reasoning",
        toolLifecycleStatus: "completed",
      },
    }) as unknown as Entry;
  const container = document.createElement("div");
  container.style.cssText = "height: 700px; width: 900px; display: flex; flex-direction: column;";
  await using _screen = await render(
    <MessagesTimeline
      {...baseProps}
      listRef={createRef<LegendListRef | null>()}
      routeThreadKey="environment-local:find-thought"
      liveFollowEnabled={false}
      timelineEntries={[
        message("ask", "user", "Where is it?", runId),
        thought("first", "Nothing yet."),
        thought("second", `${"A line of thinking.\n\n".repeat(60)}The marmalade is here.`),
        message("answer", "assistant", "Found it.", runId),
      ]}
      findOpen
      findExpanded
      findQuery="marmalade"
      findNavigationId={1}
      activeFindMatch={{ entryId: "second", runId, occurrence: 0 }}
    />,
    { container },
  );
  await vi.waitFor(() => {
    const [marked] = CSS.highlights.get("weave-thread-find-active") ?? [];
    expect(String(marked)).toBe("marmalade");
    const text = (marked as Range).getBoundingClientRect();
    const view = (marked as Range).startContainer
      .parentElement!.closest("[data-work-log-text]")!
      .getBoundingClientRect();
    expect(text.top).toBeGreaterThanOrEqual(view.top);
    expect(text.bottom).toBeLessThanOrEqual(view.bottom);
  });
});

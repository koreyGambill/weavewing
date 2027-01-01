import { threadQuestionAnswerRecord } from "@weave/client-runtime/state/thread-questions";
import type { ReactNode } from "react";
import { injectHtmlRenderBootstrap } from "@weave/shared/htmlRender";
import { ContextSources } from "../../views/ContextSources";
import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { flushSync } from "react-dom";
import { AudioPreview } from "../files/AudioPreview";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import {
  ComposerContextId,
  ContextHandoffId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunAttemptId,
  type OrchestrationV2ThreadShell,
  RunId,
  RuntimeRequestId,
  TurnItemId,
  ScheduledTaskId,
  THREAD_QUESTIONS_ARTIFACT_ID,
  ThreadId,
  type OrchestrationV2Subagent,
  type TrackedAsk,
  type ThreadQuestion,
} from "@weave/contracts";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import {
  createRef,
  Profiler,
  StrictMode,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
} from "react";
import * as DateTime from "effect/DateTime";
import { Atom, AsyncResult } from "effect/reactivity";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import "~/index.css";

import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { ChangedFilesCard } from "./ChangedFilesTree";
import { ThreadSyncLine } from "./ThreadNow";
import { MessagesTimeline } from "./MessagesTimeline";
import { ThreadTimeline } from "./ThreadTimeline";
import { ContextArchiveRow } from "./ContextArchiveRow";
import { createWorkspaceFocusController, workspaceAreaProps } from "../../lib/workspaceFocus";
import { resolveTimelineIsAtEnd } from "./MessagesTimeline.logic";
import { makeStreamingTimelineFixture, makeThreadFixture } from "../../test-fixtures";
import {
  requestQuestionReveal,
  revealAnswerInChat,
  revealQuestionInChat,
  revealTaskInChat,
  revealTrackedMessageInChat,
} from "../questions/questionReveal";
import { captureAssistantMessageOpening } from "../../lib/assistantTextSelection";
import { chatMarkdownClipboardPayload } from "../../markdown-clipboard";
import {
  type PendingApproval,
  deriveTimelineEntriesFromVisibleTurnItems,
} from "../../session-logic";
import type { Root } from "mdast";
import { ViewedImagesTimelineRow } from "./TimelineWorkEntryRow";
import { remarkThoughtPreview, THOUGHT_PREVIEW_MAX_LENGTH } from "./TimelineWorkEntryRow.logic";
import { TimelineRowCtx } from "./timelineRowContext";
import { parseMarkdownWithMath } from "@weave/shared/markdownMath";
import { collectThreadFindRanges } from "./threadFindHighlights";
import { toastManager } from "../ui/toast";
import type { CitedHistory } from "./citationProcedure";
import type { TimelineNavigation, TimelineViewport } from "./timelineViewport";
import {
  readStoredTimelinePositions,
  readTimelinePosition,
  rememberTimelinePosition,
} from "./timelineScrollAnchoring";
import { readThreadOpeningNotes } from "./timelineOpeningNotes";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextFragment,
} from "@weave/shared/composerContextClipboard";
import {
  collectComposerContextReferences,
  formatComposerContextReference,
} from "@weave/shared/composerContextReferences";
import { parseScopedThreadKey } from "@weave/client-runtime/environment";
import { questionReferenceElementId } from "./questionReferences";
import { revealQuestionReference } from "./questionReferenceReveal";
import * as trackedAnswers from "../answers/trackedAnswers-web-state";

vi.mock("../answers/trackedAnswers-web-state", { spy: true });

const environmentQuery = vi.hoisted(() => ({
  error: "Pull request not found" as string | null,
  data: null as unknown,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: environmentQuery.data,
    dataUpdatedAt: 0,
    error: environmentQuery.error,
    failure: null,
    isPending: false,
    isSuccess: false,
    refresh: () => {},
  })) as never,
}));

// The stored questions a sent reference reads once it is opened.
const storedQuestions = vi.hoisted(() => ({
  value: [] as ReadonlyArray<ThreadQuestion>,
  listeners: new Set<() => void>(),
}));
vi.mock(import("~/state/threadQuestions"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const { Atom } = await import("effect/reactivity");
  const { EnvironmentId } = await import("@weave/contracts");
  const subscribe = (listener: () => void) => {
    storedQuestions.listeners.add(listener);
    return () => storedQuestions.listeners.delete(listener);
  };
  return {
    ...(await original()),
    waitingCardsEnvironmentIdsAtom: Atom.make([EnvironmentId.make("environment-local")]),
    useThreadQuestionsWorkspace: ((_threadRef: unknown, enabled: boolean) => {
      const questions = useSyncExternalStore(subscribe, () => storedQuestions.value);
      return {
        workspace: enabled ? { revision: 1, questions } : null,
        sentNotes: [],
        refresh: () => {},
        error: null,
      };
    }) as never,
  };
});

vi.mock(import("~/state/useBriefWorkspace"), () => ({
  useBriefWorkspace: ((threadRef: { threadId: ThreadId }) => ({
    readable: true,
    query: {
      data: {
        threadId: threadRef.threadId,
        questions: storedQuestions.value,
        items: [],
        artifacts: [],
      },
    },
  })) as never,
}));

const stubbedAsset = vi.hoisted(() => ({ url: "" }));
vi.mock(import("~/assets/assetUrls"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAssetUrlState: ((...args: Parameters<typeof actual.useAssetUrlState>) =>
      stubbedAsset.url
        ? { _tag: "Success", url: stubbedAsset.url }
        : actual.useAssetUrlState(...args)) as typeof actual.useAssetUrlState,
    useAssetUrls: ((...args: Parameters<typeof actual.useAssetUrls>) =>
      stubbedAsset.url
        ? args[1].map(() => stubbedAsset.url)
        : actual.useAssetUrls(...args)) as typeof actual.useAssetUrls,
  };
});

// The task card itself needs a thread workspace; Next reference needs only the timeline around it.
vi.mock(import("../tasks/ThreadTasksTimelineRow"), async () => {
  const { NextReferenceButton } = await import("../questions/ThreadCardShell");
  return {
    ThreadTasksTimelineRow: ({ taskRefs }: { readonly taskRefs: ReadonlyArray<string> }) => (
      <div>
        {taskRefs.map((ref) => (
          <NextReferenceButton
            key={ref}
            item={{ kind: "task", taskId: `task-${ref}` }}
            refLabel={ref}
          />
        ))}
      </div>
    ),
  };
});

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-03-17T19:12:28.000Z";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

// The timeline remembers scroll position and open disclosures per thread key,
// so every render gets a fresh thread.
function baseProps(): Omit<TimelineProps, "timelineEntries"> {
  return {
    isWorking: false,
    listRef: createRef<LegendListRef | null>(),
    latestRun: null,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey: `environment-local:thread-${Math.random().toString(36).slice(2)}`,
    onOpenTurnDiff: () => {},
    onOpenThread: () => {},
    onForkFromRun: async () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    emptyPlaceholderInset: 0,
    liveFollowEnabled: true,
    onIsAtEndChange: () => {},
  };
}

function message(
  text: string,
  overrides: Partial<Extract<Entry, { kind: "message" }>["message"]> = {},
  id = "message-1",
): Entry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role: "user",
      text,
      runId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
      ...overrides,
    },
  };
}

function work(id: string, entry: Record<string, unknown>): Entry {
  return {
    id,
    kind: "work",
    createdAt: CREATED_AT,
    entry: { id, createdAt: CREATED_AT, ...entry },
  } as Entry;
}

// Text never folds, but failed attempts each keep their own row inside the turn's fold.
function retriedWork(runId: RunId, prefix = "retry"): Entry[] {
  return Array.from({ length: 20 }, (_, index) =>
    work(`${prefix}-${index}`, { runId, label: `Attempt ${index} failed`, tone: "error" }),
  );
}

function v2Item(type: string, fields: Record<string, unknown>) {
  const id = (fields.id as string | undefined) ?? type;
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: "thread-1",
    sourceItemId: id,
    item: {
      id,
      threadId: "thread-1",
      runId: "run-1",
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: {},
      type,
      ...fields,
    },
  } as never;
}

async function renderElement(element: ReactElement, options: { router?: false } = {}) {
  const container = document.createElement("div");
  container.style.cssText = "height: 1200px; width: 900px; display: flex; flex-direction: column;";
  const screen = await render(element, { container, ...options });
  const buttons = (name: string | RegExp) =>
    [
      ...container.querySelectorAll<HTMLElement>('button:not([role="link"]), [role="button"]'),
    ].filter((button) => {
      const label = button.getAttribute("aria-label") ?? button.textContent ?? "";
      return typeof name === "string" ? label === name : name.test(label);
    });
  return Object.assign(screen, {
    text: () => container.textContent ?? "",
    buttons,
    button: (name: string | RegExp) => {
      const [match] = buttons(name);
      if (!match) throw new Error(`Missing button: ${String(name)}`);
      return match;
    },
  });
}

function inlineSideChat(node: ReactNode, anchorText?: string, id = "side-chat") {
  return [
    {
      id: ThreadId.make(id),
      anchor:
        anchorText === undefined
          ? undefined
          : {
              messageId: MessageId.make("reply"),
              text: anchorText,
              start: 0,
              end: anchorText.length,
              prefix: "",
              suffix: "",
            },
      node,
    },
  ];
}

function renderTimeline(entries: ReadonlyArray<Entry>, props: Partial<TimelineProps> = {}) {
  return renderElement(
    <MessagesTimeline {...baseProps()} timelineEntries={entries as Entry[]} {...props} />,
  );
}

const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `Line ${index}`).join("\n");

const LINE_COUNTS = [1, 24, 2, 40, 1, 20, 1, 2, 1, 6, 1, 20];
/** Lines per message, below zero for a reply. Only the user's long messages fold. */
const ROTATED_MESSAGE_MIXES = LINE_COUNTS.map((_, shift) =>
  Array.from({ length: 48 }, (_, index) => {
    const count = LINE_COUNTS[(index + shift) % LINE_COUNTS.length]!;
    return index % 2 ? -count : count;
  }),
);
/** The last messages of nine sample threads, by length only. */
const RECORDED_MESSAGE_MIXES = [
  [
    -13, -18, -16, 6, -3, -9, -14, -11, -10, 23, -8, -13, -3, -13, 15, -10, 19, -12, 6, -10, -7,
    -11,
  ],
  [-3, -27, 21, -19, -17, -30, -21, 18, -13, 2, -14, -2, -19, -25, 15, -2, -3, 1, 2, -3, -2, -39],
  [-34, 52, -3, -16, 3, -2, -1, -7, -39, 60, -3, 9, -2, -2, -2, -2, -2, -31, 60, -2, -2, -45],
  [17, -1, 4, -1, 18, -1, 6, -1, 7, -1, 5, -1, 5, -1, 5, -1, 13, -1, 7, -1, 6, -1],
  [-3, -2, -2, -4, -3, -3, -3, -2, -3, -4, -3, -3, -2, -3, -3, -3, -30, 6, -2, -1, -9, -6],
  [35, -4, -5, -4, -60, 2, -35, 4, -40, 11, -3, -3, -4, -3, -4, -14, -2, -3, 16, -1, -3, -3],
  [-4, -4, -4, -5, -3, -6, 17, -1, -3, -4, -4, -4, -3, -3, -3, -3, -4, -8, -1, 13, -2, -3],
  [-2, -1, -1, -2, -2, -2, -2, -2, -2, 3, -35, -2, -16, 3, -1, 1, -2, -2, -2, 1, -2, -29],
  [-3, -2, -3, -3, -3, -3, -3, -4, -1, -2, -2, -3, -3, -2, -2, -29, 22, -11, 3, -9, 20, -7],
];

interface PaintedRows {
  readonly fromEnd: number;
  readonly unfolded: number;
  /** The tallest part of the view above or between rows that shows nothing. */
  readonly gap: number;
  readonly tops: ReadonlyMap<string, number>;
}

/**
 * What each frame painted, from the first one in which the list shows its rows. The browser takes
 * the positions as it paints. A task after the frame can come after the next correction, and miss
 * a frame that was wrong.
 */
function recordPaintedRows(listRef: TimelineProps["listRef"]) {
  const frames: PaintedRows[] = [];
  const waiting = new Map<() => void, number>();
  let recording = true;
  const recordFrame = (viewport: HTMLElement) => {
    let shown = false;
    const boxes = new Map<Element, DOMRectReadOnly>();
    const positions = new IntersectionObserver(
      (entries) => {
        positions.disconnect();
        changes.disconnect();
        for (const entry of entries) boxes.set(entry.target, entry.boundingClientRect);
        if (recording && shown) frames.push(describePaintedRows(viewport, boxes));
        for (const [resolve, count] of waiting) if (frames.length >= count) resolve();
      },
      { root: viewport },
    );
    const observeRows = () => {
      const rows = viewport.querySelectorAll("[data-timeline-row-id]");
      shown = rows[0]?.checkVisibility({ opacityProperty: true }) ?? false;
      for (const row of rows) positions.observe(row);
    };
    // Rows can still mount or be shown between here and the paint.
    const changes = new MutationObserver(observeRows);
    changes.observe(viewport, { childList: true, subtree: true, attributes: true });
    observeRows();
  };
  const record = () => {
    if (!recording) return;
    const viewport = listRef.current?.getScrollableNode();
    if (viewport) recordFrame(viewport);
    // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- records what each frame painted; the tests wait on the record
    requestAnimationFrame(record);
  };
  // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- records what each frame painted; the tests wait on the record
  requestAnimationFrame(record);
  return {
    frames,
    /** Resolves after `count` more frames. Pages share one drawing process, so a rate says nothing. */
    next: (count: number) =>
      new Promise<void>((resolve) => void waiting.set(resolve, frames.length + count)),
    [Symbol.dispose]: () => {
      recording = false;
    },
  };
}

function describePaintedRows(
  viewport: HTMLElement,
  painted: ReadonlyMap<Element, DOMRectReadOnly>,
): PaintedRows {
  const view = viewport.getBoundingClientRect();
  const boxes = [...painted]
    .map(([row, box]) => ({ id: (row as HTMLElement).dataset.timelineRowId!, box }))
    .filter(({ box }) => box.bottom > view.top && box.top < view.bottom)
    .toSorted((left, right) => left.box.top - right.box.top);
  let filledTo = view.top;
  let gap = boxes.length === 0 ? view.height : 0;
  for (const { box } of boxes) {
    gap = Math.max(gap, box.top - filledTo);
    filledTo = Math.max(filledTo, box.bottom);
  }
  return {
    fromEnd: viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop,
    unfolded: viewport.querySelectorAll('[data-user-message-collapsed="false"]').length,
    gap,
    tops: new Map(boxes.map(({ id, box }) => [id, box.top])),
  };
}

/** Frames that are off the end, leave a gap, or show a row elsewhere than the frame before. */
function outOfPlace(painted: ReadonlyArray<PaintedRows>) {
  return painted.flatMap(({ fromEnd, gap, tops }, frame) => {
    const before = painted[frame - 1]?.tops;
    const moved = Math.max(
      0,
      ...[...tops].map(([id, top]) => Math.abs(top - (before?.get(id) ?? top))),
    );
    return fromEnd > 1 || gap > 60 || moved > 1 ? [{ frame, fromEnd, gap, moved }] : [];
  });
}

/** Calls `onShow` in the commit that shows another thread, before anything of it is painted. */
function OnShow({ thread, onShow }: { thread: string; onShow: () => void }) {
  const shown = useRef(thread);
  useLayoutEffect(() => {
    if (shown.current === thread) return;
    shown.current = thread;
    onShow();
  }, [thread, onShow]);
  return null;
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

function setup({
  scheduledTasks = [] as ReadonlyArray<{ id: string; title: string }>,
  questions = [] as ReadonlyArray<ThreadQuestion>,
} = {}) {
  environmentQuery.error = "Pull request not found";
  environmentQuery.data = { tasks: scheduledTasks };
  storedQuestions.value = questions;
}

const TASK_ID = ScheduledTaskId.make("task-1");
const AUTOMATION_PROMPT = "Triage the inbox\n\nLabel every new issue and close duplicates.";

it.each(["saved reply", "inline passage"])(
  "shows the %s and links to the original user message",
  async (placement) => {
    const inline = placement === "inline passage";
    setup();
    const fixture = makeStreamingTimelineFixture("Distinct assistant commentary.");
    const [original, , , followUp, call, commentary] = fixture.visibleTurnItems;
    if (
      original?.item.type !== "user_message" ||
      followUp?.item.type !== "user_message" ||
      call?.item.type !== "dynamic_tool" ||
      commentary?.item.type !== "assistant_message"
    ) {
      throw new Error("Expected a question, follow-up, tool call, and commentary");
    }
    const originalText = "Which handler resets the counter?";
    const originalMessageId = original.item.messageId;
    const earlierCall = fixture.base("earlier-answer-call", fixture.historyRunId, 3);
    const answerText = "The **reconnect** handler resets it.";
    const finalText = `Here is how it works. ${answerText} It runs after authentication.`;
    const visibleTurnItems = [
      { ...original, item: { ...original.item, text: originalText } },
      {
        ...call,
        position: original.position + 1,
        sourceItemId: earlierCall.id,
        item: {
          ...call.item,
          ...earlierCall,
          toolName: "mcp__weave__answer_give",
          output: { trackedAnswer: { id: "A3", n: 1 } },
        },
      },
      { ...followUp, item: { ...followUp.item, text: originalText } },
      {
        ...call,
        item: {
          ...call.item,
          toolName: "mcp__weave__answer_give",
          input: { id: "A3", answer: "Raw tool input." },
          output: { trackedAnswer: { id: "A3", n: 2 } },
        },
      },
      {
        ...commentary,
        item: {
          ...commentary.item,
          status: "completed" as const,
          streaming: false,
          ...(inline ? { text: finalText, phase: "final_answer" as const } : {}),
        },
      },
    ];
    const ask: TrackedAsk = {
      id: "A3",
      state: "answered",
      question: originalText,
      askedInMessageId: originalMessageId,
      createdAt: fixture.time(0),
      closedAt: null,
      followUps: [{ messageId: followUp.item.messageId, at: fixture.time(5) }],
      answers: [
        {
          n: 1,
          text: "Earlier revision.",
          answeredAt: fixture.time(3),
          runId: fixture.historyRunId,
        },
        {
          n: 2,
          text: inline ? answerText : "The **reconnect** handler.\n\nIt runs after authentication.",
          more: "The [handler notes](https://example.com/notes) explain the timing.",
          answeredAt: fixture.time(6),
          runId: fixture.runId,
        },
      ],
    };
    using _asks = vi.spyOn(trackedAnswers, "useTrackedAsks").mockReturnValue([ask]);
    using _visible = vi
      .spyOn(environmentThreadDetails, "quietVisibleTurnItemsAtom")
      .mockReturnValue(Atom.make(visibleTurnItems));
    const threadKey = `environment-local:${fixture.threadId}`;
    const listRef = createRef<LegendListRef>();
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems,
        optimisticMessages: [],
        waitingCards: true,
        trackedAnswerRefs: new Set(["A3/1", "A3/2"]),
      }),
      { routeThreadKey: threadKey, listRef },
    );
    const reference = screen.getByRole("button", {
      name: "What you asked for A3. Show details",
      exact: true,
    });
    if (inline) {
      await expect.element(reference).toBeVisible();
      const paragraph = reference.element().closest("p");
      if (!paragraph) throw new Error("Expected the reference inside the answer paragraph");
      expect(paragraph.textContent).toBe(
        "Here is how it works. The reconnect handler resets it.A3 It runs after authentication.",
      );
      expect(screen.getByText("reconnect", { exact: true }).elements()).toHaveLength(1);
      const source = paragraph.closest<HTMLElement>("[data-assistant-citation-source]");
      expect(captureAssistantMessageOpening(source, "")?.text).toBe(finalText.replaceAll("**", ""));
      const selection = document.getSelection()!;
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      selection.addRange(range);
      try {
        expect(chatMarkdownClipboardPayload(selection)?.text).toBe(finalText);
      } finally {
        selection.removeAllRanges();
      }
      const list = listRef.current;
      if (!list) throw new Error("Expected a mounted timeline");
      using scroll = vi.spyOn(list, "scrollToIndex").mockResolvedValue(undefined);
      revealAnswerInChat(threadKey, "A3", 2);
      // A list that is not ready yet keeps the request and serves it once it is.
      await vi.waitFor(() => expect(scroll).toHaveBeenCalled());
      const index = scroll.mock.calls[0]?.[0].index;
      expect(index).toBeTypeOf("number");
      expect(list.getState().data[index!]).toMatchObject({
        kind: "message",
        message: { id: commentary.item.messageId },
      });
    } else {
      const reply = screen.getByText("It runs after authentication.");
      await expect.element(reply).toBeVisible();
      await expect.element(screen.getByRole("link", { name: "handler notes" })).toBeVisible();
      await expect.element(screen.getByText("Distinct assistant commentary.")).toBeVisible();
      expect(reply.element().closest("[data-assistant-citation-source]")).toHaveAttribute(
        "data-assistant-citation-source",
        "tracked-answer:A3:2",
      );
    }
    expect(screen.getByText(originalText, { exact: true }).elements()).toHaveLength(2);
    await expect.element(screen.getByText("Earlier revision.")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Raw tool input.")).not.toBeInTheDocument();
    await click(screen.button("Show answer 1"));
    const earlierReply = screen.getByText("Earlier revision.");
    await expect.element(earlierReply).toBeVisible();
    expect(earlierReply.element().closest("[data-assistant-citation-source]")).toHaveAttribute(
      "data-assistant-citation-source",
      "tracked-answer:A3:1",
    );

    await click(screen.button("What you asked for A3. Show details"));
    const preview = page.getByRole("dialog", { name: "What you asked for A3" });
    await expect.element(preview.getByText(originalText)).toBeVisible();
    if (inline) {
      await expect.element(preview.getByRole("link", { name: "handler notes" })).toBeVisible();
    }
    await click(preview.getByRole("button", { name: "Go to question" }).element() as HTMLElement);
    await vi.waitFor(() => {
      const marked = screen.container.querySelector("[data-reference-marked]");
      expect(marked?.closest("[data-message-id]")).toHaveAttribute(
        "data-message-id",
        originalMessageId,
      );
    });
  },
);

it("keeps the selected reply and its rewind summary above the expandable Earlier conversation", async () => {
  const fixture = makeStreamingTimelineFixture();
  const replyRow = fixture.visibleTurnItems[2]!;
  const reply = replyRow.item;
  if (reply.type !== "assistant_message" || reply.runId === null) {
    throw new Error("Expected a completed assistant reply");
  }
  const parent = { environmentId: ENVIRONMENT_ID, threadId: fixture.threadId };
  const archive = ThreadId.make("split-archive");
  const rewind = vi.fn(async () => {});
  const rewindWithSummary = vi.fn(async () => {});
  const providerInstanceId = ProviderInstanceId.make("codex");
  const summaryId = TurnItemId.make("rewind-summary");
  const entries = deriveTimelineEntriesFromVisibleTurnItems({
    optimisticMessages: [],
    visibleTurnItems: [
      ...fixture.visibleTurnItems.slice(0, 3),
      {
        ...replyRow,
        position: replyRow.position + 1,
        sourceItemId: summaryId,
        item: {
          id: summaryId,
          threadId: reply.threadId,
          runId: reply.runId,
          nodeId: reply.nodeId,
          providerThreadId: reply.providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: reply.ordinal + 1,
          status: "completed",
          title: "Context rewind: summary of 1 turn",
          startedAt: reply.completedAt,
          completedAt: reply.completedAt,
          updatedAt: reply.updatedAt,
          type: "handoff",
          contextHandoffId: ContextHandoffId.make("context-handoff:rewind-summary"),
          fromProviderThreadIds: [],
          toProviderThreadId: ProviderThreadId.make("provider-thread:continued"),
          fromProviderInstanceIds: [providerInstanceId],
          toProviderInstanceId: providerInstanceId,
          strategy: "checkpoint_summary",
          summary: "Changed `src/parse.ts`; tests remain.",
        },
      },
    ],
  });
  await using screen = await renderTimeline(entries, {
    routeThreadKey: `${ENVIRONMENT_ID}:${fixture.threadId}`,
    runs: [
      {
        id: reply.runId,
        ordinal: 1,
        providerInstanceId,
        modelSelection: { instanceId: providerInstanceId, model: "gpt-6.2-sol" },
      },
    ],
    rewindToReply: { disabledReason: () => null, run: rewind, runWithSummary: rewindWithSummary },
    contextArchives: [
      {
        threadId: archive,
        fromRunOrdinal: 1,
        throughRunOrdinal: 2,
        splitAfterRunOrdinal: 1,
        createdAt: fixture.time(10),
      },
    ],
    renderContextArchive: (row, onToggle) => (
      <ContextArchiveRow
        parent={parent}
        host={parent}
        threadId={row.threadId}
        expanded={row.expanded}
        onToggle={onToggle}
        content={row.expanded ? <p>Moved reply from branch</p> : undefined}
      />
    ),
  });

  const rewindButton = screen.getByRole("button", { name: "Rewind to here" });
  (rewindButton.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  expect(rewind).toHaveBeenCalledWith(reply.runId, reply.messageId);
  await userEvent.click(screen.getByRole("button", { name: "Rewind to here and keep a summary" }));
  expect(rewindWithSummary).toHaveBeenCalledWith(reply.runId, reply.messageId);
  await userEvent.click(screen.getByRole("button", { name: "Context rewind: summary of 1 turn" }));
  const summaryText = screen.getByText("src/parse.ts");
  await expect.element(summaryText).toBeVisible();
  const disclosure = screen.getByRole("button", { name: "Earlier conversation", exact: true });
  await vi.waitFor(() => {
    expect(summaryText.element().getBoundingClientRect().bottom).toBeLessThan(
      disclosure.element().getBoundingClientRect().top,
    );
  });
  await expect.element(disclosure).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(disclosure);
  const kept = screen.getByText(reply.text);
  const moved = screen.getByText("Moved reply from branch");
  await expect.element(moved).toBeVisible();
  await vi.waitFor(() => {
    expect(kept.element().getBoundingClientRect().bottom).toBeLessThan(
      moved.element().getBoundingClientRect().top,
    );
  });
  await userEvent.click(disclosure);
  await expect.element(moved).not.toBeInTheDocument();
});

describe("MessagesTimeline work rows", () => {
  it("keeps a tall HTML preview in place when its last accordion opens at the bottom", async () => {
    const props = baseProps();
    const html = injectHtmlRenderBootstrap(`<div style="height:1400px">Earlier preview content</div>
      <details><summary>More rows</summary><div style="height:900px">More rows</div></details>
      <script>addEventListener('message', e => { if(e.data === 'toggle') document.querySelector('details').open = !document.querySelector('details').open; }); parent.postMessage('listening', '*');</script>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    // The frame loads on its own clock, and a toggle posted before its script runs is lost.
    const listening = new Promise<void>((resolve) => {
      const onMessage = (event: MessageEvent) => {
        if (event.data !== "listening") return;
        window.removeEventListener("message", onMessage);
        resolve();
      };
      window.addEventListener("message", onMessage);
    });
    function Preview() {
      // Not the page's own height, so waiting for that waits for its first report.
      const [height, setHeight] = useState(1450);
      return (
        <div style={{ height }}>
          <HtmlRenderDocument
            src={src}
            title="Tall preview"
            className="size-full"
            onContentHeight={setHeight}
          />
        </div>
      );
    }
    const container = document.createElement("div");
    container.style.cssText = "height:600px;width:900px;display:flex;flex-direction:column";
    await using screen = await render(
      <MessagesTimeline
        {...props}
        renderHtmlRender={() => <Preview />}
        timelineEntries={[
          {
            id: "preview",
            kind: "html-render",
            createdAt: CREATED_AT,
            runId: RunId.make("preview-run"),
            htmlRender: { attachmentId: "preview", title: "Tall preview", height: 1450 },
          },
          message("Done", { role: "assistant" }, "preview-done"),
        ]}
      />,
      { container },
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    const frame = screen.getByTitle("Tall preview").element() as HTMLIFrameElement;
    const row = frame.closest("[data-timeline-row-id]")!;
    await vi.waitFor(() => {
      expect(frame.clientHeight).toBe(1437);
      // The list measures a row a moment after it changes, and moves the end then.
      expect(props.listRef.current!.getState().sizeAtIndex(0)).toBeCloseTo(
        row.getBoundingClientRect().height,
        0,
      );
      expect(viewport.scrollTop).toBeGreaterThan(0);
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2);
    });
    await listening;
    const top = frame.getBoundingClientRect().top;
    frame.focus();
    frame.contentWindow!.postMessage("toggle", "*");
    await vi.waitFor(() => {
      expect(frame.clientHeight).toBe(2337);
      expect(frame.getBoundingClientRect().top).toBeCloseTo(top, 0);
    });
    frame.contentWindow!.postMessage("toggle", "*");
    await vi.waitFor(() => {
      expect(frame.clientHeight).toBe(1437);
      expect(frame.getBoundingClientRect().top).toBeCloseTo(top, 0);
    });
  });

  it.each([1, 2])(
    "keeps the last of %i worked-for headings in place when expanded at the bottom",
    async (folds) => {
      const props = baseProps();
      const runId = RunId.make("completed-run");
      const container = document.createElement("div");
      // Keep the heading on screen so Playwright does not scroll it before clicking.
      container.style.cssText =
        "height: min(600px, 100vh); width: 900px; display: flex; flex-direction: column;";
      await using screen = await render(
        <MessagesTimeline
          {...props}
          timelineEntries={[
            ...Array.from({ length: 12 }, (_, index) =>
              message(`Earlier context ${index}`, {}, `context-${index}`),
            ),
            ...(folds === 2
              ? [
                  ...retriedWork(runId, "first"),
                  message("Found it", { role: "assistant", runId }, "found"),
                ]
              : []),
            ...retriedWork(runId),
            message("Done", { role: "assistant", runId }, "final"),
          ]}
        />,
        { container },
      );
      const heading = screen.getByRole("button", { name: /^Worked for/ }).last();
      // LegendList keeps rows click-through until its initial scroll settles on animation
      // frames, which the fake clock below would freeze.
      await expect.element(heading).toHaveStyle({ pointerEvents: "auto" });
      const viewport = props.listRef.current!.getScrollableNode()!;
      // Legend keeps rows transparent and unclickable until its initial scroll settles.
      await vi.waitFor(() => {
        expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2);
        expect(heading.element().checkVisibility({ opacityProperty: true })).toBe(true);
      });
      expect(viewport.scrollTop).toBeGreaterThan(0);
      const top = heading.element().getBoundingClientRect().top;
      const height = viewport.scrollHeight;
      using _timers = fakeTimers();
      await heading.click();
      await act(() => vi.advanceTimersByTime(1000));
      await vi.waitFor(() => {
        expect(viewport.scrollHeight).toBeGreaterThan(height + 500);
        expect(heading.element().getBoundingClientRect().top).toBeCloseTo(top, 0);
        expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeGreaterThan(
          500,
        );
      });
    },
  );

  it("keeps the open work being read when another turn starts", async () => {
    const props = { ...baseProps(), liveFollowEnabled: false };
    const runId = RunId.make("existing-run");
    const latestRun = {
      runId,
      status: "completed" as const,
      startedAt: CREATED_AT,
      completedAt: CREATED_AT,
      turnEnded: true,
    };
    const container = document.createElement("div");
    container.style.cssText =
      "height: min(600px, 100vh); width: 900px; display: flex; flex-direction: column;";
    const offscreen = Array.from({ length: 16 }, (_, index) =>
      message(`Earlier work ${index}`, {}, `earlier-work-${index}`),
    );
    const entries = [
      ...Array.from({ length: 12 }, (_, index) =>
        message(`Earlier context ${index}`, {}, `context-${index}`),
      ),
      ...retriedWork(runId),
      message("Done", { role: "assistant", runId }, "final"),
    ];
    await using screen = await render(
      <MessagesTimeline
        {...props}
        latestRun={latestRun}
        timelineEntries={[...offscreen, ...entries]}
      />,
      { container },
    );
    const heading = screen.getByRole("button", { name: /^Worked for/ });
    await expect.element(heading).toBeVisible();
    const viewport = props.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2);
    });
    await heading.click();
    const reading = screen.getByText("Attempt 0 failed", { exact: true });
    await expect.element(reading).toBeInTheDocument();
    const { top: viewportTop, bottom: viewportBottom } = viewport.getBoundingClientRect();
    const top = reading.element().getBoundingClientRect().top;
    expect(top).toBeGreaterThan(viewportTop);
    expect(top).toBeLessThan(viewportBottom);
    const lastOffscreen = screen.getByText("Earlier work 15", { exact: true }).query();
    expect(lastOffscreen?.getBoundingClientRect().bottom ?? viewportTop).toBeLessThanOrEqual(
      viewportTop,
    );
    await screen.rerender(
      <MessagesTimeline
        {...props}
        isWorking
        latestRun={{
          ...latestRun,
          runId: RunId.make("next-run"),
          status: "running",
          turnEnded: false,
        }}
        timelineEntries={[...entries, message("New turn", {}, "new-turn")]}
      />,
    );
    expect(reading.query()).not.toBeNull();
    await vi.waitFor(() =>
      expect(reading.element().getBoundingClientRect().top).toBeCloseTo(top, 0),
    );
    await heading.click();
    await expect.element(heading).toHaveAttribute("aria-expanded", "false");
    await expect.element(reading).not.toBeInTheDocument();
  });

  it("keeps following a streaming turn after a heading is expanded at the bottom", async () => {
    const props = { ...baseProps(), isWorking: true };
    const runId = RunId.make("live-run");
    const container = document.createElement("div");
    container.style.cssText =
      "height: min(600px, 100vh); width: 900px; display: flex; flex-direction: column;";
    const entries = [
      ...Array.from({ length: 12 }, (_, index) =>
        message(`Earlier context ${index}`, {}, `context-${index}`),
      ),
      ...retriedWork(runId),
      message("Done", { role: "assistant", runId }, "final"),
    ];
    await using screen = await render(<MessagesTimeline {...props} timelineEntries={entries} />, {
      container,
    });
    const heading = screen.getByRole("button", { name: /^Worked for/ });
    await expect.element(heading).toHaveStyle({ pointerEvents: "auto" });
    const viewport = props.listRef.current!.getScrollableNode()!;
    const distanceFromEnd = () =>
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    await vi.waitFor(() => expect(distanceFromEnd()).toBeLessThan(2));
    await heading.click();
    await screen.rerender(
      <MessagesTimeline
        {...props}
        timelineEntries={[
          ...entries,
          message("Streamed reply\n\n".repeat(40), { role: "assistant", runId }, "streamed"),
        ]}
      />,
    );
    await vi.waitFor(() => expect(distanceFromEnd()).toBeLessThan(2));
  });

  it("never moves read text back down when the live line gets shorter or its turn ends", async () => {
    const runId = RunId.make("live-line-run");
    const props = { ...baseProps(), activeTurnStartedAt: CREATED_AT };
    const step = (
      id: string,
      entry: Partial<Extract<Entry, { kind: "work" }>["entry"]>,
    ): Entry => ({
      id: `entry-${id}`,
      kind: "work",
      createdAt: CREATED_AT,
      entry: { id, createdAt: CREATED_AT, runId, label: id, tone: "tool", ...entry },
    });
    const thought = (toolLifecycleStatus: "inProgress" | "completed") =>
      step("thought", {
        label: "Thinking",
        tone: "thinking",
        itemType: "reasoning",
        detail: "The totals differ in the last column of the nightly report. ".repeat(12),
        toolLifecycleStatus,
      });
    const before = [
      ...Array.from({ length: 20 }, (_, index) =>
        message(`Earlier context ${index}`, {}, `context-${index}`),
      ),
      message("Read this", { role: "assistant", runId }, "read"),
    ];
    const ui = (timelineEntries: Entry[], overrides: Partial<TimelineProps> = {}) => (
      <MessagesTimeline
        {...props}
        isWorking
        latestRun={{ runId, status: "running", startedAt: CREATED_AT, completedAt: null }}
        timelineEntries={timelineEntries}
        {...overrides}
      />
    );
    const container = document.createElement("div");
    container.style.cssText =
      "height: min(600px, 100vh); width: 600px; display: flex; flex-direction: column;";
    await using screen = await render(ui([...before, thought("inProgress")]), { container });
    const viewport = props.listRef.current!.getScrollableNode()!;
    const line = () => container.querySelector('[data-timeline-row-id="live-activity-row"]');
    const height = () => line()?.getBoundingClientRect().height ?? 0;
    const readTop = () => screen.getByText("Read this").element().getBoundingClientRect().top;
    const fromEnd = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    await vi.waitFor(() => {
      expect(height()).toBeGreaterThan(50);
      expect(fromEnd()).toBeLessThan(2);
    });
    const tallest = height();
    const top = readTop();

    const steps = [...before, thought("completed")];
    const call = step("rg", { command: "rg totals", toolLifecycleStatus: "inProgress" });
    await screen.rerender(ui([...steps, call]));
    await expect.element(screen.getByText(/rg/).first()).toBeVisible();
    expect(height()).toBeGreaterThanOrEqual(tallest);
    expect(readTop()).toBeLessThanOrEqual(top + 1);

    const withCall = height();
    const reply = message("All of it is done", { role: "assistant", runId }, "reply");
    const done = [...steps, step("rg", { toolLifecycleStatus: "completed" }), reply];
    await screen.rerender(ui(done));
    await expect.element(screen.getByText("All of it is done")).toBeVisible();
    await vi.waitFor(() => expect(fromEnd()).toBeLessThan(2));
    const place = height();
    // The reply takes its own room out of the space that the long thought left.
    expect(place).toBeLessThan(withCall);
    expect(readTop()).toBeLessThanOrEqual(top + 1);
    const replyTop = () =>
      screen.getByText("All of it is done").element().getBoundingClientRect().top;
    const replyAt = replyTop();
    const ended = {
      isWorking: false,
      latestRun: {
        runId,
        status: "completed",
        startedAt: CREATED_AT,
        completedAt: "2026-03-17T19:13:28.000Z",
      },
    } satisfies Partial<TimelineProps>;
    await screen.rerender(ui(done, ended));
    await expect.element(screen.getByRole("button", { name: /^Worked for/ })).toBeVisible();
    await vi.waitFor(() => expect(fromEnd()).toBeLessThan(2));
    expect(line()?.textContent).toBe("");
    expect(height()).toBe(place);
    expect(replyTop()).toBeLessThanOrEqual(replyAt + 1);

    // Once the reader is away from the end, the space goes without moving what they see.
    await screen.rerender(ui(done, { ...ended, liveFollowEnabled: false }));
    viewport.scrollTop -= 300;
    await vi.waitFor(() => expect(line()).toBeNull());
    // A turn that ends out of sight leaves no space either, without another scroll.
    await screen.rerender(ui(done, { liveFollowEnabled: false }));
    await vi.waitFor(() => expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight));
    viewport.scrollTop = 0;
    await screen.rerender(ui(done, { ...ended, liveFollowEnabled: false }));
    await vi.waitFor(() =>
      expect(props.listRef.current!.getState().data.at(-1)).not.toMatchObject({
        id: "live-activity-row",
      }),
    );
  });

  it("says Thinking in the line of an open group between two calls, and adds no row", async () => {
    const runId = RunId.make("open-group-run");
    const props = { ...baseProps(), isWorking: true, activeTurnStartedAt: CREATED_AT };
    const call = (id: string, toolLifecycleStatus: "inProgress" | "completed"): Entry => ({
      id: `entry-${id}`,
      kind: "work",
      createdAt: CREATED_AT,
      entry: {
        id,
        createdAt: CREATED_AT,
        runId,
        label: id,
        command: `rg ${id}`,
        tone: "tool",
        toolLifecycleStatus,
      },
    });
    const ui = (...calls: Entry[]) => (
      <MessagesTimeline
        {...props}
        latestRun={{ runId, status: "running", startedAt: CREATED_AT, completedAt: null }}
        timelineEntries={[message("Look for it", {}, "ask"), ...calls]}
      />
    );
    const container = document.createElement("div");
    container.style.cssText = "height: 600px; width: 600px; display: flex; flex-direction: column;";
    await using screen = await render(ui(call("one", "inProgress")), { container });
    const line = () => container.querySelector('[data-timeline-row-id="live-activity-row"]')!;
    const rowIds = () =>
      [...container.querySelectorAll<HTMLElement>("[data-timeline-row-id]")]
        .toSorted((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
        .map((row) => row.dataset.timelineRowId);
    await vi.waitFor(() => expect(line().querySelector("button")).not.toBeNull());
    await userEvent.click(line().querySelector("button")!);
    await vi.waitFor(() => expect(rowIds().at(-1)).toMatch(/:details$/));
    const open = rowIds();
    const top = line().getBoundingClientRect().top;

    await screen.rerender(ui(call("one", "completed")));
    await expect.element(screen.getByRole("button", { name: /^Thinking/ })).toBeVisible();
    expect(rowIds()).toEqual(open);
    expect(line().getBoundingClientRect().top).toBe(top);
    await screen.rerender(ui(call("one", "completed"), call("two", "inProgress")));
    await vi.waitFor(() => expect(line().textContent).not.toContain("Thinking"));
    expect(rowIds()).toEqual(open);
  });

  it.each(["delegated", "legacy", "missing"] as const)(
    "uses the reported task for %s completion notifications",
    async (source) => {
      setup();
      const now = DateTime.makeUnsafe(CREATED_AT);
      const childThreadId = ThreadId.make("shared-child");
      const task = (
        id: string,
        status: OrchestrationV2Subagent["status"],
        result: string,
      ): OrchestrationV2Subagent => ({
        id: NodeId.make(id),
        threadId: ThreadId.make("thread-1"),
        runId: null,
        parentNodeId: NodeId.make("parent-root"),
        origin: "app_owned",
        createdBy: "agent",
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: "Simplify delivery",
        title: "Simplify delivery",
        model: null,
        status,
        result,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      });
      const tasks = [
        task("original", "interrupted", "Old interrupted progress"),
        task("continued", "completed", "Final implementation report"),
        task("follow-up", "completed", "Follow-up explanation"),
      ];
      using _threadAtom = vi.spyOn(environmentThreadDetails, "threadAtom").mockReturnValue(
        Atom.make({
          projection: { subagents: tasks, turnItems: [], visibleTurnItems: [] },
        }) as never,
      );
      const onOpenThread = vi.fn();
      await using screen = await renderTimeline(
        (source === "delegated" ? ["continued", "follow-up"] : [source]).map((id) =>
          work(`notification-${id}`, {
            label: "Notification fallback",
            tone: "info",
            itemType: "notification",
            projectedItem: v2Item("notification", {
              id: `notification-${id}`,
              source:
                source === "legacy"
                  ? { kind: "subagent", childThreadId }
                  : { kind: "delegated_task", childThreadId, taskIds: [NodeId.make(id)] },
              outcome: "completed",
              summary: "Notification fallback",
            }),
          }),
        ),
        { onOpenThread },
      );
      if (source === "delegated") {
        expect(screen.text()).toContain("Final implementation report");
        expect(screen.text()).toContain("Follow-up explanation");
        expect(screen.text()).not.toContain("Old interrupted progress");
        await click(screen.buttons("Open Simplify delivery")[0]!);
        expect(onOpenThread).toHaveBeenCalledWith(childThreadId);
      } else if (source === "legacy") {
        expect(screen.text()).toContain("Old interrupted progress");
      } else {
        expect(screen.text()).toContain("Notification fallback");
        expect(screen.text()).not.toContain("Old interrupted progress");
      }
    },
  );
});

function historyScrollFixture() {
  const props = baseProps();
  const entries = Array.from({ length: 30 }, (_, index) =>
    message(`Message ${index} ${"conversation ".repeat(80)}`, {}, `history-${index}`),
  );
  const onLoadEarlier = vi.fn(async () => {});
  const timeline = ({
    items = entries,
    threadKey = props.routeThreadKey,
    history = {},
    fromMemory = false,
    unreachable = false,
  }: {
    items?: Entry[];
    threadKey?: string;
    history?: Partial<NonNullable<TimelineProps["historyControls"]>>;
    fromMemory?: boolean;
    unreachable?: boolean;
  } = {}) => (
    <MessagesTimeline
      {...props}
      {...(fromMemory ? { entriesFromMemory: true } : {})}
      {...(unreachable ? { unreachable: true } : {})}
      routeThreadKey={threadKey}
      timelineEntries={items}
      historyControls={{
        hasMoreHistory: true,
        historyCursor: "first",
        loading: false,
        error: null,
        onStopJump: () => {},
        onLoadEarlier,
        ...history,
      }}
    />
  );
  return { props, entries, timeline, onLoadEarlier };
}

function pendingHistoryLoad() {
  let finish = () => {};
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}

/** The chat hears no wheel or scroll before the first drawn frame of a thread. */
async function waitForDrawnFrame(viewport: HTMLElement) {
  for (let frame = 0; frame < 2; frame += 1)
    await new Promise<void>((resolve) => {
      const drawn = new IntersectionObserver(() => {
        drawn.disconnect();
        resolve();
      });
      drawn.observe(viewport);
    });
}

/**
 * The opening scroll reaches the end before the list finishes loading, and until it loads the
 * list keeps its rows hidden and ignores history gestures.
 */
async function waitForHistoryListLoaded(viewport: HTMLElement) {
  await vi.waitFor(() => {
    expect(viewport.scrollTop).toBeGreaterThan(600);
    expect(
      viewport.querySelector("[data-timeline-row-id]")?.checkVisibility({ opacityProperty: true }),
    ).toBe(true);
  });
  await waitForDrawnFrame(viewport);
}

function historyWheelUp(viewport: HTMLElement, deltaY = -10) {
  viewport.dispatchEvent(new WheelEvent("wheel", { deltaY }));
}

/** A glide and its correction take 800 ms on a fast computer. */
const GLIDE_WAIT = { timeout: 4_000 };

describe("the way to a marked message", () => {
  it.each([
    { distance: "near", row: 18, animated: true },
    // Rows far away have no measured heights, so a glide would swing past the message and back.
    { distance: "far", row: 2, animated: false },
  ])("glides only to a $distance message", async ({ row, animated }) => {
    const { props, entries } = historyScrollFixture();
    const messageId = MessageId.make(`history-${row}`);
    const view = (marked: boolean) => (
      <MessagesTimeline
        {...props}
        timelineEntries={entries}
        {...(marked
          ? {
              citationRequest: {
                key: `mark-${row}`,
                citation: {
                  environmentId: CITATION_REQUEST.citation.environmentId,
                  threadId: CITATION_REQUEST.citation.threadId,
                  messageId,
                },
              },
              citationHistory: { _tag: "found" as const },
            }
          : {})}
      />
    );
    const session = cdp();
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
    });
    try {
      await using screen = await renderElement(view(false));
      const list = props.listRef.current!;
      const viewport = list.getScrollableNode()!;
      await waitForHistoryListLoaded(viewport);
      using scroll = vi.spyOn(list, "scrollToOffset");
      await screen.rerender(view(true));
      await vi.waitFor(() => {
        const box = screen.container
          .querySelector(`[data-message-id="${messageId}"]`)
          ?.getBoundingClientRect();
        expect((box?.top ?? Infinity) - viewport.getBoundingClientRect().top).toBeCloseTo(120, -1);
      }, GLIDE_WAIT);
      expect(scroll.mock.calls[0]?.[0].animated).toBe(animated);
    } finally {
      await session.send("Emulation.setEmulatedMedia", { features: [] });
    }
  });
});

describe("a jump into history that is not loaded", () => {
  it("says nothing about the end of the next thread when the reader leaves while it loads", async () => {
    const { props, timeline } = historyScrollFixture();
    const onIsAtEndChange = vi.fn();
    Object.assign(props, { onIsAtEndChange });
    // The reader left the next thread far up, at a row that has to load first.
    const next = `${props.routeThreadKey}-next`;
    const place = { rowId: "entry-gone", offsetWithinRow: 0, scrollOffset: 0, atEnd: false };
    rememberTimelinePosition(next, { ...place, throughEntryId: "gone" }, false);
    await using screen = await renderElement(timeline());
    await waitForHistoryListLoaded(props.listRef.current!.getScrollableNode()!);
    const { environmentId, threadId } = CITATION_REQUEST.citation;
    const citation = { environmentId, threadId, messageId: MessageId.make("not-loaded") };
    Object.assign(props, {
      citationRequest: { key: "far-away", citation },
      citationHistory: { _tag: "loading" },
    });
    await screen.rerender(timeline());
    using painted = recordPaintedRows(props.listRef);
    await painted.next(4);
    onIsAtEndChange.mockClear();
    Object.assign(props, { citationRequest: null, citationHistory: undefined });
    await screen.rerender(
      timeline({ threadKey: next, history: { onLoadEarlier: () => new Promise(() => {}) } }),
    );
    await painted.next(12);
    expect(onIsAtEndChange).not.toHaveBeenCalledWith(true);
  });

  const jump = { throughEntryId: "far", turnsAway: 1430, turnsLeft: 1430 };

  it("ends by Escape, Stop or a scroll, and not by a click into the text", async () => {
    const { props, timeline } = historyScrollFixture();
    const onStopJump = vi.fn();
    await using screen = await renderElement(
      timeline({ history: { loading: true, jump, onStopJump } }),
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await waitForHistoryListLoaded(viewport);
    await expect.element(screen.getByText("Going 1,430 turns back…")).toBeVisible();
    viewport.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(onStopJump).not.toHaveBeenCalled();
    historyWheelUp(viewport);
    expect(onStopJump.mock.calls).toEqual([["far"]]);
    await screen.getByRole("button", { name: "Stop" }).click();
    expect(onStopJump).toHaveBeenCalledTimes(2);
    const elsewhere = vi.fn();
    window.addEventListener("keydown", elsewhere);
    await userEvent.keyboard("{Escape}");
    window.removeEventListener("keydown", elsewhere);
    expect(onStopJump).toHaveBeenCalledTimes(3);
    // Escape does nothing else then, such as closing find.
    expect(elsewhere).not.toHaveBeenCalled();
    await screen.rerender(timeline());
    expect(screen.text()).not.toContain("turns back");
  });

  it("goes on when a turn is opened at the end", async () => {
    const { props, entries, timeline } = historyScrollFixture();
    const onFoldPress = vi.fn();
    const onStopJump = vi.fn();
    Object.assign(props, { liveFollowEnabled: true, onFoldPress });
    const runId = RunId.make("opened-during-jump");
    const items = [
      ...entries,
      ...retriedWork(runId),
      message("Done", { role: "assistant", runId }, "final"),
    ];
    await using screen = await renderElement(
      timeline({ items, history: { loading: true, jump, onStopJump } }),
    );
    await waitForHistoryListLoaded(props.listRef.current!.getScrollableNode()!);
    await expect.element(screen.getByText("Going 1,430 turns back…")).toBeVisible();
    await screen.getByRole("button", { name: /^Worked for/ }).click();
    await vi.waitFor(() => expect(onFoldPress).toHaveBeenCalled());
    expect(onStopJump).not.toHaveBeenCalled();
  });

  it.each([
    { threads: "two threads", pane: (name: string) => name },
    { threads: "the same thread twice", pane: () => "same" },
  ])("ends by Escape only in the tile that has the keyboard, with $threads", async ({ pane }) => {
    const tiles = ["first", "second"].map((name) => ({ name, onStopJump: vi.fn() }));
    await using _screen = await renderElement(
      <>
        {tiles.map(({ name, onStopJump }) => {
          const { timeline, props } = historyScrollFixture();
          return (
            <div key={name} data-tile-content={name}>
              <div data-related-thread-pane={pane(name)} style={{ height: 400 }}>
                <input aria-label={name} />
                {timeline({
                  threadKey: `${props.routeThreadKey}-${name}`,
                  history: { loading: true, jump, onStopJump },
                })}
              </div>
            </div>
          );
        })}
      </>,
    );
    page.getByRole("textbox", { name: "second" }).element().focus();
    await userEvent.keyboard("{Escape}");
    expect(tiles.map(({ onStopJump }) => onStopJump.mock.calls.length)).toEqual([0, 1]);
    page.getByRole("textbox", { name: "first" }).element().focus();
    await userEvent.keyboard("{Escape}");
    expect(tiles.map(({ onStopJump }) => onStopJump.mock.calls.length)).toEqual([1, 1]);
  });

  it("gives up an older search once the reader picks a message that is already there", async () => {
    const { props, entries, timeline, onLoadEarlier } = historyScrollFixture();
    const page = pendingHistoryLoad();
    onLoadEarlier.mockReturnValue(page.promise);
    using toast = vi.spyOn(toastManager, "add");
    await using screen = await renderElement(timeline());
    const list = props.listRef.current!;
    await waitForHistoryListLoaded(list.getScrollableNode()!);
    revealTrackedMessageInChat(props.routeThreadKey, "far");
    await vi.waitFor(() => expect(onLoadEarlier).toHaveBeenCalled());
    using scroll = vi.spyOn(list, "scrollToIndex");
    revealTrackedMessageInChat(props.routeThreadKey, "history-20");
    await vi.waitFor(() => expect(scroll).toHaveBeenCalledOnce());
    // The page the older search asked for still arrives, with its message.
    await screen.rerender(
      timeline({
        items: [message("Far back", {}, "far"), ...entries],
        history: { hasMoreHistory: false },
      }),
    );
    await act(() => page.finish());
    await screen.rerender(
      timeline({
        items: [message("Far back", {}, "far"), ...entries],
        history: { hasMoreHistory: false },
      }),
    );
    expect(scroll).toHaveBeenCalledOnce();
    expect(toast.mock.calls.filter(([one]) => one.type === "info")).toEqual([]);
  });

  it.each([
    { ending: "notFound", told: 1 },
    { ending: "stopped", told: 0 },
  ])("asks no more after $ending", async ({ ending, told }) => {
    const { props, timeline, onLoadEarlier } = historyScrollFixture();
    onLoadEarlier.mockResolvedValue({ _tag: "Success", value: { _tag: ending } } as never);
    using toast = vi.spyOn(toastManager, "add");
    await using screen = await renderElement(timeline());
    await waitForHistoryListLoaded(props.listRef.current!.getScrollableNode()!);
    revealTrackedMessageInChat(props.routeThreadKey, "far");
    await vi.waitFor(() => expect(onLoadEarlier.mock.calls).toEqual([["far"]]));
    await screen.rerender(timeline({ history: { loading: true } }));
    await screen.rerender(timeline());
    expect(onLoadEarlier).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledTimes(told);
  });
});

function setHistoryScrollTop(viewport: HTMLElement, top: number) {
  viewport.scrollTop = top;
  viewport.dispatchEvent(new Event("scroll"));
}

describe("a thread shown from memory while it loads again", () => {
  // The reader left it far above what a fresh copy of the thread holds.
  it.each([
    { kept: "all of it", from: 0 },
    { kept: "only its end", from: 60 },
  ])("goes back to the row the reader left when memory holds $kept", async ({ from }) => {
    const { props, timeline, onLoadEarlier } = historyScrollFixture();
    const threadKey = `${props.routeThreadKey}-from-memory-${from}`;
    const all = Array.from({ length: 90 }, (_, index) =>
      message(`Message ${index} ${"conversation ".repeat(80)}`, {}, `old-${index}`),
    );
    rememberTimelinePosition(
      threadKey,
      { rowId: "entry-old-20", offsetWithinRow: 24, scrollOffset: 0, atEnd: false },
      false,
    );
    const page = pendingHistoryLoad();
    onLoadEarlier.mockReturnValue(page.promise);
    using painted = recordPaintedRows(props.listRef);
    await using screen = await renderElement(timeline());
    await screen.rerender(
      timeline({
        threadKey,
        items: all.slice(from),
        history: { hasMoreHistory: false },
        fromMemory: true,
      }),
    );
    await waitForHistoryListLoaded(props.listRef.current!.getScrollableNode()!);
    // Time enough to take these rows for the thread itself.
    await painted.next(20);
    await screen.rerender(timeline({ threadKey, items: all.slice(70) }));
    await vi.waitFor(() => expect(onLoadEarlier).toHaveBeenCalled());
    await screen.rerender(timeline({ threadKey, items: all }));
    await act(() => page.finish());
    const viewport = props.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-old-20"]');
      expect(
        viewport.getBoundingClientRect().top - (row?.getBoundingClientRect().top ?? Infinity),
      ).toBeCloseTo(24, -0.5);
    });
  });

  it.each([
    {
      what: "a message",
      go: (key: string) => revealTrackedMessageInChat(key, "history-3"),
    },
    { what: "an open question", go: (key: string) => revealQuestionInChat(key, "Q3") },
    {
      what: "a message a draft refers to",
      go: (key: string) => revealQuestionReference(parseScopedThreadKey(key)!, "Q3", "history-3"),
    },
  ])("waits with the way to $what until the thread has loaded", async ({ what, go }) => {
    const { props, entries, timeline, onLoadEarlier } = historyScrollFixture();
    const threadKey = `${props.routeThreadKey}-reveal-${what.replaceAll(" ", "-")}`;
    const all = entries.toSpliced(3, 0, {
      id: "questions-q3",
      kind: "thread-questions",
      createdAt: CREATED_AT,
      runId: null,
      questionIds: ["Q3"],
    });
    using painted = recordPaintedRows(props.listRef);
    using toast = vi.spyOn(toastManager, "add");
    const page = pendingHistoryLoad();
    onLoadEarlier.mockReturnValue(page.promise);
    await using screen = await renderElement(timeline());
    await screen.rerender(
      timeline({
        threadKey,
        items: all.slice(20),
        history: { hasMoreHistory: false },
        fromMemory: true,
      }),
    );
    await waitForHistoryListLoaded(props.listRef.current!.getScrollableNode()!);
    await painted.next(20);
    go(threadKey);
    // A fresh copy of a long thread does not hold it either, but can load it.
    await screen.rerender(timeline({ threadKey, items: all.slice(20) }));
    await vi.waitFor(() => expect(onLoadEarlier).toHaveBeenCalled());
    await screen.rerender(timeline({ threadKey, items: all }));
    await act(() => page.finish());
    const id = what === "an open question" ? "questions-q3" : "entry-history-3";
    await vi.waitFor(() =>
      expect(screen.container.querySelector(`[data-timeline-row-id="${id}"]`)).not.toBeNull(),
    );
    expect(toast.mock.calls.filter(([shown]) => shown.type === "info")).toEqual([]);
  });

  it.each([
    {
      what: "a message a draft refers to",
      go: (key: string) => revealQuestionReference(parseScopedThreadKey(key)!, "Q3", "history-3"),
    },
    { what: "an open question", go: (key: string) => revealQuestionInChat(key, "Q3") },
  ])(
    "says that $what cannot load while the computer is away, and forgets it",
    async ({ what, go }) => {
      const { props, entries, timeline } = historyScrollFixture();
      const threadKey = `${props.routeThreadKey}-away-${what.replaceAll(" ", "-")}`;
      using painted = recordPaintedRows(props.listRef);
      using toast = vi.spyOn(toastManager, "add");
      await using screen = await renderElement(timeline());
      const away = {
        threadKey,
        items: entries.slice(20),
        history: { hasMoreHistory: false },
        fromMemory: true,
        unreachable: true,
      };
      await screen.rerender(timeline(away));
      await waitForHistoryListLoaded(props.listRef.current!.getScrollableNode()!);
      await painted.next(10);
      go(threadKey);
      await vi.waitFor(() =>
        expect(toast.mock.calls.map(([shown]) => shown.title)).toEqual([
          "This can't be loaded right now",
        ]),
      );
      // Back again much later, the chat stays where the reader is by then.
      const list = props.listRef.current!;
      using scroll = vi.spyOn(list, "scrollToIndex");
      await screen.rerender(timeline({ threadKey, items: entries }));
      await painted.next(10);
      expect(scroll).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledOnce();
    },
  );

  it("goes to a message that memory holds while the computer is away", async () => {
    const { props, entries, timeline } = historyScrollFixture();
    const threadKey = `${props.routeThreadKey}-away-held`;
    using toast = vi.spyOn(toastManager, "add");
    await using screen = await renderElement(timeline());
    await screen.rerender(
      timeline({
        threadKey,
        items: entries,
        history: { hasMoreHistory: false },
        fromMemory: true,
        unreachable: true,
      }),
    );
    await waitForHistoryListLoaded(props.listRef.current!.getScrollableNode()!);
    revealQuestionReference(parseScopedThreadKey(threadKey)!, "Q3", "history-3");
    await vi.waitFor(() =>
      expect(
        screen.container.querySelector('[data-timeline-row-id="entry-history-3"]'),
      ).not.toBeNull(),
    );
    expect(toast).not.toHaveBeenCalled();
  });

  it("says that a message is not there when the thread loads with nothing in it", async () => {
    const { props, timeline } = historyScrollFixture();
    const threadKey = `${props.routeThreadKey}-nothing`;
    using toast = vi.spyOn(toastManager, "add");
    revealQuestionReference(parseScopedThreadKey(threadKey)!, "Q3", "history-3");
    await using _screen = await renderElement(
      timeline({ threadKey, items: [], history: { hasMoreHistory: false } }),
    );
    await vi.waitFor(() => expect(toast).toHaveBeenCalledOnce());
  });

  it("shows a running turn from its end, and the rest of it once the thread has loaded", async () => {
    const { props } = historyScrollFixture();
    const runId = RunId.make("run-long");
    const turn = Array.from({ length: 80 }, (_, index) =>
      message(
        `Part ${index} ${"words ".repeat(60)}`,
        { role: "assistant", runId },
        `part-${index}`,
      ),
    );
    const all = [message("Do it", { runId }, "ask"), ...turn];
    const threadKey = `${props.routeThreadKey}-running`;
    const view = (items: Entry[], fromMemory: boolean) => (
      <MessagesTimeline
        {...props}
        routeThreadKey={threadKey}
        timelineEntries={items}
        entriesFromMemory={fromMemory}
        isWorking
        latestRun={{ runId, status: "running", startedAt: CREATED_AT, completedAt: null }}
      />
    );
    using painted = recordPaintedRows(props.listRef);
    await using screen = await renderElement(view(all.slice(-30), true));
    const viewport = props.listRef.current!.getScrollableNode()!;
    await waitForHistoryListLoaded(viewport);
    await painted.next(10);
    const more = message("Newest part", { role: "assistant", runId }, "part-new");
    await screen.rerender(view([...all, more], false));
    await vi.waitFor(() => {
      expect(screen.text()).toContain("Newest part");
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2);
    });
    const ids = (props.listRef.current!.getState().data as { id: string }[]).map(({ id }) => id);
    expect(ids).toEqual(expect.arrayContaining(["entry-ask", "entry-part-0", "entry-part-new"]));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

it("lets a closed thread go", async () => {
  const session = cdp();
  const props = baseProps();
  const timeline = (threadKey: string, shown: Entry[]) => (
    <MessagesTimeline {...props} routeThreadKey={threadKey} timelineEntries={shown} />
  );
  // On its own, so that this test holds nothing of the closed thread itself.
  const openAndClose = async () => {
    const entries = Array.from({ length: 30 }, (_, index) =>
      message(`Reply ${index} ${"words ".repeat(80)}`, { role: "assistant" }, `kept-${index}`),
    );
    const last = entries.at(-1)!;
    const screen = await renderElement(timeline(`${props.routeThreadKey}-closed`, entries));
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[data-timeline-row-id="entry-kept-29"]')).toBeTruthy(),
    );
    await screen.unmount();
    return new WeakRef(last.kind === "message" ? last.message : last);
  };
  const closed = await openAndClose();
  // Another list takes the place of the closed one in the list library's own variables.
  await using _other = await renderElement(
    timeline(`${props.routeThreadKey}-other`, [message("Something else", { role: "assistant" })]),
  );
  await vi.waitFor(async () => {
    await session.send("HeapProfiler.collectGarbage");
    expect(closed.deref()).toBeUndefined();
  });
});

describe("MessagesTimeline messages", () => {
  it("fetches a single earlier page per upward gesture across prepend layout", async () => {
    const { props, entries, timeline, onLoadEarlier } = historyScrollFixture();
    const load = pendingHistoryLoad();
    onLoadEarlier.mockReturnValueOnce(load.promise);
    await using screen = await renderElement(timeline());
    const viewport = props.listRef.current!.getScrollableNode()!;
    await waitForHistoryListLoaded(viewport);
    expect(onLoadEarlier).toHaveBeenCalledTimes(0);

    await act(() => {
      historyWheelUp(viewport);
      setHistoryScrollTop(viewport, 100);
      historyWheelUp(viewport);
      historyWheelUp(viewport);
    });
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);

    await screen.rerender(timeline({ history: { loading: true } }));
    await act(() => historyWheelUp(viewport));
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);

    const older = Array.from({ length: 15 }, (_, index) =>
      message(`Earlier ${index} ${"history ".repeat(80)}`, {}, `previous-${index}`),
    );
    await act(() => load.finish());
    await screen.rerender(
      timeline({ items: [...older, ...entries], history: { historyCursor: "second" } }),
    );
    await vi.waitFor(() => {
      expect(props.listRef.current!.getState().indexByKey("entry-previous-0")).toBe(0);
      expect(viewport.scrollTop).toBeGreaterThan(600);
    });
    await act(() => setHistoryScrollTop(viewport, 250));
    await act(() => setHistoryScrollTop(viewport, 100));
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);

    await act(() => historyWheelUp(viewport));
    expect(onLoadEarlier).toHaveBeenCalledTimes(2);
  });

  it("gets a thread to its end when the list stopped at the top while opening", async () => {
    const { props, timeline } = historyScrollFixture();
    const threadKey = `${props.routeThreadKey}-stopped-at-the-top`;
    await using _screen = await renderElement(timeline({ threadKey }));
    const viewport = await vi.waitFor(() => {
      const node = props.listRef.current!.getScrollableNode()!;
      expect(node.scrollTop).toBeGreaterThan(node.clientHeight);
      return node;
    });
    // Nobody moved it: this is what a list looks like whose own opening scroll went wrong.
    viewport.scrollTop = 0;
    await vi.waitFor(
      () =>
        expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2),
      { timeout: 4_000 },
    );
    await vi.waitFor(() =>
      expect(readThreadOpeningNotes().at(-1)).toMatchObject({
        outcome: "corrected",
        scrollTop: 0,
        fromEndNow: 0,
        remembered: "nothing",
        input: "none",
      }),
    );
    expect(JSON.stringify(readThreadOpeningNotes())).not.toContain(threadKey);
  });

  it("ignores a trackpad that still coasts from before the thread, and hears a new gesture", async () => {
    const { props, timeline } = historyScrollFixture();
    await using screen = await renderElement(timeline());
    const viewport = props.listRef.current!.getScrollableNode()!;
    await waitForHistoryListLoaded(viewport);
    const wheel = (target: HTMLElement, deltaY: number) => {
      const event = new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    // The gesture begins over the thread before; coasting only gets weaker.
    wheel(viewport, -60);
    await screen.rerender(timeline({ threadKey: `${props.routeThreadKey}-coasted-into` }));
    const shown = props.listRef.current!.getScrollableNode()!;
    expect(wheel(shown, -40)).toBe(true);
    // Stronger again: the reader scrolls, and the browser may.
    expect(wheel(shown, -120)).toBe(false);
    expect(wheel(shown, -100)).toBe(false);
  });

  it("loads back to the row the reader left before showing the thread there", async () => {
    const { props, entries, timeline, onLoadEarlier } = historyScrollFixture();
    const threadKey = `${props.routeThreadKey}-left-in-older-history`;
    rememberTimelinePosition(
      threadKey,
      { rowId: "entry-previous-20", offsetWithinRow: 24, scrollOffset: 0, atEnd: false },
      false,
    );
    window.dispatchEvent(new Event("pagehide"));
    expect(
      readStoredTimelinePositions(sessionStorage.getItem("weave:timeline-positions:v1")).get(
        threadKey,
      ),
    ).toMatchObject({ rowId: "entry-previous-20", offsetWithinRow: 24 });

    const older = (from: number) =>
      Array.from({ length: 15 }, (_, index) =>
        message(`Earlier ${from + index} ${"history ".repeat(80)}`, {}, `previous-${from + index}`),
      );
    const pages = [pendingHistoryLoad(), pendingHistoryLoad()];
    onLoadEarlier.mockReturnValueOnce(pages[0]!.promise).mockReturnValueOnce(pages[1]!.promise);
    await using screen = await renderElement(timeline({ threadKey }));
    await vi.waitFor(() => expect(onLoadEarlier).toHaveBeenCalledTimes(1));

    const nearer = [...older(30), ...entries];
    await screen.rerender(
      timeline({ threadKey, items: nearer, history: { historyCursor: "second" } }),
    );
    await act(() => pages[0]!.finish());
    await vi.waitFor(() => expect(onLoadEarlier).toHaveBeenCalledTimes(2));

    await screen.rerender(
      timeline({
        threadKey,
        items: [...older(15), ...nearer],
        history: { hasMoreHistory: true, historyCursor: "third" },
      }),
    );
    await act(() => pages[1]!.finish());
    const viewport = props.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-previous-20"]');
      expect(
        viewport.getBoundingClientRect().top - (row?.getBoundingClientRect().top ?? Infinity),
      ).toBeCloseTo(24, -0.5);
    });
    // The row is there, so older pages stay unloaded.
    expect(onLoadEarlier).toHaveBeenCalledTimes(2);
  });

  it("goes back in one jump to a row the reader left far up", async () => {
    const { props, entries, timeline, onLoadEarlier } = historyScrollFixture();
    const threadKey = `${props.routeThreadKey}-left-far-up`;
    Object.assign(props, { liveFollowEnabled: false });
    const all = [
      ...Array.from({ length: 40 }, (_, index) =>
        message(
          `Far ${index} ${"history ".repeat(80)}`,
          { role: index % 10 === 0 ? "user" : "assistant" },
          `far-${index}`,
        ),
      ),
      ...entries,
    ];
    await using screen = await renderElement(timeline({ threadKey, items: all }));
    const viewport = props.listRef.current!.getScrollableNode()!;
    await waitForHistoryListLoaded(viewport);
    viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true }));
    await act(() => props.listRef.current!.scrollToIndex({ index: 25, animated: false }));
    await vi.waitFor(() =>
      expect(readTimelinePosition(threadKey)).toMatchObject({
        atEnd: false,
        throughEntryId: "far-20",
      }),
    );
    const { rowId, offsetWithinRow } = readTimelinePosition(threadKey)!;

    const jump = pendingHistoryLoad();
    onLoadEarlier.mockClear();
    onLoadEarlier.mockReturnValue(jump.promise);
    await screen.rerender(timeline());
    await screen.rerender(timeline({ threadKey }));
    await vi.waitFor(() => expect(onLoadEarlier.mock.calls).toEqual([["far-20"]]));
    await screen.rerender(timeline({ threadKey, items: all }));
    await act(() => jump.finish());
    await vi.waitFor(() => {
      const row = screen.container.querySelector(`[data-timeline-row-id="${rowId}"]`);
      expect(
        viewport.getBoundingClientRect().top - (row?.getBoundingClientRect().top ?? Infinity),
      ).toBeCloseTo(offsetWithinRow, -0.5);
    });
    expect(onLoadEarlier).toHaveBeenCalledOnce();
  });

  it.each(["notFound", "stopped"])(
    "loads nothing more for a row the reader left once the jump there ends with %s",
    async (ending) => {
      const { props, timeline, onLoadEarlier } = historyScrollFixture();
      const threadKey = `${props.routeThreadKey}-jump-${ending}`;
      const place = { rowId: "entry-far-5", offsetWithinRow: 24, scrollOffset: 0 };
      rememberTimelinePosition(
        threadKey,
        { ...place, throughEntryId: "far-0", atEnd: false },
        false,
      );
      onLoadEarlier.mockResolvedValue({ _tag: "Success", value: { _tag: ending } } as never);
      using painted = recordPaintedRows(props.listRef);
      await using screen = await renderElement(timeline({ threadKey }));
      await vi.waitFor(() => expect(onLoadEarlier.mock.calls).toEqual([["far-0"]]));
      await screen.rerender(timeline({ threadKey, history: { loading: true } }));
      await screen.rerender(timeline({ threadKey }));
      await painted.next(12);
      expect(onLoadEarlier).toHaveBeenCalledOnce();
    },
  );

  it("keeps a reader's scroll in a thread that still loads back to the row they left", async () => {
    const { props, entries, timeline, onLoadEarlier } = historyScrollFixture();
    const threadKey = `${props.routeThreadKey}-scrolled-while-loading`;
    rememberTimelinePosition(
      threadKey,
      { rowId: "entry-previous-5", offsetWithinRow: 24, scrollOffset: 0, atEnd: false },
      false,
    );
    const page = pendingHistoryLoad();
    onLoadEarlier.mockReturnValueOnce(page.promise);
    using painted = recordPaintedRows(props.listRef);
    await using screen = await renderElement(timeline());
    await screen.rerender(timeline({ threadKey }));
    await vi.waitFor(() => expect(onLoadEarlier).toHaveBeenCalledTimes(1));
    await painted.next(4);
    const viewport = props.listRef.current!.getScrollableNode()!;
    viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: 400, bubbles: true }));
    viewport.scrollTop += 400;
    await painted.next(4);
    const [chosen, chosenTop] = [...painted.frames.at(-1)!.tops][1]!;

    const older = Array.from({ length: 15 }, (_, index) =>
      message(`Earlier ${index} ${"history ".repeat(80)}`, {}, `previous-${index}`),
    );
    await screen.rerender(
      timeline({
        threadKey,
        items: [...older, ...entries],
        history: { historyCursor: "second" },
      }),
    );
    await act(() => page.finish());
    await painted.next(12);
    const { tops } = painted.frames.at(-1)!;
    expect(tops.has("entry-previous-5")).toBe(false);
    expect(Math.abs(tops.get(chosen)! - chosenTop)).toBeLessThanOrEqual(2);
  });

  describe("while the row the reader left loads", () => {
    const older = Array.from({ length: 40 }, (_, index) =>
      message(`Earlier ${index} ${"history ".repeat(80)}`, {}, `previous-${index}`),
    );
    const leaveFarUp = (name: string) => {
      const fixture = historyScrollFixture();
      const threadKey = `${fixture.props.routeThreadKey}-${name}`;
      const place = { rowId: "entry-previous-5", offsetWithinRow: 24, scrollOffset: 0 };
      rememberTimelinePosition(
        threadKey,
        { ...place, throughEntryId: "previous-5", atEnd: false },
        false,
      );
      const jump = pendingHistoryLoad();
      fixture.onLoadEarlier.mockReturnValue(jump.promise);
      return { ...fixture, threadKey, jump };
    };

    it.each(["with a fresh list", "in the list of another thread"])(
      "shows the end and says so, then goes to the row once, %s",
      async (opened) => {
        const { props, entries, timeline, onLoadEarlier, threadKey, jump } = leaveFarUp(opened);
        const switches = opened !== "with a fresh list";
        await using screen = await renderElement(timeline(switches ? {} : { threadKey }));
        if (switches) {
          await waitForHistoryListLoaded(props.listRef.current!.getScrollableNode()!);
          await screen.rerender(timeline({ threadKey }));
        }
        using painted = recordPaintedRows(props.listRef);
        expect(screen.text()).toContain("Going to an earlier message…");
        await vi.waitFor(() => expect(onLoadEarlier).toHaveBeenCalledOnce());
        await painted.next(12);
        expect(painted.frames.filter(({ fromEnd }) => fromEnd > 1)).toEqual([]);
        const waited = painted.frames.length;

        await screen.rerender(timeline({ threadKey, items: [...older, ...entries] }));
        await act(() => jump.finish());
        await painted.next(12);
        const viewport = props.listRef.current!.getScrollableNode()!;
        const top = viewport.getBoundingClientRect().top - 24;
        const elsewhere = painted.frames
          .slice(waited)
          .filter(
            ({ fromEnd, tops }) =>
              fromEnd > 1 && Math.abs((tops.get("entry-previous-5") ?? Infinity) - top) > 2,
          );
        expect(elsewhere).toEqual([]);
        expect(painted.frames.at(-1)!.tops.get("entry-previous-5")).toBeCloseTo(top, -0.5);
        expect(screen.text()).not.toContain("Going to");
      },
    );

    it.each(["Stop", "Escape"])("stays at the end after %s", async (ending) => {
      const { props, entries, timeline, threadKey, jump } = leaveFarUp(`ended-${ending}`);
      await using screen = await renderElement(timeline({ threadKey }));
      using painted = recordPaintedRows(props.listRef);
      await painted.next(4);
      if (ending === "Stop") await screen.getByRole("button", { name: "Stop" }).click();
      else await userEvent.keyboard("{Escape}");
      expect(screen.text()).not.toContain("Going to");
      await screen.rerender(timeline({ threadKey, items: [...older, ...entries] }));
      await act(() => jump.finish());
      await painted.next(12);
      expect(painted.frames.filter(({ fromEnd }) => fromEnd > 1)).toEqual([]);
    });

    it("stays at a turn that is opened by key", async () => {
      const { props, entries, timeline, threadKey, jump } = leaveFarUp("opened-by-key");
      // As in the app, which does not follow a thread that was left above its end.
      Object.assign(props, { liveFollowEnabled: false });
      const runId = RunId.make("opened-by-key");
      const done = message("Done", { role: "assistant", runId }, "final");
      const items = [...entries, ...retriedWork(runId), done];
      await using screen = await renderElement(timeline({ threadKey, items }));
      using painted = recordPaintedRows(props.listRef);
      await painted.next(4);
      const heading = screen.getByRole("button", { name: /^Worked for/ });
      (heading.element() as HTMLElement).focus({ preventScroll: true });
      await userEvent.keyboard("{Enter}");
      await expect.element(heading).toHaveAttribute("aria-expanded", "true");
      expect(screen.text()).not.toContain("Going to");
      const { top } = heading.element().getBoundingClientRect();
      await screen.rerender(timeline({ threadKey, items: [...older, ...items] }));
      await act(() => jump.finish());
      await painted.next(12);
      expect(heading.element().getBoundingClientRect().top).toBeCloseTo(top, 0);
    });
  });

  it("keeps the saved place when a press comes before a thread that still loads was seen", async () => {
    const { props, entries, timeline, onLoadEarlier } = historyScrollFixture();
    const threadKey = `${props.routeThreadKey}-pressed-while-loading`;
    const place = { rowId: "entry-previous-5", offsetWithinRow: 24, scrollOffset: 0 };
    rememberTimelinePosition(threadKey, { ...place, atEnd: false }, false);
    onLoadEarlier.mockReturnValue(pendingHistoryLoad().promise);
    const withPress = (thread: string, items = entries) => (
      <>
        {timeline({ threadKey: thread, items })}
        <OnShow
          thread={thread}
          onShow={() =>
            props.listRef
              .current!.getScrollableNode()!
              .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
          }
        />
      </>
    );
    using painted = recordPaintedRows(props.listRef);
    await using screen = await renderElement(withPress(props.routeThreadKey));
    await screen.rerender(withPress(threadKey));
    await painted.next(4);
    // A new message changes the size, and with it the app looks again at where the thread stands.
    await screen.rerender(withPress(threadKey, [...entries, message("New", {}, "history-new")]));
    await painted.next(8);
    expect(readTimelinePosition(threadKey)).toMatchObject(place);
  });

  it("keeps history requests separate from animated row reveals", async () => {
    const { props, timeline, onLoadEarlier } = historyScrollFixture();
    await using _screen = await renderElement(timeline());
    const list = props.listRef.current!;
    const viewport = list.getScrollableNode()!;
    await waitForHistoryListLoaded(viewport);

    // The click that asks for the row tells the timeline that the reader moves.
    viewport.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await act(async () => {
      await list.scrollToIndex({ index: 0, animated: true });
    });
    await vi.waitFor(() => expect(viewport.scrollTop).toBeLessThan(100));
    expect(onLoadEarlier).not.toHaveBeenCalled();

    await act(() => historyWheelUp(viewport));
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);
  });

  it("clears scroll intent and an interrupted history request when changing threads", async () => {
    const { props, timeline, onLoadEarlier } = historyScrollFixture();
    const interrupted = pendingHistoryLoad();
    const retry = pendingHistoryLoad();
    onLoadEarlier.mockReturnValueOnce(interrupted.promise).mockReturnValueOnce(retry.promise);
    await using screen = await renderElement(timeline());
    const viewport = props.listRef.current!.getScrollableNode()!;
    await waitForHistoryListLoaded(viewport);
    await act(() => {
      setHistoryScrollTop(viewport, 100);
      historyWheelUp(viewport);
    });
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);
    await act(() => {
      setHistoryScrollTop(viewport, 900);
      historyWheelUp(viewport);
    });

    const other = `${props.routeThreadKey}-other`;
    rememberTimelinePosition(
      other,
      { rowId: "entry-history-0", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await screen.rerender(timeline({ threadKey: other }));
    await vi.waitFor(() => expect(viewport.scrollTop).toBeLessThan(100));
    await act(() => viewport.dispatchEvent(new Event("scroll")));
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);

    await screen.rerender(timeline());
    expect(props.listRef.current!.getScrollableNode()).toBe(viewport);
    await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(600));
    await waitForDrawnFrame(viewport);
    // The reader can interrupt a restore that is still waiting on row measurements. Right after the
    // last wheel event, only a stronger one is a new gesture and not the old one coasting on.
    await act(() => historyWheelUp(viewport, -60));
    await act(() => {
      setHistoryScrollTop(viewport, 100);
      historyWheelUp(viewport);
    });
    expect(onLoadEarlier).toHaveBeenCalledTimes(2);
    await act(() => {
      interrupted.finish();
      retry.finish();
    });
  });

  it.each(["an error clears", "the snapshot restores an earlier cursor"])(
    "accepts an upward retry on the same cursor after %s",
    async (reason) => {
      const { props, timeline, onLoadEarlier } = historyScrollFixture();
      const load = pendingHistoryLoad();
      onLoadEarlier.mockReturnValueOnce(load.promise);
      await using screen = await renderElement(timeline());
      const viewport = props.listRef.current!.getScrollableNode()!;
      await waitForHistoryListLoaded(viewport);
      await act(() => {
        setHistoryScrollTop(viewport, 0);
        historyWheelUp(viewport);
      });
      expect(onLoadEarlier).toHaveBeenCalledTimes(1);

      const history =
        reason === "an error clears"
          ? { error: "Connection lost" }
          : { historyCursor: "new-snapshot" };
      await screen.rerender(timeline({ history: { loading: true } }));
      await screen.rerender(timeline({ history }));
      if (history.error) await act(() => historyWheelUp(viewport));
      expect(onLoadEarlier).toHaveBeenCalledTimes(1);

      await screen.rerender(timeline());
      await act(() => historyWheelUp(viewport));
      expect(onLoadEarlier).toHaveBeenCalledTimes(2);
      await act(() => load.finish());
    },
  );

  it("settles when equally long messages have very different rendered heights", async () => {
    const props = baseProps();
    const tall = message("a\n\n".repeat(6000), { role: "assistant" }, "tall");
    const earlier = Array.from({ length: 80 }, (_, index) =>
      message(
        `<details><summary>Reply ${index}</summary>${"compact ".repeat(2250)}</details>`,
        { role: "assistant" },
        `earlier-${index}`,
      ),
    );
    let nestedCommits = 0;
    let maxNestedCommits = 0;
    const onRender = (_id: string, phase: string) => {
      nestedCommits = phase === "nested-update" ? nestedCommits + 1 : 0;
      maxNestedCommits = Math.max(maxNestedCommits, nestedCommits);
    };
    const timeline = (entries: Entry[]) => (
      <Profiler id="timeline" onRender={onRender}>
        <MessagesTimeline {...props} timelineEntries={entries} />
      </Profiler>
    );
    await using screen = await renderElement(timeline([tall]));
    await vi.waitFor(() =>
      expect(props.listRef.current?.getState().sizeAtIndex(0)).toBeGreaterThan(100_000),
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await screen.rerender(timeline([...earlier, tall]));
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 0, animated: false });
    });
    await vi.waitFor(async () => {
      await act(() => {
        viewport.scrollTop = 0;
        viewport.dispatchEvent(new Event("scroll"));
      });
      expect(screen.text().includes("Reply 0")).toBe(true);
      expect(props.listRef.current!.getState().sizeAtIndex(0)).toBeGreaterThan(0);
    });
    expect(maxNestedCommits).toBeLessThan(20);
  });

  it("folds a user message only when the fold hides at least as much as it shows", async () => {
    setup();
    await using screen = await renderTimeline([
      message(lines(12), {}, "medium"),
      message(lines(60), {}, "long"),
    ]);
    const shown = () =>
      screen.buttons("Show full message").filter((button) => button.checkVisibility());
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    const [medium, long] = [
      ...screen.container.querySelectorAll<HTMLElement>("[data-user-message-body]"),
    ];
    expect(medium!.dataset.userMessageCollapsible).toBe("false");
    expect(medium!.textContent).toContain("Line 11");
    const foldedHeight = long!.offsetHeight;
    await click(shown()[0]!);
    expect(long!.offsetHeight).toBeGreaterThanOrEqual(foldedHeight * 2);
  });

  it("opens at the end of long folded messages without moving afterwards", async () => {
    setup();
    const props = baseProps();
    const entries = Array.from({ length: 24 }, (_, index) =>
      message(lines(60), index % 2 ? { role: "assistant" } : {}, `long-${index}`),
    );
    using painted = recordPaintedRows(props.listRef);
    await using _screen = await renderElement(
      <MessagesTimeline {...props} timelineEntries={entries} />,
    );
    await painted.next(21);

    expect(document.querySelector('[data-user-message-collapsed="true"]')).not.toBeNull();
    expect(painted.frames.filter(({ unfolded }) => unfolded > 0)).toEqual([]);
    expect(outOfPlace(painted.frames)).toEqual([]);
  });

  it("moves no row while a sync line comes and goes", async () => {
    setup();
    const props = { ...baseProps(), contentInsetEndAdjustment: 200 };
    const entries = Array.from({ length: 20 }, (_, index) =>
      message(lines(6), index % 2 ? { role: "assistant" } : {}, `synced-${index}`),
    );
    const timeline = (syncStatus: ReactNode) => (
      <MessagesTimeline {...props} timelineEntries={entries} syncStatus={syncStatus} />
    );
    using painted = recordPaintedRows(props.listRef);
    await using screen = await renderElement(timeline(null));
    await painted.next(6);
    for (const status of [<ThreadSyncLine key="sync" phase="syncing" />, null]) {
      await screen.rerender(timeline(status));
      expect(screen.container.querySelector("[data-composer-sync-status]") !== null).toBe(
        status !== null,
      );
      await painted.next(6);
    }
    expect(outOfPlace(painted.frames)).toEqual([]);
  });

  it("opens at the end with the view filled and few rows beyond it", async () => {
    setup();
    const replies = Array.from({ length: 40 }, (_, index) =>
      message(`Reply ${index}\n\n${"line\n\n".repeat(4)}`, { role: "assistant" }, `r-${index}`),
    );
    let mounted = 0;
    const observer = new MutationObserver(() => {
      mounted = Math.max(mounted, document.querySelectorAll("[data-timeline-row-id]").length);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    await using screen = await renderTimeline(replies);
    const rows = () =>
      [...screen.container.querySelectorAll("[data-timeline-row-id]")].map((row) =>
        row.getBoundingClientRect(),
      );
    const view = screen.container.getBoundingClientRect();
    const inView = () => rows().filter((row) => row.bottom > view.top && row.top < view.bottom);
    await vi.waitFor(() => {
      expect(screen.text()).toContain("Reply 39");
      expect(Math.min(...inView().map((row) => row.top))).toBeLessThanOrEqual(view.top);
    });
    observer.disconnect();
    expect(mounted - inView().length).toBeLessThanOrEqual(4);
  });

  // The list must not show its rows while a message can still fold and leave a gap above it.
  it.each(
    [600, 850, 1200].flatMap((height) =>
      Object.entries({
        "made-up": ROTATED_MESSAGE_MIXES,
        recorded: RECORDED_MESSAGE_MIXES,
      }).flatMap(([source, mixes]) =>
        mixes.map((lineCounts, index) => ({ height, mix: `${source} mix ${index}`, lineCounts })),
      ),
    ),
  )(
    "shows every row in place from the first frame, $mix in a view $height px high",
    async ({ height, lineCounts }) => {
      setup();
      const props = baseProps();
      const entries = lineCounts.map((count, index) =>
        message(lines(Math.abs(count)), count < 0 ? { role: "assistant" } : {}, `mixed-${index}`),
      );
      using painted = recordPaintedRows(props.listRef);
      await using _screen = await renderElement(
        <div style={{ height, display: "flex", flexDirection: "column" }}>
          <MessagesTimeline {...props} timelineEntries={entries} />
        </div>,
      );
      await painted.next(13);
      expect(outOfPlace(painted.frames)).toEqual([]);
    },
  );

  it("folds a message that grows past the limit, and keeps one open that the reader opened", async () => {
    setup();
    const props = baseProps();
    const timeline = (grown: number) => (
      <MessagesTimeline
        {...props}
        timelineEntries={[
          message(lines(grown), {}, "growing"),
          message(lines(30 + grown), {}, "opened"),
          message("Done", { role: "assistant" }, "reply"),
        ]}
      />
    );
    await using screen = await renderElement(timeline(2));
    const body = (id: string) =>
      screen.container.querySelector<HTMLElement>(
        `[data-timeline-row-id="entry-${id}"] [data-user-message-body]`,
      )!;
    const collapsed = () => [
      body("growing").dataset.userMessageCollapsed,
      body("opened").dataset.userMessageCollapsed,
    ];
    await vi.waitFor(() => expect(collapsed()).toEqual(["false", "true"]));
    const foldedHeight = body("opened").offsetHeight;
    await click(screen.buttons("Show full message").find((button) => button.checkVisibility())!);
    expect(collapsed()).toEqual(["false", "false"]);

    await screen.rerender(timeline(40));
    await vi.waitFor(() => expect(collapsed()).toEqual(["true", "false"]));
    expect(body("growing").offsetHeight).toBe(foldedHeight);
    expect(body("opened").offsetHeight).toBeGreaterThan(foldedHeight * 4);
  });

  it("keeps the clipped part of a message in reach of the keyboard and a selection", async () => {
    setup();
    await using screen = await renderTimeline([
      message(`${lines(40)}\n\n[The last link](https://example.com/last)`, {}, "long"),
      message("Short", {}, "short"),
    ]);
    await vi.waitFor(() =>
      expect(document.querySelector('[data-user-message-collapsed="true"]')).not.toBeNull(),
    );
    const link = [...screen.container.querySelectorAll("a")].find(
      (anchor) => anchor.textContent === "The last link",
    )!;
    link.focus();
    expect(document.activeElement).toBe(link);
    const selected = (id: string) => {
      const row = screen.container.querySelector(`[data-timeline-row-id="entry-${id}"]`)!;
      window.getSelection()!.selectAllChildren(row);
      return window.getSelection()!.toString();
    };
    expect(selected("long")).toContain("Line 39");
    expect(selected("short")).not.toContain("Show full message");
  });

  it("reveals a find match in the clipped part of the user's own message", async () => {
    setup();
    await using screen = await renderTimeline([message(`${lines(40)}\nThe needle`)], {
      findExpanded: true,
      findQuery: "needle",
      activeFindMatch: { entryId: "entry-message-1", runId: null, occurrence: 0 },
    });
    const body = screen.container.querySelector<HTMLElement>("[data-user-message-body]")!;
    await vi.waitFor(() => expect(body.dataset.userMessageCollapsed).toBe("false"));
    const { range } = collectThreadFindRanges(screen.container, "needle")[0]!;
    expect(range.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      body.getBoundingClientRect().bottom,
    );
  });

  it.each([
    { count: 4, folded: false },
    { count: 60, folded: true },
  ])("shows a workflow script of $count lines in place at once", async ({ count, folded }) => {
    setup();
    const props = baseProps();
    using painted = recordPaintedRows(props.listRef);
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        timelineEntries={[
          message(lines(count), {}, "script"),
          message(lines(30), { role: "assistant" }, "reply"),
        ]}
        workflowOpening={{
          messageId: "script",
          script: lines(count),
          name: "Check everything",
          description: null,
          driver: null,
          providerInstanceId: null,
          group: null,
        }}
      />,
    );
    await painted.next(13);
    expect(screen.text()).toContain("Check everything");
    expect(screen.button("Show full script").checkVisibility()).toBe(folded);
    expect(outOfPlace(painted.frames)).toEqual([]);
  });

  it("keeps the first and last message headings reachable from either end", async () => {
    setup();
    const props = baseProps();
    // Folded messages at both ends: their headings must not live inside the fold.
    const entries = Array.from({ length: 120 }, (_, index) =>
      index === 0
        ? message("First turn", { scheduledTaskId: TASK_ID }, "turn-0")
        : index === 119
          ? message(
              "Last turn",
              {
                createdBy: "agent",
                origin: {
                  kind: "thread",
                  event: "message",
                  title: "Agent",
                  threadId: ThreadId.make("thread-sender"),
                  environmentId: ENVIRONMENT_ID,
                },
              },
              "turn-119",
            )
          : message(
              `Turn ${index}:\n\n${"x ".repeat(200)}`,
              { role: index % 2 === 0 ? "user" : "assistant" },
              `turn-${index}`,
            ),
    );
    await using screen = await renderElement(
      <MessagesTimeline {...props} timelineEntries={entries} />,
    );
    const headings = () => [...screen.container.querySelectorAll("h3")];
    const headingFor = (text: string) =>
      headings().find((heading) => heading.parentElement?.textContent?.includes(text));
    const viewport = props.listRef.current!.getScrollableNode()!;
    // A screen reader scrolls the heading it moves to into view.
    const expectHeadingInView = async (text: string, neighbour: string) => {
      await act(() => headingFor(text)!.scrollIntoView({ block: "start" }));
      await vi.waitFor(() => expect(screen.text()).toContain(neighbour));
      const row = headingFor(text)!.parentElement!.getBoundingClientRect();
      const view = viewport.getBoundingClientRect();
      expect(row.top).toBeLessThan(view.bottom);
      expect(row.bottom).toBeGreaterThan(view.top);
    };

    await vi.waitFor(() => expect(screen.text()).toContain("Turn 118:"));
    expect(headings().length).toBeLessThan(entries.length / 2);
    // Wrapping follows DOM order, so the ends must also sit first and last.
    await vi.waitFor(() => {
      expect(headings()[0]).toBe(headingFor("First turn"));
      expect(headings().at(-1)).toBe(headingFor("Last turn"));
      // Legend keeps rows transparent and undoes scrolls until its initial scroll settles.
      expect(headings()[0]!.checkVisibility({ opacityProperty: true })).toBe(true);
    });

    // Until the reader does something, a check of the opening may take the chat back to its end.
    viewport.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await expectHeadingInView("First turn", "Turn 1:");
    expect(headingFor("Last turn")).toBeDefined();
    await expectHeadingInView("Last turn", "Turn 118:");
  });

  it("scrolls from the keyboard once F6 moves into the conversation", async () => {
    setup();
    const props = baseProps();
    const entries = Array.from({ length: 40 }, (_, index) =>
      message(`Turn ${index}:\n\n${"x ".repeat(200)}`, {}, `turn-${index}`),
    );
    await using _screen = await renderElement(
      <>
        <div
          {...workspaceAreaProps("conversation", 1, "Conversation")}
          className="relative flex min-h-0 flex-1 flex-col"
        >
          <MessagesTimeline {...props} timelineEntries={entries} />
        </div>
        <div {...workspaceAreaProps("composer", 2, "Message input")}>
          <button type="button">Send</button>
        </div>
      </>,
    );
    const focus = createWorkspaceFocusController(document);
    using _focus = { [Symbol.dispose]: focus.dispose };
    const viewport = props.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0));
    const atEnd = viewport.scrollTop;
    page.getByRole("button", { name: "Send" }).element().focus();
    await userEvent.keyboard("{F6}");
    focus.move(-1);
    expect(viewport).toHaveAttribute("data-workspace-keyboard-focus");
    await userEvent.keyboard("{PageUp}");
    await vi.waitFor(() => expect(viewport.scrollTop).toBeLessThan(atEnd));
  });

  it("disables the minimap's next turn button at the bottom of the thread", async () => {
    setup();
    const props = baseProps();
    const entries = Array.from({ length: 16 }, (_, index) => [
      message(`Question ${index}`, {}, `user-${index}`),
      message(`Answer ${index}`, { role: "assistant" }, `assistant-${index}`),
    ]).flat();
    await using screen = await renderTimeline(entries, props);
    const viewport = props.listRef.current!.getScrollableNode()!;
    const strips = () => [
      ...screen.container.querySelectorAll<HTMLElement>("[data-minimap-strip]"),
    ];
    // Several final turns share the last screen, so the current turn is not the last one.
    await vi.waitFor(() => {
      expect(viewport.scrollTop).toBeGreaterThan(0);
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2);
      expect(strips()[0]?.dataset.inView).toBe("false");
      expect(
        strips()
          .slice(-2)
          .map((strip) => strip.dataset.inView),
      ).toEqual(["true", "true"]);
      expect(screen.button("Previous turn")).not.toBeDisabled();
      // Legend keeps rows transparent and undoes scrolls until its initial scroll settles.
      const row = viewport.querySelector("[data-timeline-row-id]");
      expect(row?.checkVisibility({ opacityProperty: true })).toBe(true);
    });

    expect(screen.button("Next turn")).toBeDisabled();

    viewport.scrollTop -= 30;
    await vi.waitFor(() => expect(screen.button("Next turn")).not.toBeDisabled());
    // Legend keeps its initial end anchor until a scroll leaves the end, and re-pins on resize.
    viewport.scrollTop = 0;
    await vi.waitFor(() => expect(strips()[0]?.dataset.inView).toBe("true"));

    // Shrinking a detached viewport moves the bottom away without a scroll event.
    await screen.rerender(
      <MessagesTimeline {...props} timelineEntries={entries} liveFollowEnabled={false} />,
    );
    viewport.scrollTop = viewport.scrollHeight;
    await vi.waitFor(() => expect(screen.button("Next turn")).toBeDisabled());
    screen.container.style.height = "600px";
    await vi.waitFor(() => {
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeGreaterThan(
        500,
      );
      expect(screen.button("Next turn")).not.toBeDisabled();
    });

    // So does a footer that grows below a detached bottom.
    viewport.scrollTop = viewport.scrollHeight;
    await vi.waitFor(() => expect(screen.button("Next turn")).toBeDisabled());
    await screen.rerender(
      <MessagesTimeline
        {...props}
        timelineEntries={entries}
        liveFollowEnabled={false}
        footer={<div style={{ height: 400 }} />}
      />,
    );
    await vi.waitFor(() => {
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeGreaterThan(
        300,
      );
      expect(screen.button("Next turn")).not.toBeDisabled();
    });
  });

  it("reveals an unloaded minimap turn selected with Space", async () => {
    setup();
    const props = baseProps();
    // As in the app, a message entry's id is its message id.
    const own = (id: string, text: string): Entry => ({ ...message(text, {}, id), id });
    const old = own("old", "Old question");
    const recent = own("recent", "Recent question");
    const answers = Array.from({ length: 12 }, (_, index) =>
      message(`Answer ${index}\n\n${"x ".repeat(300)}`, { role: "assistant" }, `answer-${index}`),
    );
    const userTurns = [old, recent].flatMap((entry) =>
      entry.kind === "message"
        ? [
            {
              messageId: entry.message.id,
              createdAt: CREATED_AT,
              text: entry.message.text,
              replyText: null,
            },
          ]
        : [],
    );
    function Thread({ loaded }: { loaded: boolean }) {
      const [request, setRequest] = useState<NonNullable<TimelineProps["citationRequest"]> | null>(
        null,
      );
      return (
        <MessagesTimeline
          {...props}
          timelineEntries={loaded ? [old, ...answers, recent] : [...answers, recent]}
          branchOriginMessageIds={new Set(["old"])}
          userTurns={userTurns}
          onRevealMessage={(messageId) =>
            setRequest({
              key: "reveal-old",
              citation: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("t"), messageId },
            })
          }
          citationRequest={request}
          citationHistory={loaded ? { _tag: "found" } : { _tag: "loading" }}
        />
      );
    }
    await using screen = await renderElement(<Thread loaded={false} />);
    const viewport = props.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0));
    screen
      .getByRole("button", { name: /^Jump to message/ })
      .element()
      .focus();
    await userEvent.keyboard("{Home}");
    await expect
      .element(screen.getByRole("button", { name: /Old question · Side chat branch/ }))
      .toBeVisible();
    await userEvent.keyboard("[Space]");

    await screen.rerender(<Thread loaded />);
    await vi.waitFor(() => {
      const row = screen
        .getByText("Old question")
        .elements()
        .find((element) => !element.closest("[data-testid=timeline-minimap]"))!
        .getBoundingClientRect();
      const view = viewport.getBoundingClientRect();
      expect(row.top).toBeGreaterThanOrEqual(view.top);
      expect(row.bottom).toBeLessThan(view.bottom);
    });
  });

  /** Switches from a short thread to one the reader left in its middle, 10 pixels into a row. */
  async function switchToThreadLeftInItsMiddle(
    lineCounts: ReadonlyArray<number>,
    width: number,
    { atEnd = false, onShow = (_viewport: HTMLElement) => {} } = {},
  ) {
    setup();
    const base = baseProps();
    const first = "environment-local:thread-before";
    const other = `environment-local:thread-left-in-its-middle-${width}-${atEnd}`;
    const entriesOf = (id: string, counts: ReadonlyArray<number>) =>
      counts.map((count, index) =>
        message(lines(Math.abs(count)), count < 0 ? { role: "assistant" } : {}, `${id}-${index}`),
      );
    const saved = `entry-other-${Math.floor(lineCounts.length / 2)}`;
    if (!atEnd) {
      rememberTimelinePosition(
        other,
        { rowId: saved, offsetWithinRow: 10, scrollOffset: 0, atEnd: false },
        false,
      );
    }
    const show = () => onShow(base.listRef.current!.getScrollableNode()!);
    const timeline = (
      thread: string,
      timelineEntries: Entry[],
      props: Partial<TimelineProps> = {},
    ) => (
      <div style={{ width, height: 600, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline
          {...base}
          routeThreadKey={thread}
          timelineEntries={timelineEntries}
          {...props}
        />
        <OnShow thread={thread} onShow={show} />
      </div>
    );
    const screen = await renderElement(timeline(first, entriesOf("first", [3, -40, 2, -30])));
    const painted = recordPaintedRows(base.listRef);
    await screen.rerender(
      timeline(other, entriesOf("other", lineCounts), { liveFollowEnabled: atEnd }),
    );
    const viewport = base.listRef.current!.getScrollableNode()!;
    return {
      viewport,
      painted,
      key: other,
      /**
       * How far each frame has scrolled into the saved row, its largest gap, and whether it still
       * mixes in the thread before, from the first frame that shows the thread. A frame without the
       * saved row has no number.
       */
      shown: () => {
        const shows = ({ tops }: PaintedRows, id: string) =>
          [...tops.keys()].some((row) => row.startsWith(`entry-${id}-`));
        const first = painted.frames.findIndex((frame) => shows(frame, "other"));
        return painted.frames.slice(first === -1 ? painted.frames.length : first).map((frame) => ({
          above: Math.round(
            viewport.getBoundingClientRect().top - (frame.tops.get(saved) ?? Number.NaN),
          ),
          filled: frame.gap <= 60,
          mixed: shows(frame, "first"),
          fromEnd: Math.round(frame.fromEnd),
        }));
      },
      [Symbol.asyncDispose]: async () => {
        painted[Symbol.dispose]();
        await screen[Symbol.asyncDispose]();
      },
    };
  }

  it.each(
    [900, 360].flatMap((width) =>
      RECORDED_MESSAGE_MIXES.map((lineCounts, mix) => ({ width, mix, lineCounts })),
    ),
  )(
    "shows a thread where the reader left it from its first frame, recorded mix $mix at $width px",
    async ({ lineCounts, width }) => {
      await using thread = await switchToThreadLeftInItsMiddle(lineCounts, width);
      await thread.painted.next(12);
      const shown = thread.shown();
      expect(shown.length).toBeGreaterThan(5);
      for (const frame of shown) {
        expect(frame).toMatchObject({ above: 10, filled: true, mixed: false });
      }
    },
  );

  it.each([
    { left: "in its middle", atEnd: false, place: { above: 10 } },
    { left: "at its end", atEnd: true, place: { fromEnd: 0 } },
  ])(
    "shows a thread left $left in its place while a scroll in the thread before still runs",
    async ({ atEnd, place }) => {
      // Trackpad momentum: more of these arrive after the reader has opened another thread.
      const begunBefore = Array.from(
        { length: 3 },
        () => new WheelEvent("wheel", { deltaY: -40, bubbles: true }),
      );
      await using thread = await switchToThreadLeftInItsMiddle(RECORDED_MESSAGE_MIXES[1]!, 900, {
        atEnd,
        onShow: (viewport) => {
          for (const event of begunBefore) viewport.dispatchEvent(event);
        },
      });
      await thread.painted.next(12);
      const shown = thread.shown();
      expect(shown.length).toBeGreaterThan(5);
      for (const frame of shown) expect(frame).toMatchObject({ ...place, filled: true });
      expect(readTimelinePosition(thread.key)?.atEnd ?? true).toBe(atEnd);
    },
  );

  it.each([
    { left: "in its middle", atEnd: false, kept: { rowId: "entry-other-11", offsetWithinRow: 10 } },
    { left: "at its end", atEnd: true, kept: undefined },
  ])(
    "does not take where it stopped for the place of a thread left $left that was never shown",
    async ({ atEnd, kept }) => {
      await using thread = await switchToThreadLeftInItsMiddle(RECORDED_MESSAGE_MIXES[1]!, 900, {
        atEnd,
        // A press ends the restore at once, here before the thread is painted.
        onShow: (viewport) =>
          viewport.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
      });
      const { viewport } = thread;
      await thread.painted.next(12);
      const place = () => readTimelinePosition(thread.key);
      if (kept) expect(place()).toMatchObject(kept);
      else expect(place()).toBeUndefined();

      // On a slow computer the chat is back at its end by now, where a step down moves nothing.
      const chosen = 200;
      const deltaY = chosen - viewport.scrollTop;
      viewport.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
      viewport.scrollTop = chosen;
      await vi.waitFor(() => expect(place()).toMatchObject({ scrollOffset: chosen }));
    },
  );

  it("remembers where a scrollbar held since before the first view was dragged to", async () => {
    const press = (viewport: HTMLElement) => {
      const { right, top } = viewport.getBoundingClientRect();
      viewport.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, clientX: right - 2, clientY: top + 20 }),
      );
    };
    await using thread = await switchToThreadLeftInItsMiddle(RECORDED_MESSAGE_MIXES[1]!, 900, {
      onShow: press,
    });
    const { viewport } = thread;
    await thread.painted.next(4);
    viewport.scrollTop += 300;
    const dragged = viewport.scrollTop;
    await vi.waitFor(() =>
      expect(readTimelinePosition(thread.key)).toMatchObject({ scrollOffset: dragged }),
    );
    window.dispatchEvent(new PointerEvent("pointerup"));
  });

  it("hears a scroll in a thread shorter than the window, also when it was empty first", async () => {
    setup();
    const base = baseProps();
    const heard = vi.fn();
    const timeline = (thread: string, timelineEntries: Entry[]) => (
      <MessagesTimeline
        {...base}
        routeThreadKey={thread}
        timelineEntries={timelineEntries}
        onViewportAttach={(viewport) => viewport.subscribe(({ source }) => heard(source))}
      />
    );
    const short = (id: string) => [message("Short", {}, id)];
    const scrollUntilHeard = () =>
      vi.waitFor(() => {
        base.listRef
          .current!.getScrollableNode()!
          .dispatchEvent(new WheelEvent("wheel", { deltaY: 10, bubbles: true }));
        expect(heard).toHaveBeenCalledWith("wheel");
      });
    await using screen = await renderElement(timeline("environment-local:a", short("a")));
    await screen.rerender(timeline("environment-local:b", short("b")));
    await scrollUntilHeard();

    await screen.rerender(timeline("environment-local:c", []));
    expect(base.listRef.current).toBeNull();
    heard.mockClear();
    const begunBefore = new WheelEvent("wheel", { deltaY: 10, bubbles: true });
    await screen.rerender(timeline("environment-local:c", short("c")));
    base.listRef.current!.getScrollableNode()!.dispatchEvent(begunBefore);
    expect(heard).not.toHaveBeenCalledWith("wheel");
    await scrollUntilHeard();
  });

  it.each([
    { state: "holds other things but no messages", loading: false, hears: true },
    { state: "is still loading its messages", loading: true, hears: false },
  ])("a thread that $state hears a scroll at once: $hears", async ({ loading, hears }) => {
    setup();
    const base = baseProps();
    let viewport: TimelineViewport | undefined;
    const timeline = (thread: string, timelineEntries: Entry[]) => (
      <MessagesTimeline
        {...base}
        routeThreadKey={thread}
        timelineEntries={timelineEntries}
        footer={<div style={{ height: 2000 }}>Queued messages</div>}
        hideEmptyPlaceholder={loading}
        onViewportAttach={(attached) => {
          viewport = attached;
          return () => {};
        }}
      />
    );
    await using screen = await renderElement(
      timeline("environment-local:a", [message("Short", {}, "a")]),
    );
    await screen.rerender(timeline("environment-local:b", []));
    for (let frame = 0; frame < 8; frame += 1) {
      // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- the rule counts frames, and without rows nothing else tells of one
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    expect(viewport?.hasBeenSeen()).toBe(hears);
  });

  it("leaves a thread to a reader who scrolls while it is still finding its place", async () => {
    await using thread = await switchToThreadLeftInItsMiddle(RECORDED_MESSAGE_MIXES[1]!, 900);
    const { viewport } = thread;
    // Only a reader who has seen the thread can mean it.
    await vi.waitFor(() => expect(thread.shown().length).toBeGreaterThan(1));
    viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
    const from = viewport.scrollTop;
    expect(from).toBeGreaterThan(300);
    viewport.scrollTop = from - 300;
    // Scrolling up mounts and measures rows above, which moves the saved row's place in the list.
    await thread.painted.next(12);
    expect(
      thread
        .shown()
        .slice(-10)
        .map(({ above }) => above),
    ).toEqual(Array.from({ length: 10 }, () => -290));
  });

  it("enables the minimap's next turn button on a thread restored above its bottom", async () => {
    setup();
    const base = baseProps();
    const turns = (prefix: string) =>
      Array.from({ length: 16 }, (_, index) => [
        message(`${prefix} question ${index}`, {}, `${prefix}-user-${index}`),
        message(`${prefix} answer ${index}`, { role: "assistant" }, `${prefix}-assistant-${index}`),
      ]).flat();
    const other = "environment-local:thread-minimap-restored";
    rememberTimelinePosition(
      other,
      { rowId: "entry-b-user-4", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <MessagesTimeline {...base} timelineEntries={turns("a")} />,
    );
    const viewport = base.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      expect(viewport.scrollTop).toBeGreaterThan(0);
      expect(screen.button("Next turn")).toBeDisabled();
    });

    await screen.rerender(
      <MessagesTimeline
        {...base}
        routeThreadKey={other}
        timelineEntries={turns("b")}
        liveFollowEnabled={false}
      />,
    );
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-b-user-4"]');
      expect(row).not.toBeNull();
      expect(
        Math.abs(row!.getBoundingClientRect().top - viewport.getBoundingClientRect().top),
      ).toBeLessThanOrEqual(2);
      expect(screen.button("Next turn")).not.toBeDisabled();
    });
  });

  it("keeps rows in item order after a reload or thread switch, before any timer runs", async () => {
    setup();
    // NVDA's browse mode keeps the first DOM order it reads, so a timer that sorts rows later is too late.
    using _timers = fakeTimers();
    const thread = (name: string) =>
      Array.from({ length: 120 }, (_, index) =>
        message(
          `${name} turn ${index}:\n\n${"x ".repeat(200)}`,
          { role: index % 2 === 0 ? "user" : "assistant" },
          `${name}-${index}`,
        ),
      );
    const props = baseProps();
    await using screen = await renderElement(
      <MessagesTimeline {...props} timelineEntries={thread("A")} />,
    );
    const turnsInDomOrder = () =>
      [...screen.container.querySelectorAll("h3")].map((heading) =>
        Number(/turn (\d+):/.exec(heading.parentElement?.textContent ?? "")?.[1]),
      );
    const expectItemOrder = () => {
      const turns = turnsInDomOrder();
      expect(turns).toEqual(turns.toSorted((a, b) => a - b));
    };

    expect(screen.text()).toContain("A turn 118:");
    expect(turnsInDomOrder()).toContain(0);
    expectItemOrder();

    await screen.rerender(
      <MessagesTimeline
        {...props}
        routeThreadKey={`${props.routeThreadKey}-other`}
        timelineEntries={thread("B")}
      />,
    );
    expect(screen.text()).toContain("B turn 118:");
    expect(screen.text()).not.toContain("A turn");
    expectItemOrder();
  });

  it("puts rows back in item order soon after a continuous scroll stops", async () => {
    setup();
    const props = baseProps();
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        timelineEntries={Array.from({ length: 120 }, (_, index) =>
          message(
            `Turn ${index}:\n\n${"x ".repeat(200)}`,
            { role: index % 2 === 0 ? "user" : "assistant" },
            `turn-${index}`,
          ),
        )}
      />,
    );
    await vi.waitFor(() => expect(screen.text()).toContain("Turn 118:"));
    using _timers = fakeTimers();
    const turnsInDomOrder = () =>
      [...screen.container.querySelectorAll("h3")].map((heading) =>
        Number(/Turn (\d+):/.exec(heading.parentElement?.textContent ?? "")?.[1]),
      );
    const viewport = props.listRef.current!.getScrollableNode()!;

    const scroll = async (by: number) => {
      for (let step = 0; step < 40; step++) {
        await act(() => {
          viewport.scrollTop += by;
          viewport.dispatchEvent(new Event("scroll"));
          vi.advanceTimersByTime(16);
        });
      }
      // Wrapping right after a scroll must still reach the first and last message.
      expect(turnsInDomOrder()[0]).toBe(0);
      expect(turnsInDomOrder().at(-1)).toBe(119);
    };

    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(300);
    });
    await scroll(300);
    expect(turnsInDomOrder().filter((turn) => turn > 0 && turn < 100).length).toBeGreaterThan(0);
    await scroll(-300);

    await act(() => vi.advanceTimersByTime(300));
    const turns = turnsInDomOrder();
    expect(turns).toEqual(turns.toSorted((a, b) => a - b));
  });

  it("steps the minimap's next turn past two adjacent user messages", async () => {
    const props = baseProps();
    const reply = (id: string) => message("Reply.\n\n".repeat(120), { role: "assistant" }, id);
    const userIds = ["turn-0", "turn-1", "turn-2", "pair-a", "pair-b", "turn-3", "turn-4"];
    const entries = [
      ...["turn-0", "turn-1", "turn-2"].flatMap((id) => [message(id, {}, id), reply(`${id}-r`)]),
      message("pair-a", {}, "pair-a"),
      message("pair-b", {}, "pair-b"),
      reply("pair-b-r"),
      ...["turn-3", "turn-4"].flatMap((id) => [message(id, {}, id), reply(`${id}-r`)]),
    ];
    const session = cdp();
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      await using screen = await renderTimeline(entries, props);
      const viewport = props.listRef.current!.getScrollableNode()!;
      const strips = () => [...screen.container.querySelectorAll("[data-minimap-strip]")];
      const turnAtTop = () =>
        userIds.find((id) => {
          const row = screen.container.querySelector(`[data-message-id="${id}"]`);
          if (!row) return false;
          const offset = row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
          return offset >= 0 && offset < 100;
        });
      await act(() => {
        void props.listRef.current!.scrollToIndex({ index: 0, animated: false });
      });
      await vi.waitFor(() => expect(strips()[0]?.getAttribute("data-in-view")).toBe("true"));

      // Clicks again while the view has not moved, as a user would.
      for (const id of userIds.slice(1)) {
        const from = turnAtTop();
        await vi.waitFor(async () => {
          if (turnAtTop() === from) await click(screen.button("Next turn"));
          expect(turnAtTop(), "turn at the top after Next turn").toBe(id);
        });
      }
    } finally {
      await session.send("Emulation.setEmulatedMedia", { features: [] });
    }
  });

  it("preserves XML-like tags and comparisons in user messages as text", async () => {
    const source = [
      'Without reading a file, do you have <global-agent-instructions scope="workspace">',
      'Before <nested data-value="a&b">inside</nested> after',
      "</global-agent-instructions> in your context?",
      "Comparison: 2 < 3 and 5 > 4.",
    ];
    await using screen = await renderTimeline([message(source.join("\n"))]);
    for (const line of source) expect(screen.text()).toContain(line);
    expect(screen.container.querySelector("global-agent-instructions, nested")).toBeNull();
  });

  it("renders unsafe user HTML as inert source text", async () => {
    const source =
      '<script>globalThis.__weaveXss = 1</script><img src="x" onerror="globalThis.__weaveXss = 2">';
    await using screen = await renderTimeline([message(source)]);
    expect(screen.text()).toContain(source);
    expect(screen.container.querySelector("script, img")).toBeNull();
    expect((globalThis as { __weaveXss?: number }).__weaveXss).toBeUndefined();
  });

  it("keeps single tildes in user paths literal without changing double tildes or assistant text", async () => {
    const source =
      "Install the skill as ~/folder-a/skills/x, then follow the guide (~/folder-a/guide.md).";
    await using screen = await renderTimeline([
      message(source),
      message("Drop ~~the old plan~~", {}, "message-2"),
      message(source, { role: "assistant" }, "assistant-1"),
    ]);
    const [user, doubleTilde, assistant] = screen.container.querySelectorAll<HTMLElement>(
      "[data-timeline-row-kind=message]",
    );
    expect(user?.textContent).toContain(source);
    expect(user?.querySelector("del")).toBeNull();
    expect(doubleTilde?.querySelector("del")?.textContent).toBe("the old plan");
    expect(assistant?.querySelector("del")?.textContent).toBe(
      "/folder-a/skills/x, then follow the guide (",
    );
  });

  it("renders sanitized raw HTML in assistant messages", async () => {
    await using screen = await renderTimeline([
      message(
        [
          '<details onclick="globalThis.__weaveXss = 1">',
          "<summary>Safe details</summary>",
          "<script>globalThis.__weaveXss = 2</script>",
          '<img src="x" onerror="globalThis.__weaveXss = 3">',
          '<a href="javascript:globalThis.__weaveXss = 4">Unsafe link</a>',
          "</details>",
        ].join(""),
        { role: "assistant" },
      ),
    ]);
    expect(screen.container.querySelector("[data-markdown-details]")?.textContent).toContain(
      "Safe details",
    );
    expect(screen.text()).not.toContain("<details");
    expect(screen.container.querySelector("script, [onclick], [onerror]")).toBeNull();
    expect(screen.container.innerHTML).not.toContain("javascript:");
    await click(screen.button("Safe details"));
    expect((globalThis as { __weaveXss?: number }).__weaveXss).toBeUndefined();
  });

  const revealModes = ["inline", "at-end", "delayed", "grouped-delayed", "grouped-end"];
  it.each(revealModes)("reveals %s output", async (mode) => {
    const inline = mode === "inline" || mode === "at-end";
    setup();
    environmentQuery.data =
      mode === "grouped-end"
        ? {
            output: { text: `${"output line\n".repeat(10)}TOOL_INPUT_END`, truncated: false },
            running: false,
          }
        : null;
    environmentQuery.error = null;
    const props = baseProps();
    const composerOverlayHeight = mode === "grouped-end" ? 140 : 200;
    const tallEntries = Array.from({ length: 12 }, (_, index) =>
      message(
        `Message ${index}\n\n${"Long paragraph. ".repeat(80)}`,
        { role: "assistant" },
        `tall-${index}`,
      ),
    );
    const projectedItem = makeStreamingTimelineFixture().visibleTurnItems[1]!;
    const source = {
      detail: () => Atom.make(AsyncResult.initial()),
      commandOutput: () => Atom.make(AsyncResult.initial()),
    };
    let outerGrowth = false;
    let routeThreadKey = props.routeThreadKey;
    const timeline = () => (
      <MessagesTimeline
        {...props}
        routeThreadKey={routeThreadKey}
        liveFollowEnabled={false}
        {...(inline
          ? {}
          : {
              turnItemSource: {
                detail: () => source.detail(),
                commandOutput: () => source.commandOutput(),
              },
            })}
        contentInsetEndAdjustment={composerOverlayHeight}
        timelineEntries={[
          ...tallEntries.slice(0, 6),
          {
            id: "tool-near-composer",
            kind: "work",
            createdAt: CREATED_AT,
            entry: {
              id: "tool-near-composer",
              createdAt: CREATED_AT,
              label: "Example tool",
              toolTitle: "Example tool",
              tone: "tool",
              itemType: "dynamic_tool",
              toolLifecycleStatus: "completed",
              toolData: { input: { query: `${"x".repeat(1200)} TOOL_INPUT_END` } },
              ...(inline
                ? {}
                : {
                    itemType: "command_execution",
                    projectedItem,
                    structuredPayload: projectedItem.item,
                  }),
            },
          },
          ...(mode.startsWith("grouped-")
            ? [
                {
                  id: "another-tool",
                  kind: "work" as const,
                  createdAt: CREATED_AT,
                  entry: {
                    id: "another-tool",
                    createdAt: CREATED_AT,
                    label: "Other tool",
                    tone: "tool" as const,
                    itemType: "dynamic_tool" as const,
                    toolLifecycleStatus: "completed" as const,
                    toolData: { input: { query: "other" } },
                  },
                },
              ]
            : []),
          ...(mode === "grouped-end"
            ? [message("Completed.", { role: "assistant" }, "final-message")]
            : mode === "at-end"
              ? [message("Done.", { role: "assistant" }, "final-message")]
              : tallEntries.slice(6)),
          ...(outerGrowth
            ? [message("Later output\n\n".repeat(20), { role: "assistant" }, "outer-growth")]
            : []),
        ]}
      />
    );
    await using screen = await renderElement(
      mode === "grouped-delayed" ? (
        <MessagesTimeline {...props} timelineEntries={[message("Previous thread")]} />
      ) : (
        timeline()
      ),
    );
    if (mode === "grouped-end") screen.container.style.height = "648px";
    await vi.waitFor(() => expect(props.listRef.current?.getScrollableNode()).toBeTruthy());
    const viewport = props.listRef.current!.getScrollableNode()!;
    if (mode === "grouped-delayed") {
      routeThreadKey = `${routeThreadKey}-switched`;
      await screen.rerender(timeline());
      await vi.waitFor(() => expect(viewport.scrollHeight).toBeGreaterThan(3000));
      // A wheel before the thread was drawn is not heard, and the chat would go to its end later.
      using painted = recordPaintedRows(props.listRef);
      await painted.next(4);
      await act(() => viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 })));
    }
    if (mode.startsWith("grouped-")) {
      await act(() => {
        void props.listRef.current!.scrollToIndex({ index: 6, animated: false });
      });
      await vi.waitFor(() =>
        expect(
          screen.container.querySelector('[data-timeline-row-kind="work-toggle"] button'),
        ).not.toBeNull(),
      );
      const group = () =>
        screen.container.querySelector<HTMLElement>(
          '[data-timeline-row-kind="work-toggle"] button',
        )!;
      await click(group());
      await vi.waitFor(() =>
        expect(
          screen.container.querySelector('[data-work-entry-id="tool-near-composer"]'),
        ).not.toBeNull(),
      );
      if (mode === "grouped-delayed") {
        await click(
          screen.container.querySelector<HTMLElement>('[data-work-entry-id="tool-near-composer"]')!,
        );
        await vi.waitFor(() => expect(screen.text()).toContain("Loading output"));
        await click(group());
        await vi.waitFor(() => expect(group().getAttribute("aria-expanded")).toBe("false"));
      }
    }
    const header = () => {
      if (mode === "grouped-end")
        return screen.container.querySelector<HTMLElement>(
          '[data-work-entry-id="tool-near-composer"]',
        )!;
      if (mode === "grouped-delayed")
        return screen.container.querySelector<HTMLElement>(
          '[data-timeline-row-kind="work-toggle"] button',
        )!;
      const rows = screen.container.querySelectorAll<HTMLElement>(
        '[data-timeline-row-kind="work"] [role="button"]',
      );
      if (!rows[0]) throw new Error(screen.text());
      return rows[0];
    };
    const visibleBottom = () => viewport.getBoundingClientRect().bottom - composerOverlayHeight;
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 6, animated: false });
    });
    if (mode === "at-end") {
      await act(() => {
        void props.listRef.current!.scrollToEnd({ animated: false });
      });
      await vi.waitFor(() =>
        expect(resolveTimelineIsAtEnd(props.listRef.current!.getState())).toBe(true),
      );
    } else {
      await vi.waitFor(async () => {
        await act(() => {
          viewport.scrollTop += header().getBoundingClientRect().bottom - (visibleBottom() - 8);
          viewport.dispatchEvent(new Event("scroll"));
        });
        expect(resolveTimelineIsAtEnd(props.listRef.current!.getState())).toBe(false);
        expect(header().getBoundingClientRect().bottom).toBeLessThanOrEqual(visibleBottom());
        expect(header().getBoundingClientRect().top).toBeGreaterThan(
          viewport.getBoundingClientRect().top,
        );
      });
    }

    const collapsedScrollTop = viewport.scrollTop;
    using scrollBy = vi.spyOn(viewport, "scrollBy");
    // The nested row can measure before the outer scroller gains its new range.
    if (mode === "grouped-delayed") scrollBy.mockImplementationOnce(() => {});
    await click(header());
    if (mode === "grouped-delayed") {
      await vi.waitFor(() => expect(scrollBy).toHaveBeenCalled());
      outerGrowth = true;
      await screen.rerender(timeline());
      await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(collapsedScrollTop));
    }
    if (!inline && mode !== "grouped-end") {
      await vi.waitFor(() =>
        expect(header().getBoundingClientRect().bottom).toBeLessThanOrEqual(visibleBottom() + 1),
      );
      await vi.waitFor(() => expect(screen.text()).toContain("Loading output"));
      environmentQuery.data = {
        output: { text: `${"output line\n".repeat(20)}TOOL_INPUT_END`, truncated: false },
        running: false,
      };
      await screen.rerender(timeline());
    }
    const inputEnd = () =>
      Array.from(screen.container.querySelectorAll<HTMLElement>("*")).findLast((element) =>
        element.textContent?.includes("TOOL_INPUT_END"),
      )!;
    await vi.waitFor(() =>
      expect(inputEnd().getBoundingClientRect().bottom).toBeLessThanOrEqual(visibleBottom() + 1),
    );
    await vi.waitFor(() =>
      expect(header().getBoundingClientRect().top).toBeGreaterThanOrEqual(
        viewport.getBoundingClientRect().top,
      ),
    );
  });
});

function usageLimitEntries(resetAt: string) {
  const threadId = ThreadId.make("usage-limit-thread");
  const at = DateTime.makeUnsafe(CREATED_AT);
  return deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [
      {
        position: 0,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make("usage-limit"),
        item: {
          id: TurnItemId.make("usage-limit"),
          threadId,
          runId: RunId.make("usage-limit-run"),
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 0,
          title: null,
          startedAt: at,
          completedAt: at,
          updatedAt: at,
          type: "error",
          status: "failed",
          failure: {
            class: "usage_limit",
            message: "You've hit your usage limit.",
            code: null,
            retryable: true,
            resetAt,
          },
        },
      },
    ],
    optimisticMessages: [],
  });
}

describe("MessagesTimeline usage limit notice", () => {
  it("labels the retry time with the viewer's timezone", async () => {
    await using screen = await renderTimeline(usageLimitEntries("2026-03-17T19:30:00.000Z"));
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(screen.text()).toMatch(/Usage limit reached\. Retry after .+\./);
    expect(screen.text()).toContain(`(${timeZone})`);
  });

  it("keeps the retry time in the named zone after the viewer's timezone changes", async () => {
    const resetAt = "2026-07-01T19:30:00.000Z";
    const session = cdp();
    await session.send("Emulation.setTimezoneOverride", { timezoneId: "Europe/Madrid" });
    try {
      {
        await using _madrid = await renderTimeline(usageLimitEntries(resetAt));
      }
      await session.send("Emulation.setTimezoneOverride", { timezoneId: "America/New_York" });
      await using screen = await renderTimeline(usageLimitEntries(resetAt));
      const newYorkTime = new Date(resetAt).toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
        timeZone: "America/New_York",
      });
      expect(screen.text()).toContain(`${newYorkTime} (America/New_York)`);
    } finally {
      await session.send("Emulation.setTimezoneOverride", { timezoneId: "" });
    }
  });
});

const CITATION_REQUEST = {
  key: "activation-1",
  citation: {
    version: 1,
    environmentId: ENVIRONMENT_ID,
    threadId: ThreadId.make("thread-cited"),
    messageId: MessageId.make("cited"),
    text: "the cited answer",
    start: 0,
    end: 16,
    prefix: "",
    suffix: "",
  },
} satisfies NonNullable<TimelineProps["citationRequest"]>;

describe("MessagesTimeline citations", () => {
  it("offers Cite for text an agent sent with send_to_user", async () => {
    const text = "The draft the next question refers to";
    await using screen = await renderTimeline(
      [
        {
          id: "sent",
          kind: "sent-message",
          createdAt: CREATED_AT,
          runId: RunId.make("run-sent"),
          text,
        },
      ],
      { onCiteAssistantText: () => true },
    );
    await expect.element(screen.getByText(text)).toHaveStyle({ pointerEvents: "auto" });
    await userEvent.tripleClick(screen.getByText(text));
    await expect
      .element(page.getByRole("button", { name: "Cite selection in composer" }))
      .toBeVisible();
  });

  it("branches from the nested timeline's normalized assistant selection", async () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[2]!;
    if (source.item.type !== "assistant_message" || source.item.runId === null)
      throw new Error("Expected fixture reply and run");
    const stableSideChatRunIds = new Set([source.item.runId]);
    const text = "Rendered punctuation 🚀";
    const innerEntries = deriveTimelineEntriesFromVisibleTurnItems({
      optimisticMessages: [],
      visibleTurnItems: [
        { ...source, item: { ...source.item, text: `**${text}**`, status: "completed" } },
      ],
    });
    const parentBranch = vi.fn(async () => true);
    const childBranch = vi.fn(async () => false);
    await using screen = await renderTimeline(
      [message("Parent reply", { role: "assistant" }, "parent-reply")],
      {
        onCiteAssistantText: () => true,
        onBranchAssistantText: parentBranch,
        inlineSideChats: () =>
          inlineSideChat(
            <MessagesTimeline
              {...baseProps()}
              inFlow
              routeThreadKey={`environment-local:${source.sourceThreadId}`}
              timelineEntries={innerEntries}
              onCiteAssistantText={() => true}
              onBranchAssistantText={childBranch}
              stableSideChatRunIds={stableSideChatRunIds}
            />,
          ),
      },
    );
    await userEvent.tripleClick(screen.getByText(text));
    const cite = page.getByRole("button", { name: "Cite selection in composer" });
    const branch = page.getByRole("button", { name: "Drill in", exact: true });
    await expect.element(branch).toBeVisible();
    await userEvent.keyboard("{Tab}");
    await expect.element(cite).toHaveFocus();
    await userEvent.keyboard("{Tab}{Enter}");
    expect(childBranch).toHaveBeenCalledExactlyOnceWith({
      messageId: source.item.messageId,
      text,
      start: 0,
      end: text.length,
      prefix: "",
      suffix: "",
    });
    expect(parentBranch).not.toHaveBeenCalled();
    expect(window.getSelection()?.toString().trim()).toBe(text);
  });

  it("shows a drill-in after the paragraph its passage ends in", async () => {
    await using screen = await renderTimeline(
      [message("Opening idea.\n\nMiddle detail.\n\nClosing note.", { role: "assistant" }, "reply")],
      {
        inlineSideChats: () => [
          ...inlineSideChat(<p>Opening drill</p>, "Opening idea.\n\n", "opening"),
          ...inlineSideChat(<p>Closing drill</p>, "note", "closing"),
        ],
      },
    );
    const text = (value: string) => screen.getByText(value, { exact: true }).element();
    await expect.element(screen.getByText("Opening drill")).toBeVisible();
    const order = [
      "Opening idea.",
      "Opening drill",
      "Middle detail.",
      "Closing note.",
      "Closing drill",
    ].map(text);
    for (const [index, node] of order.slice(1).entries()) {
      expect(order[index]!.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    }
  });

  it("reveals a citation three inline transcripts deep using the root scroller", async () => {
    const branch = (depth: number): ReactNode => (
      <MessagesTimeline
        {...baseProps()}
        inFlow
        routeThreadKey={`environment-local:drill-${depth}`}
        citationRequest={
          depth === 3
            ? {
                key: "nested-citation",
                citation: {
                  ...CITATION_REQUEST.citation,
                  environmentId: EnvironmentId.make("environment-local"),
                  threadId: ThreadId.make("drill-3"),
                  messageId: MessageId.make("drill-3"),
                  text: "Drill 3",
                  start: 0,
                  end: 7,
                },
              }
            : null
        }
        citationHistory={{ _tag: "found" }}
        timelineEntries={[message(`Drill ${depth}`, { role: "assistant" }, `drill-${depth}`)]}
        inlineSideChats={depth < 3 ? () => inlineSideChat(branch(depth + 1)) : undefined}
      />
    );
    await using screen = await renderTimeline(
      [message("Parent reply", { role: "assistant" }, "parent-reply")],
      { inlineSideChats: () => inlineSideChat(branch(1)) },
    );
    await expect.element(screen.getByText("Drill 3", { exact: true })).toBeVisible();
    const deepest = screen.getByText("Drill 3", { exact: true }).element();
    expect(document.querySelectorAll(".messages-timeline-scroll")).toHaveLength(1);
    expect(deepest.closest(".messages-timeline-scroll")).not.toBeNull();
    let count = 0;
    for (let node = deepest.parentElement; node; node = node.parentElement) {
      if (node.hasAttribute("data-inline-side-chat-transcript")) count += 1;
    }
    expect(count).toBe(3);
    await vi.waitFor(() =>
      expect(deepest.closest("[data-assistant-citation-source]")).toHaveAttribute(
        "data-citation-highlighted",
        "true",
      ),
    );
  });

  it("lands a citation present at mount under StrictMode", async () => {
    setup();
    await using _screen = await renderElement(
      <StrictMode>
        <MessagesTimeline
          {...baseProps()}
          timelineEntries={[
            message("A question", {}, "question"),
            message("the cited answer", { role: "assistant" }, "cited"),
          ]}
          citationRequest={CITATION_REQUEST}
          citationHistory={{ _tag: "found" }}
        />
      </StrictMode>,
      // The test router mounts route content without StrictMode's effect replay.
      { router: false },
    );
    // StrictMode replays effect cleanups on mount; the activation must survive them.
    await vi.waitFor(() =>
      expect(document.querySelector("[data-citation-highlighted]")?.textContent).toContain(
        "the cited answer",
      ),
    );
  });

  it("opens the superseded attempt that folds the cited response", async () => {
    setup();
    const runId = RunId.make("run-steered");
    const attempt = (id: string, ordinal: number, status: "superseded" | "running") => ({
      id: RunAttemptId.make(id),
      runId,
      attemptOrdinal: ordinal,
      rootNodeId: `node-${id}` as never,
      status,
      completedAt: null,
    });
    const superseded = attempt("attempt-1", 1, "superseded");
    const active = attempt("attempt-2", 2, "running");
    const inAttempt = (entry: Entry, entryAttempt: typeof superseded): Entry => ({
      ...entry,
      attempt: entryAttempt,
    });
    await using _screen = await renderTimeline(
      [
        inAttempt(message("Build it", { runId }, "question"), superseded),
        inAttempt(message("the cited answer", { role: "assistant", runId }, "cited"), superseded),
        inAttempt(message("Change direction", { runId }, "steer"), active),
        inAttempt(message("Current response", { role: "assistant", runId }, "current"), active),
      ],
      {
        latestRun: { runId, status: "running", startedAt: CREATED_AT, completedAt: null },
        citationRequest: CITATION_REQUEST,
        citationHistory: { _tag: "found" },
      },
    );
    await vi.waitFor(() =>
      expect(document.querySelector("[data-citation-highlighted]")?.textContent).toContain(
        "the cited answer",
      ),
    );
  });

  it("waits for cited history to load before giving up on a response outside the window", async () => {
    setup();
    using toast = vi.spyOn(toastManager, "add");
    const props = baseProps();
    const citationRequest = CITATION_REQUEST;
    const recent = message("A recent question", {}, "recent");
    const timeline = (entries: Entry[], citationHistory: CitedHistory) => (
      <MessagesTimeline
        {...props}
        timelineEntries={entries}
        citationRequest={citationRequest}
        citationHistory={citationHistory}
      />
    );
    await using screen = await renderElement(timeline([recent], { _tag: "loading" }));
    await expect.element(screen.getByText("A recent question")).toBeVisible();

    await screen.rerender(
      timeline([message("the cited answer", { role: "assistant" }, "cited"), recent], {
        _tag: "found",
      }),
    );
    await expect.element(screen.getByText("the cited answer")).toBeVisible();
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("MessagesTimeline automation prompts", () => {
  it("keeps automation prompts readable and copyable in their sender card", async () => {
    setup({ scheduledTasks: [{ id: TASK_ID, title: "Nightly triage" }] });
    await using screen = await renderTimeline([
      message(AUTOMATION_PROMPT, { scheduledTaskId: TASK_ID }),
    ]);
    expect(screen.text()).toContain("Nightly triage");
    expect(screen.text()).toContain("Label every new issue and close duplicates.");
    expect(screen.buttons(/copy/i)).not.toHaveLength(0);
  });

  it("leaves ordinary user messages as full bubbles", async () => {
    setup();
    await using screen = await renderTimeline([message(AUTOMATION_PROMPT)]);
    expect(screen.buttons(/^Automation/)).toHaveLength(0);
    expect(screen.text()).toContain("Label every new issue and close duplicates.");
  });

  it("reveals a find match beyond the folded automation prompt's initial viewport", async () => {
    setup();
    const prompt = `${"Inspect the next item.\n\n".repeat(16)}Close duplicates.`;
    await using screen = await renderTimeline([message(prompt, { scheduledTaskId: TASK_ID })], {
      findExpanded: true,
      findQuery: "duplicates",
      activeFindMatch: { entryId: "entry-message-1", runId: null, occurrence: 0 },
    });
    await expect
      .element(screen.getByRole("button", { name: /^Automation Automation:/ }))
      .toHaveAttribute("aria-expanded", "true");
    const { range } = collectThreadFindRanges(screen.container, "duplicates")[0]!;
    const details = screen.container.querySelector("[data-thread-find-text]")!;
    expect(range.getBoundingClientRect().top - details.getBoundingClientRect().top).toBeGreaterThan(
      384,
    );
    expect(range.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      details.getBoundingClientRect().bottom,
    );
  });

  it("keeps edit-from-here available on an automation prompt", async () => {
    setup();
    const runId = RunId.make("run-1");
    await using screen = await renderTimeline(
      [
        message(
          AUTOMATION_PROMPT,
          { scheduledTaskId: TASK_ID, runId, inputIntent: "turn_start" },
          "user-1",
        ),
        message("Done", { role: "assistant", runId }, "assistant-1"),
      ],
      {
        supportsConversationRollback: true,
        threadStartCheckpointAvailable: true,
        turnDiffSummaries: [
          {
            runId,
            checkpointTurnCount: 1,
            checkpointRef: "checkpoint-1" as never,
            status: "ready",
            files: [],
            assistantMessageId: MessageId.make("assistant-1"),
            completedAt: CREATED_AT,
          },
        ],
      },
    );
    expect(screen.buttons("Edit from here")).toHaveLength(1);
  });
});

const SENDER_THREAD_ID = ThreadId.make("thread-sender");
const AGENT_MESSAGE = "Review finished\n\nThe migration drops the index before backfilling it.";

describe("MessagesTimeline agent messages", () => {
  it("opens the source thread from its sender card", async () => {
    setup();
    const onOpenThread = vi.fn();
    await using screen = await renderTimeline(
      [
        message(AGENT_MESSAGE, {
          createdBy: "agent",
          origin: {
            kind: "thread",
            event: "message",
            title: "Agent",
            threadId: SENDER_THREAD_ID,
            environmentId: ENVIRONMENT_ID,
          },
        }),
      ],
      { onOpenThread },
    );
    expect(screen.text()).toContain("The migration drops the index before backfilling it.");
    await screen.getByRole("link", { name: "Thread, Agent" }).click();
    expect(onOpenThread).toHaveBeenCalledWith(SENDER_THREAD_ID, ENVIRONMENT_ID);
  });

  it("keeps messages sent by Weavewing readable", async () => {
    setup();
    await using screen = await renderTimeline([
      message(AGENT_MESSAGE, { createdBy: "agent", creationSource: "server" }),
    ]);
    expect(screen.buttons(/^Message from/)).toHaveLength(0);
    expect(screen.text()).toContain("drops the index");
  });

  it("reveals a find match inside a folded agent message", async () => {
    setup();
    const text = `${"Checked the next file.\n\n".repeat(16)}The migration drops the index.`;
    await using screen = await renderTimeline(
      [
        message(text, {
          createdBy: "agent",
          origin: {
            kind: "thread",
            event: "message",
            title: "Agent",
            threadId: SENDER_THREAD_ID,
            environmentId: ENVIRONMENT_ID,
          },
        }),
      ],
      {
        findExpanded: true,
        findQuery: "drops the index",
        activeFindMatch: { entryId: "entry-message-1", runId: null, occurrence: 0 },
      },
    );
    await expect
      .element(screen.getByRole("button", { name: /^Message from thread Agent:/ }))
      .toHaveAttribute("aria-expanded", "true");
    const { range } = collectThreadFindRanges(screen.container, "drops the index")[0]!;
    const body = screen.container.querySelector("[data-user-message-body]")!;
    expect(range.getBoundingClientRect().height).toBeGreaterThan(0);
    expect(range.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      body.getBoundingClientRect().bottom,
    );
  });
});

describe("MessagesTimeline sent references", () => {
  const answer = {
    version: 1 as const,
    kind: "artifact-answer" as const,
    contextId: ComposerContextId.make("answer_q1"),
    label: "Q1: Pick a cache",
    artifactId: THREAD_QUESTIONS_ARTIFACT_ID,
    questionId: "Q1",
    answerRevision: 0,
    title: "Q1: Pick a cache",
    artifactVersion: 1,
    question: "Which cache should the build use?",
    choice: "Shared cache",
    note: "Keep the shared cache warm between runs",
  };
  const terminal = {
    version: 1 as const,
    kind: "terminal" as const,
    contextId: ComposerContextId.make("terminal_t1"),
    label: "Build output",
    terminalId: "t1",
    terminalLabel: "Terminal 1",
    lineStart: 1,
    lineEnd: 2,
    text: "compiled 42 modules\nrollout done",
  };
  const element = {
    version: 1 as const,
    kind: "element" as const,
    contextId: ComposerContextId.make("element_e1"),
    label: "Save button",
    pageUrl: "http://localhost:3000/settings",
    pageTitle: "Settings",
    tagName: "button",
    selector: "#save",
    htmlPreview: "<button id=save>Save</button>",
    componentName: null,
    source: null,
    styles: "",
  };
  const records = [answer, terminal, element];
  const sentMessage = (id = "message-1") =>
    message(
      `Here is my answer ${records.map(formatComposerContextReference).join(" ")}`,
      { context: { version: 1, records } },
      id,
    );

  it("shows answers in full and opens other references from the keyboard", async () => {
    setup();
    await using screen = await renderTimeline([sentMessage()]);
    await expect.element(screen.getByText(answer.note)).toBeVisible();
    await expect.element(screen.getByText(answer.question)).toBeVisible();
    expect(screen.text()).not.toContain("rollout done");

    const toggle = screen.getByRole("button", { name: "Show what Build output sent" });
    (toggle.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    const hide = screen.getByRole("button", { name: "Hide what Build output sent" });
    await expect.element(hide).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText(/rollout done/)).toBeVisible();
    expect(document.activeElement).toBe(hide.element());
    expect(document.getElementById(hide.element().getAttribute("aria-controls")!)).not.toBeNull();
    await userEvent.keyboard(" ");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.text()).not.toContain("rollout done");

    await userEvent.click(screen.getByRole("button", { name: "Expand all" }));
    await expect.element(screen.getByText(/rollout done/)).toBeVisible();
    await expect.element(screen.getByText("#save")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(screen.text()).not.toContain("#save");
  });

  it("shows a sent answer's note images as glyphs on its chip and with its opened note, not as markers", async () => {
    setup();
    const withImage = { ...answer, note: "Like this [Q1 image 1]" };
    const image = (name: string) => ({
      type: "image" as const,
      id: `attachment-${name}`,
      name,
      mimeType: "image/png",
      sizeBytes: 100,
    });
    await using screen = await renderTimeline([
      message(`Here is my answer ${formatComposerContextReference(withImage)}`, {
        attachments: [image("Q1-image-1.png"), image("other.png")],
        context: { version: 1, records: [withImage] },
      }),
    ]);
    const glyph = screen.getByRole("button", {
      name: "Image Q1-image-1.png on Q1. Show the image",
    });
    await expect.element(glyph).toBeVisible();
    await expect.element(screen.getByText("other.png", { exact: true })).toBeVisible();
    expect(
      screen.container.querySelectorAll('[data-slot="note-image-glyphs"] button'),
    ).toHaveLength(1);
    await expect.element(screen.getByText("Like this", { exact: true })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /^Q1 · .*Show what was sent$/ }));
    await expect.element(page.getByText("Q1 · sent answer", { exact: true })).toBeVisible();
    expect(document.body.textContent).not.toContain("[Q1 image 1]");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(glyph);
    await expect.element(page.getByRole("button", { name: "Open", exact: true })).toBeVisible();
    expect(page.getByRole("button", { name: "Remove image" }).query()).toBeNull();
    // The media above the message leaves the chip's image out.
    expect(
      [...screen.container.querySelectorAll("div")].filter(
        (node) => node.childElementCount === 0 && node.textContent === "Q1-image-1.png",
      ),
    ).toHaveLength(0);
    // Opening the answer shows the note's images with the note.
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Show the full question Q1" }));
    const thumbnails = screen.getByRole("list", { name: "Images for Q1" });
    await expect
      .element(thumbnails.getByRole("button", { name: "Open Q1-image-1.png" }))
      .toBeVisible();
    expect(thumbnails.getByRole("button").all()).toHaveLength(1);
  });

  it("shows a page answer's full text under the message", async () => {
    setup();
    const pageAnswer = {
      version: 1 as const,
      kind: "page-answer" as const,
      contextId: ComposerContextId.make("page-answer_thread-page"),
      label: "Header palettes",
      pageAttachmentId: "thread-page",
      title: "Header palettes",
      text: "Use the Harbor palette\nwith warmer greys",
    };
    await using screen = await renderTimeline([
      message(`Going with this ${formatComposerContextReference(pageAnswer)}`, {
        context: { version: 1, records: [pageAnswer] },
      }),
    ]);
    await expect.element(screen.getByText("Page answer · Header palettes")).toBeVisible();
    await expect
      .element(screen.getByText("Use the Harbor palette with warmer greys", { exact: true }))
      .toBeVisible();
  });

  it("opens each sent chip to what the message sent, with nothing to edit or remove", async () => {
    // The thread's question has changed since; the chip still shows the sent record.
    setup({
      questions: [
        {
          id: "Q1",
          prompt: "Which cache should the nightly build use?",
          details: "",
          options: [{ id: "local", label: "Local cache", description: "" }],
          recommendedOptionIds: [],
          multiSelect: false,
          state: "open",
          createdAt: CREATED_AT,
          closedAt: null,
          answer: null,
          answeredBy: null,
          replacedBy: null,
        },
      ],
    });
    const discuss = {
      version: 1 as const,
      kind: "waiting-item" as const,
      contextId: ComposerContextId.make("waiting-item_question-q2"),
      label: "Q2 · discuss · Rotate the deploy key",
      itemKind: "question" as const,
      key: "Q2",
      ref: "Q2",
      title: "Rotate the deploy key",
      note: "Which key does staging use?",
    };
    const review = {
      version: 1 as const,
      kind: "review-comment" as const,
      contextId: ComposerContextId.make("review-comment_c1"),
      label: "cache.ts L12",
      sectionId: "src/cache.ts",
      sectionTitle: "cache.ts",
      filePath: "src/cache.ts",
      startIndex: 12,
      endIndex: 12,
      rangeLabel: "+12",
      text: "Rename this to warmCache",
      diff: "@@ -12 +12 @@\n-const cold = true;\n+const warm = true;",
    };
    const pageAnswer = {
      version: 1 as const,
      kind: "page-answer" as const,
      contextId: ComposerContextId.make("page-answer_thread-page"),
      label: "Header palettes",
      pageAttachmentId: "thread-page",
      title: "Header palettes",
      text: "Use the Harbor palette",
    };
    const sent = [answer, discuss, review, pageAnswer];
    await using screen = await renderTimeline([
      message(`About these ${sent.map(formatComposerContextReference).join(" ")}`, {
        context: { version: 1, records: sent },
      }),
    ]);
    const openChip = async (name: RegExp, shows: ReadonlyArray<string>) => {
      await userEvent.click(screen.getByRole("button", { name }));
      const popup = () => document.querySelector('[data-slot="popover-popup"]');
      await vi.waitFor(() => {
        for (const text of shows) expect(popup()?.textContent).toContain(text);
      });
      expect(popup()!.querySelector("textarea, input")).toBeNull();
      expect(popup()!.textContent).not.toContain("Remove from message");
      expect(popup()!.textContent).not.toContain("Edits here change");
      await userEvent.keyboard("{Escape}");
      await vi.waitFor(() => expect(popup()).toBeNull());
    };

    await openChip(
      /^Q1 · Which cache should the… · Shared cache, with a note\. Show what was sent$/,
      [answer.question, answer.choice, answer.note],
    );
    await openChip(/^Q2 · discuss · Rotate the deploy key, with a note\. Show what was sent$/, [
      discuss.title,
      discuss.note,
    ]);
    await openChip(/^Review comment, .*Show details$/, [review.text]);
    await openChip(/^Page answer from Header palettes/, [pageAnswer.text]);
  });

  it("opens the full question from an answer or a Discuss reference, in place", async () => {
    const asked = {
      details: "Runs take **ten minutes** cold.",
      options: [
        { id: "local", label: "Local cache", description: "Fast on one machine only" },
        { id: "shared", label: "Shared cache", description: "Reused by every CI runner" },
        { id: "none", label: "No cache", description: "Always starts cold" },
      ],
      recommendedOptionIds: ["local"],
      multiSelect: false,
      createdAt: CREATED_AT,
      closedAt: CREATED_AT,
      answer: null,
      answeredBy: null,
      replacedBy: null,
    };
    setup({
      questions: [
        {
          ...asked,
          id: "Q1",
          prompt: "Which cache should the nightly build use?",
          state: "answered",
          answeredBy: "user",
        },
        {
          ...asked,
          id: "Q2",
          kind: "task",
          prompt: "Rotate the deploy key before Friday's release",
          state: "replaced",
          replacedBy: "Q4",
        },
      ],
    });
    const discuss = {
      version: 1 as const,
      kind: "waiting-item" as const,
      contextId: ComposerContextId.make("waiting-item_question-q2"),
      label: "Q2 · discuss · Rotate the deploy key",
      itemKind: "question" as const,
      key: "Q2",
      ref: "Q2",
      title: "Rotate the deploy key",
      note: "Which key does staging use?",
    };
    // An answer to a question the thread no longer has.
    const gone = {
      ...answer,
      contextId: ComposerContextId.make("answer_q9"),
      label: "Q9: Pick a region",
      questionId: "Q9",
      question: "Which region should host the cache?",
      choice: "us-east",
      note: "Closest to the runners",
    };
    const sent = [answer, discuss, gone];
    await using screen = await renderTimeline([
      message(`About these ${sent.map(formatComposerContextReference).join(" ")}`, {
        context: { version: 1, records: sent },
      }),
    ]);
    const options = () => document.querySelectorAll('[role="radiogroup"]');

    await expect.element(screen.getByText(answer.question)).toBeVisible();
    const showQ1 = screen.getByRole("button", { name: "Show the full question Q1" });
    const before = showQ1.element().getBoundingClientRect();
    await userEvent.click(showQ1);
    const hideQ1 = screen.getByRole("button", { name: "Hide the full question Q1" });
    await expect.element(screen.getByText("Reused by every CI runner")).toBeVisible();
    expect(hideQ1.element().getBoundingClientRect().top).toBe(before.top);
    // Open, the stored question's prompt replaces the one the record carried.
    await expect
      .element(screen.getByText("Which cache should the nightly build use?"))
      .toBeVisible();
    expect(screen.text()).not.toContain(answer.question);
    await expect.element(screen.getByText("ten minutes")).toBeVisible();
    await expect.element(screen.getByText("Fast on one machine only")).toBeVisible();
    await expect.element(screen.getByText("Always starts cold")).toBeVisible();
    await expect.element(screen.getByText("Recommended")).toBeVisible();
    await expect.element(screen.getByText("Received by the agent")).toBeVisible();
    const [answerOptions] = options();
    expect(
      [...answerOptions!.querySelectorAll('[role="radio"]')].map((radio) =>
        radio.getAttribute("aria-checked"),
      ),
    ).toEqual(["false", "true", "false"]);
    // Find still counts only what the message sent.
    expect(collectThreadFindRanges(screen.container, "starts cold")).toEqual([]);

    await userEvent.click(screen.getByRole("button", { name: "Show the full question Q2" }));
    await expect.element(screen.getByText(discuss.note)).toBeVisible();
    await expect
      .element(screen.getByText("Rotate the deploy key before Friday's release"))
      .toBeVisible();
    await expect.element(screen.getByText("Task")).toBeVisible();
    await expect.element(screen.getByText("Replaced by Q4")).toBeVisible();
    expect(options()).toHaveLength(2);
    expect(options()[1]!.querySelector('[aria-checked="true"]')).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Show the full question Q9" }));
    await expect
      .element(screen.getByRole("button", { name: "Hide the full question Q9" }))
      .toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText(gone.question)).toBeVisible();
    await expect.element(screen.getByText(gone.choice)).toBeVisible();
    await expect.element(screen.getByText(gone.note)).toBeVisible();
    expect(options()).toHaveLength(2);

    await userEvent.click(hideQ1);
    await expect.element(showQ1).toHaveAttribute("aria-expanded", "false");
    expect(options()).toHaveLength(1);
    await expect.element(screen.getByText(answer.question)).toBeVisible();
    await expect.element(screen.getByText(answer.note)).toBeVisible();
  });

  it("shows a discussed question inline, in order between the answers around it", async () => {
    setup({
      questions: [
        {
          id: "Q10",
          prompt: "Which region should host the cache? Latency matters most.",
          details: "",
          options: [
            { id: "east", label: "us-east", description: "Closest to the runners" },
            { id: "west", label: "us-west", description: "Cheaper storage" },
          ],
          recommendedOptionIds: [],
          multiSelect: false,
          state: "open",
          createdAt: CREATED_AT,
          closedAt: null,
          answer: null,
          answeredBy: null,
          replacedBy: null,
        },
      ],
    });
    const answered = (questionId: string, choice: string) => ({
      ...answer,
      contextId: ComposerContextId.make(`answer_${questionId}`),
      label: `${questionId}: Pick`,
      questionId,
      question: `What should ${questionId} settle?`,
      choice,
      note: "",
    });
    const discuss = {
      version: 1 as const,
      kind: "waiting-item" as const,
      contextId: ComposerContextId.make("waiting-item_question-Q10"),
      label: "Q10 · discuss · Which region should host the cache?",
      itemKind: "question" as const,
      key: "Q10",
      ref: "Q10",
      title: "Which region should host the cache?",
      note: "Does us-east cost more than us-west?",
    };
    const task = {
      version: 1 as const,
      kind: "waiting-item" as const,
      contextId: ComposerContextId.make("waiting-item_task-T1"),
      label: "T1 · discuss · Rotate the webhook secret",
      itemKind: "task" as const,
      key: "task-1",
      ref: "T1",
      title: "Rotate the webhook secret",
    };
    const sent = [answered("Q9", "Shared cache"), discuss, answered("Q11", "Nightly"), task];
    await using screen = await renderTimeline([
      message(`About these ${sent.map(formatComposerContextReference).join(" ")}`, {
        context: { version: 1, records: sent },
      }),
    ]);
    const cards = () =>
      [...document.querySelectorAll<HTMLElement>("[data-question-reference]")].map(
        (card) => card.dataset.questionReference,
      );

    // The discussion shows without a click, between the two answers, as a discussion.
    await expect.element(screen.getByText(discuss.note)).toBeVisible();
    expect(cards()).toEqual(["Q9", "Q10", "Q11"]);
    const discussCard = document.getElementById(questionReferenceElementId("message-1", "Q10"))!;
    expect(discussCard.textContent).toContain("Q10 · discussion");
    expect(discussCard.textContent).toContain(discuss.title);
    expect(discussCard.textContent).not.toContain("About Q10");
    expect(discussCard.textContent).not.toContain("Answer");
    expect(discussCard.textContent!.split(discuss.title)).toHaveLength(2);
    expect(discussCard.textContent!.split(discuss.note)).toHaveLength(2);
    // A discussed task still opens from its chip.
    expect(screen.text()).not.toContain("About T1");
    // Find counts the prompt and note once each, and not the About line the agent received.
    expect(collectThreadFindRanges(screen.container, "us-west?")).toHaveLength(1);
    expect(collectThreadFindRanges(screen.container, "should host the cache")).toHaveLength(1);
    expect(collectThreadFindRanges(screen.container, "About Q10")).toEqual([]);

    await userEvent.click(screen.getByRole("button", { name: "Expand all" }));
    await expect.element(screen.getByText("Cheaper storage")).toBeVisible();
    await expect.element(screen.getByText(/About T1 \(task\)/)).toBeVisible();
    await expect
      .element(screen.getByText("Which region should host the cache? Latency matters most."))
      .toBeVisible();
    expect(discussCard.textContent!.split(discuss.note)).toHaveLength(2);
    // A discussion is not an answer, so no option reads as chosen.
    const discussOptions = discussCard.querySelector('[role="radiogroup"]')!;
    expect(discussOptions.querySelector('[aria-checked="true"]')).toBeNull();
    await expect
      .element(screen.getByRole("button", { name: "Hide the full question Q9" }))
      .toHaveAttribute("aria-expanded", "true");

    await userEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    await expect
      .element(screen.getByRole("button", { name: "Show the full question Q10" }))
      .toHaveAttribute("aria-expanded", "false");
    expect(screen.text()).not.toContain("Cheaper storage");
    await expect.element(screen.getByText(discuss.note)).toBeVisible();
    await expect.element(screen.getByText(discuss.title, { exact: true })).toBeVisible();
  });

  it("keeps a discussed question's sent prompt and note when the thread no longer has it", async () => {
    setup();
    const discuss = {
      version: 1 as const,
      kind: "waiting-item" as const,
      contextId: ComposerContextId.make("waiting-item_question-Q12"),
      label: "Q12 · discuss · Drop the old runners?",
      itemKind: "question" as const,
      key: "Q12",
      ref: "Q12",
      title: "Drop the old runners?",
      note: "Only after the migration",
    };
    await using screen = await renderTimeline([
      message(`About ${formatComposerContextReference(discuss)}`, {
        context: { version: 1, records: [discuss] },
      }),
    ]);
    await expect.element(screen.getByText(discuss.note)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Show the full question Q12" }));
    await expect
      .element(screen.getByRole("button", { name: "Hide the full question Q12" }))
      .toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText(discuss.title, { exact: true })).toBeVisible();
    await expect.element(screen.getByText(discuss.note)).toBeVisible();
    expect(document.querySelector('[role="radiogroup"]')).toBeNull();
  });

  it("selects find matches after CRLF line endings in the body and in a reference", async () => {
    setup();
    const crlfAnswer = { ...answer, note: "First line\r\ncrlfneedle in the note" };
    await using screen = await renderTimeline([
      message(`Body line\r\ncrlfneedle in the body ${formatComposerContextReference(crlfAnswer)}`, {
        context: { version: 1, records: [crlfAnswer] },
      }),
    ]);
    await expect.element(screen.getByText(/in the note/)).toBeVisible();
    expect(
      collectThreadFindRanges(screen.container, "crlfneedle").map(({ range }) => range.toString()),
    ).toEqual(["crlfneedle", "crlfneedle"]);
  });

  it("opens a collapsed reference that holds find's match", async () => {
    setup();
    await using screen = await renderTimeline([sentMessage()], {
      findExpanded: true,
      findQuery: "rollout done",
      activeFindMatch: { entryId: "entry-message-1", runId: null, occurrence: 0 },
    });
    await expect
      .element(screen.getByRole("button", { name: "Hide what Build output sent" }))
      .toHaveAttribute("aria-expanded", "true");
    const [match] = collectThreadFindRanges(screen.container, "rollout done");
    expect(match?.range.getBoundingClientRect().height).toBeGreaterThan(0);
  });

  it("scrolls to and marks an answer deep in a message outside the rendered window", async () => {
    setup();
    const threadKey = `environment-local:thread-reveal-${Math.random().toString(36).slice(2)}`;
    const filler = Array.from({ length: 80 }, (_, index) =>
      message(`Filler message ${index}\n\n${"More text. ".repeat(40)}`, {}, `filler-${index}`),
    );
    // Eight long answers put the last one well below the top of its message.
    const answers = Array.from({ length: 8 }, (_, index) => ({
      ...answer,
      contextId: ComposerContextId.make(`answer_q${index + 1}`),
      label: `Q${index + 1}`,
      questionId: `Q${index + 1}`,
      note: `Answer ${index + 1}. ${"This note explains the choice in detail. ".repeat(14)}`,
    }));
    const longAnswers = message(
      `Answers ${answers.map(formatComposerContextReference).join(" ")}`,
      { context: { version: 1, records: answers } },
      "answered",
    );
    const props = { ...baseProps(), routeThreadKey: threadKey };
    // Without motion the list jumps straight to the row instead of animating there.
    const session = cdp();
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      await using _screen = await renderElement(
        // The first and last rows always stay mounted, so the answer sits between fillers.
        <MessagesTimeline
          {...props}
          timelineEntries={[...filler.slice(0, 20), longAnswers, ...filler.slice(20)]}
        />,
      );
      const target = questionReferenceElementId("answered", "Q8");
      const viewport = props.listRef.current!.getScrollableNode()!;
      await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0));
      await vi.waitFor(() => expect(document.getElementById(target)).toBeNull());
      revealQuestionReference(parseScopedThreadKey(threadKey)!, "Q8", "answered");
      await vi.waitFor(() => {
        const block = document.getElementById(target);
        expect(block?.hasAttribute("data-marked")).toBe(true);
        const rect = block!.getBoundingClientRect();
        const view = viewport.getBoundingClientRect();
        expect(rect.top).toBeGreaterThanOrEqual(view.top);
        expect(rect.bottom).toBeLessThanOrEqual(view.bottom);
      });
    } finally {
      await session.send("Emulation.setEmulatedMedia", { features: [] });
    }
  });
});

it("keeps a side chat at its reply while a thread's remembered timeline shows", async () => {
  setup();
  const props = baseProps();
  const runId = RunId.make("side-chat-run");
  const sideChat = {
    ...makeThreadFixture({ id: ThreadId.make("side-chat") }),
    forkedFrom: { type: "run" as const, threadId: ThreadId.make("parent"), runId },
  } as unknown as OrchestrationV2ThreadShell;
  const ui = (entries: Entry[], syncing: boolean) => (
    <ThreadTimeline
      {...props}
      threadDetailRef={parseScopedThreadKey(props.routeThreadKey)}
      entriesInput={{ optimisticMessages: [] }}
      draftEntries={entries}
      questionDismissals={[]}
      historyComplete
      activeThreadKey={props.routeThreadKey}
      syncing={syncing}
      detailLoading={syncing}
      sideChats={[sideChat]}
      renderSideChat={(child) => <div key={child.id}>The side chat</div>}
    />
  );
  await using screen = await renderElement(
    ui(
      [
        message("The question", {}, "ask"),
        message("The reply", { role: "assistant", runId }, "reply"),
      ],
      false,
    ),
  );
  const isBelowReply = () =>
    screen.getByText("The side chat").element().getBoundingClientRect().top >
    screen.getByText("The reply").element().getBoundingClientRect().top;
  await vi.waitFor(() => expect(isBelowReply()).toBe(true));
  // The thread loads again: nothing has arrived yet, so the timeline from before still shows.
  await screen.rerender(ui([], true));
  await expect.element(screen.getByText("The reply")).toBeVisible();
  expect(isBelowReply()).toBe(true);
});

it("opens Checklist for a task with no filing row even when chat work is folded", async () => {
  setup();
  environmentQuery.data = null;
  const props = baseProps();
  const threadRef = parseScopedThreadKey(props.routeThreadKey)!;
  const openChecklist = vi.fn();
  using _shell = vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockReturnValue(
    Atom.make(
      makeThreadFixture({
        id: threadRef.threadId,
        waiting: [
          { kind: "task", ref: "T1", key: "checklist-only", title: "Verify build", state: "open" },
        ],
      }),
    ),
  );
  await using _screen = await renderElement(
    <ThreadTimeline
      {...props}
      threadDetailRef={threadRef}
      entriesInput={{ optimisticMessages: [], waitingCards: true }}
      draftEntries={[
        work("folded-work", {
          label: "Unrelated work",
          projectedItem: {
            item: { deferredWork: { cursor: "folded", itemCount: 151, lastOrdinal: 151 } },
          },
        }),
      ]}
      questionDismissals={[]}
      historyComplete
      activeThreadKey={props.routeThreadKey}
      syncing={false}
      detailLoading={false}
    />,
  );

  revealTaskInChat(props.routeThreadKey, "T1", openChecklist);
  expect(openChecklist).toHaveBeenCalledOnce();
});

describe("MessagesTimeline Next reference", () => {
  it.each([0, 12])(
    "walks a card's later messages from the keyboard from row %i, marking each and wrapping",
    async (cardIndex) => {
      setup();
      const threadKey = `environment-local:thread-next-${Math.random().toString(36).slice(2)}`;
      const reference = {
        version: 1 as const,
        kind: "waiting-item" as const,
        contextId: ComposerContextId.make("waiting-item_task-T1"),
        label: "T1 · discuss · Rotate the webhook secret",
        itemKind: "task" as const,
        key: "task-T1",
        ref: "T1",
        title: "Rotate the webhook secret",
      };
      const about = (id: string, text: string) =>
        message(
          `${formatComposerContextReference(reference)} ${text}`,
          { context: { version: 1, records: [reference] } },
          id,
        );
      const filler = Array.from({ length: 40 }, (_, index) =>
        message(`Filler message ${index}\n\n${"More text. ".repeat(40)}`, {}, `filler-${index}`),
      );
      const card = {
        id: "entry-tasks",
        kind: "thread-tasks",
        createdAt: CREATED_AT,
        runId: null,
        taskRefs: ["T1"],
      } as Entry;
      const props = { ...baseProps(), routeThreadKey: threadKey };
      const session = cdp();
      await session.send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "reduce" }],
      });
      try {
        await using screen = await renderElement(
          <MessagesTimeline
            {...props}
            timelineEntries={[
              ...filler.slice(0, cardIndex),
              card,
              ...filler.slice(cardIndex, cardIndex + 15),
              about("first", "Can this wait until Monday?"),
              ...filler.slice(cardIndex + 15, 30),
              about("second", "Rotated it."),
              ...filler.slice(30),
            ]}
          />,
        );
        const viewport = props.listRef.current!.getScrollableNode()!;
        const bubble = (id: string) =>
          document
            .querySelector(`[data-message-id="${id}"]`)
            ?.querySelector<HTMLElement>("[data-user-message-bubble]") ?? null;
        const shownAndMarked = (id: string) => {
          const element = bubble(id);
          expect(element?.hasAttribute("data-reference-marked")).toBe(true);
          const rect = element!.getBoundingClientRect();
          const view = viewport.getBoundingClientRect();
          expect(rect.bottom).toBeGreaterThan(view.top);
          expect(rect.top).toBeLessThan(view.bottom);
        };
        props.listRef.current!.scrollToIndex({ index: cardIndex, animated: false });
        const control = screen.getByRole("button", { name: "Next reference, 1 of 2" });
        await expect.element(control).toBeVisible();
        (control.element() as HTMLElement).focus();

        await userEvent.keyboard("{Enter}");
        await vi.waitFor(() => shownAndMarked("first"));
        const moved = screen.getByRole("button", { name: "Next reference, 2 of 2" });
        await expect.element(moved).toHaveFocus();

        await userEvent.keyboard("{Enter}");
        await vi.waitFor(() => shownAndMarked("second"));
        await expect
          .element(screen.getByRole("button", { name: "Next reference, 1 of 2" }))
          .toHaveFocus();
      } finally {
        await session.send("Emulation.setEmulatedMedia", { features: [] });
      }
    },
  );

  it("scrolls the chat to a message an inline side chat's card refers to", async () => {
    setup();
    const sideKey = `environment-local:side-next-${Math.random().toString(36).slice(2)}`;
    const reference = {
      version: 1 as const,
      kind: "waiting-item" as const,
      contextId: ComposerContextId.make("waiting-item_task-T1"),
      label: "T1 · discuss · Rotate the webhook secret",
      itemKind: "task" as const,
      key: "task-T1",
      ref: "T1",
      title: "Rotate the webhook secret",
    };
    const card = {
      id: "side-entry-tasks",
      kind: "thread-tasks",
      createdAt: CREATED_AT,
      runId: null,
      taskRefs: ["T1"],
    } as Entry;
    const filler = Array.from({ length: 20 }, (_, index) =>
      message(`Side filler ${index}\n\n${"More text. ".repeat(40)}`, {}, `side-filler-${index}`),
    );
    const about = message(
      `${formatComposerContextReference(reference)} Rotated it.`,
      { context: { version: 1, records: [reference] } },
      "side-about",
    );
    const props = baseProps();
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        timelineEntries={[message("Parent reply", { role: "assistant" }, "parent-reply")]}
        inlineSideChats={() =>
          inlineSideChat(
            <MessagesTimeline
              {...baseProps()}
              inFlow
              routeThreadKey={sideKey}
              timelineEntries={[card, ...filler, about]}
            />,
          )
        }
      />,
    );
    const root = props.listRef.current!.getScrollableNode()!;
    const control = screen.getByRole("button", { name: "Next reference, 1 of 1" });
    await expect.element(control).toBeInTheDocument();
    (control.element() as HTMLElement).scrollIntoView({ block: "center" });
    const bubble = () =>
      document
        .querySelector('[data-message-id="side-about"]')
        ?.querySelector<HTMLElement>("[data-user-message-bubble]") ?? null;
    const view = root.getBoundingClientRect();
    expect(bubble()!.getBoundingClientRect().top).toBeGreaterThan(view.bottom);
    const before = root.scrollTop;
    (control.element() as HTMLElement).focus();

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => {
      const element = bubble()!;
      expect(element.hasAttribute("data-reference-marked")).toBe(true);
      const rect = element.getBoundingClientRect();
      expect(rect.top).toBeLessThan(view.bottom);
      expect(rect.bottom).toBeGreaterThan(view.top);
    });
    expect(root.scrollTop).toBeGreaterThan(before);
    await expect.element(control).toHaveFocus();
  });
});

describe("MessagesTimeline attachments", () => {
  it.each(["image", "file"] as const)(
    "copies only matching context records for a wordless %s attachment",
    async (kind) => {
      const attachment = {
        type: kind,
        id: "media",
        name: kind === "image" ? "photo.png" : "clip.mp4",
        mimeType: kind === "image" ? "image/png" : "video/mp4",
        sizeBytes: 100,
        downloadable: false,
      };
      const record = {
        version: 1 as const,
        ...(kind === "image" ? { kind: "image" as const } : { kind: "file" as const }),
        contextId: ComposerContextId.make("media-context"),
        label: attachment.name,
        attachmentId: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      };
      await using screen = await renderTimeline([message("", { attachments: [attachment] })]);
      expect(screen.buttons("Copy message")).toHaveLength(0);
      await screen.rerender(
        <MessagesTimeline
          {...baseProps()}
          timelineEntries={[
            message("", {
              attachments: [attachment],
              context: { version: 1, records: [{ ...record, attachmentId: "other" }] },
            }),
          ]}
        />,
      );
      expect(screen.buttons("Copy message")).toHaveLength(0);
      await screen.rerender(
        <MessagesTimeline
          {...baseProps()}
          timelineEntries={[
            message("", {
              attachments: [attachment],
              context: {
                version: 1,
                records: [
                  record,
                  {
                    ...record,
                    contextId: ComposerContextId.make("other-context"),
                    attachmentId: "other",
                  },
                ],
              },
            }),
          ]}
        />,
      );
      using write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
      await click(screen.button("Copy message"));
      await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
      const [item] = write.mock.calls[0]![0];
      const text = await (await item!.getType("text/plain")).text();
      const fragment = await (await item!.getType(COMPOSER_CONTEXT_CLIPBOARD_MIME)).text();
      expect(
        collectComposerContextReferences(text).map((reference) => reference.contextId),
      ).toEqual([record.contextId]);
      expect(decodeComposerContextFragment(fragment)?.records).toEqual([record]);
    },
  );

  it.each(["loadedmetadata", "loadeddata", "canplay"])(
    "plays audio with unknown duration after %s and updates the total later",
    async (readyEvent) => {
      const onOpen = vi.fn();
      const preview = (failed = false) => (
        <AudioPreview
          compact
          src="data:audio/webm;base64,"
          name="recording.webm"
          failed={failed}
          onOpen={onOpen}
        />
      );
      await using screen = await renderElement(<div dir="rtl">{preview()}</div>);
      const audio = screen.container.querySelector("audio")!;
      const duration = vi.spyOn(audio, "duration", "get").mockReturnValue(Infinity);
      const play = vi.spyOn(audio, "play").mockResolvedValue();
      expect(screen.button("Loading recording.webm")).toHaveProperty("disabled", true);
      await act(() => audio.dispatchEvent(new Event(readyEvent)));
      expect(screen.button("Play recording.webm")).toHaveProperty("disabled", false);
      expect(screen.text()).toContain("0:00");
      expect(screen.text()).not.toContain("/");
      await click(screen.button("Play recording.webm"));
      expect(play).toHaveBeenCalledOnce();
      await act(() => {
        vi.spyOn(audio, "currentTime", "get").mockReturnValue(3);
        audio.dispatchEvent(new Event("play"));
        audio.dispatchEvent(new Event("timeupdate"));
      });
      expect(screen.button("Pause recording.webm")).toHaveProperty("disabled", false);
      expect(screen.text()).toContain("0:03");
      const progress = screen.container.querySelector<HTMLElement>("span[aria-hidden]")!;
      expect(progress.style.width).toBe("0%");
      await act(() => {
        duration.mockReturnValue(10);
        audio.dispatchEvent(new Event("durationchange"));
      });
      expect(screen.text()).toContain("0:03 / 0:10");
      expect(
        getComputedStyle(screen.container.querySelector("audio")!.previousElementSibling!)
          .direction,
      ).toBe("ltr");
      expect(progress.style.width).toBe("30%");
      await act(() => {
        duration.mockReturnValue(NaN);
        audio.dispatchEvent(new Event("durationchange"));
      });
      expect(screen.text()).not.toContain("/");
      expect(progress.style.width).toBe("0%");
      expect(screen.button("Pause recording.webm")).toHaveProperty("disabled", false);
      await screen.rerender(preview(true));
      expect(screen.text()).toContain("Unavailable");
      await click(screen.button("Audio unavailable. Open recording.webm"));
      expect(onOpen).toHaveBeenCalledOnce();
    },
  );

  it.each(["pause", "error"])("unpins audio after %s", async (event) => {
    const NativeObserver = IntersectionObserver;
    using _observer = stubGlobal(
      "IntersectionObserver",
      class extends NativeObserver {
        constructor(
          private readonly notify: IntersectionObserverCallback,
          options?: IntersectionObserverInit,
        ) {
          super(notify, options);
        }
        override observe(target: Element) {
          this.notify([{ target, isIntersecting: true } as IntersectionObserverEntry], this);
        }
      },
    );
    const src =
      "data:audio/wav;base64,UklGRiUAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQEAAACA";
    stubbedAsset.url = src;
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    const props = baseProps();
    await using screen = await renderTimeline(
      [
        // The first message row is always mounted, so the recordings go in the second.
        message("Start of the thread.", { role: "user" }, "opening"),
        message(
          "Two recordings.",
          {
            attachments: ["one", "two"].map((name) => ({
              type: "file",
              id: `attachment-${name}`,
              name: `${name}.wav`,
              mimeType: "audio/wav",
              sizeBytes: 45,
              previewUrl: src,
            })),
          },
          "audio",
        ),
        ...Array.from({ length: 40 }, (_, index) =>
          message("Conversation history. ".repeat(40), { role: "user" }, `history-${index}`),
        ),
      ],
      props,
    );
    screen.container.style.height = "600px";
    screen.container.scrollIntoView({ block: "start" });
    await vi.waitFor(
      async () => {
        await act(() => {
          void props.listRef.current?.scrollToIndex({ index: 1, animated: false });
        });
        expect(screen.container.querySelectorAll("audio")).toHaveLength(2);
      },
      { timeout: 5000 },
    );
    const [one, two] = [...screen.container.querySelectorAll("audio")];
    await act(async () => {
      vi.spyOn(one!, "paused", "get").mockReturnValue(false);
      vi.spyOn(two!, "paused", "get").mockReturnValue(false);
      one!.dispatchEvent(new Event("play"));
      two!.dispatchEvent(new Event("play"));
    });
    await vi.waitFor(async () => {
      await act(() => {
        void props.listRef.current!.scrollToEnd({ animated: false });
      });
      const scroll = props.listRef.current!.getScrollableNode()!;
      expect(scroll.scrollTop).toBeGreaterThan(5000);
    });
    expect(one!.isConnected).toBe(true);
    expect(two!.isConnected).toBe(true);
    await act(async () => {
      vi.spyOn(one!, "paused", "get").mockReturnValue(true);
      one!.dispatchEvent(new Event("pause"));
    });
    expect(two!.isConnected).toBe(true);
    await act(async () => {
      if (event === "pause") vi.spyOn(two!, "paused", "get").mockReturnValue(true);
      two!.dispatchEvent(new Event(event));
    });
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 20, animated: false });
    });
    await vi.waitFor(() => expect(one!.isConnected).toBe(false));
  });

  it("opens a viewed image as a gallery of the images beside it", async () => {
    stubbedAsset.url =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    const onImageExpand = vi.fn<ComponentProps<typeof MessagesTimeline>["onImageExpand"]>();
    await using screen = await renderElement(
      <TimelineRowCtx
        value={
          {
            threadRef: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("thread-1") },
            workspaceRoot: "/repo",
            onImageExpand,
          } as never
        }
      >
        <ViewedImagesTimelineRow
          row={{
            kind: "viewed-images",
            id: "viewed",
            createdAt: CREATED_AT,
            paths: ["/repo/first.png", "/repo/second.png", "/repo/third.png"],
          }}
        />
      </TimelineRowCtx>,
    );
    await screen.getByRole("button", { name: "Preview second.png" }).click();
    expect(onImageExpand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        index: 1,
        images: ["first.png", "second.png", "third.png"].map((name) =>
          expect.objectContaining({ name }),
        ),
      }),
    );
  });

  it("opens an image from an expanded tool row as a gallery of the turn's viewed images", async () => {
    stubbedAsset.url =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    const onImageExpand = vi.fn<ComponentProps<typeof MessagesTimeline>["onImageExpand"]>();
    const read = (name: string) =>
      work(`read-${name}`, {
        label: `Read ${name}`,
        toolTitle: "Read",
        tone: "tool",
        itemType: "dynamic_tool",
        toolLifecycleStatus: "completed",
        viewedImagePath: `/repo/${name}`,
      });
    await using screen = await renderTimeline(
      [read("first.png"), read("second.png"), read("third.png")],
      { onImageExpand, workspaceRoot: "/repo" },
    );
    await click(screen.button(/^Read 3 files/));
    await vi.waitFor(() => expect(screen.buttons("Read")).toHaveLength(3));
    await click(screen.buttons("Read")[1]!);
    const inRow = await vi.waitFor(() => {
      const image = [...screen.container.querySelectorAll("img")].find(
        (img) => img.alt === "second.png" && !img.closest("[data-image-gallery]"),
      );
      expect(image).toBeTruthy();
      return image!;
    });
    await click(inRow.closest<HTMLElement>("button, [role=button]")!);
    expect(onImageExpand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        index: 1,
        images: ["first.png", "second.png", "third.png"].map((name) =>
          expect.objectContaining({ name }),
        ),
      }),
    );
  });
});

describe("MessagesTimeline thread find", () => {
  // Opening find is navigation; on a list already showing the thread the open
  // action navigates, so the list itself releases follow only when it starts
  // showing a thread whose find is already open.
  function renderObserved() {
    const navigations: TimelineNavigation[] = [];
    const base = baseProps();
    const element = (next: Partial<TimelineProps>) => (
      <MessagesTimeline
        {...base}
        timelineEntries={[message("Where is the sidebar fix?")]}
        onViewportAttach={(viewport) =>
          viewport.subscribe((navigation) => navigations.push(navigation))
        }
        {...next}
      />
    );
    return { navigations, element };
  }
  const released = { source: "command", releasesFollow: true };

  it("releases follow once when it starts showing a thread whose find is open", async () => {
    setup();
    const { navigations, element } = renderObserved();
    await using screen = await renderElement(element({}));
    expect(navigations).toEqual([]);

    const other = "environment-local:thread-find-open";
    await screen.rerender(element({ routeThreadKey: other, findOpen: true }));
    expect(navigations).toEqual([released]);
    await screen.rerender(element({ routeThreadKey: other, findOpen: false }));
    await screen.rerender(element({ routeThreadKey: other, findOpen: true }));
    expect(navigations).toEqual([released]);
  });

  it("releases follow once when it mounts on a thread whose find is open", async () => {
    setup();
    const { navigations, element } = renderObserved();
    await using screen = await renderElement(element({ findOpen: true }));
    await screen.rerender(element({ findOpen: true }));
    expect(navigations).toEqual([released]);
  });

  it("still restores the position of a thread it switches to whose find is open", async () => {
    setup();
    const base = baseProps();
    const other = "environment-local:thread-find-open-positioned";
    const replies = Array.from({ length: 40 }, (_, index) =>
      message(`Reply ${index}\n\n${"line\n\n".repeat(8)}`, { role: "assistant" }, `r-${index}`),
    );
    rememberTimelinePosition(
      other,
      { rowId: "entry-r-20", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <MessagesTimeline {...base} timelineEntries={[message("Short thread")]} />,
    );
    await screen.rerender(
      <MessagesTimeline
        {...base}
        routeThreadKey={other}
        timelineEntries={replies}
        liveFollowEnabled={false}
        findOpen
      />,
    );
    const viewport = base.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-r-20"]');
      expect(row).not.toBeNull();
      expect(
        Math.abs(row!.getBoundingClientRect().top - viewport.getBoundingClientRect().top),
      ).toBeLessThanOrEqual(2);
    });
  });
  it("reveals find's match, not the remembered row, on a thread it switches to", async () => {
    setup();
    const base = baseProps();
    const other = "environment-local:thread-find-open-match";
    const replies = Array.from({ length: 40 }, (_, index) =>
      message(
        `${index === 5 ? "Needle here" : `Reply ${index}`}\n\n${"line\n\n".repeat(8)}`,
        { role: "assistant" },
        `r-${index}`,
      ),
    );
    rememberTimelinePosition(
      other,
      { rowId: "entry-r-20", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <MessagesTimeline {...base} timelineEntries={[message("Short thread")]} />,
    );
    await screen.rerender(
      <MessagesTimeline
        {...base}
        routeThreadKey={other}
        timelineEntries={replies}
        liveFollowEnabled={false}
        findOpen
        findExpanded
        findQuery="Needle"
        activeFindMatch={{ entryId: "entry-r-5", runId: null, occurrence: 0 }}
      />,
    );
    const viewport = base.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-r-5"]');
      expect(row).not.toBeNull();
      const bounds = viewport.getBoundingClientRect();
      const top = row!.getBoundingClientRect().top;
      expect(top).toBeGreaterThanOrEqual(bounds.top);
      expect(top).toBeLessThan(bounds.bottom);
    });
  });
});

describe("compact reasoning math", () => {
  it.each([
    [
      "## Reasoning\n\nUse **norm** $|x|$ and \\[x^2\\]",
      [
        ["text", "Reasoning Use norm "],
        ["inlineMath", "|x|"],
        ["text", " and "],
        ["inlineMath", "x^2"],
      ],
    ],
    [
      "  Lead   **bold**\n\n   *em*  `code`  \n\n- one\n-   two\n\n> quote\n> more\n\ntrail   ",
      [["text", "Lead bold em code one two quote more trail"]],
    ],
    [
      "$a$ starts, ends with $b$",
      [
        ["inlineMath", "a"],
        ["text", " starts, ends with "],
        ["inlineMath", "b"],
      ],
    ],
    [
      "before   $x$\n\n$$\ny\n$$\n\n   after",
      [
        ["text", "before "],
        ["inlineMath", "x"],
        ["text", " "],
        ["inlineMath", "y"],
        ["text", " after"],
      ],
    ],
    [
      "a *b*$c$**d** e",
      [
        ["text", "a b"],
        ["inlineMath", "c"],
        ["text", "d e"],
      ],
    ],
    [
      "$a$![](x.png)$b$",
      [
        ["inlineMath", "a"],
        ["text", ""],
        ["inlineMath", "b"],
      ],
    ],
    [
      "| a | b |\n| - | - |\n| $x$ | y  z |",
      [
        ["text", "a b "],
        ["inlineMath", "x"],
        ["text", " y z"],
      ],
    ],
    [
      'See [a  link](https://example.com "t") ![alt   text](img.png) <b>bold</b> <!-- c -->\n\n[ref]: https://example.com\n\n:::note\nbody\n:::',
      [["text", "See a link alt text bold :::note body :::"]],
    ],
    [
      "line one\r\nline two\r\n\r\nnext  nbsp　wide 😀𝑥 end",
      [["text", "line one line two next nbsp wide 😀𝑥 end"]],
    ],
    [
      `${"x".repeat(THOUGHT_PREVIEW_MAX_LENGTH - 1)}😀 tail`,
      [["text", "x".repeat(THOUGHT_PREVIEW_MAX_LENGTH - 1)]],
    ],
    ["\\$5 and \\$6, \\*not em\\*", [["text", "$5 and $6, *not em*"]]],
    ["hard  \nbreak\\\nagain", [["text", "hard break again"]]],
    ["<div>only html</div>", [["text", "Reasoning"]]],
  ])("keeps formulas while flattening compact reasoning previews: %j", (source, expected) => {
    const tree = parseMarkdownWithMath(source);
    remarkThoughtPreview("Reasoning")(tree);
    expect(tree.children.map((node) => [node.type, "value" in node ? node.value : null])).toEqual(
      expected,
    );
  });

  it("stops reading the tree once the preview is full", () => {
    const beyondCap = (): string => {
      throw new Error("read beyond cap");
    };
    const head = "x".repeat(THOUGHT_PREVIEW_MAX_LENGTH - 2);
    const tree: Root = {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            { type: "text", value: head },
            { type: "strong", children: [{ type: "text", value: "yz beyond" }] },
            {
              type: "inlineMath",
              get value() {
                return beyondCap();
              },
            },
          ],
        },
        {
          type: "paragraph",
          children: [
            {
              type: "text",
              get value() {
                return beyondCap();
              },
            },
          ],
        },
      ],
    };
    remarkThoughtPreview("Reasoning")(tree);
    expect(tree.children).toEqual([{ type: "text", value: `${head}yz` }]);
  });
});

it("renders automatic compaction as one live divider that finishes with its reason and token delta", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const prompt = fixture.visibleTurnItems[3]!;
  const assistant = fixture.visibleTurnItems[5]!;
  if (prompt.item.type !== "user_message" || assistant.item.type !== "assistant_message") {
    throw new Error("Expected streaming fixture messages");
  }
  const promptItem = prompt.item;
  const compaction = {
    ...assistant,
    item: {
      ...assistant.item,
      type: "compaction" as const,
      driver: null,
      beforeTokenCount: 899_000,
    },
  };
  const entries = (completed: boolean) =>
    deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        {
          ...prompt,
          item: { ...promptItem, text: "/compact", idleCompaction: "beforeCacheExpires" },
        },
        {
          ...compaction,
          item: {
            ...compaction.item,
            status: completed ? "completed" : "running",
            afterTokenCount: completed ? 19_000 : undefined,
          },
        },
      ],
      optimisticMessages: [],
    });
  const props = baseProps();
  const ui = (completed: boolean) => (
    <MessagesTimeline
      {...props}
      timelineEntries={entries(completed)}
      isWorking={!completed}
      isCompacting={!completed}
      activeTurnStartedAt={fixture.time(5)}
      latestRun={{
        runId: fixture.runId,
        status: completed ? "completed" : "running",
        startedAt: fixture.time(5),
        completedAt: completed ? fixture.time(9) : null,
      }}
    />
  );
  const container = document.createElement("div");
  container.style.cssText = "height: 1200px; width: 900px; display: flex; flex-direction: column;";
  await using screen = await render(ui(false), { container });
  await expect
    .element(screen.getByRole("separator", { name: "Compacting before the cache expires…" }))
    .toBeVisible();
  expect(container.textContent).not.toContain("/compact");
  expect(container.textContent).not.toContain("Thinking");
  expect(container.textContent).not.toContain("Working");
  expect(container.querySelectorAll('[role="separator"]')).toHaveLength(1);
  await screen.rerender(ui(true));
  const explanation = screen.getByRole("button", { name: /^Earlier messages were summarized/ });
  await expect.element(explanation).toBeVisible();
  expect(container.querySelectorAll('[role="separator"]')).toHaveLength(1);
  expect(container.textContent).not.toContain("Compacting before");
  expect(container.textContent).not.toContain("tokens");
  await expect.element(screen.getByText(/You can still read them all\.$/)).toBeVisible();
  await userEvent.click(explanation);
  await expect
    .element(
      page.getByText("Context automatically compacted before cache expiry 899K → 19K tokens"),
    )
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
  container.style.width = "360px";
  await expect
    .element(screen.getByText(/^Summarized .* You can still read everything\.$/))
    .toBeVisible();
  await expect.element(screen.getByText(/You can still read them all\.$/)).not.toBeVisible();
});

it.each([
  ["completed", /^Earlier messages were summarized/],
  ["failed", "Context compaction failed"],
] as const)(
  "tells how a %s compact command ended when the provider reported no compaction",
  async (status, text) => {
    setup();
    const fixture = makeStreamingTimelineFixture();
    const prompt = fixture.visibleTurnItems[3]!;
    if (prompt.item.type !== "user_message") throw new Error("Expected a prompt");
    using _threadAtom = vi.spyOn(environmentThreadDetails, "threadAtom").mockReturnValue(
      Atom.make({
        projection: {
          runs: [
            { id: fixture.runId, status, completedAt: DateTime.makeUnsafe("2026-12-22T19:05:00Z") },
          ],
        },
      }) as never,
    );
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [{ ...prompt, item: { ...prompt.item, text: "/compact" } }],
        optimisticMessages: [],
      }),
    );
    await expect.element(screen.getByText(text)).toBeInTheDocument();
    expect(screen.container.textContent).not.toMatch(/Context compaction$/);
  },
);

function TimelineChangedFilesCard() {
  const [expanded, setExpanded] = useState(true);
  return (
    <ChangedFilesCard
      runId={RunId.make("run-1")}
      files={["src/a.ts", "src/b.ts", "src/c.ts"].map((path) => ({
        path,
        kind: "modified",
        additions: 1,
        deletions: 0,
      }))}
      totals={{ count: 3, additions: 3, deletions: 0 }}
      allDirectoriesExpanded={expanded}
      resolvedTheme="light"
      onToggleAllDirectories={() => setExpanded((value) => !value)}
      onOpenTurnDiff={() => {}}
    />
  );
}

function ChangedFilesTimeline() {
  return (
    <LegendList
      data={["files", "after"]}
      keyExtractor={(item) => item}
      estimatedItemSize={100}
      recycleItems={false}
      className="h-[600px]"
      renderItem={({ item }) =>
        item === "files" ? <TimelineChangedFilesCard /> : <div data-testid="after">After</div>
      }
    />
  );
}

describe("ChangedFilesCard", () => {
  it.each(["folder", "all folders"])(
    "measures %s collapse and expansion in the same commit",
    async (toggle) => {
      await using screen = await render(<ChangedFilesTimeline />);
      const after = () =>
        screen.container.querySelector('[data-testid="after"]')!.getBoundingClientRect().top;
      const cardBottom = () =>
        screen.container.querySelector("[data-changed-files-state]")!.getBoundingClientRect()
          .bottom;
      await vi.waitFor(() => expect(after()).toBe(cardBottom()));
      const topBefore = after();
      const button = () =>
        screen.container.querySelector<HTMLButtonElement>(
          toggle === "folder"
            ? '[data-changed-file-row="src"] button'
            : 'button[aria-label$="all folders"]',
        )!;
      await act(() => {
        flushSync(() => button().click());
        expect(screen.container.textContent).not.toContain("a.ts");
        expect(after()).toBe(topBefore - 3 * 28);
      });
      await act(() => {
        flushSync(() => button().click());
        expect(screen.container.textContent).toContain("a.ts");
        expect(after()).toBe(topBefore);
      });
    },
  );
});

it("keeps concurrent approvals actionable outside collapsed work and restores settled rows", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const source = fixture.visibleTurnItems[4]!;
  if (source.item.type !== "dynamic_tool") throw new Error("Expected fixture tool");
  const sourceItem = source.item;
  const commandRequest = RuntimeRequestId.make("command-approval");
  const appRequest = RuntimeRequestId.make("app-approval");
  const approvals: PendingApproval[] = [
    {
      requestId: commandRequest,
      requestKind: "command",
      createdAt: fixture.time(6),
      detail: "printf '" + "long-command ".repeat(80) + "'",
      reason: "Needs permission to run the command",
      fullAccessOverride: "ask_rule",
      responseCapability: "live",
    },
    {
      requestId: appRequest,
      requestKind: "permission",
      createdAt: fixture.time(6),
      detail: "Open the current tab",
      appName: "Safari",
      options: [
        { decision: "decline", label: "Deny" },
        { decision: "accept", label: "Allow once" },
        {
          decision: "acceptAlways",
          label: "Always allow Safari",
          warning: "Applies to future requests",
        },
      ],
      responseCapability: "live",
    },
  ];
  const entries = (completed = false) =>
    deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        { ...source, item: { ...sourceItem, status: completed ? "completed" : sourceItem.status } },
        ...approvals.map((approval, index) => ({
          ...source,
          position: source.position + index + 1,
          sourceItemId: TurnItemId.make(`approval-${index}`),
          item: {
            ...sourceItem,
            id: TurnItemId.make(`approval-${index}`),
            type: "approval_request" as const,
            status: completed ? ("completed" as const) : ("waiting" as const),
            requestId: approval.requestId,
            requestKind: approval.requestKind,
            prompt: approval.detail,
            options: [
              {
                decision: "acceptForSession" as const,
                label: "Always allow this session",
                allows: "Allows every use of the “tabs” tool.",
              },
            ],
          },
        })),
      ],
      optimisticMessages: [],
    });
  const props = baseProps();
  const onRespondToApproval = vi.fn(async () => undefined);
  const ui = (overrides: Partial<TimelineProps> = {}) => (
    <MessagesTimeline
      {...props}
      timelineEntries={entries()}
      pendingApprovals={approvals}
      canOperateThread
      onRespondToApproval={onRespondToApproval}
      isWorking
      runningRunId={fixture.runId}
      {...overrides}
    />
  );
  await using screen = await renderElement(ui());
  await expect.element(screen.getByRole("region", { name: "Command approval" })).toBeVisible();
  await expect
    .element(screen.getByRole("region", { name: "App permission approval" }))
    .toBeVisible();
  await expect.element(screen.getByText(approvals[0]!.detail!, { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Needs permission to run the command")).toBeVisible();
  await screen.rerender(ui({ awaitingUser: "approval", turnBlockedOnUser: true }));
  await expect.element(screen.getByText("Waiting for you", { exact: true })).toBeVisible();
  // A question that the agent works past still waits, but the turn does not.
  await screen.rerender(ui({ awaitingUser: "input" }));
  await expect
    .element(screen.getByText("Waiting for you", { exact: true }))
    .not.toBeInTheDocument();
  await vi.waitFor(() => {
    expect(
      getComputedStyle(screen.getByLabelText("Command", { exact: true }).element()).userSelect,
    ).toBe("text");
    expect(
      getComputedStyle(screen.getByText("Needs permission to run the command").element())
        .userSelect,
    ).toBe("text");
  });
  await expect.element(screen.getByText("Safari", { exact: true })).toBeVisible();
  await click(screen.button("Why am I being asked this?"));
  await expect.element(page.getByText(/an ask rule in the agent's own settings/)).toBeVisible();
  await click(screen.button("Why am I being asked this?"));
  await click(screen.button("Always allow Safari"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "acceptAlways");
  await click(screen.button("Cancel"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "cancel");
  await click(screen.button("Always allow this session"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "acceptForSession");
  await click(screen.button("Decline"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "decline");
  await click(screen.button("Allow once"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "accept");
  for (const timelineEntries of [entries(), []]) {
    await screen.rerender(
      ui({ timelineEntries, heldApprovalRequestIds: new Set([commandRequest]) }),
    );
    await expect
      .element(screen.getByRole("region", { name: "Command approval" }))
      .not.toBeInTheDocument();
    await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(0));
    await expect
      .element(screen.getByRole("button", { name: "Allow once", exact: true }))
      .toBeVisible();
    await screen.rerender(ui({ timelineEntries }));
    await expect.element(screen.getByRole("region", { name: "Command approval" })).toBeVisible();
    await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(1));
  }
  await screen.rerender(ui({ timelineEntries: [], isWorking: false }));
  await expect.element(screen.getByRole("region", { name: "Command approval" })).toBeVisible();
  await click(screen.button("Approve"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "accept");
  await click(screen.button("Deny"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "decline");
  await screen.rerender(
    ui({
      timelineEntries: [],
      isWorking: false,
      pendingApprovals: [{ ...approvals[0]!, detail: "" }],
    }),
  );
  await expect
    .element(screen.getByLabelText("Command", { exact: true }))
    .toHaveTextContent("Command approval");
  await screen.rerender(ui({ canOperateThread: false }));
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Always allow Safari" })).toBeDisabled();
  await screen.rerender(ui({ respondingRequestIds: [commandRequest] }));
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Always allow this session" }))
    .toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Allow once", exact: true }))
    .toBeEnabled();
  await screen.rerender(
    ui({ pendingApprovals: [{ ...approvals[0]!, responseCapability: "not_resumable" }] }),
  );
  await expect
    .element(screen.getByText("Provider process is gone. Interrupt or restart the run to respond."))
    .toBeVisible();
  await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(0));
  await screen.rerender(
    ui({ pendingApprovals: [], timelineEntries: entries(true), isWorking: false }),
  );
  await expect
    .element(screen.getByRole("region", { name: "Command approval" }))
    .not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.text()).not.toContain("Waiting"));
  await screen.rerender(
    ui({
      pendingApprovals: [],
      discussingApproval: approvals[0]!,
      approvalStatuses: new Map([
        [commandRequest, "discussing"],
        [appRequest, "declined"],
      ]),
    }),
  );
  await expect.element(screen.getByRole("region", { name: "Command approval" })).toBeVisible();
  await expect.element(screen.getByText("Discussing", { exact: true })).toBeVisible();
  await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(0));
  await screen.rerender(
    ui({
      pendingApprovals: [],
      timelineEntries: entries(true),
      isWorking: false,
      approvalStatuses: new Map([
        [commandRequest, "discussed"],
        [appRequest, "declined"],
      ]),
    }),
  );
  await screen.getByRole("button", { expanded: false }).click();
  await expect
    .element(screen.getByRole("button", { name: approvals[0]!.detail!, exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Open the current tab", exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText("Discussed", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Declined", { exact: true })).toBeVisible();

  await screen.rerender(
    ui({
      pendingApprovals: [],
      timelineEntries: entries(true),
      isWorking: false,
      approvalStatuses: new Map([
        [commandRequest, "approved"],
        [appRequest, "always-allowed"],
      ]),
    }),
  );
  await screen.getByRole("button", { name: approvals[0]!.detail!, exact: true }).click();
  await screen.getByRole("button", { name: "Open the current tab", exact: true }).click();
  await expect
    .element(screen.getByText("Allows every use of the “tabs” tool.", { exact: true }))
    .toBeVisible();
});

describe("question cards of a turn", () => {
  const runId = RunId.make("run-asks");
  const askedQuestion: ThreadQuestion = {
    id: "Q1",
    prompt: "Which cache should the nightly build use?",
    details: "",
    options: [{ id: "local", label: "Local cache", description: "" }],
    recommendedOptionIds: [],
    multiSelect: false,
    state: "open",
    createdAt: CREATED_AT,
    closedAt: null,
    answer: null,
    answeredBy: null,
    replacedBy: null,
  };
  const entries = (replyText: string): Entry[] => [
    message("Pick a cache for the nightly build", { runId }, "ask"),
    {
      id: "questions-q1",
      kind: "thread-questions",
      createdAt: CREATED_AT,
      runId,
      questionIds: ["Q1"],
    },
    message(replyText, { role: "assistant", runId }, "reply"),
  ];
  const rowOrder = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>("[data-timeline-row-id]")]
      .map((row) => row.dataset.timelineRowId)
      .filter((id) => id === "questions-q1" || id === "entry-reply");
  const pulsing = (container: HTMLElement) =>
    container.querySelector('[data-timeline-row-id="questions-q1"] [data-relocation-pulse]') !==
    null;
  const running = {
    isWorking: true,
    latestRun: { runId, status: "running", startedAt: CREATED_AT, completedAt: null },
  } as const;
  const ended = {
    isWorking: false,
    latestRun: { runId, status: "completed", startedAt: CREATED_AT, completedAt: CREATED_AT },
  } as const;

  it.each(["loaded", "paged"])("jumps to an older %s question", async (history) => {
    const question = { ...askedQuestion, id: "Q201" };
    setup({ questions: [question] });
    const props = baseProps();
    const framedEntries = entries("The agent continued working.").map((entry) =>
      entry.kind === "thread-questions" ? { ...entry, questionIds: [question.id] } : entry,
    );
    const filler = Array.from({ length: 160 }, (_, index) =>
      message(
        `Agent result ${index}\n\n${"More output from this turn. ".repeat(90)}`,
        { role: "assistant" },
        `result-${index}`,
      ),
    );
    const page = pendingHistoryLoad();
    const onLoadEarlier = vi.fn(() => page.promise);
    const timeline = (loaded: boolean) => (
      <MessagesTimeline
        {...props}
        timelineEntries={
          loaded
            ? [...filler.slice(0, 30), ...framedEntries, ...filler.slice(30)]
            : filler.slice(80)
        }
        historyControls={{
          hasMoreHistory: !loaded,
          historyCursor: loaded ? null : "earlier",
          loading: false,
          error: null,
          onStopJump: () => {},
          onLoadEarlier,
        }}
      />
    );
    await using screen = await renderElement(timeline(history === "loaded"));
    const list = props.listRef.current!;
    await vi.waitFor(() => expect(list.getState().startBuffered).toBeGreaterThan(31));
    const session = cdp();
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
    });
    try {
      using scroll = vi.spyOn(list, "scrollToIndex");
      if (history === "paged") {
        // A card that shows elsewhere at once loads nothing.
        const elsewhere = vi.fn();
        revealQuestionInChat(props.routeThreadKey, question.id, elsewhere, false);
        expect(elsewhere).toHaveBeenCalledOnce();
        expect(onLoadEarlier).not.toHaveBeenCalled();
      }
      revealQuestionInChat(props.routeThreadKey, question.id);
      if (history === "paged") {
        await vi.waitFor(() => expect(onLoadEarlier).toHaveBeenCalledTimes(1));
        await screen.rerender(timeline(true));
        page.finish();
      }
      await vi.waitFor(() =>
        expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ animated: false })),
      );
      expect(onLoadEarlier).toHaveBeenCalledTimes(history === "paged" ? 1 : 0);
      const card = screen.getByRole("region", { name: `${question.id}: ${question.prompt}` });
      await expect.element(card).toBeInViewport();
    } finally {
      await session.send("Emulation.setEmulatedMedia", { features: [] });
    }
  });

  it.each(["message", "question"])(
    "holds a %s it jumped to while a row above it grows, until the reader scrolls",
    async (kind) => {
      setup({ questions: [askedQuestion] });
      const props = baseProps();
      const filler = (prefix: string, count: number) =>
        Array.from({ length: count }, (_, index) =>
          message(`${prefix} ${index}`, {}, `${prefix}-${index}`),
        );
      const [asked] = entries("").filter((entry) => entry.kind === "thread-questions");
      const target =
        kind === "message" ? message("the cited answer", { role: "assistant" }, "cited") : asked!;
      const rowId = kind === "message" ? "entry-cited" : "questions-q1";
      await using screen = await renderElement(
        <MessagesTimeline
          {...props}
          // The chat stops following the end as soon as a jump starts.
          liveFollowEnabled={false}
          timelineEntries={[...filler("before", 30), target, ...filler("after", 2)]}
          {...(kind === "message"
            ? { citationRequest: CITATION_REQUEST, citationHistory: { _tag: "found" as const } }
            : {})}
        />,
      );
      const row = (id: string) =>
        screen.container.querySelector<HTMLElement>(`[data-timeline-row-id="${id}"]`);
      const top = () => Math.round(row(rowId)?.getBoundingClientRect().top ?? Number.NaN);
      const list = props.listRef.current!;
      const viewportTop = list.getScrollableNode()!.getBoundingClientRect().top;
      // Wait for the jump itself: the row can stand still between two frames of a smooth scroll.
      if (kind === "question") {
        using scroll = vi.spyOn(list, "scrollToIndex");
        revealQuestionInChat(props.routeThreadKey, askedQuestion.id);
        await vi.waitFor(() => expect(scroll).toHaveBeenCalled());
        await scroll.mock.results.at(-1)!.value;
      } else {
        await vi.waitFor(() =>
          expect(row(rowId)?.querySelector("[data-citation-highlighted]")).toBeTruthy(),
        );
      }
      const viewportBottom = viewportTop + list.getScrollableNode()!.clientHeight;
      // Too near the end to reach the top of the viewport, so rows above it stay in view.
      let landed = Number.NaN;
      await vi.waitFor(() => {
        const previous = landed;
        landed = top();
        expect(landed).toBe(previous);
        expect(landed).toBeLessThan(viewportBottom);
        const bottom = row("entry-before-29")?.getBoundingClientRect().bottom;
        expect(bottom).toBeGreaterThan(viewportTop);
      });
      const above = row("entry-before-29")!;

      const height = above.offsetHeight;
      above.style.minHeight = `${height + 500}px`;
      const measured = () =>
        list.getState().sizeAtIndex(list.getState().indexByKey("entry-before-29")!);
      await vi.waitFor(() => expect(measured()).toBeGreaterThan(500));
      await vi.waitFor(() => expect(Math.abs(top() - landed)).toBeLessThanOrEqual(1));

      // The reader's own scroll lets go.
      const scroller = list.getScrollableNode()!;
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -60, bubbles: true }));
      scroller.scrollTop -= 60;
      await vi.waitFor(() => expect(top() - landed).toBeGreaterThan(50));
    },
  );

  it("shows the asked card, not only its row, for a jump made before the chat opened", async () => {
    const tall = {
      ...askedQuestion,
      details: Array.from({ length: 40 }, (_, index) => `Reason ${index}`).join("\n\n"),
    };
    const second = { ...askedQuestion, id: "Q2", prompt: "How old may it be?" };
    setup({ questions: [tall, second] });
    const props = baseProps();
    const asked = entries("").flatMap((entry) =>
      entry.kind === "thread-questions" ? [{ ...entry, questionIds: ["Q1", "Q2"] }] : [],
    );
    const filler = (prefix: string) =>
      Array.from({ length: 30 }, (_, index) =>
        message(`${prefix} ${index}`, {}, `${prefix}-${index}`),
      );
    const elsewhere = vi.fn();
    expect(requestQuestionReveal(props.routeThreadKey, "Q2", elsewhere, false)).toBe("pending");
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        liveFollowEnabled={false}
        timelineEntries={[...filler("before"), ...asked, ...filler("after")]}
      />,
    );
    const card = screen.getByRole("region", { name: "Q2: How old may it be?" });
    // The test window is narrower than the card, so only its height can be in view.
    await vi.waitFor(() => {
      const view = props.listRef.current!.getScrollableNode()!.getBoundingClientRect();
      const { top, bottom } = card.element().getBoundingClientRect();
      expect(top).toBeGreaterThanOrEqual(view.top);
      expect(bottom).toBeLessThanOrEqual(view.bottom);
    });
    expect(elsewhere).not.toHaveBeenCalled();

    // A card above that fills in late must not push it away again.
    const top = () => card.element().getBoundingClientRect().top;
    const landed = top();
    const list = props.listRef.current!;
    const above = screen.container.querySelector<HTMLElement>(
      '[data-timeline-row-id="entry-before-29"]',
    )!;
    above.style.minHeight = `${above.offsetHeight + 500}px`;
    const measured = () =>
      list.getState().sizeAtIndex(list.getState().indexByKey("entry-before-29")!);
    await vi.waitFor(() => expect(measured()).toBeGreaterThan(500));
    await vi.waitFor(() => expect(Math.abs(top() - landed)).toBeLessThanOrEqual(1));
  });

  it("keeps submitted corrections on the original card across separate timeline calls", async () => {
    const submitted = (notes: string) => ({
      chosenOptionIds: ["local"],
      notes,
      submittedAt: CREATED_AT,
    });
    const original: ThreadQuestion = {
      ...askedQuestion,
      state: "answered",
      answeredBy: "user",
      answer: submitted("Only for unit tests"),
      sentInMessageId: MessageId.make("original-answer"),
    };
    const recorded: ThreadQuestion = {
      ...askedQuestion,
      id: "Q2",
      state: "answered",
      answeredBy: "agent",
      answer: submitted("Use it for all checks"),
      settledFromMessageId: MessageId.make("agent-source"),
      correctionSourceHasAttachments: true,
    };
    const reopened: ThreadQuestion = { ...askedQuestion, id: "Q3" };
    const resubmitted: ThreadQuestion = {
      ...reopened,
      state: "answered",
      answeredBy: "user",
      answer: submitted("Use it for smoke tests"),
      sentInMessageId: MessageId.make("resubmission"),
    };
    const replace = (question: ThreadQuestion, replacedBy: string): ThreadQuestion => ({
      ...question,
      state: "replaced",
      replacedBy,
    });
    const call = (id: string): Entry => ({
      kind: "thread-questions",
      id: `questions-${id.toLowerCase()}`,
      createdAt: CREATED_AT,
      runId,
      questionIds: [id],
    });
    const threadId = "correction-thread";
    const props = { ...baseProps(), routeThreadKey: `${ENVIRONMENT_ID}:${threadId}` };
    const draft = {
      ...reopened,
      answer: { ...submitted("Use it for smoke tests"), submittedAt: null },
    };
    const answer = threadQuestionAnswerRecord(threadId, draft)!;
    const forwarded = threadQuestionAnswerRecord("other-thread", draft)!;
    const sent = message(
      `Use it for smoke tests. ${formatComposerContextReference(answer)}`,
      { context: { version: 1, records: [answer] } },
      "resubmission",
    );
    const forwardedMessage = message(
      formatComposerContextReference(forwarded),
      { context: { version: 1, records: [forwarded] } },
      "forwarded-answer",
    );
    const chip = /^Q3 · .*Show what was sent$/;
    const initial = [call("Q1"), message("Only for unit tests, please.", {}, "original-answer")];
    const corrected = [
      ...initial,
      message("Actually, use it for all checks.", {}, "agent-source"),
      call("Q2"),
    ];
    const open = [...corrected, call("Q3")];
    const ui = (timelineEntries: Entry[]) => (
      <MessagesTimeline {...props} {...ended} timelineEntries={timelineEntries} />
    );

    setup({ questions: [original] });
    await using screen = await renderElement(ui(initial));
    const card = screen.getByRole("region", { name: `Q1: ${askedQuestion.prompt}` });
    await expect.element(card).toBeVisible();
    const assertOriginalCard = async () => {
      await expect.element(card).toBeVisible();
      expect(screen.getByRole("region", { name: /Q[123]: Which cache/ }).all()).toHaveLength(1);
    };

    const publish = (questions: ReadonlyArray<ThreadQuestion>) =>
      act(() => {
        storedQuestions.value = questions;
        for (const listener of storedQuestions.listeners) listener();
      });
    await publish([replace(original, "Q2"), recorded]);
    await screen.rerender(ui(corrected));
    await assertOriginalCard();
    await expect.element(card.getByRole("button", { name: "Reopen", exact: true })).toBeVisible();
    const currentAnswer = card
      .getByRole("paragraph")
      .filter({ hasText: /^Use it for all checks$/ });
    await expect.element(currentAnswer).toBeVisible();
    await expect.element(card.getByText("Source includes attachments or context")).toBeVisible();
    await card.getByRole("button", { name: "Show source message" }).click();
    await vi.waitFor(() =>
      expect(
        screen.container.querySelector("[data-reference-marked]")?.closest("[data-message-id]"),
      ).toHaveAttribute("data-message-id", "agent-source"),
    );
    await card.getByText("Answer history").click();
    await expect.element(card.getByText(/Original answer · Answered by you/)).toBeVisible();
    const originalAnswer = card
      .getByRole("listitem")
      .filter({ hasText: /Original answer · Answered by you/ })
      .getByText(/Only for unit tests/);
    await expect.element(originalAnswer).toBeVisible();
    expect(currentAnswer.element().getBoundingClientRect().top).toBeLessThan(
      originalAnswer.element().getBoundingClientRect().top,
    );

    await publish([replace(original, "Q2"), replace(recorded, "Q3"), reopened]);
    await screen.rerender(ui(open));
    await assertOriginalCard();
    await expect
      .element(card.getByRole("button", { name: "Reopen", exact: true }))
      .not.toBeInTheDocument();
    await expect.element(card.getByRole("textbox")).toHaveValue("");
    await card.getByText("Answer history").click();
    await expect.element(card.getByText(/Previous answer · Recorded by the agent/)).toBeVisible();
    await expect.element(card.getByText(/Use it for all checks/)).toBeVisible();
    await card.getByRole("button", { name: "Show source message" }).nth(1).click();
    await vi.waitFor(() =>
      expect(
        screen.container.querySelector("[data-reference-marked]")?.closest("[data-message-id]"),
      ).toHaveAttribute("data-message-id", "agent-source"),
    );

    await publish([resubmitted]);
    await screen.rerender(ui([...open, sent]));
    await expect.element(screen.getByRole("button", { name: chip })).toBeVisible();

    await publish([replace(original, "Q2"), replace(recorded, "Q3"), resubmitted]);
    const correctedChip = screen.getByRole("button", { name: /^Q1 · .*Show what was sent$/ });
    await expect.element(correctedChip).toBeVisible();
    await correctedChip.click();
    await expect.element(page.getByText("Q1 · sent answer", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Go to Q1", exact: true })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await assertOriginalCard();
    await card.getByRole("button", { name: "Show your answer" }).click();
    await vi.waitFor(() =>
      expect(
        screen.container.querySelector("[data-reference-marked]")?.closest("[data-message-id]"),
      ).toHaveAttribute("data-message-id", "resubmission"),
    );
    const adopted = [sent, forwardedMessage];
    await screen.rerender(ui(adopted));
    await expect.element(correctedChip).toBeVisible();
    await screen.getByRole("button", { name: "Show the full question Q1" }).click();
    const localBlock = screen.container.querySelector(
      '[data-message-id="resubmission"] [data-question-reference="Q3"]',
    );
    expect(localBlock?.querySelector("span")?.textContent).toBe("Q1");

    const adoptedTimeline = (entries: Entry[]) => (
      <ThreadTimeline
        {...props}
        {...ended}
        threadDetailRef={parseScopedThreadKey(props.routeThreadKey)}
        entriesInput={{ optimisticMessages: [], waitingCards: true }}
        draftEntries={entries}
        questionDismissals={[]}
        historyComplete
        activeThreadKey={props.routeThreadKey}
        syncing={false}
        detailLoading={false}
      />
    );
    await screen.rerender(adoptedTimeline([forwardedMessage]));
    await expect.element(card).not.toBeInTheDocument();
    await screen.rerender(adoptedTimeline(adopted));
    await assertOriginalCard();
    await expect
      .element(screen.getByRole("button", { name: "Show the full question Q3" }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: chip })).toBeVisible();
  });

  it("lists a submitted correction chain once in Sources and keeps ordinary replacements", async () => {
    const original: ThreadQuestion = {
      ...askedQuestion,
      state: "replaced",
      replacedBy: "Q2",
      answeredBy: "user",
      answer: { chosenOptionIds: ["local"], notes: "", submittedAt: CREATED_AT },
    };
    const previous: ThreadQuestion = {
      ...original,
      id: "Q2",
      replacedBy: "Q3",
      answeredBy: "agent",
    };
    const latest: ThreadQuestion = { ...askedQuestion, id: "Q3" };
    const ordinary: ThreadQuestion = {
      ...askedQuestion,
      id: "Q4",
      state: "replaced",
      replacedBy: "Q5",
    };
    setup({ questions: [original, previous, latest, ordinary, { ...askedQuestion, id: "Q5" }] });
    await using sources = await renderElement(
      <ContextSources
        active
        threadRef={{ environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("thread-1") }}
      />,
    );
    await sources.getByText("Sources", { exact: true }).click();
    const questions = sources.getByRole("region", { name: "Questions", exact: true });
    await expect.element(questions).toBeVisible();
    expect(questions.getByRole("listitem").all()).toHaveLength(3);
    await expect.element(questions.getByRole("button", { name: /^Q1 ·/ })).toBeVisible();
    await expect.element(questions.getByRole("button", { name: /^Q4 ·/ })).toBeVisible();
    await expect.element(questions.getByRole("button", { name: /^Q5 ·/ })).toBeVisible();
  });

  it("moves below the reply once the turn ends, pulsing once and keeping the reader at the end", async () => {
    setup({ questions: [askedQuestion] });
    const props = baseProps();
    const reply = `The nightly build runs cold.\n\n${"More context.\n\n".repeat(60)}`;
    const timeline = (run: typeof running | typeof ended) => (
      <MessagesTimeline {...props} {...run} timelineEntries={entries(reply)} />
    );
    await using screen = await renderElement(timeline(running));
    await vi.waitFor(() =>
      expect(rowOrder(screen.container)).toEqual(["questions-q1", "entry-reply"]),
    );
    await act(() => {
      void props.listRef.current!.scrollToEnd({ animated: false });
    });
    await vi.waitFor(() =>
      expect(resolveTimelineIsAtEnd(props.listRef.current!.getState())).toBe(true),
    );
    expect(pulsing(screen.container)).toBe(false);

    await screen.rerender(timeline(ended));
    await vi.waitFor(() =>
      expect(rowOrder(screen.container)).toEqual(["entry-reply", "questions-q1"]),
    );
    expect(pulsing(screen.container)).toBe(true);
    await vi.waitFor(() =>
      expect(resolveTimelineIsAtEnd(props.listRef.current!.getState())).toBe(true),
    );
  });

  it("keeps a visible question in view when it moves past a long reply", async () => {
    setup({ questions: [askedQuestion] });
    const props = baseProps();
    const reply = "More context.\n\n".repeat(60);
    const timeline = (run: typeof running | typeof ended) => (
      <MessagesTimeline {...props} {...run} timelineEntries={entries(reply)} />
    );
    await using screen = await renderElement(timeline(running));
    const card = () => screen.container.querySelector('[data-timeline-row-id="questions-q1"]');
    const viewport = props.listRef.current!.getScrollableNode()!;
    const inView = () => {
      const bounds = card()?.getBoundingClientRect();
      const visible = viewport.getBoundingClientRect();
      return !!bounds && bounds.bottom > visible.top && bounds.top < visible.bottom;
    };
    await props.listRef.current!.scrollToIndex({ index: 1, animated: false });
    await vi.waitFor(() => expect(inView()).toBe(true));
    expect(resolveTimelineIsAtEnd(props.listRef.current!.getState())).toBe(false);

    await screen.rerender(timeline(ended));

    await vi.waitFor(() => {
      expect(rowOrder(screen.container)).toEqual(["entry-reply", "questions-q1"]);
      expect(inView()).toBe(true);
    });
  });

  it("pulses a card below its reply once when it wakes below a later reply, and not on reopening", async () => {
    const laterRunId = RunId.make("run-later");
    const later = "2026-03-17T19:20:00.000Z";
    const twoTurns = [
      ...entries("The nightly build runs cold."),
      message("Now tidy the logs", { runId: laterRunId, createdAt: later }, "ask-later"),
      message("Logs tidied.", { role: "assistant", runId: laterRunId, createdAt: later }, "later"),
    ];
    const laterEnded = {
      isWorking: false,
      latestRun: {
        runId: laterRunId,
        status: "completed",
        startedAt: later,
        completedAt: later,
      },
    } as const;
    const order = (container: HTMLElement) =>
      [...container.querySelectorAll<HTMLElement>("[data-timeline-row-id]")]
        .map((row) => row.dataset.timelineRowId)
        .filter((id) => id === "questions-q1" || id === "entry-reply" || id === "entry-later");
    setup({ questions: [askedQuestion] });
    const props = baseProps();
    const timeline = () => (
      <MessagesTimeline {...props} {...laterEnded} timelineEntries={[...twoTurns]} />
    );
    await using screen = await renderElement(timeline());
    await vi.waitFor(() =>
      expect(order(screen.container)).toEqual(["entry-reply", "questions-q1", "entry-later"]),
    );
    expect(pulsing(screen.container)).toBe(false);

    const woken = { ...askedQuestion, wokenAt: "2026-03-17T19:30:00.000Z" };
    setup({ questions: [woken] });
    await screen.rerender(timeline());
    await vi.waitFor(() =>
      expect(order(screen.container)).toEqual(["entry-reply", "entry-later", "questions-q1"]),
    );
    expect(pulsing(screen.container)).toBe(true);

    await using reopened = await renderTimeline(twoTurns, laterEnded);
    await vi.waitFor(() =>
      expect(order(reopened.container)).toEqual(["entry-reply", "entry-later", "questions-q1"]),
    );
    expect(pulsing(reopened.container)).toBe(false);
  });

  it("keeps a woken card in place when snoozed again and on reload, moving it on its next wake", async () => {
    const laterRunId = RunId.make("run-later");
    const lastRunId = RunId.make("run-last");
    const later = "2026-03-17T19:20:00.000Z";
    const last = "2026-03-17T19:40:00.000Z";
    const threeTurns = [
      ...entries("The nightly build runs cold."),
      message("Now tidy the logs", { runId: laterRunId, createdAt: later }, "ask-later"),
      message("Logs tidied.", { role: "assistant", runId: laterRunId, createdAt: later }, "later"),
      message("Now bump the deps", { runId: lastRunId, createdAt: last }, "ask-last"),
      message("Deps bumped.", { role: "assistant", runId: lastRunId, createdAt: last }, "last"),
    ];
    const lastEnded = {
      isWorking: false,
      latestRun: { runId: lastRunId, status: "completed", startedAt: last, completedAt: last },
    } as const;
    const order = (container: HTMLElement) =>
      [...container.querySelectorAll<HTMLElement>("[data-timeline-row-id]")]
        .map((row) => row.dataset.timelineRowId)
        .filter(
          (id) =>
            id === "questions-q1" ||
            id === "entry-reply" ||
            id === "entry-later" ||
            id === "entry-last",
        );
    const belowLater = ["entry-reply", "entry-later", "questions-q1", "entry-last"];
    const woken = { ...askedQuestion, wokenAt: "2026-03-17T19:30:00.000Z" };
    setup({ questions: [woken] });
    const props = baseProps();
    const timeline = () => (
      <MessagesTimeline {...props} {...lastEnded} timelineEntries={[...threeTurns]} />
    );
    await using screen = await renderElement(timeline());
    await vi.waitFor(() => expect(order(screen.container)).toEqual(belowLater));

    const snoozedAgain: ThreadQuestion = {
      ...woken,
      state: "deferred",
      snooze: { wake: { until: "needed" }, since: "2026-03-17T19:35:00.000Z" },
    };
    setup({ questions: [snoozedAgain] });
    await screen.rerender(timeline());
    expect(order(screen.container)).toEqual(belowLater);
    expect(pulsing(screen.container)).toBe(false);

    await using reloaded = await renderTimeline(threeTurns, lastEnded);
    await vi.waitFor(() => expect(order(reloaded.container)).toEqual(belowLater));
    expect(pulsing(reloaded.container)).toBe(false);

    setup({ questions: [{ ...woken, wokenAt: "2026-03-17T19:50:00.000Z" }] });
    await screen.rerender(timeline());
    await vi.waitFor(() =>
      expect(order(screen.container)).toEqual([
        "entry-reply",
        "entry-later",
        "entry-last",
        "questions-q1",
      ]),
    );
    expect(pulsing(screen.container)).toBe(true);
  });

  it("opens an ended turn with its cards below the reply and no pulse", async () => {
    setup({ questions: [askedQuestion] });
    await using screen = await renderTimeline(entries("The nightly build runs cold."), ended);
    await vi.waitFor(() =>
      expect(rowOrder(screen.container)).toEqual(["entry-reply", "questions-q1"]),
    );
    await expect
      .element(screen.getByText("Which cache should the nightly build use?"))
      .toBeVisible();
    expect(pulsing(screen.container)).toBe(false);
  });
});

import {
  EnvironmentId,
  THREAD_FLAG_ROWS_LIMIT,
  MessageId,
  ThreadId,
  type TrackedAnswerWaitingRow,
  type TrackedAsk,
} from "@weave/contracts";
import {
  act,
  Fragment,
  useImperativeHandle,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
} from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  platform: { OS: "ios" },
  rows: undefined as ReadonlyArray<TrackedAnswerWaitingRow> | undefined,
  refresh: vi.fn(),
  read: { error: null as string | null, isPending: false },
  asks: null as { entries: ReadonlyArray<{ ask: TrackedAsk }> } | null,
  shell: {} as Record<string, unknown>,
  cardsOn: true as boolean | null,
  width: 390,
  goals: 0,
  marks: [] as ReadonlyArray<unknown>,
  openThread: vi.fn(),
  turnAges: new Map<string, number>() as ReadonlyMap<string, number>,
  workspace: null as { flags?: ReadonlyArray<unknown> } | null,
}));

vi.mock("./MobileGoalsContent", () => ({
  useMobileThreadGoals: () =>
    harness.goals ? { kind: "lead", goals: Array(harness.goals) } : null,
  MobileGoalsSheet: () => <div role="dialog" aria-label="Goals" />,
}));

vi.mock("react-native", () => ({
  Platform: harness.platform,
  useWindowDimensions: () => ({ width: harness.width, height: 800, fontScale: 1 }),
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children: ReactNode;
    onPress: () => void;
    accessibilityLabel?: string;
  }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children, style }: { children: ReactNode; style?: { display?: string } }) => (
    <div hidden={style?.display === "none"}>{children}</div>
  ),
}));
// The component fixture models a 600-point viewport and one forward render buffer.
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: <Item,>({
    data,
    initialScrollIndex,
    ref,
    estimatedItemSize,
    drawDistance,
    renderItem,
    keyExtractor,
    ListHeaderComponent,
    ListEmptyComponent,
    ListFooterComponent,
  }: {
    data: ReadonlyArray<Item>;
    initialScrollIndex?: number | { index: number; viewOffset?: number };
    ref?: Ref<{ anchorVisibleContent: (options: { key: string }) => { offset: number } }>;
    estimatedItemSize: number;
    drawDistance: number;
    renderItem: (info: { item: Item }) => ReactNode;
    keyExtractor: (item: Item) => string;
    ListHeaderComponent: ReactNode;
    ListEmptyComponent: ReactNode;
    ListFooterComponent: ReactNode;
  }) => {
    const [start, setStart] = useState(() =>
      typeof initialScrollIndex === "object"
        ? Math.max(
            0,
            initialScrollIndex.index -
              Math.floor((initialScrollIndex.viewOffset ?? 0) / estimatedItemSize),
          )
        : (initialScrollIndex ?? 0),
    );
    useImperativeHandle(ref, () => ({
      anchorVisibleContent: ({ key }) => ({
        offset: (start - data.findIndex((item) => keyExtractor(item) === key)) * estimatedItemSize,
      }),
    }));
    const windowSize = Math.ceil((600 + drawDistance) / estimatedItemSize);
    return (
      <>
        {ListHeaderComponent}
        {data.length === 0 ? ListEmptyComponent : null}
        {data.slice(start, start + windowSize).map((item) => (
          <Fragment key={keyExtractor(item)}>{renderItem({ item })}</Fragment>
        ))}
        {ListFooterComponent}
        {data.length > windowSize ? (
          <button type="button" onClick={() => setStart(30)}>
            Scroll to question 31
          </button>
        ) : null}
      </>
    );
  },
}));
vi.mock("../../../components/ui/useBarInset", () => ({ useBarOverlap: () => 0 }));
vi.mock("../../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("react-native-screens", () => ({
  FormSheet: ({ children, isOpen }: { children: ReactNode; isOpen: boolean }) =>
    isOpen ? <div>{children}</div> : null,
}));
vi.mock("uniwind", () => ({ useResolveClassNames: () => ({}) }));
vi.mock("../../../components/ui/AppBar", () => ({
  AppBar: ({ onBack }: { onBack?: () => void }) => (
    <button type="button" onClick={onBack}>
      Header Back
    </button>
  ),
}));
vi.mock("../../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../components/ui/Sheet", async () => {
  const { Sheet: AndroidSheet } = await import("../../../components/ui/Sheet.android");
  return {
    Sheet: (props: import("../../../components/ui/Sheet.types").SheetProps) =>
      harness.platform.OS === "android" ? (
        <AndroidSheet {...props} />
      ) : (
        <div role="dialog" aria-label={props.title}>
          {props.backLabel && (
            <button type="button" onClick={props.onBack}>
              {props.backLabel}
            </button>
          )}
          {props.children}
        </div>
      ),
  };
});
vi.mock("../../../state/entities", () => ({
  useThreadShell: () => ({ waitingAnswers: harness.rows, ...harness.shell }),
}));
vi.mock("../../../state/thread-questions", () => ({
  useWaitingCardsEnabled: () => harness.cardsOn,
  useThreadQuestionsWorkspace: () => ({ workspace: harness.workspace }),
}));
vi.mock("../../../state/user-turn-ages", () => ({
  useThreadUserTurnAges: () => harness.turnAges,
}));
vi.mock("../checklist/ThreadChecklistSheet", () => ({
  CHECKLIST_TITLE: "Personal to-dos",
  ThreadChecklistBody: () => <p>Checklist</p>,
}));
vi.mock("../ThreadFollowUps", () => ({
  useActiveThreadFollowUps: () => harness.marks,
  ThreadFollowUpsSheet: (props: { marks?: boolean; onClose: () => void }) => (
    <div role="dialog" aria-label={props.marks ? "Marks" : "Follow-ups"}>
      <button type="button" onClick={props.onClose}>
        Close marks
      </button>
    </div>
  ),
}));
vi.mock("../useDismissThenOpenThread", () => ({
  useDismissThenOpenThread: (onClose: () => void) => ({
    open: true,
    openThread: harness.openThread,
    onSheetClose: onClose,
  }),
}));
vi.mock("./WaitingThreadsSheet", () => ({
  WaitingThreadRows: (props: {
    heading?: string;
    exclude?: unknown;
    onOpenThread: (thread: unknown) => void;
  }) => (
    <button type="button" onClick={() => props.onOpenThread("other-thread")}>
      {props.heading} {props.exclude === undefined ? "with" : "without"} this thread
    </button>
  ),
}));
vi.mock("../../../state/tracked-answers", () => ({
  useTrackedAnswers: () => ({ data: harness.asks, ...harness.read, refresh: harness.refresh }),
}));
vi.mock("./TrackedAnswerCard", () => ({
  TrackedAnswerCard: (props: { onOpenArtifact: (id: string) => void }) => (
    <button type="button" onClick={() => props.onOpenArtifact("artifact-1")}>
      Open artifact
    </button>
  ),
}));
vi.mock("./FlagCard", () => ({
  FlagCard: (props: { flag: { ref: string; state: string } }) => (
    <p>
      Card {props.flag.ref} {props.flag.state}
    </p>
  ),
}));
vi.mock("../tasks/ThreadTaskCard", () => ({
  WaitingTaskCard: (props: { taskRef: string; onCollapse: () => void; onLeave: () => void }) => (
    <>
      <p>Task card {props.taskRef}</p>
      <button type="button" onClick={props.onCollapse}>
        Collapse task
      </button>
      <button type="button" onClick={props.onLeave}>
        Discuss task
      </button>
    </>
  ),
  ThreadTaskHistory: () => <p>Closed tasks</p>,
}));
vi.mock("./AnswerArtifact", () => ({
  AnswerArtifact: (props: { artifactId: string }) => <p>Artifact {props.artifactId}</p>,
}));

import { ThreadWaitingStrip } from "./ThreadWaitingStrip";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };

async function renderOpenSheet(
  open = true,
  onOpenChange: (open: boolean) => void = () => {},
  renderQuestionQueue?: ComponentProps<typeof ThreadWaitingStrip>["renderQuestionQueue"],
  renderQuestion?: ComponentProps<typeof ThreadWaitingStrip>["renderQuestion"],
  openTaskId: string | null = null,
) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const rerender = () =>
    act(async () => {
      root.render(
        <ThreadWaitingStrip
          threadRef={threadRef}
          open={open}
          openTaskId={openTaskId}
          workspaceRoot={null}
          onOpenChange={onOpenChange}
          {...(renderQuestionQueue === undefined ? {} : { renderQuestionQueue })}
          {...(renderQuestion === undefined ? {} : { renderQuestion })}
        />,
      );
    });
  await rerender();
  return { container, rerender, unmount: () => act(async () => root.unmount()) };
}

const controls = (container: HTMLElement) =>
  [...container.querySelectorAll("button")].map((item) => item.getAttribute("aria-label"));
const control = (container: HTMLElement, kind: string) =>
  [...container.querySelectorAll("button")].find((item) =>
    item.getAttribute("aria-label")?.startsWith(kind),
  );
const sheet = (container: HTMLElement) => container.querySelector('[role="dialog"]');

describe("the controls above the composer", () => {
  afterEach(() => {
    harness.shell = {};
    harness.rows = undefined;
    harness.cardsOn = true;
    harness.width = 390;
    harness.marks = [];
    harness.turnAges = new Map();
  });

  const everyKind = () => {
    harness.shell = {
      waiting: [
        { kind: "question", ref: "Q1", key: "Q1", title: "Which port?", state: "open" },
        { kind: "question", ref: "Q2", key: "Q2", title: "Which host?", state: "deferred" },
        { kind: "task", ref: "T1", key: "T1", title: "Rotate the key", state: "open" },
      ],
      waitingCounts: { question: 1, task: 1, answer: 1, owed: 1, live: 3, liveQuestions: 2 },
      recordDraftCount: 1,
      pendingDecisionCount: 2,
    };
    harness.rows = [{ ref: "A1", title: "Where is the cache?", state: "answered" }];
    harness.marks = [{ excerpt: "Check the logs" }];
  };

  it("shows each kind waiting on the user in order, as icon and count when all four show, and never proposals", async () => {
    everyKind();
    const { container, unmount } = await renderOpenSheet(false);
    try {
      expect(controls(container)).toEqual([
        "Questions: 1 question",
        "Answers: 1 answer to read",
        "Tasks: 1 task",
        "Marks: 1 open mark",
      ]);
      expect(control(container, "Questions")?.textContent).toBe("1");
      expect(control(container, "Decisions")).toBeUndefined();
      expect(control(container, "Marks")?.textContent).toBe("1");
      expect(container.textContent).not.toContain("This thread");
      expect(container.textContent).not.toContain("All threads");
    } finally {
      await unmount();
    }
  });

  it("names up to three controls, and keeps only icon and count for three on a small phone", async () => {
    harness.shell = { waitingCounts: { question: 0, task: 1, answer: 2 } };
    const { container, unmount } = await renderOpenSheet(false);
    try {
      expect(control(container, "Answers")?.textContent).toBe("Answers2");
      expect(control(container, "Tasks")?.textContent).toBe("Tasks1");
    } finally {
      await unmount();
    }
    harness.marks = [{ excerpt: "Check the logs" }];
    harness.width = 320;
    const small = await renderOpenSheet(false);
    try {
      expect(control(small.container, "Answers")?.textContent).toBe("2");
      expect(control(small.container, "Tasks")?.textContent).toBe("1");
    } finally {
      await small.unmount();
    }
  });

  it("shows no row once only deferred, discussed and owed items remain", async () => {
    harness.shell = {
      waiting: [
        { kind: "question", ref: "Q1", key: "Q1", title: "Which port?", state: "deferred" },
        { kind: "task", ref: "T1", key: "T1", title: "Rotate the key", state: "discussing" },
      ],
      waitingCounts: { question: 0, task: 0, owed: 2, discussing: 1, live: 2, liveQuestions: 1 },
    };
    harness.rows = [{ ref: "A1", title: "Where is the cache?", state: "owed" }];
    const { container, unmount } = await renderOpenSheet(false);
    try {
      expect(container.querySelector("button")).toBeNull();
    } finally {
      await unmount();
    }
  });

  it("shows only marks while waiting cards are off, never proposed decisions or instructions", async () => {
    harness.cardsOn = false;
    harness.shell = {
      waitingCounts: { question: 3, task: 1, owed: 1 },
      recordDraftCount: 1,
      pendingDecisionCount: 2,
    };
    harness.marks = [{ excerpt: "Check the logs" }];
    const { container, unmount } = await renderOpenSheet(false);
    try {
      expect(controls(container)).toEqual(["Marks: 1 open mark"]);
    } finally {
      await unmount();
    }
  });

  it("opens each kind's sheet with only that kind and its turn ages", async () => {
    everyKind();
    harness.turnAges = new Map([["2026-01-01T00:00:00.000Z", 2]]);
    harness.shell = {
      ...harness.shell,
      waiting: [
        {
          kind: "task",
          ref: "T1",
          key: "T1",
          title: "Rotate the key",
          state: "open",
          since: "2026-01-01T00:00:00.000Z",
        },
        { kind: "question", ref: "Q1", key: "Q1", title: "Which port?", state: "discussing" },
      ],
    };
    const onOpenChange = vi.fn();
    const { container, unmount } = await renderOpenSheet(false, onOpenChange);
    try {
      await act(async () => control(container, "Tasks")?.click());
      expect(sheet(container)?.getAttribute("aria-label")).toBe("Tasks");
      expect(sheet(container)?.textContent).toContain("Rotate the key");
      expect(sheet(container)?.textContent).toContain("2 turns ago");
      expect(sheet(container)?.textContent).not.toContain("Which port?");
      expect(sheet(container)?.textContent).not.toContain("History");
      expect(onOpenChange).not.toHaveBeenCalled();
    } finally {
      await unmount();
    }
  });

  it("opens Questions with only open questions, discussions left to Collaboration, and a question's queue going back to Questions", async () => {
    everyKind();
    const renderQuestionQueue = vi.fn((questionId: string) => <span>Queue from {questionId}</span>);
    harness.shell = {
      ...harness.shell,
      waiting: [
        { kind: "question", ref: "Q1", key: "Q3", title: "Which port?", state: "open" },
        { kind: "question", ref: "Q2", key: "Q2", title: "Which host?", state: "discussing" },
      ],
    };
    const { container, unmount } = await renderOpenSheet(false, () => {}, renderQuestionQueue);
    try {
      await act(async () => control(container, "Questions")?.click());
      expect(sheet(container)?.textContent).toContain("1 discussing in Collaboration");
      expect(sheet(container)?.textContent).not.toContain("Which host?");
      expect(sheet(container)?.textContent).not.toContain("Rotate the key");
      const question = findButton(container, "Which port?");
      expect(question?.getAttribute("aria-label")).toMatch(/^Q1: Which port\?/);
      await act(async () => question?.click());
      expect(sheet(container)?.textContent).toContain("Queue from Q3");
      const back = findButton(container, "Back to Questions");
      expect(back).toBeDefined();
      await act(async () => back?.click());
      expect(findButton(container, "Which port?")).toBeDefined();
    } finally {
      await unmount();
    }
  });

  it.each(["unchanged", "prepended", "removed"])(
    "restores a bounded Questions window after Back with the source %s",
    async (change) => {
      const waiting = Array.from({ length: 2_000 }, (_, index) => ({
        kind: "question",
        ref: `Q${index + 1}`,
        key: `Q${index + 1}`,
        title: `Question ${index + 1}`,
        state: "open",
      }));
      harness.shell = {
        waiting,
        waitingCounts: { question: 2_000 },
      };
      const { container, rerender, unmount } = await renderOpenSheet(
        false,
        () => {},
        (key) => <span>Queue from {key}</span>,
      );
      try {
        await act(async () => control(container, "Questions")?.click());
        expect(sheet(container)?.querySelectorAll('button[aria-label^="Q"]').length).toBe(12);
        await act(async () => findButton(container, "Scroll to question 31")?.click());
        const selected = control(container, "Q36:");
        expect(selected).toBeDefined();
        await act(async () => selected?.click());
        expect(sheet(container)?.textContent).toContain("Queue from Q36");
        if (change === "prepended") {
          harness.shell.waiting = [{ ...waiting[0], ref: "Q2001", key: "Q2001" }, ...waiting];
        } else if (change === "removed") {
          harness.shell.waiting = waiting.filter((row) => row.key !== "Q36");
        }
        await rerender();
        await act(async () => findButton(container, "Back to Questions")?.click());
        const visible = [...(sheet(container)?.querySelectorAll('button[aria-label^="Q"]') ?? [])];
        expect(visible).toHaveLength(12);
        expect(visible[0]?.getAttribute("aria-label")).toMatch(
          change === "removed" ? /^Q37:/ : /^Q31:/,
        );
        if (change !== "removed") expect(control(container, "Q36:")).toBeDefined();
      } finally {
        await unmount();
      }
    },
  );

  it("opens Answers with only replies to read, owed ones left to Collaboration", async () => {
    everyKind();
    harness.rows = [
      { ref: "A1", title: "Where is the cache?", state: "answered" },
      { ref: "A2", title: "Who owns the cron?", state: "owed" },
    ];
    const { container, unmount } = await renderOpenSheet(false);
    try {
      await act(async () => control(container, "Answers")?.click());
      expect(sheet(container)?.textContent).toContain("1 answer owed in Collaboration");
      expect(sheet(container)?.textContent).toContain("Where is the cache?");
      expect(sheet(container)?.textContent).not.toContain("Who owns the cron?");
      expect(sheet(container)?.textContent).not.toContain("more not listed");
    } finally {
      await unmount();
    }
  });

  it("lists a design group with an open choice as one row, counts its choices, and keeps queued and deferred rows in Collaboration", async () => {
    const design = { group: "G1", groupTitle: "Settings layout" };
    harness.shell = {
      waiting: [
        { kind: "question", ref: "Q1", key: "Q1", title: "Tabs", state: "open", ...design },
        { kind: "question", ref: "Q2", key: "Q2", title: "Rail", state: "open", ...design },
        { kind: "question", ref: "Q3", key: "Q3", title: "Grid", state: "deferred", ...design },
        { kind: "question", ref: "Q4", key: "Q4", title: "Which port?", state: "open", sent: true },
        { kind: "question", ref: "Q5", key: "Q5", title: "Which host?", state: "open" },
      ],
      waitingCounts: { question: 4, task: 0, live: 5, liveQuestions: 5 },
    };
    const renderQuestionQueue = vi.fn(() => <span>Queue</span>);
    const questions = await renderOpenSheet(
      false,
      () => {},
      renderQuestionQueue,
      (key) => <span>Design choice {key}</span>,
    );
    try {
      expect(controls(questions.container)).toEqual(["Questions: 4 questions"]);
      await act(async () => control(questions.container, "Questions")?.click());
      const text = sheet(questions.container)?.textContent;
      expect(text).toContain("Settings layout");
      expect(text).toContain("Which host?");
      expect(text).not.toContain("Which port?");
      // Q1, Q2 and Q5 are listed; the fourth counted question is not.
      expect(text).toContain("1 more not listed here");
      await act(async () => findButton(questions.container, "Settings layout")?.click());
      expect(sheet(questions.container)?.textContent).toContain("Design choice Q1");
      expect(renderQuestionQueue).not.toHaveBeenCalled();
    } finally {
      await questions.unmount();
    }
    const everything = await renderOpenSheet(true);
    try {
      const text = sheet(everything.container)?.textContent;
      expect(text).toContain("Settings layout");
      expect(text).toContain("Which port?");
      expect(text).toContain("Answer queued");
    } finally {
      await everything.unmount();
    }
  });

  it("opens a task's card from its row and closes the sheet once the card hands over to the composer", async () => {
    everyKind();
    const { container, unmount } = await renderOpenSheet(false);
    try {
      await act(async () => control(container, "Tasks")?.click());
      await act(async () => findButton(container, "Rotate the key")?.click());
      expect(sheet(container)?.textContent).toContain("Task card T1");
      await act(async () => findButton(container, "Collapse task")?.click());
      expect(sheet(container)?.textContent).not.toContain("Task card");
      await act(async () => findButton(container, "Rotate the key")?.click());
      await act(async () => findButton(container, "Discuss task")?.click());
      expect(sheet(container)).toBeNull();
    } finally {
      await unmount();
    }
  });

  it("opens on the one task it is asked for, and on none once that is gone", async () => {
    everyKind();
    const asked = await renderOpenSheet(true, undefined, undefined, undefined, "T1");
    expect(sheet(asked.container)?.textContent).toContain("Task card T1");
    await asked.unmount();
    const gone = await renderOpenSheet(true, undefined, undefined, undefined, "T9");
    expect(sheet(gone.container)?.textContent).not.toContain("Task card");
    await gone.unmount();
  });

  it("shows personal to-dos in the sheet already open, which iOS could not replace, and goes back", async () => {
    const { container, unmount } = await renderOpenSheet();
    try {
      const opened = sheet(container);
      await act(async () => findButton(container, "Personal to-dos")?.click());
      expect(sheet(container)?.textContent).toContain("Checklist");
      expect(sheet(container)).toBe(opened);
      await act(async () => findButton(container, "Back to Collaboration")?.click());
      expect(sheet(container)?.getAttribute("aria-label")).toBe("Collaboration");
    } finally {
      await unmount();
    }
  });

  it("lists closed tasks in Collaboration's history, not in the Tasks sheet", async () => {
    everyKind();
    const all = await renderOpenSheet();
    expect(all.container.textContent).toContain("Closed tasks");
    await all.unmount();
    const { container, unmount } = await renderOpenSheet(false);
    await act(async () => control(container, "Tasks")?.click());
    expect(container.textContent).not.toContain("Closed tasks");
    await unmount();
  });

  it("opens Marks with the thread's open to-dos, which closes back to the row", async () => {
    everyKind();
    const { container, unmount } = await renderOpenSheet(false);
    try {
      await act(async () => control(container, "Marks")?.click());
      expect(sheet(container)?.getAttribute("aria-label")).toBe("Marks");
      await act(async () => findButton(container, "Close marks")?.click());
      expect(sheet(container)).toBeNull();
      expect(control(container, "Marks")).toBeDefined();
    } finally {
      await unmount();
    }
  });

  it("opens everything with history from the header, with no question, task, answer or proposal content while cards are off", async () => {
    harness.cardsOn = false;
    harness.rows = [{ ref: "A1", title: "Where is the cache?", state: "answered" }];
    harness.shell = {
      waiting: [
        { kind: "task", ref: "T1", key: "T1", title: "Rotate the key", state: "open" },
        { kind: "question", ref: "Q1", key: "Q1", title: "Which port?", state: "discussing" },
      ],
      waitingCounts: { question: 0, task: 1, discussing: 1, owed: 1, live: 2 },
      recordDraftCount: 1,
      pendingDecisionCount: 2,
    };
    const onOpenChange = vi.fn();
    const { container, unmount } = await renderOpenSheet(true, onOpenChange);
    try {
      expect(sheet(container)?.getAttribute("aria-label")).toBe("Collaboration");
      expect(container.textContent).not.toContain("discussing");
      expect(container.textContent).not.toContain("owed");
      expect(container.textContent).not.toContain("Rotate the key");
      expect(container.textContent).not.toContain("Which port?");
      expect(container.textContent).not.toContain("Where is the cache?");
      expect(container.textContent).not.toContain("History");
      expect(container.textContent).not.toContain("Decisions");
      expect(container.textContent).toContain("Nothing is waiting on you in this thread.");
      await act(async () => findButton(container, "Other threads without this thread")?.click());
      expect(harness.openThread).toHaveBeenCalledWith("other-thread");
    } finally {
      await unmount();
    }
  });
});

function findButton(container: HTMLElement, text: string) {
  return [...container.querySelectorAll("button")].find((item) => item.textContent?.includes(text));
}

it.each([
  { isPending: false, note: "Answer details are unavailable right now.", absent: "Loading…" },
  { isPending: true, note: "Loading…", absent: "Answer details are unavailable right now." },
])("an expanded answer without its read shows $note", async ({ isPending, note, absent }) => {
  harness.rows = [{ ref: "A1", title: "Where is the cache?", state: "answered" }];
  harness.read = { error: null, isPending };
  const { container, unmount } = await renderOpenSheet();
  try {
    await act(async () => findButton(container, "Where is the cache?")?.click());
    expect(container.textContent).toContain(note);
    expect(container.textContent).not.toContain(absent);
  } finally {
    await unmount();
  }
});

it.each([true, false])("offers retry on a read failure with waiting rows: %s", async (hasRows) => {
  harness.rows = hasRows
    ? [{ ref: "A1", title: "Where is the cache?", state: "answered" }]
    : undefined;
  harness.read = { error: "The answers could not be read.", isPending: false };
  harness.refresh.mockClear();
  const { container, unmount } = await renderOpenSheet();
  try {
    if (hasRows) {
      const summary = findButton(container, "Where is the cache?");
      expect(summary).toBeDefined();
      await act(async () => summary?.click());
    }
    expect(container.textContent).toContain("The answers could not be read.");
    expect(container.textContent).not.toContain("Loading…");
    expect(container.textContent).not.toContain("Answer details are unavailable right now.");
    const retry = findButton(container, "Try again");
    await act(async () => retry?.click());
    expect(harness.refresh).toHaveBeenCalledOnce();
  } finally {
    await unmount();
  }
});

it.each([
  { platform: "ios", back: "Collaboration" },
  { platform: "android", back: "Header Back" },
])(
  "returns from an artifact to the same expanded answer on $platform",
  async ({ platform, back }) => {
    harness.platform.OS = platform;
    harness.rows = [{ ref: "A1", title: "Where is the plan?", state: "answered" }];
    harness.read = { error: null, isPending: false };
    harness.asks = {
      entries: [
        {
          ask: {
            id: "A1",
            question: "Where is the plan?",
            askedInMessageId: MessageId.make("message-1"),
            state: "answered",
            createdAt: "2026-01-01T00:00:00.000Z",
            closedAt: null,
            answers: [],
            followUps: [],
          },
        },
      ],
    };
    const { container, unmount } = await renderOpenSheet();
    try {
      await act(async () => findButton(container, "Where is the plan?")?.click());
      const open = findButton(container, "Open artifact");
      await act(async () => open?.click());
      expect(container.textContent).toContain("Artifact artifact-1");
      // The list stays mounted, hidden, so its scroll position and expanded answer survive.
      expect(open !== undefined && container.contains(open)).toBe(true);
      expect(open?.closest("[hidden]")).not.toBeNull();

      const goBack = findButton(container, back);
      expect(goBack).toBeDefined();
      await act(async () => goBack?.click());
      expect(container.textContent).not.toContain("Artifact artifact-1");
      expect(findButton(container, "Open artifact")).toBe(open);
      expect(open?.closest("[hidden]")).toBeNull();
    } finally {
      harness.asks = null;
      harness.platform.OS = "ios";
      await unmount();
    }
  },
);

describe("flagged passages", () => {
  afterEach(() => {
    harness.shell = {};
    harness.workspace = null;
  });

  it("lists a full thread's older flags from its workspace, once each, open ones counted with the rest", async () => {
    harness.shell = {
      waitingFlags: Array.from({ length: THREAD_FLAG_ROWS_LIMIT }, (_, index) => ({
        ref: `F${index + 3}`,
        reason: `Reply ${index + 3}`,
        state: index === 0 ? "open" : "received",
        since: "2026-01-03T00:00:00.000Z",
      })),
    };
    const flag = (id: string, extra: object = {}) => ({
      id,
      reason: `Older ${id}`,
      source: { kind: "passage" },
      createdAt: "2026-01-01T00:00:00.000Z",
      runId: null,
      ...extra,
    });
    harness.workspace = {
      flags: [
        flag("F1", { dismissedAt: "2026-01-02T00:00:00.000Z" }),
        flag("F2"),
        flag("F3", { reason: "Reply 3" }),
      ],
    };
    const { container, unmount } = await renderOpenSheet();
    try {
      expect(container.textContent).toContain("Flagged 2");
      expect(control(container, "F2: Older F2")).toBeDefined();
      expect(control(container, "F1: Older F1, Dismissed")).toBeDefined();
      expect(
        [...container.querySelectorAll("button")].filter((item) =>
          item.getAttribute("aria-label")?.startsWith("F3:"),
        ),
      ).toHaveLength(1);
    } finally {
      await unmount();
    }
  });

  it("lists open flags with their count and reason in Collaboration, and settled ones under History", async () => {
    harness.shell = {
      waitingFlags: [
        {
          ref: "F2",
          reason: "Ready to send to the vendor",
          state: "open",
          since: "2026-01-02T00:00:00.000Z",
        },
        {
          ref: "F1",
          reason: "Release note draft",
          state: "received",
          since: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    const { container, unmount } = await renderOpenSheet();
    try {
      expect(container.textContent).toContain("Flagged 1");
      expect(container.textContent).not.toContain("Nothing is waiting on you");
      const open = control(container, "F2: Ready to send to the vendor");
      expect(open).toBeDefined();
      expect(control(container, "F1: Release note draft, Got it")).toBeDefined();
      await act(async () => open!.click());
      expect(container.textContent).toContain("Card F2 open");
    } finally {
      await unmount();
    }
  });

  it("opens flagged passages from the row without counting them as questions", async () => {
    harness.shell = {
      waitingFlags: [
        { ref: "F1", reason: "Ready to send", state: "open", since: "2026-01-01T00:00:00.000Z" },
      ],
    };
    const { container, unmount } = await renderOpenSheet(false);
    try {
      expect(controls(container)).toEqual(["Flags: 1 flagged for you"]);
      await act(async () => control(container, "Flags")?.click());
      expect(sheet(container)?.getAttribute("aria-label")).toBe("Flags");
      expect(container.textContent).toContain("Ready to send");
    } finally {
      await unmount();
    }
  });

  it("keeps goals reachable beside marks and flags on a narrow phone", async () => {
    harness.width = 320;
    harness.goals = 2;
    harness.marks = [{}];
    harness.shell = { waitingFlags: [{ ref: "F1", state: "open" }] };
    const { container, unmount } = await renderOpenSheet(false);
    try {
      expect(control(container, "Goals")?.textContent).toBe("2");
      await act(async () => control(container, "Goals")?.click());
      expect(sheet(container)?.getAttribute("aria-label")).toBe("Goals");
    } finally {
      harness.goals = 0;
      await unmount();
    }
  });
});

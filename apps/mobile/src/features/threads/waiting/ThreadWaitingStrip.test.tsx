import {
  EnvironmentId,
  MessageId,
  ThreadId,
  type TrackedAnswerWaitingRow,
  type TrackedAsk,
} from "@weave/contracts";
import { act, useState, type ReactNode } from "react";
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
  totals: { thisThread: 0, allThreads: 0, threads: 0 },
  offline: [] as ReadonlyArray<string>,
}));

vi.mock("react-native", () => ({
  Platform: harness.platform,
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
        <div role="dialog">{props.children}</div>
      ),
  };
});
vi.mock("../../../state/entities", () => ({
  useThreadShell: () => ({ waitingAnswers: harness.rows, ...harness.shell }),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: string) => (atom === "offline" ? harness.offline : harness.totals),
}));
vi.mock("../../../state/thread-questions", () => ({
  useWaitingCardsEnabled: () => harness.cardsOn,
}));
vi.mock("../../../state/waiting-scopes", () => ({
  offlineEnvironmentsAtom: "offline",
  waitingScopeTotalsAtom: () => "totals",
}));
vi.mock("../useDismissThenOpenThread", () => ({
  useDismissThenOpenThread: () => ({ open: true, openThread: vi.fn(), onSheetClose: vi.fn() }),
}));
vi.mock("./WaitingThreadsSheet", () => ({
  WaitingThreadsList: (props: { onShowThisThread: () => void }) => (
    <section aria-label="All threads sheet">
      <button type="button" onClick={props.onShowThisThread}>
        Show this thread
      </button>
    </section>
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
vi.mock("./WaitingDecisions", () => ({
  WaitingDecisions: (props: { recordDrafts: number; pendingDecisions: number }) => (
    <p>
      Review {props.pendingDecisions} decisions and {props.recordDrafts} drafts
    </p>
  ),
}));
vi.mock("./AnswerArtifact", () => ({
  AnswerArtifact: (props: { artifactId: string }) => <p>Artifact {props.artifactId}</p>,
}));

import { ThreadWaitingStrip } from "./ThreadWaitingStrip";

async function renderOpenSheet(open = true, onOpenChange: (open: boolean) => void = () => {}) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <ThreadWaitingStrip
        threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") }}
        open={open}
        workspaceRoot={null}
        onOpenChange={onOpenChange}
      />,
    );
  });
  return { container, unmount: () => act(async () => root.unmount()) };
}

const scopeButton = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll("button")].find((item) =>
    item.getAttribute("aria-label")?.startsWith(label),
  );

describe("the strip's two scopes", () => {
  afterEach(() => {
    harness.shell = {};
    harness.cardsOn = true;
    harness.totals = { thisThread: 0, allThreads: 0, threads: 0 };
    harness.offline = [];
  });

  it("shows This thread 2 and All threads 7, counting decisions and drafts", async () => {
    harness.shell = {
      waitingCounts: { question: 1, task: 0 },
      pendingDecisionCount: 1,
    };
    harness.totals = { thisThread: 2, allThreads: 7, threads: 3 };
    const { container, unmount } = await renderOpenSheet(false);
    try {
      expect(scopeButton(container, "This thread")?.textContent).toBe("This thread2");
      expect(scopeButton(container, "This thread")?.getAttribute("aria-label")).toBe(
        "This thread: 2 waiting on you: 1 question, 1 decision",
      );
      expect(scopeButton(container, "All threads")?.textContent).toBe("All threads7");
    } finally {
      await unmount();
    }
  });

  it("shows This thread 0 while only other threads need the user", async () => {
    harness.totals = { thisThread: 0, allThreads: 7, threads: 2 };
    const { container, unmount } = await renderOpenSheet(false);
    try {
      expect(scopeButton(container, "This thread")?.textContent).toBe("This thread0");
      expect(scopeButton(container, "All threads")?.textContent).toBe("All threads7");
    } finally {
      await unmount();
    }
  });

  it("leaves out this thread's questions while its waiting cards are off", async () => {
    harness.cardsOn = false;
    harness.shell = { waitingCounts: { question: 3, task: 0 }, recordDraftCount: 1 };
    harness.totals = { thisThread: 1, allThreads: 1, threads: 1 };
    const { container, unmount } = await renderOpenSheet(false);
    try {
      expect(scopeButton(container, "This thread")?.getAttribute("aria-label")).toBe(
        "This thread: 1 waiting on you: 1 draft to review",
      );
    } finally {
      await unmount();
    }
  });

  it("marks All threads as last known while a machine is offline", async () => {
    harness.totals = { thisThread: 0, allThreads: 4, threads: 1 };
    harness.offline = ["Desktop"];
    const { container, unmount } = await renderOpenSheet(false);
    try {
      const all = scopeButton(container, "All threads");
      expect(all?.textContent).toBe("All threads4");
      expect(all?.getAttribute("aria-label")).toBe(
        "All threads: 4 waiting on you in 1 thread. Last known counts from Desktop, offline now",
      );
    } finally {
      await unmount();
    }
  });

  it("shows no question, task, answer or discussing content while waiting cards are off", async () => {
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
    harness.totals = { thisThread: 3, allThreads: 3, threads: 1 };
    const { container, unmount } = await renderOpenSheet(true);
    try {
      expect(scopeButton(container, "This thread")?.getAttribute("aria-label")).toBe(
        "This thread: 3 waiting on you: 2 decisions, 1 draft to review",
      );
      expect(container.textContent).not.toContain("discussing");
      expect(container.textContent).not.toContain("owed");
      expect(container.textContent).not.toContain("Rotate the key");
      expect(container.textContent).not.toContain("Which port?");
      expect(container.textContent).not.toContain("Where is the cache?");
      expect(container.textContent).not.toContain("Nothing is waiting on you");
      expect(container.textContent).not.toContain("History");
      expect(container.textContent).toContain("Review 2 decisions and 1 drafts");
    } finally {
      harness.rows = undefined;
      await unmount();
    }
  });

  it("hides when nothing anywhere waits on the user", async () => {
    const { container, unmount } = await renderOpenSheet(false);
    try {
      expect(scopeButton(container, "This thread")).toBeUndefined();
      expect(scopeButton(container, "All threads")).toBeUndefined();
    } finally {
      await unmount();
    }
  });

  it("keeps the same sheet mounted when switching from All threads to this thread", async () => {
    harness.totals = { thisThread: 0, allThreads: 2, threads: 1 };
    function ControlledStrip() {
      const [open, setOpen] = useState(false);
      return (
        <ThreadWaitingStrip
          threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") }}
          open={open}
          workspaceRoot={null}
          onOpenChange={setOpen}
        />
      );
    }
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () => root.render(<ControlledStrip />));
      await act(async () => scopeButton(container, "All threads")?.click());
      const sheet = container.querySelector('[role="dialog"]');
      expect(sheet).not.toBeNull();
      await act(async () => findButton(container, "Show this thread")?.click());
      expect(container.querySelector('[role="dialog"]')).toBe(sheet);
      expect(sheet?.textContent).toContain("Waiting on you");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("opens this thread's sheet from This thread and every thread from All threads", async () => {
    harness.totals = { thisThread: 0, allThreads: 2, threads: 1 };
    const onOpenChange = vi.fn();
    const { container, unmount } = await renderOpenSheet(false, onOpenChange);
    try {
      await act(async () => scopeButton(container, "This thread")?.click());
      expect(onOpenChange).toHaveBeenCalledWith(true);
      expect(container.querySelector('[aria-label="All threads sheet"]')).toBeNull();
      await act(async () => scopeButton(container, "All threads")?.click());
      expect(container.querySelector('[aria-label="All threads sheet"]')).not.toBeNull();
      onOpenChange.mockClear();
      await act(async () => findButton(container, "Show this thread")?.click());
      expect(container.querySelector('[aria-label="All threads sheet"]')).toBeNull();
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(container.textContent).toContain("Waiting on you");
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
  { platform: "ios", back: "Waiting and history" },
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

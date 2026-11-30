import {
  EnvironmentId,
  MessageId,
  ThreadId,
  type TrackedAnswerWaitingRow,
  type TrackedAsk,
} from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  platform: { OS: "ios" },
  rows: undefined as ReadonlyArray<TrackedAnswerWaitingRow> | undefined,
  refresh: vi.fn(),
  read: { error: null as string | null, isPending: false },
  asks: null as { entries: ReadonlyArray<{ ask: TrackedAsk }> } | null,
}));

vi.mock("react-native", () => ({
  Platform: harness.platform,
  Pressable: ({ children, onPress }: { children: ReactNode; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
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
      harness.platform.OS === "android" ? <AndroidSheet {...props} /> : <div>{props.children}</div>,
  };
});
vi.mock("../../../state/entities", () => ({
  useThreadShell: () => ({ waitingAnswers: harness.rows }),
}));
vi.mock("../../../state/evidence", () => ({ evidenceThread: () => null }));
vi.mock("../../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: null, error: null }),
}));
vi.mock("../../../state/tracked-answers", () => ({
  useTrackedAnswers: () => ({ data: harness.asks, ...harness.read, refresh: harness.refresh }),
}));
vi.mock("./waitingItemDiscuss", () => ({ useWaitingItemKeysInComposer: () => new Set() }));
vi.mock("./TrackedAnswerCard", () => ({
  TrackedAnswerCard: (props: { onOpenArtifact: (id: string) => void }) => (
    <button type="button" onClick={() => props.onOpenArtifact("artifact-1")}>
      Open artifact
    </button>
  ),
}));
vi.mock("./AnswerArtifact", () => ({
  AnswerArtifact: (props: { artifactId: string }) => <p>Artifact {props.artifactId}</p>,
}));
vi.mock("./WaitingQaCard", () => ({ WaitingQaCard: () => null }));

import { ThreadWaitingStrip } from "./ThreadWaitingStrip";

async function renderOpenSheet() {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <ThreadWaitingStrip
        threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") }}
        draftKey={null}
        evidenceSupported={false}
        open
        workspaceRoot={null}
        onOpenChange={() => {}}
      />,
    );
  });
  return { container, unmount: () => act(async () => root.unmount()) };
}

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

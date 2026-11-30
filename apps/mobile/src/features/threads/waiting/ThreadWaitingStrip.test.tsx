import { EnvironmentId, ThreadId, type TrackedAnswerWaitingRow } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  rows: undefined as ReadonlyArray<TrackedAnswerWaitingRow> | undefined,
  refresh: vi.fn(),
  read: { error: null as string | null, isPending: false },
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: ({ children, onPress }: { children: ReactNode; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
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
vi.mock("../../../components/ui/Sheet", () => ({
  Sheet: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../state/entities", () => ({
  useThreadShell: () => ({ waitingAnswers: harness.rows }),
}));
vi.mock("../../../state/evidence", () => ({ evidenceThread: () => null }));
vi.mock("../../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: null, error: null }),
}));
vi.mock("../../../state/tracked-answers", () => ({
  useTrackedAnswers: () => ({ data: null, ...harness.read, refresh: harness.refresh }),
}));
vi.mock("./waitingItemDiscuss", () => ({ useWaitingItemKeysInComposer: () => new Set() }));
vi.mock("./TrackedAnswerCard", () => ({ TrackedAnswerCard: () => null }));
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

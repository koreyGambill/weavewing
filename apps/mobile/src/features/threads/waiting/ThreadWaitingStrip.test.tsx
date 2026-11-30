import { EnvironmentId, ThreadId, type TrackedAnswerWaitingRow } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  rows: undefined as ReadonlyArray<TrackedAnswerWaitingRow> | undefined,
  refresh: vi.fn(),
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
  useTrackedAnswers: () => ({
    data: null,
    error: "The answers could not be read.",
    refresh: harness.refresh,
  }),
}));
vi.mock("./waitingItemDiscuss", () => ({ useWaitingItemKeysInComposer: () => new Set() }));
vi.mock("./TrackedAnswerCard", () => ({ TrackedAnswerCard: () => null }));
vi.mock("./WaitingQaCard", () => ({ WaitingQaCard: () => null }));

import { ThreadWaitingStrip } from "./ThreadWaitingStrip";

it.each([true, false])("offers retry on a read failure with waiting rows: %s", async (hasRows) => {
  harness.rows = hasRows
    ? [{ ref: "A1", title: "Where is the cache?", state: "answered" }]
    : undefined;
  harness.refresh.mockClear();
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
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
    if (hasRows) {
      const summary = [...container.querySelectorAll("button")].find((item) =>
        item.textContent?.includes("Where is the cache?"),
      );
      expect(summary).toBeDefined();
      await act(async () => summary?.click());
    }
    expect(container.textContent).toContain("The answers could not be read.");
    expect(container.textContent).not.toContain("Loading…");
    const retry = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Try again",
    );
    await act(async () => retry?.click());
    expect(harness.refresh).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});

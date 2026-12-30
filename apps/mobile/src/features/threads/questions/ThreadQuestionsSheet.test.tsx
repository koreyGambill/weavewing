import { EnvironmentId, ThreadId, type WaitingItemSummary } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type Question = { id: string; state: string; closedAt: string | null };

const harness = vi.hoisted(() => ({
  enabled: true as boolean | null,
  workspace: null as { questions: ReadonlyArray<Question> } | null,
  error: null as string | null,
  readDenied: false,
  inComposer: new Map<string, "answer">(),
  visibleRows: undefined as number | undefined,
  refresh: vi.fn(),
}));

vi.mock("@legendapp/list/react-native", () => ({
  LegendList: <Item,>(props: {
    data: ReadonlyArray<Item>;
    keyExtractor: (item: Item) => string;
    renderItem: (props: { item: Item }) => ReactNode;
    ListEmptyComponent?: ReactNode;
  }) =>
    props.data.length === 0
      ? props.ListEmptyComponent
      : props.data
          .slice(0, harness.visibleRows)
          .map((item) => <div key={props.keyExtractor(item)}>{props.renderItem({ item })}</div>),
}));
vi.mock("../../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("react-native", () => ({
  Pressable: (props: { children: ReactNode; onPress: () => void }) => (
    <button type="button" onClick={props.onPress}>
      {props.children}
    </button>
  ),
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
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
  Sheet: ({
    title,
    children,
    backLabel,
    onBack,
    open,
    onClose,
  }: {
    open?: boolean;
    onClose: () => void;
    title: string;
    children: ReactNode;
    backLabel?: string;
    onBack?: () => void;
  }) => (
    <section aria-label={title} data-open={open}>
      <button type="button" onClick={onClose}>
        Dismissed
      </button>
      {backLabel && (
        <button type="button" onClick={onBack}>
          {backLabel}
        </button>
      )}
      {children}
    </section>
  ),
}));
vi.mock("../../../state/thread-questions", () => ({
  useWaitingCardsEnabled: () => harness.enabled,
  useThreadQuestionsWorkspace: () => ({
    workspace: harness.workspace,
    error: harness.error,
    refresh: harness.refresh,
  }),
}));
vi.mock("../../../components/ui/useBarInset", () => ({ useBarOverlap: () => 0 }));
vi.mock("./questionComposer", () => ({ useQuestionsInComposer: () => harness.inComposer }));
vi.mock("../../../state/session", () => ({
  useEnvironmentScopeDenied: () => harness.readDenied,
}));
vi.mock("./ThreadQuestionCard", () => ({
  ThreadQuestionCard: (props: { questionId: string }) => (
    <p data-card={props.questionId}>Card {props.questionId}</p>
  ),
}));

vi.mock("./ThreadQuestionQueue", () => ({
  ThreadQuestionQueue: (props: {
    startQuestionId?: string;
    onSent: () => void;
    onShowOthers: () => void;
  }) => (
    <div data-queue={props.startQuestionId ?? "first"}>
      <button type="button" onClick={props.onSent}>
        Send answers
      </button>
      <button type="button" onClick={props.onShowOthers}>
        Show others
      </button>
    </div>
  ),
}));

import { ThreadQuestionsSheet } from "./ThreadQuestionsSheet";

const pressButton = (container: HTMLElement, label: string) =>
  act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent === label)
      ?.click(),
  );

async function renderSheet(
  onClose = () => {},
  startQuestionId?: string,
  waiting?: ReadonlyArray<WaitingItemSummary>,
) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <ThreadQuestionsSheet
        threadTitle="Fix the shop"
        threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") }}
        waiting={waiting}
        workspaceRoot={null}
        composerActionsDisabled={false}
        {...(startQuestionId === undefined ? {} : { startQuestionId })}
        onSend={async () => null}
        onClose={onClose}
        onShowChat={() => {}}
      />,
    );
  });
  return { container, unmount: () => act(async () => root.unmount()) };
}

it("opens on the queue of open questions, and is dismissed before it closes once it sent", async () => {
  harness.enabled = true;
  harness.error = null;
  harness.workspace = { questions: [{ id: "Q1", state: "open", closedAt: null }] };
  const onClose = vi.fn();
  const { container, unmount } = await renderSheet(onClose, "Q1");
  try {
    expect(container.querySelector("[data-queue]")?.getAttribute("data-queue")).toBe("Q1");
    expect(container.querySelector("[data-card]")).toBeNull();
    await pressButton(container, "Send answers");
    expect(container.querySelector("section")?.getAttribute("data-open")).toBe("false");
    expect(onClose).not.toHaveBeenCalled();
    await pressButton(container, "Dismissed");
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await unmount();
  }
});

it("lists waiting, deferred and closed questions in that order, newest closed first", async () => {
  harness.enabled = true;
  harness.error = null;
  harness.workspace = {
    questions: [
      { id: "Q1", state: "answered", closedAt: "2026-01-01T00:00:00.000Z" },
      { id: "Q2", state: "deferred", closedAt: null },
      { id: "Q3", state: "open", closedAt: null },
      { id: "Q4", state: "withdrawn", closedAt: "2026-01-02T00:00:00.000Z" },
    ],
  };
  const { container, unmount } = await renderSheet();
  try {
    await pressButton(container, "Show others");
    const order = [...container.querySelectorAll("[data-card]")].map((card) =>
      card.getAttribute("data-card"),
    );
    expect(order).toEqual(["Q3", "Q2", "Q4", "Q1"]);
    expect(container.textContent).toMatch(/Waiting.*Deferred.*Closed/);
    await pressButton(container, "Back to open questions");
    expect(container.querySelector("[data-queue]")).not.toBeNull();
  } finally {
    await unmount();
  }
});

it("leaves offscreen history cards to the list's render window", async () => {
  harness.enabled = true;
  harness.error = null;
  harness.visibleRows = 6;
  harness.workspace = {
    questions: Array.from({ length: 250 }, (_, index) => ({
      id: `Q${index + 1}`,
      state: "answered",
      closedAt: "2026-01-01T00:00:00.000Z",
    })),
  };
  const { container, unmount } = await renderSheet();
  try {
    await pressButton(container, "Show others");
    const cards = [...container.querySelectorAll("[data-card]")].map((card) =>
      card.getAttribute("data-card"),
    );
    expect(cards).toEqual(["Q250", "Q249", "Q248", "Q247", "Q246"]);
  } finally {
    harness.visibleRows = undefined;
    await unmount();
  }
});

it.each([
  {
    name: "a thread without questions",
    enabled: true,
    workspace: { questions: [] },
    error: null,
    text: "No questions yet.",
  },
  {
    name: "waiting cards turned off",
    enabled: false,
    workspace: null,
    error: null,
    text: "Waiting cards are off for this environment.",
  },
  { name: "a loading read", enabled: true, workspace: null, error: null, text: "Loading…" },
])("explains $name", async ({ enabled, workspace, error, text }) => {
  harness.enabled = enabled;
  harness.workspace = workspace;
  harness.error = error;
  const { container, unmount } = await renderSheet();
  try {
    expect(container.textContent).toContain(text);
    expect(container.querySelector("[data-card]")).toBeNull();
  } finally {
    await unmount();
  }
});

it("shows the question the list already has while the rest loads", async () => {
  harness.enabled = true;
  harness.workspace = null;
  harness.error = null;
  const asked = (key: string, title: string, state: "open" | "deferred" = "open") => ({
    kind: "question" as const,
    ref: key.toUpperCase(),
    key,
    title,
    state,
  });
  const waiting = [
    asked("q1", "Snoozed?", "deferred"),
    asked("q2", "In the message?"),
    asked("q3", "Who may reset a password?"),
  ];
  harness.inComposer = new Map([["q2", "answer"]]);
  const text = async (startQuestionId?: string) => {
    const { container, unmount } = await renderSheet(() => {}, startQuestionId, waiting);
    const shown = container.textContent;
    await unmount();
    return shown;
  };
  try {
    expect(await text()).toContain("Q3 Who may reset a password?");
    expect(await text("q2")).toContain("Q2 In the message?");
    harness.error = "Unknown method";
    expect(await text()).not.toContain("Who may reset a password?");
  } finally {
    harness.error = null;
    harness.inComposer = new Map();
  }
});

it("opens the question the list named, not one the agent still discusses", async () => {
  harness.enabled = true;
  harness.error = null;
  const row = (key: string, state: "open" | "discussing") => ({
    kind: "question" as const,
    ref: key,
    key,
    title: `${key}?`,
    state,
  });
  const waiting = [row("Q1", "discussing"), row("Q2", "open")];
  const start = async (questions: ReadonlyArray<Question>, asked?: string) => {
    harness.workspace = { questions };
    const { container, unmount } = await renderSheet(() => {}, asked, waiting);
    const queue = container.querySelector("[data-queue]")?.getAttribute("data-queue");
    await unmount();
    return queue;
  };
  const question = (id: string, state = "open") => ({ id, state, closedAt: null });
  expect(await start([question("Q1"), question("Q2")])).toBe("Q2");
  expect(await start([question("Q1"), question("Q2")], "Q1")).toBe("Q1");
  // Another device has settled it since, so the queue picks the next one.
  expect(await start([question("Q1"), question("Q2", "deferred")])).toBe("first");
});

it("offers a retry when the questions cannot be read", async () => {
  harness.enabled = true;
  harness.workspace = null;
  harness.error = "Unknown method";
  harness.refresh.mockClear();
  const { container, unmount } = await renderSheet();
  try {
    expect(container.textContent).toContain("Could not load questions: Unknown method");
    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    );
    await act(async () => retry?.click());
    expect(harness.refresh).toHaveBeenCalledOnce();
  } finally {
    await unmount();
  }
});

it("shows the read restriction when the connection loses access", async () => {
  harness.enabled = true;
  harness.workspace = null;
  harness.error = null;
  harness.readDenied = true;
  const { container, unmount } = await renderSheet();
  try {
    expect(container.textContent).toContain("This connection cannot read questions.");
    expect(container.textContent).not.toContain("Loading");
  } finally {
    harness.readDenied = false;
    await unmount();
  }
});

it("opens on the card alone for a question that no longer waits, with the rest behind it", async () => {
  harness.enabled = true;
  harness.error = null;
  harness.workspace = {
    questions: [
      { id: "Q1", state: "answered", closedAt: "2026-01-01T00:00:00.000Z" },
      { id: "Q2", state: "open", closedAt: null },
    ],
  };
  const { container, unmount } = await renderSheet(undefined, "Q1");
  const cards = () =>
    [...container.querySelectorAll("[data-card]")].map((card) => card.getAttribute("data-card"));
  try {
    expect(cards()).toEqual(["Q1"]);
    expect(container.querySelector("[data-queue]")).toBeNull();
    await pressButton(container, "All questions");
    expect(cards()).toEqual(["Q2", "Q1"]);
  } finally {
    await unmount();
  }
});

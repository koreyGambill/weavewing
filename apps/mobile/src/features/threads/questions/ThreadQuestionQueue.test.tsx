import { EnvironmentId, ThreadId } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { QuestionCardActions } from "./ThreadQuestionCard";

const harness = vi.hoisted(() => ({
  questions: [] as ReadonlyArray<Record<string, unknown>>,
  inComposer: new Map<string, "answer" | "discuss">(),
  swipe: null as ((direction: "previous" | "next") => void) | null,
  pending: new Map<string, { chosenOptionIds: string[]; notes: string }>(),
  saves: true,
  events: [] as string[],
}));

vi.mock("react-native", () => ({
  Keyboard: { dismiss: () => {} },
  Pressable: (props: {
    children: ReactNode;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      disabled={props.disabled}
      onClick={props.onPress}
    >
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
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../../components/ui/useBarInset", () => ({ useBarOverlap: () => 0 }));
vi.mock("./QuestionQueueSwipe", () => ({
  QuestionQueueSwipe: (props: {
    children: ReactNode;
    enabled: boolean;
    onSwipe: (direction: "previous" | "next") => void;
  }) => {
    harness.swipe = props.enabled ? props.onSwipe : null;
    return <div>{props.children}</div>;
  },
}));
vi.mock("../../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p>{message}</p>,
}));
vi.mock("../../../state/thread-questions", () => ({
  useThreadQuestionsWorkspace: () => ({
    workspace: { revision: 1, questions: harness.questions },
    error: null,
  }),
}));
vi.mock("./questionComposer", () => ({
  useQuestionsInComposer: () => new Map(harness.inComposer),
  removeQuestionRecordFromComposer: (_ref: unknown, id: string) => {
    harness.events.push(`remove ${id}`);
    harness.inComposer.delete(id);
  },
  syncQuestionRecordsInComposer: () => harness.events.push("sync"),
}));
vi.mock("./questionDrafts", () => ({
  questionDraft: (_ref: unknown, id: string) => ({
    pending: () => harness.pending.get(id) ?? null,
    flush: async () => {
      harness.events.push(`flush ${id}`);
      if (!harness.saves) return null;
      harness.pending.delete(id);
      return { saved: null };
    },
  }),
}));
// The card's own answer and defer paths are covered by its tests; here each just reports back.
vi.mock("./ThreadQuestionCard", () => ({
  ThreadQuestionCard: (props: {
    questionId: string;
    onAddedToComposer: () => void;
    onSetAside: () => void;
    renderFrame?: (body: ReactNode, actions: QuestionCardActions) => ReactNode;
  }) =>
    props.renderFrame === undefined ? (
      <p data-card={props.questionId}>Closed {props.questionId}</p>
    ) : (
      props.renderFrame(<p data-card={props.questionId}>Card {props.questionId}</p>, {
        answer: async () => {
          harness.inComposer.set(props.questionId, "answer");
          props.onAddedToComposer();
          return true;
        },
        canAnswer: true,
        defer: async () => {
          harness.questions = harness.questions.map((entry) =>
            entry.id === props.questionId ? { ...entry, state: "deferred" } : entry,
          );
          props.onSetAside();
          return true;
        },
        canDefer: true,
        inComposer: harness.inComposer.get(props.questionId) === "answer",
      })
    ),
}));

import { ThreadQuestionQueue } from "./ThreadQuestionQueue";

const question = (id: string, state: string, sentInMessageId?: string) => ({
  id,
  state,
  ...(sentInMessageId === undefined ? {} : { sentInMessageId }),
  prompt: `Prompt ${id}`,
  options: [{ id: `${id}-a`, label: `Choice ${id}`, description: "" }],
  answer: { chosenOptionIds: [`${id}-a`], notes: "" },
});

async function renderQueue(input: {
  readonly onSend?: () => Promise<string | null>;
  readonly startQuestionId?: string;
}) {
  harness.inComposer.clear();
  harness.pending.clear();
  harness.saves = true;
  harness.events = [];
  harness.questions = [
    question("Q1", "answered"),
    question("Q2", "open"),
    question("Q3", "open"),
    question("Q4", "deferred"),
    question("Q5", "open"),
  ];
  const onSent = vi.fn();
  const onShowOthers = vi.fn();
  const onSend = vi.fn(
    input.onSend ??
      (async () => {
        harness.events.push(`send ${[...harness.inComposer.keys()].join(",")}`);
        return null;
      }),
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () =>
    act(async () =>
      root.render(
        <ThreadQuestionQueue
          threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") }}
          workspaceRoot={null}
          composerActionsDisabled={false}
          {...(input.startQuestionId === undefined
            ? {}
            : { startQuestionId: input.startQuestionId })}
          onSend={onSend}
          onSent={onSent}
          onShowOthers={onShowOthers}
        />,
      ),
    );
  await render();
  // Another device changes a question; the workspace refresh renders the queue again.
  const changeElsewhere = (id: string, change: Record<string, unknown>) => {
    harness.questions = harness.questions.map((entry) =>
      entry.id === id ? { ...entry, ...change } : entry,
    );
    return render();
  };
  const press = (label: string) =>
    act(async () =>
      [...container.querySelectorAll("button")]
        .find(
          (button) => button.textContent === label || button.getAttribute("aria-label") === label,
        )
        ?.click(),
    );
  const cards = () =>
    [...container.querySelectorAll("[data-card]")].map((card) => card.getAttribute("data-card"));
  const swipe = (direction: "previous" | "next") => act(async () => harness.swipe?.(direction));
  const disabled = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === label,
    )?.disabled;
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((node) => node.textContent === label);
  return {
    container,
    changeElsewhere,
    button,
    press,
    swipe,
    disabled,
    cards,
    onSend,
    onSent,
    onShowOthers,
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("shows one open question at a time and leaves answered and deferred ones out", async () => {
  await using queue = await renderQueue({});
  expect(queue.cards()).toEqual(["Q2"]);
  expect(queue.container.textContent).toContain("1 of 3");
  await queue.press("Answered and deferred (2)");
  expect(queue.onShowOthers).toHaveBeenCalledOnce();
});

it("answers in a row, skipping one, then sends the answers once from the review", async () => {
  await using queue = await renderQueue({});
  await queue.press("Skip");
  expect(queue.cards()).toEqual(["Q3"]);
  expect(queue.container.textContent).toContain("2 of 3");
  await queue.press("Add · next");
  expect(queue.cards()).toEqual(["Q5"]);
  await queue.press("Add · next");
  expect(queue.cards()).toEqual([]);
  expect(queue.container.textContent).toContain("Ready to send");
  expect(queue.container.textContent).toContain("Prompt Q3");
  expect(queue.container.textContent).toContain("Choice Q5");
  expect(queue.container.textContent).not.toContain("Prompt Q2");
  expect(queue.container.textContent).toContain("1 question is still open.");
  await queue.press("Send 2 answers");
  expect(queue.onSend).toHaveBeenCalledOnce();
  expect(queue.onSent).toHaveBeenCalledOnce();
});

it("returns from the review to the skipped questions", async () => {
  await using queue = await renderQueue({});
  await queue.press("Skip");
  await queue.press("Skip");
  await queue.press("Add · next");
  await queue.press("Answer");
  expect(queue.cards()).toEqual(["Q2"]);
});

it("moves on once a question is deferred", async () => {
  await using queue = await renderQueue({});
  await queue.press("Defer");
  expect(queue.cards()).toEqual(["Q3"]);
});

it("keeps the review open with the reason when the message does not send", async () => {
  await using queue = await renderQueue({ onSend: async () => "Starting compaction…" });
  await queue.press("Add · next");
  await queue.press("Add · next");
  await queue.press("Add · next");
  await queue.press("Send 3 answers");
  expect(queue.onSent).not.toHaveBeenCalled();
  expect(queue.container.textContent).toContain(
    "Starting compaction… Your answers stay in the message.",
  );
});

it("opens on the question it was asked to start from", async () => {
  await using queue = await renderQueue({ startQuestionId: "Q5" });
  expect(queue.cards()).toEqual(["Q5"]);
  expect(queue.container.textContent).toContain("3 of 3");
});

it("moves back and forth between neighbouring questions without answering or sending", async () => {
  await using queue = await renderQueue({});
  await queue.press("Add · next");
  expect(queue.cards()).toEqual(["Q3"]);
  expect(queue.container.textContent).toContain("1 in message · 2 open");
  await queue.press("Previous question");
  expect(queue.cards()).toEqual(["Q2"]);
  expect(queue.container.textContent).toContain("Update · next");
  expect(queue.disabled("Previous question")).toBe(true);
  await queue.swipe("next");
  expect(queue.cards()).toEqual(["Q3"]);
  await queue.swipe("previous");
  expect(queue.cards()).toEqual(["Q2"]);
  expect([...harness.inComposer.keys()]).toEqual(["Q2"]);
  expect(queue.container.textContent).toContain("1 of 3");
  expect(queue.onSend).not.toHaveBeenCalled();
});

it("swipes past the last question to the review and back, and still sends from it", async () => {
  await using queue = await renderQueue({ startQuestionId: "Q5" });
  await queue.press("Add · next");
  expect(queue.container.textContent).toContain("Ready to send");
  await queue.swipe("previous");
  expect(queue.cards()).toEqual(["Q5"]);
  expect(queue.container.textContent).toContain("Update · next");
  await queue.press("Review answers");
  expect(queue.cards()).toEqual([]);
  expect(queue.disabled("Next question")).toBe(true);
  await queue.press("Send 1 answer");
  expect(queue.onSend).toHaveBeenCalledOnce();
});

it("counts sent questions apart from open ones and leaves deferred ones out", async () => {
  await using queue = await renderQueue({ startQuestionId: "Q1" });
  expect(queue.cards()).toEqual(["Q1"]);
  expect(queue.container.textContent).toContain("Closed Q1");
  expect(queue.container.textContent).toContain("1 of 4");
  expect(queue.container.textContent).toContain("3 open · 1 sent");
  await queue.press("Next");
  expect(queue.cards()).toEqual(["Q2"]);
});

it.each([
  { action: "Add · next", title: "2 of 3", counts: "1 in message · 1 open · 1 sent" },
  { action: "Skip", title: "2 of 3", counts: "2 open · 1 sent" },
  { action: "Defer", title: "1 of 2", counts: "1 open · 1 sent" },
])(
  "keeps the next question in place when another device answers it after $action",
  async ({ action, title, counts }) => {
    await using queue = await renderQueue({});
    await queue.press(action);
    expect(queue.cards()).toEqual(["Q3"]);
    await queue.changeElsewhere("Q3", { state: "answered" });
    expect(queue.container.textContent).toContain("Closed Q3");
    expect(queue.container.textContent).toContain(title);
    expect(queue.container.textContent).toContain(counts);
    expect(queue.disabled("Previous question")).toBe(action === "Defer");
    expect(queue.disabled("Next question")).toBe(false);
    await queue.press("Next");
    expect(queue.cards()).toEqual(["Q5"]);
  },
);

it("keeps the shown and sibling questions counted when they close elsewhere", async () => {
  await using queue = await renderQueue({});
  await queue.changeElsewhere("Q5", { state: "answered" });
  expect(queue.cards()).toEqual(["Q2"]);
  expect(queue.container.textContent).toContain("1 of 3");
  expect(queue.container.textContent).toContain("2 open · 1 sent");
  await queue.changeElsewhere("Q2", { state: "answered" });
  expect(queue.container.textContent).toContain("Closed Q2");
  expect(queue.container.textContent).toContain("1 open · 2 sent");
  await queue.changeElsewhere("Q3", { state: "deferred" });
  expect(queue.container.textContent).toContain("1 of 2");
  expect(queue.container.textContent).toContain("2 sent");
  expect(queue.container.textContent).not.toContain("open");
});

it("sends no answer to a question deferred here or elsewhere, in the review or the message", async () => {
  await using queue = await renderQueue({});
  await queue.press("Add · next");
  await queue.press("Add · next");
  await queue.press("Previous question");
  expect(queue.cards()).toEqual(["Q3"]);
  await queue.press("Defer");
  expect(harness.inComposer.has("Q3")).toBe(false);
  await queue.press("Add · next");
  await queue.changeElsewhere("Q2", { state: "deferred" });
  expect(queue.container.textContent).not.toContain("Prompt Q2");
  expect(queue.container.textContent).not.toContain("Prompt Q3");
  await queue.press("Send 1 answer");
  expect(harness.events.at(-1)).toBe("send Q5");
});

it("shows an edit still saving in the review, saves it before sending, and stops when it fails", async () => {
  await using queue = await renderQueue({ startQuestionId: "Q5" });
  await queue.press("Add · next");
  harness.pending.set("Q5", { chosenOptionIds: ["Q5-a"], notes: "Edited note" });
  harness.saves = false;
  await queue.press("Previous question");
  await queue.press("Review answers");
  expect(queue.container.textContent).toContain("Edited note");
  await queue.press("Send 1 answer");
  expect(queue.onSend).not.toHaveBeenCalled();
  expect(queue.container.textContent).toContain("Q5's answer did not save.");
  harness.saves = true;
  harness.events = [];
  await queue.press("Send 1 answer");
  expect(harness.events).toEqual(["flush Q5", "sync", "send Q5"]);
  expect(queue.onSent).toHaveBeenCalledOnce();
});

it("holds the review in place while the answers send", async () => {
  let finish = (_refusal: string | null) => {};
  await using queue = await renderQueue({
    onSend: () => new Promise((resolve) => (finish = resolve)),
  });
  await queue.press("Skip");
  await queue.press("Skip");
  await queue.press("Add · next");
  await queue.press("Send 1 answer");
  expect(queue.button("Answer")?.disabled).toBe(true);
  expect(queue.disabled("Previous question")).toBe(true);
  await act(async () => finish(null));
  expect(queue.onSent).toHaveBeenCalledOnce();
});

import { EnvironmentId, ThreadId } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  questions: [] as ReadonlyArray<Record<string, unknown>>,
  inComposer: new Map<string, "answer" | "discuss">(),
  swipe: null as ((direction: "previous" | "next") => void) | null,
  pending: new Map<string, { chosenOptionIds: string[]; notes: string }>(),
  saves: true,
  fontScale: 1,
  saved: null as { revision: number; questions: ReadonlyArray<Record<string, unknown>> } | null,
  duringFlush: null as (() => void) | null,
  events: [] as string[],
  addRequiresReopen: new Map<string, boolean>(),
}));

vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ fontScale: harness.fontScale }),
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
  ScrollView: (props: { children: ReactNode; automaticallyAdjustKeyboardInsets?: boolean }) => (
    <div data-keyboard-insets={props.automaticallyAdjustKeyboardInsets === true}>
      {props.children}
    </div>
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardAwareScrollView: (props: { children: ReactNode }) => (
    <div data-keyboard-insets data-raises-field>
      {props.children}
    </div>
  ),
  KeyboardAvoidingView: ({ children }: { children: ReactNode }) => (
    <section data-avoids-keyboard>{children}</section>
  ),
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
  questionAnswersInComposer: () =>
    new Set([...harness.inComposer].flatMap(([id, kind]) => (kind === "answer" ? [id] : []))),
  removeQuestionRecordFromComposer: (_ref: unknown, id: string) => {
    harness.events.push(`remove ${id}`);
    harness.inComposer.delete(id);
  },
  removeQuestionResponseFromComposer: (_ref: unknown, id: string) => {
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
      harness.duringFlush?.();
      harness.duringFlush = null;
      if (!harness.saves) return null;
      harness.pending.delete(id);
      return { saved: harness.saved };
    },
  }),
}));
// The card's own actions are covered by its tests; here each changes what it would.
vi.mock("./ThreadQuestionCard", () => ({
  ThreadQuestionCard: (props: {
    questionId: string;
    addRequiresReopen?: boolean;
    send?: { label: string; sending: boolean; onSend: () => void };
    renderFrame?: (body: ReactNode, footer: ReactNode) => ReactNode;
  }) => {
    if (props.renderFrame === undefined)
      return <p data-card={props.questionId}>Closed {props.questionId}</p>;
    harness.addRequiresReopen.set(props.questionId, props.addRequiresReopen === true);
    const staged = harness.inComposer.get(props.questionId) === "answer";
    return props.renderFrame(
      <p data-card={props.questionId}>Card {props.questionId}</p>,
      <>
        <button
          type="button"
          onClick={() => {
            harness.questions = harness.questions.map((entry) =>
              entry.id === props.questionId ? { ...entry, state: "deferred" } : entry,
            );
            harness.inComposer.delete(props.questionId);
          }}
        >
          Snooze
        </button>
        <button
          type="button"
          onClick={() =>
            staged
              ? harness.inComposer.delete(props.questionId)
              : harness.inComposer.set(props.questionId, "answer")
          }
        >
          {staged ? "Take out" : "Add to message"}
        </button>
        {staged && props.send ? (
          <button type="button" disabled={props.send.sending} onClick={props.send.onSend}>
            {props.send.label}
          </button>
        ) : null}
      </>,
    );
  },
}));

import { ThreadQuestionQueue } from "./ThreadQuestionQueue";

const question = (
  id: string,
  state: string,
  sentInMessageId?: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  state,
  ...(sentInMessageId === undefined ? {} : { sentInMessageId }),
  ...extra,
  prompt: `Prompt ${id}`,
  options: [{ id: `${id}-a`, label: `Choice ${id}`, description: "" }],
  answer: { chosenOptionIds: [`${id}-a`], notes: "" },
});

async function renderQueue(input: {
  readonly questions?: ReadonlyArray<Record<string, unknown>>;
  readonly onSend?: () => Promise<string | null>;
  readonly startQuestionId?: string;
  /** Questions after Q1 to Q5, such as ones answered from the list of every question. */
  readonly moreQuestions?: ReadonlyArray<Record<string, unknown>>;
  /** Answers already in the message when the queue opens. */
  readonly inComposer?: ReadonlyArray<string>;
  readonly fontScale?: number;
}) {
  harness.fontScale = input.fontScale ?? 1;
  harness.inComposer = new Map((input.inComposer ?? []).map((id) => [id, "answer"]));
  harness.pending.clear();
  harness.saves = true;
  harness.saved = null;
  harness.duringFlush = null;
  harness.events = [];
  harness.questions = input.questions ?? [
    question("Q1", "answered"),
    question("Q2", "open"),
    question("Q3", "open"),
    question("Q4", "deferred"),
    question("Q5", "open"),
    ...(input.moreQuestions ?? []),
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
          threadTitle="Release the sample app"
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
  // The composer and workspace stores render the queue again after each change.
  const press = async (label: string) => {
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find(
          (button) => button.textContent === label || button.getAttribute("aria-label") === label,
        )
        ?.click(),
    );
    await render();
  };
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
    refresh: render,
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

it("stays on a question once it is added, until the arrows or a swipe move on", async () => {
  await using queue = await renderQueue({});
  await queue.press("Add to message");
  expect(queue.cards()).toEqual(["Q2"]);
  expect(queue.button("Take out")).toBeDefined();
  expect(queue.container.textContent).toContain("1 of 3");
  expect(queue.container.textContent).toContain("1 in message · 2 open");
  await queue.press("Next question");
  expect(queue.cards()).toEqual(["Q3"]);
  await queue.swipe("next");
  expect(queue.cards()).toEqual(["Q5"]);
  expect(queue.button("Skip")).toBeUndefined();
  expect(queue.onSend).not.toHaveBeenCalled();
});

it("keeps the question shown when Take out removes its answer", async () => {
  await using queue = await renderQueue({});
  await queue.press("Add to message");
  await queue.press("Take out");
  expect(queue.cards()).toEqual(["Q2"]);
  expect(harness.inComposer.size).toBe(0);
  expect(queue.container.textContent).toContain("3 open");
});

it("sends the added answers from the review the arrows reach", async () => {
  await using queue = await renderQueue({});
  await queue.press("Add to message");
  await queue.press("Next question");
  await queue.press("Next question");
  await queue.press("Add to message");
  await queue.press("Review answers");
  expect(queue.cards()).toEqual([]);
  expect(queue.container.textContent).toContain("Ready to send");
  expect(queue.container.textContent).toContain("Prompt Q2");
  expect(queue.container.textContent).toContain("Choice Q5");
  expect(queue.container.textContent).not.toContain("Prompt Q3");
  expect(queue.container.textContent).toContain("1 question is still open.");
  await queue.press("Send 2 answers");
  expect(queue.onSend).toHaveBeenCalledOnce();
  expect(queue.onSent).toHaveBeenCalledOnce();
});

it("sends every answer in the message from a question whose answer is among them", async () => {
  await using queue = await renderQueue({ inComposer: ["Q5"] });
  expect(queue.button("Send 1 answer")).toBeUndefined();
  await queue.press("Add to message");
  expect(queue.onSend).not.toHaveBeenCalled();
  await queue.press("Send 2 answers");
  expect(harness.events).toEqual(["flush Q2", "flush Q5", "sync", "send Q5,Q2"]);
  expect(queue.onSent).toHaveBeenCalledOnce();
});

it("says on the question why the message did not send, until the user moves on", async () => {
  await using queue = await renderQueue({ onSend: async () => "The connection is gone." });
  await queue.press("Add to message");
  await queue.press("Send 1 answer");
  expect(queue.cards()).toEqual(["Q2"]);
  expect(queue.container.textContent).toContain(
    "The connection is gone. Your answers stay in the message.",
  );
  expect(queue.onSent).not.toHaveBeenCalled();
  expect(queue.button("Send 1 answer")?.disabled).toBe(false);
  await queue.press("Next question");
  expect(queue.container.textContent).not.toContain("The connection is gone.");
});

it("holds the question in place while its answer sends", async () => {
  let finish = (_refusal: string | null) => {};
  await using queue = await renderQueue({
    onSend: () => new Promise((resolve) => (finish = resolve)),
  });
  await queue.press("Add to message");
  await queue.press("Send 1 answer");
  expect(queue.button("Send 1 answer")?.disabled).toBe(true);
  await queue.press("Next question");
  await queue.swipe("next");
  expect(queue.cards()).toEqual(["Q2"]);
  await act(async () => finish(null));
  expect(queue.onSent).toHaveBeenCalledOnce();
});

it("returns from the review to the first question still open", async () => {
  await using queue = await renderQueue({});
  await queue.press("Add to message");
  await queue.swipe("next");
  await queue.swipe("next");
  await queue.swipe("next");
  await queue.press("Answer");
  expect(queue.cards()).toEqual(["Q3"]);
});

it("lifts the question and its pinned actions above the keyboard with one offset", async () => {
  await using queue = await renderQueue({});
  const avoiding = queue.container.querySelector("[data-avoids-keyboard]");
  const buttons = [...(avoiding?.querySelectorAll("button") ?? [])].map(
    (button) => button.textContent,
  );
  expect(buttons).toEqual(["Snooze", "Add to message"]);
  expect(avoiding?.querySelector('[data-card="Q2"]')).not.toBeNull();
  expect(queue.container.querySelector('[data-keyboard-insets="true"]')).toBeNull();
});

it.each([
  { fontScale: 1.35, scrolls: false },
  { fontScale: 1.8, scrolls: true },
])("scrolls the chat name and actions with the question only at large text: %j", async (size) => {
  await using queue = await renderQueue({ fontScale: size.fontScale });
  const scroll = queue.container.querySelector("[data-keyboard-insets]");
  expect(scroll?.querySelector('[data-card="Q2"]')).not.toBeNull();
  expect(scroll?.textContent.includes("Add to message")).toBe(size.scrolls);
  expect(scroll?.textContent.includes("Release the sample app")).toBe(size.scrolls);
  expect(scroll?.hasAttribute("data-raises-field")).toBe(size.scrolls);
  expect(queue.container.textContent.split("Add to message")).toHaveLength(2);
  expect(queue.container.textContent.split("Release the sample app")).toHaveLength(2);
});

it("keeps a snoozed question shown, takes its answer out, and asks for Reopen before adding", async () => {
  await using queue = await renderQueue({});
  expect(harness.addRequiresReopen.get("Q2")).toBe(true);
  await queue.press("Add to message");
  await queue.press("Snooze");
  expect(queue.cards()).toEqual(["Q2"]);
  expect(harness.inComposer.has("Q2")).toBe(false);
  expect(queue.container.textContent).toContain("2 open");
  await queue.press("Next question");
  expect(queue.cards()).toEqual(["Q3"]);
  await queue.press("Previous question");
  expect(queue.disabled("Previous question")).toBe(true);
  expect(queue.cards()).toEqual(["Q3"]);
});

it("keeps the review open with the reason when the message does not send", async () => {
  await using queue = await renderQueue({
    onSend: async () => "Starting compaction…",
    startQuestionId: "Q5",
  });
  await queue.press("Add to message");
  await queue.press("Review answers");
  await queue.press("Send 1 answer");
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

it("renders an actionable deep-linked card with linear work in a large workspace", async () => {
  let idReads = 0;
  const records = Array.from({ length: 2000 }, (_, index) => {
    const id = `large-${index}`;
    return {
      ...question(id, index % 4 === 0 ? "answered" : "open"),
      get id() {
        idReads++;
        return id;
      },
    };
  });
  await using queue = await renderQueue({ questions: records, startQuestionId: "large-1999" });
  expect(queue.cards()).toEqual(["large-1999"]);
  expect(queue.button("Add to message")?.disabled).toBe(false);
  expect(idReads).toBeLessThan(records.length * 40);
});

it("swipes past the last question to the review and back, and still sends from it", async () => {
  await using queue = await renderQueue({ startQuestionId: "Q5" });
  await queue.press("Add to message");
  await queue.swipe("next");
  expect(queue.container.textContent).toContain("Ready to send");
  await queue.swipe("previous");
  expect(queue.cards()).toEqual(["Q5"]);
  expect(queue.button("Take out")).toBeDefined();
  await queue.press("Review answers");
  expect(queue.disabled("Next question")).toBe(true);
  await queue.press("Send 1 answer");
  expect(queue.onSend).toHaveBeenCalledOnce();
});

it("shows a sent question's outcome with no actions of its own, and counts it apart", async () => {
  await using queue = await renderQueue({ startQuestionId: "Q1" });
  expect(queue.container.textContent).toContain("Closed Q1");
  expect(queue.container.textContent).toContain("1 of 4");
  expect(queue.container.textContent).toContain("3 open · 1 sent");
  expect(queue.button("Next")).toBeUndefined();
  expect(queue.button("Add to message")).toBeUndefined();
  await queue.press("Next question");
  expect(queue.cards()).toEqual(["Q2"]);
});

it.each([
  { action: null, counts: "2 open · 1 sent" },
  { action: "Add to message", counts: "2 open · 1 sent" },
  { action: "Snooze", counts: "2 open · 1 sent" },
])(
  "keeps the shown question in place when another device answers it after $action",
  async ({ action, counts }) => {
    await using queue = await renderQueue({});
    if (action !== null) await queue.press(action);
    await queue.changeElsewhere("Q2", { state: "answered" });
    expect(queue.container.textContent).toContain("Closed Q2");
    expect(queue.container.textContent).toContain("1 of 3");
    expect(queue.container.textContent).toContain(counts);
    await queue.press("Next question");
    expect(queue.cards()).toEqual(["Q3"]);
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

it("sends no answer to a question snoozed here or deferred elsewhere, in the review or the message", async () => {
  await using queue = await renderQueue({});
  await queue.press("Add to message");
  await queue.press("Next question");
  await queue.press("Add to message");
  await queue.press("Snooze");
  expect(harness.inComposer.has("Q3")).toBe(false);
  await queue.press("Next question");
  await queue.press("Add to message");
  await queue.changeElsewhere("Q2", { state: "deferred" });
  await queue.press("Review answers");
  expect(queue.container.textContent).not.toContain("Prompt Q2");
  expect(queue.container.textContent).not.toContain("Prompt Q3");
  await queue.press("Send 1 answer");
  expect(harness.events.at(-1)).toBe("send Q5");
});

it("shows an edit still saving in the review, saves it before sending, and stops when it fails", async () => {
  await using queue = await renderQueue({ startQuestionId: "Q5" });
  await queue.press("Add to message");
  harness.pending.set("Q5", { chosenOptionIds: ["Q5-a"], notes: "Edited note" });
  harness.saves = false;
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
    startQuestionId: "Q5",
  });
  await queue.press("Add to message");
  await queue.press("Review answers");
  await queue.press("Send 1 answer");
  expect(queue.button("Answer")?.disabled).toBe(true);
  expect(queue.disabled("Previous question")).toBe(true);
  await act(async () => finish(null));
  expect(queue.onSent).toHaveBeenCalledOnce();
});

it("lists and sends answers added from every question to deferred and agent-withdrawn ones", async () => {
  await using queue = await renderQueue({
    moreQuestions: [
      question("Q6", "withdrawn"),
      question("Q7", "withdrawn", undefined, { userChangedAt: "2026-12-01T00:00:00.000Z" }),
    ],
    inComposer: ["Q4", "Q6", "Q7"],
    startQuestionId: "Q5",
  });
  await queue.press("Add to message");
  await queue.press("Review answers");
  expect(queue.container.textContent).toContain("Prompt Q4");
  expect(queue.container.textContent).toContain("Prompt Q6");
  expect(queue.container.textContent).not.toContain("Prompt Q7");
  await queue.press("Send 3 answers");
  expect(harness.events).toEqual([
    "remove Q7",
    "flush Q4",
    "flush Q5",
    "flush Q6",
    "sync",
    "send Q4,Q6,Q5",
  ]);
  expect(queue.onSent).toHaveBeenCalledOnce();
});

it("keeps a deferred question's answer when its save fails, and sends it once saved", async () => {
  await using queue = await renderQueue({ inComposer: ["Q4"], startQuestionId: "Q5" });
  harness.pending.set("Q4", { chosenOptionIds: [], notes: "Deferred note" });
  harness.saves = false;
  await queue.press("Review answers");
  expect(queue.container.textContent).toContain("Deferred note");
  await queue.press("Send 1 answer");
  expect(queue.onSend).not.toHaveBeenCalled();
  expect(queue.container.textContent).toContain("Q4's answer did not save.");
  expect(harness.inComposer.has("Q4")).toBe(true);
  expect(queue.container.textContent).toContain("Deferred note");
  harness.saves = true;
  await queue.press("Send 1 answer");
  expect(harness.events.at(-1)).toBe("send Q4");
});

it("stops the send when a listed question is deferred while the answers save", async () => {
  await using queue = await renderQueue({ startQuestionId: "Q5" });
  await queue.press("Add to message");
  await queue.press("Review answers");
  harness.saved = {
    revision: 2,
    questions: harness.questions.map((entry) =>
      entry.id === "Q5" ? { ...entry, state: "deferred" } : entry,
    ),
  };
  harness.duringFlush = () => {
    harness.questions = harness.saved?.questions ?? [];
  };
  await queue.press("Send 1 answer");
  expect(queue.onSend).not.toHaveBeenCalled();
  expect(queue.container.textContent).toContain(
    "Your questions changed while the answers saved. Check them and send again.",
  );
  expect(queue.container.textContent).toContain("Nothing to send yet");
  expect(harness.inComposer.has("Q5")).toBe(true);
});

it("stops the send when another answer reaches the message while the answers save", async () => {
  await using queue = await renderQueue({ startQuestionId: "Q5" });
  await queue.press("Add to message");
  await queue.press("Review answers");
  harness.duringFlush = () => harness.inComposer.set("Q4", "answer");
  await queue.press("Send 1 answer");
  expect(queue.onSend).not.toHaveBeenCalled();
  expect(queue.container.textContent).toContain("Your questions changed");
  harness.events = [];
  await queue.press("Send 2 answers");
  expect(harness.events).toEqual(["flush Q4", "flush Q5", "sync", "send Q5,Q4"]);
  expect(queue.onSent).toHaveBeenCalledOnce();
});

it("adds and keeps an answer when opened directly on a deferred question", async () => {
  await using queue = await renderQueue({ startQuestionId: "Q4" });
  expect(harness.addRequiresReopen.get("Q4")).toBe(false);
  await queue.press("Add to message");
  expect(queue.cards()).toEqual(["Q4"]);
  await queue.press("Next question");
  expect(queue.cards()).toEqual(["Q5"]);
  await queue.press("Add to message");
  await queue.press("Review answers");
  expect(queue.container.textContent).toContain("Prompt Q4");
  await queue.press("Send 2 answers");
  expect(harness.events.at(-1)).toBe("send Q4,Q5");
});

it("keeps one queue step and restores the pinned actions when a correction reopens", async () => {
  const original = question("Q1", "answered");
  const submitted = { ...original.answer, submittedAt: "2026-12-01T00:00:00Z" };
  const corrected = { ...original, id: "Q2", answer: submitted, answeredBy: "user" };
  const replaced = (entry: typeof corrected, replacedBy: string) => ({
    ...entry,
    state: "replaced",
    replacedBy,
  });
  const first = replaced({ ...original, answer: submitted, answeredBy: "user" }, "Q2");
  await using queue = await renderQueue({ questions: [first, corrected], startQuestionId: "Q2" });
  expect(queue.cards()).toEqual(["Q2"]);
  harness.questions = [first, replaced(corrected, "Q3"), { ...original, id: "Q3", state: "open" }];
  await queue.refresh();
  expect(queue.container.textContent).toContain("1 of 1");
  expect(queue.container.querySelector('[data-avoids-keyboard] [data-card="Q3"]')).not.toBeNull();
  await queue.press("Add to message");
  expect([...harness.inComposer.keys()]).toEqual(["Q3"]);
  await queue.press("Review answers");
  expect(queue.container.textContent).toContain("Q1 Prompt Q1");
  await queue.press("Previous question");
  expect(queue.cards()).toEqual(["Q3"]);
});

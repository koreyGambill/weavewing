import {
  EnvironmentId,
  MessageId,
  ThreadId,
  type OrchestrationMessageContext,
  type ThreadQuestion,
  type WaitingItemSummary,
} from "@weave/contracts";
import { formatComposerContextReference } from "@weave/shared/composerContextReferences";
import { waitingItemDiscussRecord } from "@weave/client-runtime/state/waiting-item-references";
import { Cause } from "effect";
import { AsyncResult } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  jump: vi.fn(),
  canAct: true,
  cardsOn: true,
  draftsLoaded: true,
  draftLoadedAtom: Symbol(),
  draftListeners: new Set<() => void>(),
  workspace: {
    revision: 1,
    questions: [] as ThreadQuestion[],
    items: [] as Array<{ id: string; owner: string; state: string }>,
  },
  refresh: vi.fn(),
  draft: { text: "", context: undefined } as {
    text: string;
    context: OrchestrationMessageContext | undefined;
  },
  insert: vi.fn((_key: string, _content: unknown, _target: unknown) => true),
  setText: vi.fn((_key: string, _text: string) => {}),
  update: vi.fn(async (_input: unknown): Promise<unknown> => undefined),
  inComposer: new Map<string, "answer" | "discuss">(),
  formField: { onFocus: vi.fn(), onBlur: vi.fn() },
  dismissKeyboard: vi.fn(),
  addResponse: vi.fn((_ref: unknown, _question: ThreadQuestion) => true),
  removeResponse: vi.fn((_ref: unknown, _id: string) => {}),
}));

vi.mock("../chatFormField", () => ({
  useChatFormField: () => ({ field: harness.formField, actions: {} }),
}));
vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ fontScale: 1 }),
  Keyboard: { dismiss: harness.dismissKeyboard },
  Pressable: (props: {
    children: ReactNode;
    accessibilityLabel?: string;
    onPress?: () => void;
  }) => (
    <div aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </div>
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@effect/atom-react", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useAtomValue: (atom: unknown) =>
      useSyncExternalStore(
        (listener) => {
          if (atom === harness.draftLoadedAtom) harness.draftListeners.add(listener);
          return () => harness.draftListeners.delete(listener);
        },
        () => (atom === harness.draftLoadedAtom ? harness.draftsLoaded : harness.canAct),
      ),
  };
});
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../ThreadFollowUps", () => ({
  QuestionFollowUpButton: (props: { questionId: string }) => (
    <button type="button" aria-label={`Bookmark ${props.questionId}`} />
  ),
}));
vi.mock("../CustomSnoozeSheet", () => ({
  CustomSnoozeSheet: (props: {
    title: string;
    confirmLabel: string;
    dateOnly: boolean;
    onSnooze: (at: string) => void;
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label={props.title} data-date-only={props.dateOnly}>
      <button type="button" onClick={props.onClose}>
        Cancel date
      </button>
      <button
        type="button"
        onClick={() => {
          props.onSnooze("2099-06-12T09:45:00.000Z");
          props.onClose();
        }}
      >
        {props.confirmLabel}
      </button>
    </div>
  ),
}));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: {
    accessibilityLabel: string;
    onFocus?: () => void;
    editable?: boolean;
  }) => (
    <textarea
      disabled={props.editable === false}
      aria-label={props.accessibilityLabel}
      onFocus={props.onFocus}
    />
  ),
}));
vi.mock("../../../components/ui/Menu", () => ({
  Menu: (props: {
    accessibilityLabel: string;
    actions: readonly { id: string; title: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
    children?: ReactNode;
  }) => (
    <div aria-label={props.accessibilityLabel}>
      {props.children}
      {props.actions.map(({ id, title }) => (
        <button
          key={id}
          type="button"
          onClick={() => props.onPressAction({ nativeEvent: { event: id } })}
        >
          {title}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    accessibilityHint?: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      aria-description={props.accessibilityHint}
      aria-label={props.accessibilityLabel}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p>{message}</p>,
}));
vi.mock("./VisualQuestionOptions", () => ({
  VisualQuestionOptions: () => null,
  VisualGridOptions: () => null,
}));
vi.mock("../PendingUserInputCard", () => ({ QuestionText: () => null }));
vi.mock("../../../state/use-atom-command", () => ({ useAtomCommand: () => harness.update }));
vi.mock("../../../state/thread-questions", () => ({
  threadQuestionDraft: { permissionAtom: () => null },
  threadQuestionUpdate: {},
  useWaitingCardsEnabled: () => harness.cardsOn,
  useThreadQuestionsWorkspace: () => ({
    workspace: harness.workspace,
    sentNotes: [],
    refresh: harness.refresh,
  }),
}));
vi.mock("../threadMessageJump", () => ({ requestThreadMessageJump: harness.jump }));
vi.mock("./questionDrafts", () => ({
  holdQuestionDraft: () => () => {},
  questionDraft: () => ({
    pending: () => null,
    edit: vi.fn(),
    flush: vi.fn(async () => ({ saved: null })),
  }),
}));
vi.mock("./questionComposer", () => ({
  useQuestionsInComposer: () => new Map(harness.inComposer),
  addQuestionRecordToComposer: vi.fn(),
  addQuestionResponseToComposer: harness.addResponse,
  removeQuestionResponseFromComposer: harness.removeResponse,
  removeQuestionRecordFromComposer: vi.fn(),
  removeQuestionRecordsFromComposer: vi.fn(),
  syncQuestionRecordsInComposer: vi.fn(),
}));
vi.mock("./useFocusedQuestionsRefresh", () => ({ useFocusedQuestionsRefresh: vi.fn() }));
vi.mock("../../../state/use-composer-drafts", () => ({
  composerDraftsLoadedAtom: harness.draftLoadedAtom,
  useComposerDraft: () => harness.draft,
  getComposerDraftSnapshot: () => harness.draft,
  insertComposerDraftContext: harness.insert,
  setComposerDraftText: harness.setText,
}));

import { ThreadQuestionCard } from "./ThreadQuestionCard";
import { ThreadQuestionChatRows } from "./ThreadQuestionChatRows";
import { ThreadQuestionsSync } from "./ThreadQuestionsSync";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };
const reference = waitingItemDiscussRecord({
  itemKind: "question",
  key: "Q1",
  ref: "Q1",
  title: "Which cache should we keep?",
});

function setup(input: {
  readonly canAct: boolean;
  readonly draftText: string | null;
  readonly draftsLoaded?: boolean;
  readonly questionState?: ThreadQuestion["state"];
  readonly snooze?: ThreadQuestion["snooze"];
  readonly options?: ThreadQuestion["options"];
  readonly answer?: ThreadQuestion["answer"];
  readonly inComposer?: boolean;
}) {
  harness.canAct = input.canAct;
  harness.draftsLoaded = input.draftsLoaded ?? true;
  const question: ThreadQuestion = {
    id: "Q1",
    prompt: "Which cache should we keep?",
    options: input.options ?? [],
    recommendedOptionIds: [],
    multiSelect: false,
    state: input.questionState ?? "open",
    createdAt: "2026-01-01T00:00:00.000Z",
    closedAt: null,
    answer: input.answer ?? null,
    answeredBy: null,
    replacedBy: null,
    ...(input.snooze === undefined ? {} : { snooze: input.snooze }),
  };
  harness.workspace = { revision: 1, questions: [question], items: [] };
  harness.draft =
    input.draftText === null
      ? { text: "", context: undefined }
      : { text: input.draftText, context: { version: 1, records: [reference] } };
  harness.insert.mockClear();
  harness.setText.mockClear();
  harness.addResponse.mockClear();
  harness.formField.onFocus.mockClear();
  harness.dismissKeyboard.mockClear();
  harness.removeResponse.mockClear();
  harness.inComposer = new Map(input.inComposer === true ? [["Q1", "answer"]] : []);
}

const noteOnly = { chosenOptionIds: [], notes: "Only if it is cheap", submittedAt: null };
const choices: ThreadQuestion["options"] = [
  { id: "redis", label: "Redis", description: "" },
  { id: "memory", label: "Memory", description: "" },
];

async function renderCard(
  composerActionsDisabled = false,
  extra: Partial<Parameters<typeof ThreadQuestionCard>[0]> = {},
  timelineIds?: ReadonlyArray<string>,
) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const rerender = () =>
    act(async () =>
      root.render(
        timelineIds === undefined ? (
          <ThreadQuestionCard
            threadRef={threadRef}
            questionId="Q1"
            composerActionsDisabled={composerActionsDisabled}
            {...extra}
          />
        ) : (
          timelineIds.map((id) => (
            <ThreadQuestionChatRows
              key={id}
              threadRef={threadRef}
              questionIds={[id]}
              renderToolRow={() => null}
              onOpenQuestion={undefined}
            />
          ))
        ),
      ),
    );
  await rerender();
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === label);
  return {
    rerender,
    button,
    container,
    text: () => container.textContent ?? "",
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("shows a question snoozed on another device as deferred, with Reopen in place of Snooze", async () => {
  setup({
    canAct: true,
    draftText: null,
    questionState: "deferred",
    snooze: { wake: { until: "turns", turns: 5 }, since: "2026-01-02T00:00:00.000Z" },
  });
  await using card = await renderCard();
  expect(card.text()).toContain("Snoozed for 5 turns");
  expect(card.button("Reopen")?.disabled).toBe(false);
  expect(card.button("Until I reopen it")).toBeUndefined();
});

it("tells a screen reader that the agent sees a dismissal when the user next sends", async () => {
  setup({ canAct: true, draftText: null });
  await using card = await renderCard();
  expect(card.button("Dismiss")?.getAttribute("aria-description")).toBe(
    "Closes it without answering. The agent will see that you dismissed it when you next send a message.",
  );
});

it("keeps Add to message off on a connection that cannot answer questions", async () => {
  setup({ canAct: false, draftText: null, answer: noteOnly });
  await using card = await renderCard();
  expect(card.button("Add to message")?.disabled).toBe(true);
});

it.each([
  { reason: "the queued-message editor is active", draftsLoaded: true, editing: true },
  { reason: "the saved draft is loading", draftsLoaded: false, editing: false },
])("keeps Add to message off while $reason", async ({ draftsLoaded, editing }) => {
  setup({ canAct: true, draftText: null, draftsLoaded, answer: noteOnly });
  await using card = await renderCard(editing);
  expect(card.button("Add to message")?.disabled).toBe(true);
});

it("drops a saved reference to a closed question when the draft loads after its workspace", async () => {
  setup({ canAct: true, draftText: null, draftsLoaded: false, questionState: "answered" });
  const root = createRoot(document.createElement("div"));
  const render = () =>
    act(async () =>
      root.render(
        <ThreadQuestionsSync
          {...threadRef}
          latestRun={null}
          waiting={undefined}
          waitingCounts={undefined}
        />,
      ),
    );
  try {
    await render();
    expect(harness.setText).not.toHaveBeenCalled();
    harness.draft = {
      text: `Keep ${formatComposerContextReference(reference)} `,
      context: { version: 1, records: [reference] },
    };
    await act(async () => {
      harness.draftsLoaded = true;
      harness.draftListeners.forEach((listener) => listener());
    });
    expect(harness.setText).toHaveBeenCalledWith("env:chat", "Keep");
  } finally {
    await act(async () => root.unmount());
  }
});

const taskReference = waitingItemDiscussRecord({
  itemKind: "task",
  key: "item-1",
  ref: "T1",
  title: "Rotate the key",
});

function mountSync() {
  const root = createRoot(document.createElement("div"));
  return {
    render: (waiting: ReadonlyArray<WaitingItemSummary> | undefined) =>
      act(async () =>
        root.render(
          <ThreadQuestionsSync
            {...threadRef}
            latestRun={null}
            waiting={waiting}
            waitingCounts={undefined}
          />,
        ),
      ),
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("refetches when another device closes a task, and its reference then leaves the message", async () => {
  setup({ canAct: true, draftText: null });
  harness.refresh.mockClear();
  harness.setText.mockClear();
  harness.workspace = {
    ...harness.workspace,
    items: [{ id: "item-1", owner: "you", state: "open" }],
  };
  harness.draft = {
    text: `About ${formatComposerContextReference(taskReference)} `,
    context: { version: 1, records: [taskReference] },
  };
  await using sync = mountSync();
  await sync.render([
    { kind: "task", ref: "T1", key: "item-1", title: "Rotate the key", state: "open" },
  ]);
  expect(harness.refresh).not.toHaveBeenCalled();
  expect(harness.setText).not.toHaveBeenCalled();

  harness.refresh.mockImplementationOnce(() => {
    harness.workspace = {
      ...harness.workspace,
      items: [{ id: "item-1", owner: "you", state: "done" }],
    };
  });
  await sync.render([]);
  expect(harness.refresh).toHaveBeenCalledOnce();
  await sync.render([]);
  expect(harness.setText).toHaveBeenCalledWith("env:chat", "About");
});

it("takes question and task references out of the message once waiting cards are off", async () => {
  setup({ canAct: true, draftText: null });
  harness.setText.mockClear();
  harness.workspace = {
    ...harness.workspace,
    items: [{ id: "item-1", owner: "you", state: "open" }],
  };
  const [question, task] = [reference, taskReference].map(formatComposerContextReference);
  harness.draft = {
    text: `Keep ${question} and ${task} `,
    context: { version: 1, records: [reference, taskReference] },
  };
  harness.cardsOn = false;
  try {
    await using sync = mountSync();
    await sync.render(undefined);
    const text = harness.setText.mock.lastCall?.[1];
    expect(text).toContain("Keep");
    expect(text).not.toContain(question);
    expect(text).not.toContain(task);
  } finally {
    harness.cardsOn = true;
  }
});

const framed = (extra: Partial<Parameters<typeof ThreadQuestionCard>[0]> = {}) =>
  renderCard(false, {
    renderFrame: (body, footer) => (
      <>
        <section data-body>{body}</section>
        <footer>{footer}</footer>
      </>
    ),
    ...extra,
  });

it("pins the note and Snooze, Dismiss and Add to message below the question, once each", async () => {
  setup({ canAct: true, draftText: null });
  await using card = await framed();
  const footer = card.container.querySelector("footer");
  expect(footer?.querySelector('textarea[aria-label="Note for Q1"]')).not.toBeNull();
  expect(
    [...(footer?.querySelectorAll("button") ?? [])].map((button) => button.textContent),
  ).toEqual([
    // The shared button, so Snooze has the look Dismiss has.
    "Snooze",
    "Until I reopen it",
    "For 5 turns",
    "For 1 hour",
    "For 4 hours",
    "Until tomorrow morning",
    "Until this time…",
    "Dismiss",
    "Add to message",
  ]);
  // Of the body's own, only the mark, which acts on nothing the footer does.
  expect(
    [...card.container.querySelectorAll("[data-body] button")].map((button) =>
      button.getAttribute("aria-label"),
    ),
  ).toEqual(["Bookmark Q1"]);
  expect(card.container.querySelector("[data-body] textarea")).toBeNull();
  expect(card.text()).not.toContain("Discuss");
  expect(card.text()).not.toContain("Keep open");
  expect(card.button("Add to message")?.disabled).toBe(true);
});

it("adds a note-only answer to a choice question as its answer and stays on the question", async () => {
  setup({ canAct: true, draftText: null, options: choices, answer: noteOnly });
  await using card = await framed();
  await act(async () => card.button("Add to message")?.click());
  expect(harness.addResponse).toHaveBeenCalledOnce();
  expect(harness.addResponse.mock.calls[0]?.[1]).toMatchObject({ id: "Q1", answer: noteOnly });
  expect(harness.insert).not.toHaveBeenCalled();
});

it("tells the chat when the note takes the keyboard, and closes the keyboard once added", async () => {
  setup({ canAct: true, draftText: null, options: choices, answer: noteOnly });
  await using card = await framed();
  await act(async () =>
    card.container
      .querySelector("textarea")
      ?.dispatchEvent(new FocusEvent("focusin", { bubbles: true })),
  );
  expect(harness.formField.onFocus).toHaveBeenCalledOnce();
  expect(harness.dismissKeyboard).not.toHaveBeenCalled();
  await act(async () => card.button("Add to message")?.click());
  expect(harness.dismissKeyboard).toHaveBeenCalledOnce();
});

it("puts Take out and Send in place of the other actions once the answer is in the message", async () => {
  const onSend = vi.fn();
  const send = { label: "Send 2 answers", sending: false, onSend };
  const answered = {
    canAct: true,
    draftText: null,
    options: choices,
    answer: { chosenOptionIds: ["redis"], notes: "", submittedAt: null },
  };
  const footer = (card: Awaited<ReturnType<typeof framed>>) => [
    ...card.container.querySelectorAll<HTMLButtonElement>("footer button"),
  ];
  setup(answered);
  await using before = await framed({ send });
  expect(before.button("Send 2 answers")).toBeUndefined();
  setup({ ...answered, inComposer: true });
  await using card = await framed({ send });
  expect(footer(card).map((button) => button.textContent)).toEqual(["Take out", "Send 2 answers"]);
  expect(card.container.querySelector("textarea")?.disabled).toBe(false);
  await act(async () => card.button("Send 2 answers")?.click());
  expect(onSend).toHaveBeenCalledOnce();
  expect(harness.removeResponse).not.toHaveBeenCalled();
  await act(async () => card.button("Take out")?.click());
  expect(harness.removeResponse).toHaveBeenCalledWith(threadRef, "Q1");
  // On its way, neither the answer nor its note can change.
  await using sending = await framed({ send: { ...send, sending: true } });
  expect(footer(sending).every((button) => button.disabled)).toBe(true);
  expect(sending.container.querySelector("textarea")?.disabled).toBe(true);
});

it("does not send on the second tap of a double tap on Add to message", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const onSend = vi.fn();
    const answered = { canAct: true, draftText: null, options: choices, answer: noteOnly };
    setup(answered);
    await using card = await framed({ send: { label: "Send 1 answer", sending: false, onSend } });
    harness.addResponse.mockReturnValue(true);
    await act(async () => card.button("Add to message")?.click());
    setup({ ...answered, inComposer: true });
    await card.rerender();
    // Send stands where Add to message stood.
    vi.setSystemTime(Date.now() + 300);
    await act(async () => card.button("Send 1 answer")?.click());
    expect(onSend).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 700);
    await act(async () => card.button("Send 1 answer")?.click());
    expect(onSend).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("offers Take out outside the queue once added, which only takes the chip out", async () => {
  setup({
    canAct: true,
    draftText: null,
    options: choices,
    answer: { chosenOptionIds: ["redis"], notes: "", submittedAt: null },
    inComposer: true,
  });
  await using card = await framed();
  expect(card.button("Add to message")).toBeUndefined();
  await act(async () => card.button("Take out")?.click());
  expect(harness.removeResponse).toHaveBeenCalledWith(threadRef, "Q1");
  expect(harness.addResponse).not.toHaveBeenCalled();
  expect(harness.update).not.toHaveBeenCalled();
});

it("asks for a question snoozed in the queue to be reopened before it is added", async () => {
  setup({
    canAct: true,
    draftText: null,
    questionState: "deferred",
    answer: noteOnly,
    snooze: { wake: { until: "turns", turns: 5 }, since: "2026-01-02T00:00:00.000Z" },
  });
  await using queued = await framed({ addRequiresReopen: true });
  expect(queued.text()).toContain("Snoozed for 5 turns");
  expect(queued.button("Reopen")?.disabled).toBe(false);
  expect(queued.button("Until I reopen it")).toBeUndefined();
  expect(queued.button("Add to message")?.disabled).toBe(true);
});

it("adds an answer to a deferred question opened directly", async () => {
  setup({ canAct: true, draftText: null, questionState: "deferred", answer: noteOnly });
  await using card = await framed();
  expect(card.button("Add to message")?.disabled).toBe(false);
});

it.each([
  { outcome: "takes", result: AsyncResult.success(undefined), unstaged: 1 },
  {
    outcome: "refuses",
    result: AsyncResult.failure(Cause.fail(new Error("offline"))),
    unstaged: 0,
  },
])(
  "snoozes with the wake picked, taking its chip out only when the server $outcome it",
  async (input) => {
    setup({ canAct: true, draftText: null });
    harness.update.mockReset();
    harness.update.mockResolvedValue(input.result);
    await using card = await framed();
    await act(async () => card.button("For 5 turns")?.click());
    expect(harness.update.mock.calls[0]?.[0]).toMatchObject({
      input: { id: "Q1", state: "deferred", snooze: { wake: { until: "turns", turns: 5 } } },
    });
    expect(harness.removeResponse).toHaveBeenCalledTimes(input.unstaged);
  },
);

it.each(["chat", "Questions sheet"] as const)(
  "anchors the native picker to the question's full action row in the %s",
  async (surface) => {
    setup({ canAct: true, draftText: null });
    harness.update.mockReset();
    harness.update.mockResolvedValue(AsyncResult.success(undefined));
    await using card = await (surface === "chat" ? renderCard() : framed());

    const pick = card.button("Until this time…");
    expect(pick).toBeDefined();
    await act(() => pick?.click());
    const picker = card.container.querySelector('[role="dialog"][aria-label="Snooze until"]');
    expect(picker?.getAttribute("data-date-only")).toBe("true");
    expect(picker?.parentElement?.contains(card.button("Dismiss") ?? null)).toBe(true);
    await act(() => card.button("Cancel date")?.click());
    expect(harness.update).not.toHaveBeenCalled();

    await act(() => card.button("Until this time…")?.click());
    await act(async () => card.button("Until this time")?.click());
    expect(harness.update).toHaveBeenCalledTimes(1);
    expect(harness.update.mock.calls[0]?.[0]).toMatchObject({
      input: {
        id: "Q1",
        state: "deferred",
        snooze: { wake: { until: "time", at: "2099-06-12T09:45:00.000Z" } },
      },
    });
  },
);

it("acts on the latest correction while showing answer history on Q1", async () => {
  setup({ canAct: true, draftText: null, options: choices });
  const initial = harness.workspace.questions[0]!;
  const at = initial.createdAt;
  const original: ThreadQuestion = {
    ...initial,
    state: "replaced",
    replacedBy: "Q2",
    answeredBy: "user",
    answer: { chosenOptionIds: ["redis"], notes: "Original reasoning", submittedAt: at },
    sentInMessageId: MessageId.make("original"),
  };
  const recorded: ThreadQuestion = {
    ...initial,
    id: "Q2",
    state: "answered",
    answeredBy: "agent",
    answer: { chosenOptionIds: ["memory"], notes: "Agent interpretation", submittedAt: at },
    settledFromMessageId: MessageId.make("exact-source"),
    correctionSourceHasAttachments: true,
  };
  const questions = [
    original,
    recorded,
    ...Array.from({ length: 998 }, (_, index) => ({ ...initial, id: `Q${index + 4}` })),
  ];
  const mapQuestions = vi.spyOn(questions, "map");
  harness.workspace = { ...harness.workspace, questions };
  harness.update.mockClear();
  harness.update.mockResolvedValue(AsyncResult.success(undefined));
  harness.jump.mockClear();
  await using card = await renderCard(false, {}, ["Q1", "Q2", "Q3"]);
  expect(mapQuestions).toHaveBeenCalledTimes(1);
  expect(card.text().match(/Which cache should we keep\?/g)).toHaveLength(1);
  expect(card.text()).toContain("Source includes attachments or context");
  expect(card.button("Show source message")).toBeDefined();
  expect(card.button("Reopen")?.getAttribute("aria-label")).toBe("Reopen Q1");
  await act(async () => card.button("Reopen")!.click());
  expect(harness.update).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({ id: "Q2", state: "open" }),
    }),
  );
  const reopened = { ...initial, id: "Q3" };
  const previous: ThreadQuestion = { ...recorded, state: "replaced", replacedBy: "Q3" };
  harness.workspace = { ...harness.workspace, questions: [original, previous, reopened] };
  await card.rerender();
  expect(card.text()).toContain("Q1");
  expect(card.text().match(/Which cache should we keep\?/g)).toHaveLength(1);
  expect(card.button("Reopen")).toBeUndefined();
  expect(card.button("Dismiss")?.getAttribute("aria-label")).toBe("Dismiss Q1");
  expect(card.button("Add to message")?.getAttribute("aria-label")).toBe("Add Q1 to your message");
  expect(card.container.querySelector('textarea[aria-label="Note for Q1"]')).not.toBeNull();
  expect(card.button("Add to message")?.disabled).toBe(true);
  await act(async () => card.button("Show answer history")!.click());
  expect(card.text()).toContain("Original answer · Answered by you");
  expect(card.text()).toContain("Previous answer · Recorded by the agent");
  expect(card.text()).toContain("Agent interpretation");
  const sourceButtons = [...card.container.querySelectorAll("button")].filter(
    (button) => button.textContent === "Show source message",
  );
  await act(async () => sourceButtons[0]!.click());
  expect(harness.jump).toHaveBeenLastCalledWith(expect.any(String), "original");
  await act(async () => sourceButtons[1]!.click());
  expect(harness.jump).toHaveBeenLastCalledWith(expect.any(String), "exact-source");

  const draft = { ...reopened, answer: { ...noteOnly, notes: "Final answer" } };
  harness.workspace = { ...harness.workspace, questions: [original, previous, draft] };
  await card.rerender();
  await act(async () => card.button("Add to message")!.click());
  expect(harness.addResponse).toHaveBeenCalledWith(
    threadRef,
    expect.objectContaining({ id: "Q3" }),
    "Q1",
  );

  harness.workspace = {
    ...harness.workspace,
    questions: [
      original,
      previous,
      {
        ...draft,
        state: "answered",
        answeredBy: "user",
        answer: { ...draft.answer, submittedAt: at },
        sentInMessageId: MessageId.make("resubmitted"),
      },
    ],
  };
  await card.rerender();
  await act(async () => card.button("Show your answer")!.click());
  expect(harness.jump).toHaveBeenLastCalledWith(expect.any(String), "resubmitted");
});

it.each(["open", "answered", "withdrawn"] as const)(
  "lets the user keep a question that is %s",
  async (questionState) => {
    setup({
      canAct: true,
      draftText: null,
      questionState,
      ...(questionState === "answered" ? { answer: noteOnly } : {}),
    });
    await using card = await renderCard();
    const marks = () => card.container.querySelectorAll('[aria-label="Bookmark Q1"]').length;
    if (questionState === "answered") {
      // One line has no room for them beside Reopen.
      expect(marks()).toBe(0);
      await act(async () =>
        card.container.querySelector<HTMLElement>('div[aria-label^="Q1: "]')?.click(),
      );
    }
    expect(marks()).toBe(1);
  },
);

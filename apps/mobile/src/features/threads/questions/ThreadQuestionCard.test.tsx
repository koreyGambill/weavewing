import {
  EnvironmentId,
  ThreadId,
  type OrchestrationMessageContext,
  type ThreadQuestion,
} from "@weave/contracts";
import { formatComposerContextReference } from "@weave/shared/composerContextReferences";
import { waitingItemDiscussRecord } from "@weave/client-runtime/state/waiting-item-references";
import { Cause } from "effect";
import { AsyncResult } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  canAct: true,
  draftsLoaded: true,
  draftLoadedAtom: Symbol(),
  draftListeners: new Set<() => void>(),
  workspace: { revision: 1, questions: [] as ThreadQuestion[], items: [] },
  refresh: vi.fn(),
  draft: { text: "", context: undefined } as {
    text: string;
    context: OrchestrationMessageContext | undefined;
  },
  insert: vi.fn((_key: string, _content: unknown, _target: unknown) => true),
  setText: vi.fn((_key: string, _text: string) => {}),
  update: vi.fn(async (_input: unknown): Promise<unknown> => undefined),
  inComposer: new Map<string, "answer" | "discuss">(),
  addResponse: vi.fn((_ref: unknown, _question: ThreadQuestion) => true),
  removeResponse: vi.fn((_ref: unknown, _id: string) => {}),
}));

vi.mock("react-native", () => ({
  Pressable: ({ children }: { children: ReactNode }) => <div>{children}</div>,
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
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: { accessibilityLabel: string }) => (
    <textarea aria-label={props.accessibilityLabel} />
  ),
}));
vi.mock("../../../components/ui/Menu", () => ({
  Menu: (props: {
    accessibilityLabel: string;
    actions: readonly { id: string; title: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => (
    <div aria-label={props.accessibilityLabel}>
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
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      aria-description={props.accessibilityHint}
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
  useWaitingCardsEnabled: () => true,
  useThreadQuestionsWorkspace: () => ({
    workspace: harness.workspace,
    sentNotes: [],
    refresh: harness.refresh,
  }),
}));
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
  harness.removeResponse.mockClear();
  harness.inComposer = new Map(input.inComposer === true ? [["Q1", "answer"]] : []);
}

async function renderCard(
  composerActionsDisabled = false,
  extra: Partial<Parameters<typeof ThreadQuestionCard>[0]> = {},
) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <ThreadQuestionCard
        threadRef={threadRef}
        questionId="Q1"
        composerActionsDisabled={composerActionsDisabled}
        {...extra}
      />,
    ),
  );
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === label);
  return {
    button,
    container,
    text: () => container.textContent ?? "",
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("puts a reference to a question without a note in the composer", async () => {
  setup({ canAct: true, draftText: null });
  await using card = await renderCard();
  const discuss = card.button("Discuss");
  expect(discuss?.disabled).toBe(false);
  await act(async () => discuss?.click());
  expect(harness.insert).toHaveBeenCalledOnce();
  expect(harness.insert.mock.calls[0]?.[1]).toEqual({
    text: formatComposerContextReference(reference),
    context: { version: 1, records: [reference] },
  });
});

it("takes the question's reference out of the composer and keeps the words around it", async () => {
  setup({
    canAct: true,
    draftText: `Before ${formatComposerContextReference(reference)} what about memory?`,
  });
  await using card = await renderCard();
  expect(card.button("Discuss")).toBeUndefined();
  await act(async () => card.button("Stop discussing")?.click());
  expect(harness.setText).toHaveBeenCalledWith("env:chat", "Before what about memory?");
  expect(harness.insert).not.toHaveBeenCalled();
});

it("shows a question snoozed on another device as deferred, with Reopen in place of Not yet", async () => {
  setup({
    canAct: true,
    draftText: null,
    questionState: "deferred",
    snooze: { wake: { until: "turns", turns: 5 }, since: "2026-01-02T00:00:00.000Z" },
  });
  await using card = await renderCard();
  expect(card.button("Reopen")?.disabled).toBe(false);
  expect(card.button("Not yet")).toBeUndefined();
  expect(card.button("Discuss")?.disabled).toBe(false);
});

it("tells a screen reader that the agent sees a dismissal when the user next sends", async () => {
  setup({ canAct: true, draftText: null });
  await using card = await renderCard();
  expect(card.button("Dismiss")?.getAttribute("aria-description")).toBe(
    "Closes it without answering. The agent will see that you dismissed it when you next send a message.",
  );
});

it("keeps Discuss off on a connection that cannot answer questions", async () => {
  setup({ canAct: false, draftText: null });
  await using card = await renderCard();
  expect(card.button("Discuss")?.disabled).toBe(true);
});

it.each([
  { reason: "the queued-message editor is active", draftsLoaded: true, editing: true },
  { reason: "the saved draft is loading", draftsLoaded: false, editing: false },
])("keeps Discuss off while $reason", async ({ draftsLoaded, editing }) => {
  setup({ canAct: true, draftText: null, draftsLoaded });
  await using card = await renderCard(editing);
  expect(card.button("Discuss")?.disabled).toBe(true);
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
const noteOnly = { chosenOptionIds: [], notes: "Only if it is cheap", submittedAt: null };
const choices: ThreadQuestion["options"] = [
  { id: "redis", label: "Redis", description: "" },
  { id: "memory", label: "Memory", description: "" },
];

it("pins the note and Snooze, Dismiss and Add to message below the question, once each", async () => {
  setup({ canAct: true, draftText: null });
  await using card = await framed();
  const footer = card.container.querySelector("footer");
  expect(footer?.querySelector('textarea[aria-label="Note for Q1"]')).not.toBeNull();
  expect(
    [...(footer?.querySelectorAll("button") ?? [])].map((button) => button.textContent),
  ).toEqual([
    "Until I reopen it",
    "For 5 turns",
    "For 1 hour",
    "For 4 hours",
    "Until tomorrow morning",
    "Dismiss",
    "Add to message",
  ]);
  expect(card.container.querySelector("[data-body] button")).toBeNull();
  expect(card.container.querySelector("[data-body] textarea")).toBeNull();
  expect(card.text()).not.toContain("Discuss");
  expect(card.text()).not.toContain("Keep open");
  expect(card.button("Add to message")?.disabled).toBe(true);
});

it("adds a note-only answer to a choice question as its answer and stays on the question", async () => {
  setup({ canAct: true, draftText: null, options: choices, answer: noteOnly });
  const onAddedToComposer = vi.fn();
  await using card = await framed({ onAddedToComposer });
  await act(async () => card.button("Add to message")?.click());
  expect(harness.addResponse).toHaveBeenCalledOnce();
  expect(harness.addResponse.mock.calls[0]?.[1]).toMatchObject({ id: "Q1", answer: noteOnly });
  expect(harness.insert).not.toHaveBeenCalled();
  expect(onAddedToComposer).not.toHaveBeenCalled();
});

it("turns Add to message into Cancel once added, which only takes the chip out", async () => {
  setup({
    canAct: true,
    draftText: null,
    options: choices,
    answer: { chosenOptionIds: ["redis"], notes: "", submittedAt: null },
    inComposer: true,
  });
  await using card = await framed();
  expect(card.button("Add to message")).toBeUndefined();
  await act(async () => card.button("Cancel")?.click());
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
  { outcome: "takes", result: AsyncResult.success(undefined), setAside: 1 },
  {
    outcome: "refuses",
    result: AsyncResult.failure(Cause.fail(new Error("offline"))),
    setAside: 0,
  },
])(
  "snoozes with the wake picked, setting it aside only when the server $outcome it",
  async (input) => {
    setup({ canAct: true, draftText: null });
    harness.update.mockReset();
    harness.update.mockResolvedValue(input.result);
    const onSetAside = vi.fn();
    await using card = await framed({ onSetAside });
    await act(async () => card.button("For 5 turns")?.click());
    expect(harness.update.mock.calls[0]?.[0]).toMatchObject({
      input: { id: "Q1", state: "deferred", snooze: { wake: { until: "turns", turns: 5 } } },
    });
    expect(onSetAside).toHaveBeenCalledTimes(input.setAside);
  },
);

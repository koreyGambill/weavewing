import { threadQuestionAnswerRecord } from "@weave/client-runtime/state/thread-questions";
import { waitingItemDiscussRecord } from "@weave/client-runtime/state/waiting-item-references";
import {
  EnvironmentId,
  ThreadId,
  type OrchestrationMessageContext,
  type ThreadDesignGroup,
  type ThreadQuestion,
  type ThreadWorkspace,
} from "@weave/contracts";
import { formatComposerContextReference } from "@weave/shared/composerContextReferences";
import { Cause } from "effect";
import { AsyncResult } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { referencedComposerContext } from "../../../lib/composerContext";

type Draft = { text: string; context: OrchestrationMessageContext | undefined };

// The real card, composer chips and Discuss references run against an in-memory composer draft.
const harness = vi.hoisted(() => ({
  draftLoadedAtom: Symbol(),
  draft: { text: "", context: undefined } as Draft,
  listeners: new Set<() => void>(),
  workspace: null as unknown as ThreadWorkspace,
  update: vi.fn(async (_input: unknown): Promise<unknown> => undefined),
  edits: vi.fn(),
}));

const setDraft = (next: Draft) => {
  harness.draft = next;
  harness.listeners.forEach((listener) => listener());
};

vi.mock("../ThreadFollowUps", () => ({ QuestionFollowUpButton: () => null }));
vi.mock("../chatFormField", () => ({
  useChatFormField: () => ({ field: {}, actions: {} }),
}));
vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ fontScale: 1 }),
  Keyboard: { dismiss: () => {} },
  Pressable: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: <Item,>(props: {
    data: ReadonlyArray<Item>;
    keyExtractor: (item: Item) => string;
    renderItem: (props: { item: Item }) => ReactNode;
  }) =>
    props.data.map((item) => (
      <div key={props.keyExtractor(item)}>{props.renderItem({ item })}</div>
    )),
}));
vi.mock("../../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/useBarInset", () => ({ useBarOverlap: () => 0 }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: { accessibilityLabel: string }) => (
    <textarea aria-label={props.accessibilityLabel} />
  ),
}));
vi.mock("../../../components/ui/Menu", () => ({
  Menu: (props: {
    actions: readonly { id: string; title: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) =>
    props.actions.map(({ id, title }) => (
      <button
        key={id}
        type="button"
        onClick={() => props.onPressAction({ nativeEvent: { event: id } })}
      >
        {title}
      </button>
    )),
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p>{message}</p>,
}));
vi.mock("../../../components/ui/Sheet", () => ({
  Sheet: ({ title, children }: { title: string; children: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("./VisualQuestionOptions", () => ({
  VisualQuestionOptions: () => null,
  VisualGridOptions: () => null,
}));
vi.mock("./QuestionSentNotes", () => ({ QuestionSentNotes: () => null }));
vi.mock("../CustomSnoozeSheet", () => ({ CustomSnoozeSheet: () => null }));
vi.mock("../PendingUserInputCard", () => ({ QuestionText: () => null }));
vi.mock("./ThreadQuestionQueue", () => ({
  ThreadQuestionQueue: (props: { onShowOthers: () => void }) => (
    <button type="button" onClick={props.onShowOthers}>
      Show others
    </button>
  ),
}));
vi.mock("../../../state/session", () => ({ useEnvironmentScopeDenied: () => false }));
vi.mock("../../../state/use-atom-command", () => ({ useAtomCommand: () => harness.update }));
vi.mock("../../../state/thread-questions", () => ({
  threadQuestionDraft: { permissionAtom: () => null },
  threadQuestionUpdate: {},
  useWaitingCardsEnabled: () => true,
  useThreadQuestionsWorkspace: () => ({
    workspace: harness.workspace,
    sentNotes: [],
    error: null,
    refresh: vi.fn(),
  }),
}));
vi.mock("./questionDrafts", () => ({
  holdQuestionDraft: () => () => {},
  questionDraftRefusal: () => null,
  questionDraft: () => ({
    pending: () => null,
    edit: harness.edits,
    flush: async () => ({ saved: null }),
  }),
}));
vi.mock("../../../state/use-composer-drafts", async () => {
  const { useSyncExternalStore } = await import("react");
  const { referencedComposerContext: referenced } = await import("../../../lib/composerContext");
  return {
    composerDraftsLoadedAtom: harness.draftLoadedAtom,
    useComposerDraft: () =>
      useSyncExternalStore(
        (listener) => {
          harness.listeners.add(listener);
          return () => harness.listeners.delete(listener);
        },
        () => harness.draft,
      ),
    getComposerDraftSnapshot: () => harness.draft,
    updateComposerDraftContent: (_key: string, update: (draft: Draft) => Draft | null) => {
      const next = update(harness.draft);
      if (next !== null)
        setDraft({ text: next.text, context: referenced(next.text, next.context) });
    },
    setComposerDraftText: (_key: string, text: string) =>
      setDraft({ text, context: referenced(text, harness.draft.context) }),
    insertComposerDraftContext: vi.fn(),
  };
});

import { ThreadQuestionPane } from "./ThreadQuestionPane";
import { ThreadQuestionsSheet } from "./ThreadQuestionsSheet";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };
const group: ThreadDesignGroup = {
  id: "G1",
  title: "Settings layout",
  summary: "",
  createdAt: "2026-12-10T12:00:00.000Z",
};

const question = (id: string, overrides: Partial<ThreadQuestion> = {}): ThreadQuestion => ({
  id,
  prompt: `Which cache for ${id}?`,
  options: [
    { id: "redis", label: "Redis", description: "" },
    { id: "memory", label: "Memory", description: "" },
  ],
  recommendedOptionIds: [],
  multiSelect: false,
  state: "open",
  createdAt: "2026-01-01T00:00:00.000Z",
  closedAt: null,
  answer: { chosenOptionIds: ["redis"], notes: "Keep it small", submittedAt: null },
  answeredBy: null,
  replacedBy: null,
  ...overrides,
});
const designChoice = (id: string) =>
  question(id, { design: { groupId: "G1", options: [{ optionId: "redis" }] } });

const setWorkspace = (questions: ThreadQuestion[]) => {
  harness.workspace = {
    revision: 1,
    questions,
    designGroups: [group],
    items: [],
  } as unknown as ThreadWorkspace;
};

/** A draft whose text holds the answer chip of each staged question, and any other records. */
const stage = (staged: ThreadQuestion[], others: Draft["context"] = undefined) => {
  const records = [
    ...(others?.records ?? []),
    ...staged.map((entry) => threadQuestionAnswerRecord("chat", entry)!),
  ];
  const text = records.map((record) => `${formatComposerContextReference(record)} `).join("");
  setDraft({
    text: `Hello ${text}`,
    context: referencedComposerContext(`Hello ${text}`, { version: 1, records }),
  });
};
const chips = () =>
  (harness.draft.context?.records ?? []).map((record) =>
    "questionId" in record
      ? `answer ${record.questionId}`
      : `${record.kind} ${"key" in record ? record.key : ""}`,
  );

beforeEach(() => {
  harness.draft = { text: "", context: undefined };
  harness.listeners.clear();
  harness.edits.mockClear();
  harness.update.mockReset();
  harness.update.mockResolvedValue(AsyncResult.success(undefined));
});

async function render(node: ReactNode) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(node));
  const buttons = () => [...container.querySelectorAll("button")];
  return {
    container,
    labels: () => buttons().map((button) => button.textContent),
    press: (label: string) =>
      act(async () =>
        buttons()
          .find((button) => button.textContent === label)
          ?.click(),
      ),
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

const allQuestions = async (onClose = vi.fn()) => {
  const sheet = await render(
    <ThreadQuestionsSheet
      threadTitle="Fix the shop"
      threadRef={threadRef}
      workspaceRoot={null}
      composerActionsDisabled={false}
      onSend={async () => null}
      onClose={onClose}
      onShowChat={() => {}}
    />,
  );
  await sheet.press("Show others");
  return sheet;
};
const pane = (questionId: string, onDone = vi.fn()) =>
  render(
    <ThreadQuestionPane
      threadRef={threadRef}
      questionId={questionId}
      workspaceRoot={null}
      composerActionsDisabled={false}
      onDone={onDone}
    />,
  );
const SNOOZE_CHOICES = [
  "Until I reopen it",
  "For 5 turns",
  "For 1 hour",
  "For 4 hours",
  "Until tomorrow morning",
  "Until this time…",
];

it("gives a card in All questions the queue's controls and no Discuss, Defer or Answer", async () => {
  setWorkspace([question("Q1")]);
  await using sheet = await allQuestions();
  expect(sheet.labels()).toEqual([...SNOOZE_CHOICES, "Dismiss", "Add to message"]);
});

it("adds an answer from All questions as its one chip and leaves the sheet open", async () => {
  setWorkspace([question("Q1")]);
  const onClose = vi.fn();
  await using sheet = await allQuestions(onClose);
  await sheet.press("Add to message");
  expect(chips()).toEqual(["answer Q1"]);
  expect(sheet.labels()).toContain("Take out");
  expect(onClose).not.toHaveBeenCalled();
});

it("takes a staged answer out of the message once All questions snoozes it, and keeps its draft", async () => {
  const staged = question("Q1");
  setWorkspace([staged]);
  stage([staged]);
  await using sheet = await allQuestions();
  await sheet.press("For 5 turns");
  expect(harness.update.mock.calls[0]?.[0]).toMatchObject({
    input: { id: "Q1", state: "deferred", snooze: { wake: { until: "turns", turns: 5 } } },
  });
  expect(chips()).toEqual([]);
  expect(harness.draft.text).toBe("Hello");
  expect(harness.edits).not.toHaveBeenCalled();
});

it("keeps the staged answer when the server refuses the snooze", async () => {
  const staged = question("Q1");
  setWorkspace([staged]);
  stage([staged]);
  harness.update.mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("offline"))));
  await using sheet = await allQuestions();
  await sheet.press("For 1 hour");
  expect(chips()).toEqual(["answer Q1"]);
});

it("shows a deferred card's snooze and Reopen in All questions, and keeps closed ones readable", async () => {
  setWorkspace([
    question("Q1", {
      state: "deferred",
      snooze: { wake: { until: "turns", turns: 5 }, since: "2026-01-02T00:00:00.000Z" },
    }),
    question("Q2", {
      state: "answered",
      closedAt: "2026-01-03T00:00:00.000Z",
      answer: { chosenOptionIds: ["redis"], notes: "", submittedAt: "2026-01-03T00:00:00.000Z" },
    }),
  ]);
  await using sheet = await allQuestions();
  expect(sheet.container.textContent).toContain("Snoozed for 5 turns");
  expect(sheet.container.textContent).toContain("Which cache for Q2?");
  expect(sheet.labels()).toEqual(["Reopen", "Dismiss", "Add to message", "Reopen"]);
});

it("takes the answer and an older Discuss reference out once a pane dismisses the question", async () => {
  const staged = question("Q1");
  setWorkspace([staged]);
  const reference = waitingItemDiscussRecord({
    itemKind: "question",
    key: "Q1",
    ref: "Q1",
    title: "Which cache?",
  });
  stage([staged], { version: 1, records: [reference] });
  expect(chips()).toEqual(["waiting-item Q1", "answer Q1"]);
  const onDone = vi.fn();
  await using card = await pane("Q1", onDone);
  await card.press("Dismiss");
  expect(harness.update.mock.calls[0]?.[0]).toMatchObject({
    input: { id: "Q1", state: "withdrawn" },
  });
  expect(chips()).toEqual([]);
  expect(harness.draft.text).toBe("Hello");
  expect(onDone).not.toHaveBeenCalled();
});

it("adds a pane's answer and Take out removes it again, without closing the pane", async () => {
  setWorkspace([question("Q1")]);
  const onDone = vi.fn();
  await using card = await pane("Q1", onDone);
  await card.press("Add to message");
  expect(chips()).toEqual(["answer Q1"]);
  await card.press("Take out");
  expect(chips()).toEqual([]);
  expect(onDone).not.toHaveBeenCalled();
});

it("gives a design group's choice the queue's controls and keeps Answer all for the group", async () => {
  setWorkspace([designChoice("Q1"), designChoice("Q2")]);
  const onDone = vi.fn();
  await using card = await pane("Q1", onDone);
  expect(card.labels()).toEqual([
    "Previous",
    "Next",
    ...SNOOZE_CHOICES,
    "Dismiss",
    "Add to message",
    "Answer all",
  ]);
  await card.press("Add to message");
  expect(chips()).toEqual(["answer Q1"]);
  expect(onDone).not.toHaveBeenCalled();
  await card.press("For 4 hours");
  expect(chips()).toEqual([]);
  await card.press("Answer all");
  expect(chips()).toEqual(["answer Q1", "answer Q2"]);
  expect(onDone).toHaveBeenCalledOnce();
});

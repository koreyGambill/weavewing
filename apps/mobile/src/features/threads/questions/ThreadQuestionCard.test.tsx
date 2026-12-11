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
  AppTextInput: () => null,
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
  questionDraft: () => ({ pending: () => null, edit: vi.fn(), flush: vi.fn() }),
}));
vi.mock("./questionComposer", () => ({
  useQuestionsInComposer: () => new Map(),
  addQuestionRecordToComposer: vi.fn(),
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

import { ThreadQuestionCard, type QuestionCardActions } from "./ThreadQuestionCard";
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
  readonly gridOptions?: number;
}) {
  harness.canAct = input.canAct;
  harness.draftsLoaded = input.draftsLoaded ?? true;
  const question: ThreadQuestion = {
    id: "Q1",
    prompt: "Which cache should we keep?",
    options: [],
    recommendedOptionIds: [],
    multiSelect: false,
    state: input.questionState ?? "open",
    createdAt: "2026-01-01T00:00:00.000Z",
    closedAt: null,
    answer: null,
    answeredBy: null,
    replacedBy: null,
    ...(input.snooze === undefined ? {} : { snooze: input.snooze }),
    ...(input.gridOptions === undefined
      ? {}
      : {
          options: Array.from({ length: input.gridOptions }, (_, index) => ({
            id: `icon${index}`,
            label: `Icon ${index}`,
            description: "",
          })),
          visual: { grid: true as const, options: [] },
        }),
  };
  harness.workspace = { revision: 1, questions: [question], items: [] };
  harness.draft =
    input.draftText === null
      ? { text: "", context: undefined }
      : { text: input.draftText, context: { version: 1, records: [reference] } };
  harness.insert.mockClear();
  harness.setText.mockClear();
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

it("pages a grid question's options as rows of titles, eight to a page", async () => {
  setup({ canAct: true, draftText: null, gridOptions: 10 });
  await using card = await renderCard();
  expect(card.text()).toContain("Icon 7");
  expect(card.text()).not.toContain("Icon 8");
  expect(card.text()).toContain("Page 1 of 2 · 0 picked");
  expect(card.button("Previous")?.disabled).toBe(true);
  await act(async () => card.button("Next")?.click());
  expect(card.text()).toContain("Icon 9");
  expect(card.text()).not.toContain("Icon 0");
  expect(card.button("Next")?.disabled).toBe(true);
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

it.each([
  { outcome: "takes", result: AsyncResult.success(undefined), setAside: 1 },
  {
    outcome: "refuses",
    result: AsyncResult.failure(Cause.fail(new Error("offline"))),
    setAside: 0,
  },
])("lets a frame defer the question, moving on only when the server $outcome it", async (input) => {
  setup({ canAct: true, draftText: null });
  harness.update.mockReset();
  harness.update.mockResolvedValue(input.result);
  const onSetAside = vi.fn();
  let actions: QuestionCardActions | undefined;
  await using card = await renderCard(false, {
    onSetAside,
    renderFrame: (body, next) => {
      actions = next;
      return <section>{body}</section>;
    },
  });
  expect(card.button("Dismiss")).toBeDefined();
  expect(card.button("Answer")).toBeUndefined();
  expect(actions?.canAnswer).toBe(false);
  expect(actions?.canDefer).toBe(true);
  let deferred: boolean | undefined;
  await act(async () => {
    deferred = await actions?.defer();
  });
  expect(deferred).toBe(input.setAside === 1);
  expect(harness.update.mock.calls[0]?.[0]).toMatchObject({
    input: { id: "Q1", state: "deferred" },
  });
  expect(onSetAside).toHaveBeenCalledTimes(input.setAside);
});

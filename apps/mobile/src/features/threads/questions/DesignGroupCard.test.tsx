import {
  EnvironmentId,
  ThreadId,
  type ArtifactAnswerContextRecord,
  type ThreadDesignGroup,
  type ThreadQuestion,
  type ThreadWorkspace,
} from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  draftLoadedAtom: Symbol(),
  workspace: null as unknown as ThreadWorkspace,
  edits: [] as Array<[string, ReadonlyArray<string> | undefined]>,
  flushes: [] as string[],
  added: vi.fn(
    (_threadRef: unknown, _records: ReadonlyArray<ArtifactAnswerContextRecord>) => undefined,
  ),
}));

vi.mock("../ThreadFollowUps", () => ({ QuestionFollowUpButton: () => null }));
vi.mock("../../../components/ui/Menu", () => ({ Menu: () => null }));
vi.mock("../chatFormField", () => ({
  useChatFormField: () => ({ field: {}, actions: {} }),
}));
vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ fontScale: 1 }),
  Pressable: (props: {
    children: ReactNode;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <div
      role="button"
      aria-label={props.accessibilityLabel}
      onClick={props.disabled ? undefined : props.onPress}
    >
      {props.children}
    </div>
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => true,
}));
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
vi.mock("./VisualQuestionOptions", () => ({
  VisualQuestionOptions: () => null,
  VisualGridOptions: () => null,
}));
vi.mock("../CustomSnoozeSheet", () => ({ CustomSnoozeSheet: () => null }));
vi.mock("../PendingUserInputCard", () => ({ QuestionText: () => null }));
vi.mock("../../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../../state/thread-questions", () => ({
  threadQuestionDraft: { permissionAtom: () => null },
  threadQuestionUpdate: {},
  useThreadQuestionsWorkspace: () => ({ workspace: harness.workspace, sentNotes: [] }),
}));
vi.mock("./questionDrafts", () => ({
  holdQuestionDraft: () => () => {},
  questionDraftRefusal: () => null,
  questionDraft: (_threadRef: unknown, questionId: string) => ({
    pending: () => null,
    edit: async (_base: unknown, change: { chosenOptionIds?: ReadonlyArray<string> }) => {
      harness.edits.push([questionId, change.chosenOptionIds]);
      return true;
    },
    flush: async () => {
      harness.flushes.push(questionId);
      return { saved: null };
    },
  }),
}));
vi.mock("./questionComposer", () => ({
  useQuestionsInComposer: () => new Map(),
  addQuestionRecordToComposer: vi.fn(),
  addQuestionRecordsToComposer: harness.added,
  removeQuestionRecordFromComposer: vi.fn(),
}));
vi.mock("../waiting/waitingItemDiscuss", () => ({
  useWaitingItemKeysInComposer: () => new Set(),
  addWaitingItemDiscuss: vi.fn(),
  removeWaitingItemDiscuss: vi.fn(),
}));
vi.mock("../../../state/use-composer-drafts", () => ({
  composerDraftsLoadedAtom: harness.draftLoadedAtom,
}));

import { DesignGroupCard } from "./DesignGroupCard";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };
const group: ThreadDesignGroup = {
  id: "G1",
  title: "Settings layout",
  summary: "",
  createdAt: "2026-12-10T12:00:00.000Z",
};

const choice = (id: string, prompt: string, picked?: string): ThreadQuestion => ({
  id,
  prompt,
  options: [
    { id: "a", label: `${id} Alpha`, description: "One column" },
    { id: "b", label: `${id} Beta`, description: "Two columns" },
  ],
  recommendedOptionIds: [],
  multiSelect: false,
  design: {
    groupId: "G1",
    options: [{ optionId: "a", cost: "Small", why: "Fits phones" }, { optionId: "b" }],
  },
  state: "open",
  createdAt: "2026-12-10T12:00:00.000Z",
  closedAt: null,
  answer:
    picked === undefined
      ? null
      : { chosenOptionIds: [picked], notes: "", submittedAt: null, draftRevision: 1 },
  answeredBy: null,
  replacedBy: null,
});

const setWorkspace = (questions: ThreadQuestion[]) => {
  harness.workspace = {
    revision: 1,
    questions,
    designGroups: [group],
    items: [],
  } as unknown as ThreadWorkspace;
};

beforeEach(() => {
  harness.edits = [];
  harness.flushes = [];
  harness.added.mockClear();
});

async function renderGroup(onAdded = vi.fn()) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () =>
    act(async () =>
      root.render(
        <DesignGroupCard
          threadRef={threadRef}
          workspace={harness.workspace}
          group={group}
          questions={harness.workspace.questions}
          workspaceRoot={null}
          composerActionsDisabled={false}
          onAddedToComposer={onAdded}
        />,
      ),
    );
  await render();
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === label);
  const option = (label: string) =>
    container.querySelector<HTMLElement>(`[role="button"][aria-label^="${label}"]`);
  return {
    container,
    button,
    option,
    render,
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("shows one choice at a time with its design details and records a pick per choice", async () => {
  setWorkspace([choice("Q1", "Which layout?"), choice("Q2", "Which density?")]);
  await using card = await renderGroup();
  expect(card.container.textContent).toContain("Choice 1 of 2");
  expect(card.container.textContent).toContain("Fits phones");
  expect(card.option("Q2 Alpha")).toBeNull();

  await act(async () => card.option("Q1 Alpha")?.click());
  await act(async () => card.button("Next")?.click());
  expect(card.container.textContent).toContain("Choice 2 of 2");
  await act(async () => card.option("Q2 Beta")?.click());

  expect(harness.edits).toEqual([
    ["Q1", ["a"]],
    ["Q2", ["b"]],
  ]);
  expect(harness.added).not.toHaveBeenCalled();
});

it("keeps Answer all off until a choice is picked", async () => {
  setWorkspace([choice("Q1", "Which layout?"), choice("Q2", "Which density?")]);
  await using card = await renderGroup();
  expect(card.button("Answer all")?.disabled).toBe(true);
});

it("puts every picked choice's answer in the composer once, only when Answer all is tapped", async () => {
  setWorkspace([
    choice("Q1", "Which layout?", "a"),
    choice("Q2", "Which density?"),
    choice("Q3", "Which header?", "b"),
  ]);
  const onAdded = vi.fn();
  await using card = await renderGroup(onAdded);
  expect(harness.added).not.toHaveBeenCalled();

  await act(async () => card.button("Answer all")?.click());

  expect(harness.flushes).toEqual(["Q1", "Q2", "Q3"]);
  expect(harness.added).toHaveBeenCalledOnce();
  expect(
    harness.added.mock.calls[0]?.[1].map((record) => [record.questionId, record.choice]),
  ).toEqual([
    ["Q1", "Q1 Alpha"],
    ["Q3", "Q3 Beta"],
  ]);
  expect(onAdded).toHaveBeenCalledOnce();
});

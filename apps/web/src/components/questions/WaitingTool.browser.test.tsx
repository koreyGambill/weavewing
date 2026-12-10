import {
  type EnvironmentId,
  type ProjectId,
  type ThreadQuestion,
  type ThreadWorkspace,
  type ThreadId,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { WaitingTool } from "./WaitingTool";
import type { WaitingToolLists, WaitingToolRow } from "./waitingTool.logic";

const rowRender = vi.hoisted(() => vi.fn());

const { ENV, here, elsewhere } = vi.hoisted(() => {
  const ENV = "env-1" as EnvironmentId;
  return {
    ENV,
    here: { environmentId: ENV, threadId: "thread-a" as ThreadId },
    elsewhere: { environmentId: ENV, threadId: "thread-b" as ThreadId },
  };
});

const question = (id: string, prompt: string): ThreadQuestion => ({
  id,
  prompt,
  options: [
    { id: "yes", label: "Yes", description: "" },
    { id: "no", label: "No", description: "" },
  ],
  recommendedOptionIds: ["yes"],
  multiSelect: false,
  state: "open",
  createdAt: "2026-12-09T10:00:00.000Z",
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
});

const workspaces = vi.hoisted(() => new Map<string, unknown>());

vi.mock(import("../waiting/waitingKindIcon"), async (original) => {
  const actual = await original();
  const Counted = (props: object) => {
    rowRender();
    return <actual.WAITING_KIND_ICON.question {...props} />;
  };
  return {
    ...actual,
    WAITING_KIND_ICON: { ...actual.WAITING_KIND_ICON, question: Counted as never },
  };
});
// A draft save answers with the thread's workspace holding the draft, as the server does.
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() =>
    async ({
      input,
    }: {
      input: {
        threadId: string;
        answers?: Record<string, { chosenOptionIds: string[]; notes: string }>;
      };
    }) => {
      const workspace = workspaces.get(input.threadId) as ThreadWorkspace;
      return {
        _tag: "Success",
        value: {
          ...workspace,
          questions: workspace.questions.map((entry) => {
            const draft = input.answers?.[entry.id];
            return draft ? { ...entry, answer: { ...draft, submittedAt: null } } : entry;
          }),
        },
      };
    }) as never,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQueryRefresh: () => ({ refresh: () => {}, isPending: () => false }),
}));
vi.mock(import("../../state/threadQuestions"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  return {
    ...actual,
    waitingCardsEnvironmentIdsAtom: Atom.make([ENV] as ReadonlyArray<EnvironmentId>),
    threadQuestionDraft: {
      ...actual.threadQuestionDraft,
      permissionAtom: () => Atom.make(true),
    } as never,
    useThreadQuestionsWorkspace: (ref: { threadId: string } | null) => ({
      workspace: (ref && workspaces.get(ref.threadId)) as ThreadWorkspace,
      sentNotes: [],
      refresh: () => {},
      error: null,
    }),
  };
});
vi.mock(import("./waitingToolState"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  const row = (thread: typeof here, ref: string, title: string): WaitingToolRow => ({
    key: `${thread.environmentId}:${thread.threadId}:questions:${ref}`,
    tab: "questions",
    thread,
    threadKey: `${thread.environmentId}:${thread.threadId}`,
    threadTitle: thread === here ? "Retry toast" : "Webhook backoff",
    projectId: "project-1" as ProjectId,
    ref,
    itemKey: ref,
    title,
    since: null,
    blocksThread: false,
  });
  const lists: WaitingToolLists = {
    questions: [
      row(here, "Q1", "Keep the retry cap?"),
      row(here, "Q2", "Toast on every retry?"),
      row(elsewhere, "Q3", "Back off exponentially?"),
    ],
    deferred: [],
    answers: [],
    tasks: [],
  };
  return { ...actual, waitingToolListsAtom: Atom.make(lists) };
});

function setup() {
  rowRender.mockClear();
  const workspace = (threadId: string, questions: ThreadQuestion[]) => ({
    threadId,
    revision: 1,
    items: [],
    artifacts: [],
    questions,
    summaryNotes: "",
    childPreamble: "",
    updatedAt: null,
  });
  workspaces.set(
    "thread-a",
    workspace("thread-a", [
      question("Q1", "Keep the retry cap?"),
      question("Q2", "Toast on every retry?"),
    ]),
  );
  workspaces.set(
    "thread-b",
    workspace("thread-b", [
      {
        ...question("Q3", "Back off exponentially?"),
        answer: { chosenOptionIds: ["yes"], notes: "", submittedAt: null },
      },
    ]),
  );
}

it("keeps a keystroke in an open card's note from re-rendering the other rows", async () => {
  setup();
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  const note = screen.getByRole("textbox");
  await expect.element(note).toBeVisible();
  const before = rowRender.mock.calls.length;
  await userEvent.type(note, "Only after three tries");
  await expect.element(note).toHaveValue("Only after three tries");
  expect(rowRender).toHaveBeenCalledTimes(before);
});

it("answers another thread's question into that thread's composer and opens it there", async () => {
  setup();
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q3 Back off exponentially/ }).click();
  await screen.getByRole("button", { name: "Answer", exact: true }).click();
  await vi.waitFor(() =>
    expect(
      useComposerDraftStore
        .getState()
        .getComposerDraft(elsewhere)
        ?.artifactAnswers?.some((record) => "questionId" in record && record.questionId === "Q3"),
    ).toBe(true),
  );
  expect(useComposerDraftStore.getState().getComposerDraft(here)?.artifactAnswers ?? []).toEqual(
    [],
  );
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-b"));
});

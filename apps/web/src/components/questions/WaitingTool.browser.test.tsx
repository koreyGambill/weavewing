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
import { toastManager } from "../ui/toast";
import { questionDraftWriter } from "./questionDraftWriter";
import { WaitingTool } from "./WaitingTool";
import { useWaitingToolStore } from "./waitingToolState";
import type { WaitingToolLists, WaitingToolRow } from "./waitingTool.logic";

const rowRender = vi.hoisted(() => vi.fn());
const commands = vi.hoisted(() => vi.fn());
const permission = vi.hoisted(() => ({ allowed: true }));

const { ENV, here, elsewhere, designing } = vi.hoisted(() => {
  const ENV = "env-1" as EnvironmentId;
  return {
    ENV,
    here: { environmentId: ENV, threadId: "thread-a" as ThreadId },
    elsewhere: { environmentId: ENV, threadId: "thread-b" as ThreadId },
    designing: { environmentId: ENV, threadId: "thread-c" as ThreadId },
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
      commands(input);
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
      permissionAtom: () => Atom.make(permission.allowed),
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
    threadTitle:
      thread === here ? "Retry toast" : thread === designing ? "Settings page" : "Webhook backoff",
    projectId: "project-1" as ProjectId,
    ref,
    itemKey: ref,
    title,
    since: null,
    blocksThread: false,
  });
  const lists: WaitingToolLists = {
    questions: [
      { ...row(designing, "G1", "Settings page layout"), itemKey: "Q6", group: "G1" },
      row(here, "Q1", "Keep the retry cap?"),
      row(here, "Q2", "Toast on every retry?"),
      row(elsewhere, "Q3", "Back off exponentially?"),
      row(elsewhere, "Q4", "Cap the delay?"),
    ],
    deferred: [row(here, "Q5", "Log each retry?")],
    answers: [],
    tasks: [],
  };
  return { ...actual, waitingToolListsAtom: Atom.make(lists) };
});

function setup() {
  rowRender.mockClear();
  commands.mockClear();
  permission.allowed = true;
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState());
  useWaitingToolStore.setState(useWaitingToolStore.getInitialState());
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
      question("Q4", "Cap the delay?"),
    ]),
  );
  const choice = (id: string, prompt: string): ThreadQuestion => ({
    ...question(id, prompt),
    answer: { chosenOptionIds: ["yes"], notes: "", submittedAt: null },
    design: { groupId: "G1", options: [] },
  });
  workspaces.set("thread-c", {
    ...workspace("thread-c", [
      choice("Q6", "How should the sections sit?"),
      choice("Q7", "Where does search go?"),
    ]),
    designGroups: [
      {
        id: "G1",
        title: "Settings page layout",
        summary: "",
        createdAt: "2026-12-09T10:00:00.000Z",
      },
    ],
  });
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
  // The note saves after a delay on a module-level writer, so it must land before the next test.
  await vi.waitFor(() => expect(commands).toHaveBeenCalled());
});

it("shows an open row's age once, in its question card's header", async () => {
  setup();
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  const card = screen.getByRole("region", { name: /^Q1:/ });
  await expect.element(card).toBeVisible();
  const ages = document.querySelectorAll(
    '[data-waiting-detail] time[datetime="2026-12-09T10:00:00.000Z"]',
  );
  expect(ages).toHaveLength(1);
  expect(card.element().contains(ages[0] ?? null)).toBe(true);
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

it("keeps another thread's open row and tab when it opens that thread", async () => {
  setup();
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q4 Cap the delay/ }).click();
  await screen.getByRole("button", { name: "Open in thread" }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-b"));
  await expect
    .element(screen.getByRole("button", { name: /^Q4 Cap the delay/ }))
    .toHaveAttribute("aria-expanded", "true");
  await expect
    .element(screen.getByRole("button", { name: /^Q3 Back off/ }))
    .toHaveAttribute("aria-expanded", "false");
});

it("ignores the choose and defer keys where answering is not allowed", async () => {
  setup();
  permission.allowed = false;
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  await expect.element(screen.getByRole("textbox")).toBeVisible();
  await userEvent.keyboard("1n");
  expect(commands).not.toHaveBeenCalled();
});

it("opens the chosen thread when Refresh questions writes to its composer", async () => {
  setup();
  useWaitingToolStore.setState({ threadKey: "env-1:thread-b" });
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: "Refresh questions" }).click();
  expect(useComposerDraftStore.getState().getComposerDraft(elsewhere)?.prompt).toBeTruthy();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-b"));
});

it("opens the chosen thread when Answer queues its drafted answers", async () => {
  setup();
  useWaitingToolStore.setState({ threadKey: "env-1:thread-b" });
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: "Answer 1" }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-b"));
});

it("reports only the failure when Answer cannot save a drafted answer", async () => {
  setup();
  useWaitingToolStore.setState({ threadKey: "env-1:thread-b" });
  const writer = questionDraftWriter("env-1:thread-b");
  const saved = { chosenOptionIds: ["yes"], notes: "" };
  await writer.edit("Q3", saved, { notes: "Up to a minute" }, async () => null);
  // The writer is module state, so a failed assertion must not leave Q3 failed for later tests.
  await using _saved = {
    [Symbol.asyncDispose]: async () => {
      await writer.edit("Q3", saved, {}, async () => workspaces.get("thread-b") as ThreadWorkspace);
    },
  };
  using toast = vi.spyOn(toastManager, "add");
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: "Answer 1" }).click();
  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", title: "An answer did not save" }),
    ),
  );
  expect(toast).toHaveBeenCalledTimes(1);
  expect(screen.router?.state.location.pathname).toBe("/env-1/thread-a");
  expect(
    useComposerDraftStore.getState().getComposerDraft(elsewhere)?.artifactAnswers ?? [],
  ).toEqual([]);
});

it("steps past the folded Set aside rows with J", async () => {
  setup();
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q4 Cap the delay/ }).click();
  await userEvent.keyboard("j");
  await expect
    .element(screen.getByRole("button", { name: /^Q4 Cap the delay/ }))
    .toHaveAttribute("aria-expanded", "true");
  expect(useWaitingToolStore.getState().openKey).toBe("env-1:thread-b:questions:Q4");
});

it("says once where Answer all put another thread's design answers", async () => {
  setup();
  using toast = vi.spyOn(toastManager, "add");
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^G1 Settings page layout/ }).click();
  await screen.getByRole("button", { name: "Answer G1" }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-c"));
  expect(toast.mock.calls).toEqual([
    [expect.objectContaining({ type: "success", title: "2 answers in Settings page's composer" })],
  ]);
});

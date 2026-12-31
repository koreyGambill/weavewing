import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { GoalFlagThread } from "@weave/client-runtime/state/thread-flags";
import {
  THREAD_FLAG_ROWS_LIMIT,
  type EnvironmentId,
  type ProjectId,
  MessageId,
  type ThreadFlag,
  type ThreadQuestion,
  type ThreadWorkspace,
  type ThreadId,
} from "@weave/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { StrictMode } from "react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { threadQuestionAnswerRecord } from "@weave/client-runtime/state/thread-questions";
import { resolveThreadGlyph } from "@weave/client-runtime/thread-glyphs";

import { RegistryContext } from "@effect/atom-react";

import { act, fakeTimers, render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  ALL_THREADS_SCOPE,
  setPanelThreadScope,
  usePanelThreadScopes,
} from "../../panelThreadScope";
import { collectAssistantCitations } from "@weave/shared/assistantCitations";
import { useComposerDraftStore } from "../../composerDraftStore";
import { startWorkspaceFocus, workspaceAreaProps } from "../../lib/workspaceFocus";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { toastManager } from "../ui/toast";
import type { ChatComposerHandle } from "../chat/ChatComposer";
import { useChatShortcuts } from "../chat/useChatShortcuts";
import { addQuestionAnswersToComposer, noticeQueuedAnswers } from "./questionComposer";
import { questionDraftWriter } from "./questionDraftWriter";
import { servePendingQuestionReveal } from "./questionReveal";
import { markAnswersSent } from "./sentAnswers";
import { UnsentAnswersFooter } from "./UnsentAnswersFooter";
import { WaitingTool } from "./WaitingTool";
import { resolveThreadRouteRef } from "../../threadRoutes";
import { turnAgeKey } from "../../state/userTurnAges.logic";
import {
  focusOpenQuestionCard,
  focusWaitingThread,
  isSendingWaitingAnswer,
  useWaitingToolStore,
} from "./waitingToolState";
import type { WaitingToolLists, WaitingToolRow } from "./waitingTool.logic";

const rowRender = vi.hoisted(() => vi.fn());
const commands = vi.hoisted(() => vi.fn());
const permission = vi.hoisted(() => ({ allowed: true }));
// While set, every draft save is refused, as a server that cannot store one does.
const refusal = vi.hoisted(() => ({ drafts: false }));
// Sets which environments have waiting cards on, in the app registry; `known` is false while
// any environment's settings are still loading.
const cards = vi.hoisted(() => ({
  set: (_ids: ReadonlyArray<EnvironmentId>, _known = true) => {},
}));

// Snoozes threads, by thread id, in the lists the app registry holds; empty wakes every thread.
const snoozes = vi.hoisted(() => ({ set: (_until: Readonly<Record<string, string>>) => {} }));
// Sets the flag rows the lists hold, before `snoozes.set` applies; empty in `setup`.
const requestRows = vi.hoisted(() => ({
  set: (_requests: WaitingToolLists["requests"]) => {},
}));
const flagRows = vi.hoisted(() => ({
  set: (_flags: ReadonlyArray<WaitingToolRow>, _settled: ReadonlyArray<WaitingToolRow>) => {},
}));
// Takes the questions with these refs out of the lists, as closing them does, until `setup`.
const closedRows = vi.hoisted(() => ({
  set: (_refs: ReadonlyArray<string>, _setAside: boolean = false) => {},
}));
// The thread shells whose flag rows are full, in the app registry.
const cappedShells = vi.hoisted(() => ({ set: (_shells: ReadonlyArray<unknown>) => {} }));
const workspaceReads = vi.hoisted(() => vi.fn());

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
/** Shows a saved draft on the open cards, as the app does with the answer to its save. */
const saved = vi.hoisted(() => ({ show: () => {} }));
// Turn ages as the server would answer them, by `turnAgeKey`; empty unless a test sets some.
const turnAges = vi.hoisted(() => ({
  ages: new Map<string, number>(),
  requests: [] as Array<ReadonlyArray<{ readonly at: string | null | undefined }>>,
}));
vi.mock(import("../../state/userTurnAges"), () => ({
  useUserTurnAges: (requests) => {
    turnAges.requests.push(requests);
    return turnAges.ages;
  },
}));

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
      if (refusal.drafts) {
        const { fail } = await import("effect/Cause");
        return { _tag: "Failure", cause: fail(new Error("Disk full.")) };
      }
      const workspace = workspaces.get(input.threadId) as ThreadWorkspace;
      const value = {
        ...workspace,
        questions: workspace.questions.map((entry) => {
          const draft = input.answers?.[entry.id];
          return draft ? { ...entry, answer: { ...draft, submittedAt: null } } : entry;
        }),
      };
      workspaces.set(input.threadId, value);
      saved.show();
      return { _tag: "Success", value };
    }) as never,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQueryRefresh: () => ({ refresh: () => {}, isPending: () => false }),
}));
vi.mock(import("../../state/threadQuestions"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { appAtomRegistry } = await import("../../rpc/atomRegistry");
  const actual = await original();
  const enabled = Atom.make<ReadonlyArray<EnvironmentId>>([ENV]).pipe(Atom.keepAlive);
  const knownOff = Atom.make(false).pipe(Atom.keepAlive);
  const { useAtomValue } = await import("@effect/atom-react");
  const saves = Atom.make(0).pipe(Atom.keepAlive);
  saved.show = () => appAtomRegistry.set(saves, appAtomRegistry.get(saves) + 1);
  cards.set = (ids, known = true) => {
    appAtomRegistry.set(enabled, ids);
    appAtomRegistry.set(knownOff, known && ids.length === 0);
  };
  return {
    ...actual,
    waitingCardsEnvironmentIdsAtom: enabled,
    waitingCardsKnownOffAtom: knownOff,
    threadQuestionDraft: {
      ...actual.threadQuestionDraft,
      permissionAtom: () => Atom.make(permission.allowed),
    } as never,
    threadQuestionUpdate: {
      ...actual.threadQuestionUpdate,
      permissionAtom: () => Atom.make(permission.allowed),
    } as never,
    useThreadQuestionsWorkspace: (ref: { threadId: string } | null, enabled: boolean) => {
      useAtomValue(saves);
      if (enabled && ref) workspaceReads(ref.threadId);
      return {
        workspace: (enabled && ref ? workspaces.get(ref.threadId) : null) as ThreadWorkspace,
        loading: false,
        sentNotes: [],
        refresh: workspaceReads,
        error: null,
      };
    },
  };
});
// Whether this connection may send to its threads; a test turns it off.
const sending = vi.hoisted(() => ({ allowed: true }));
vi.mock(import("../../state/session"), async (original) => {
  const actual = await original();
  const useEnvironmentScope: typeof actual.useEnvironmentScope = (id, scope) => {
    const held = actual.useEnvironmentScope(id, scope);
    return scope === "orchestration:operate" ? sending.allowed : held;
  };
  return { ...actual, useEnvironmentScope };
});
// The projects a row's place is read from; none unless a test sets some.
const projects = vi.hoisted(() => ({ shown: [] as unknown[] }));
vi.mock(import("../../state/entities"), async (original) => {
  const actual = await original();
  // Only the other thread is loaded here, so only it has a symbol to show.
  const useQuietThreadShell: typeof actual.useQuietThreadShell = (ref) =>
    ref?.threadId === elsewhere.threadId
      ? ({ id: elsewhere.threadId, glyphSeed: 7, source: { lineage: {} } } as never)
      : actual.useQuietThreadShell(ref);
  return { ...actual, useQuietThreadShell, useProjects: (() => projects.shown) as never };
});

vi.mock(import("../flags/FlagDetail"), () => ({
  FlagDetail: (({ id, onChanged }: { id: string; onChanged?: () => void }) => (
    <button type="button" onClick={onChanged}>
      Got it {id}
    </button>
  )) as never,
}));
vi.mock(import("../flags/threadFlags-web-state"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { appAtomRegistry } = await import("../../rpc/atomRegistry");
  const { goalFlagIndex } = await import("@weave/client-runtime/state/thread-flags");
  const shells = Atom.make<ReadonlyArray<GoalFlagThread>>([]).pipe(Atom.keepAlive);
  cappedShells.set = (next) => appAtomRegistry.set(shells, next as ReadonlyArray<GoalFlagThread>);
  return {
    ...(await original()),
    goalFlagIndexAtom: Atom.make((get) => goalFlagIndex(get(shells))),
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
    snoozedUntil: null,
  });
  let lists: WaitingToolLists = {
    requests: [],
    questions: [
      {
        ...row(designing, "G1", "Settings page layout"),
        itemKey: "Q6",
        group: "G1",
        drafted: true,
      },
      { ...row(here, "Q1", "Keep the retry cap?"), since: "2026-12-09T10:00:00.000Z" },
      { ...row(here, "Q2", "Toast on every retry?"), since: "2026-12-09T11:00:00.000Z" },
      { ...row(elsewhere, "Q3", "Back off exponentially?"), drafted: true },
      { ...row(elsewhere, "Q4", "Cap the delay?"), itemKey: "Q40" },
    ],
    deferred: [row(here, "Q5", "Log each retry?")],
    answers: [],
    tasks: [],
    flags: [],
    settledFlags: [],
  };
  const { appAtomRegistry } = await import("../../rpc/atomRegistry");
  const listsAtom = Atom.make(lists).pipe(Atom.keepAlive);
  requestRows.set = (requests) => {
    lists = { ...lists, requests };
  };
  flagRows.set = (flags, settledFlags) => {
    lists = { ...lists, flags, settledFlags };
  };
  const every = lists.questions;
  const deferred = lists.deferred;
  closedRows.set = (refs, setAside = false) => {
    lists = {
      ...lists,
      questions: every.filter((row) => !refs.includes(row.ref)),
      deferred: [...deferred, ...(setAside ? every.filter((row) => refs.includes(row.ref)) : [])],
    };
    snoozes.set({});
  };
  snoozes.set = (until) => {
    const snooze = <Row extends { readonly thread: { readonly threadId: string } }>(
      rows: ReadonlyArray<Row>,
    ) => rows.map((entry) => ({ ...entry, snoozedUntil: until[entry.thread.threadId] ?? null }));
    appAtomRegistry.set(listsAtom, {
      requests: lists.requests,
      questions: snooze(lists.questions),
      deferred: snooze(lists.deferred),
      answers: snooze(lists.answers),
      tasks: snooze(lists.tasks),
      flags: snooze(lists.flags),
      settledFlags: snooze(lists.settledFlags),
    });
  };
  return { ...actual, waitingToolListsAtom: listsAtom };
});

function setup() {
  rowRender.mockClear();
  commands.mockClear();
  permission.allowed = true;
  refusal.drafts = false;
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState());
  useWaitingToolStore.setState(useWaitingToolStore.getInitialState());
  usePanelThreadScopes.setState(usePanelThreadScopes.getInitialState());
  useToolSidebarStore.setState({ open: false });
  cards.set([ENV]);
  requestRows.set([]);
  flagRows.set([], []);
  cappedShells.set([]);
  workspaceReads.mockClear();
  closedRows.set([]);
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
      question("Q40", "Cap the delay?"),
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

it("shows the prompt once when an open question has its own heading", async () => {
  setup();
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  const card = screen.getByRole("region", { name: /^Q1:/ });
  await expect.element(card).toBeVisible();
  const row = screen.getByRole("button", { name: /^Q1 Keep the retry cap/ });
  expect(card.element().textContent).toContain("Keep the retry cap?");
  expect(row.element().textContent).not.toContain("Keep the retry cap?");
  const ages = document.querySelectorAll(
    '[data-waiting-detail] time[datetime="2026-12-09T10:00:00.000Z"]',
  );
  expect(ages).toHaveLength(1);
  expect(card.element().contains(ages[0] ?? null)).toBe(true);
});

it("keeps the summary when the expanded question is missing from its workspace", async () => {
  setup();
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Set aside/ }).click();
  await screen.getByRole("button", { name: /^Q5 Log each retry/ }).click();
  await expect.element(screen.getByText("This question has closed.")).toBeVisible();
  await expect.element(screen.getByText("Log each retry?")).toBeVisible();
});

it("shows each row's turn age in wide and narrow tools", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  turnAges.ages = new Map([
    [turnAgeKey(here, "2026-12-09T10:00:00.000Z"), 0],
    [turnAgeKey(here, "2026-12-09T11:00:00.000Z"), 3],
  ]);
  const Host = ({ width }: { width: number }) => (
    <div style={{ width, height: 600 }}>
      <WaitingTool threadRef={here} active={false} onClose={() => {}} />
    </div>
  );
  await using screen = await render(<Host width={480} />, { router: "/env-1/thread-a" });
  const first = screen.getByRole("button", {
    name: /^Q1 Keep the retry cap\?, in Retry toast, this turn/,
  });
  await expect.element(first).toBeVisible();
  await expect.element(first.getByText("· This turn")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^Q2 / }).getByText("· 3 turns ago"))
    .toBeVisible();
  // Q3 has no time, so nothing says how many turns ago it was.
  expect(
    screen
      .getByRole("button", { name: /^Q3 Back off/ })
      .element()
      .querySelector("[data-turn-age]"),
  ).toBeNull();
  // Every listed row's time goes in one read.
  expect(turnAges.requests.at(-1)?.map((request) => request.at)).toContain(
    "2026-12-09T11:00:00.000Z",
  );

  await screen.rerender(<Host width={320} />);
  await expect.element(first.getByText("This turn", { exact: true })).toBeVisible();
  turnAges.ages = new Map();
});

it("gives a waiting row's text two lines in a narrow panel, with its badge below", async () => {
  setup();
  const request = "Which of the two pictures goes with the post about the new checkout?";
  requestRows.set([
    {
      key: "env-1:thread-b:request",
      thread: elsewhere,
      threadKey: "env-1:thread-b",
      threadTitle: "Webhook backoff",
      projectId: "project-1" as ProjectId,
      snoozedUntil: null,
      request: { kind: "input", text: request, more: 0 },
    },
  ]);
  snoozes.set({});
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  const Host = ({ width }: { width: number }) => (
    <div style={{ width, height: 600 }}>{registryTool(here)}</div>
  );
  await using screen = await render(<Host width={300} />, { router: "/env-1/thread-a" });
  const line = screen.getByRole("button", { name: /^Which of the two/ });
  await expect.element(line).toBeVisible();
  const text = line.getByText(request).element();
  const badges = () =>
    line
      .getByText("Blocks thread")
      .elements()
      .filter((badge) => badge.checkVisibility())
      .map((badge) => badge.getBoundingClientRect().top);
  expect(text.scrollHeight).toBeLessThanOrEqual(text.clientHeight);
  expect(badges()).toHaveLength(1);
  expect(badges()[0]).toBeGreaterThanOrEqual(text.getBoundingClientRect().bottom);
  await screen.rerender(<Host width={640} />);
  await vi.waitFor(() => expect(badges()[0]).toBeLessThan(text.getBoundingClientRect().bottom));
  expect(badges()).toHaveLength(1);
});

it("keeps its tabs in a label-width card down to the narrowest side area, then a selector", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  const Host = ({ width }: { width: number }) => (
    <div data-testid="host" style={{ width, height: 600 }}>
      <WaitingTool threadRef={here} active={false} onClose={() => {}} />
    </div>
  );
  await using screen = await render(<Host width={480} />, { router: "/env-1/thread-a" });
  const tabs = screen.getByRole("tablist", { name: "Collaboration tabs" });
  const picker = screen.getByRole("button", { name: /^Collaboration tabs: / });
  const host = () => screen.getByTestId("host").element().getBoundingClientRect();
  await expect.element(tabs).toBeVisible();
  expect(picker.query()).toBeNull();
  // The card hugs its tabs instead of stretching across the row.
  expect(tabs.element().getBoundingClientRect().width).toBeLessThan(host().width - 40);

  const filter = screen.getByRole("button", { name: /^Show threads:/ });
  for (const width of [680, 480, 300, 280]) {
    await screen.rerender(<Host width={width} />);
    await expect.element(tabs).toBeVisible();
    expect(picker.query()).toBeNull();
    const card = tabs.element().getBoundingClientRect();
    const control = filter.element().getBoundingClientRect();
    expect(control.left).toBeGreaterThanOrEqual(card.right);
    expect(control.top + control.height / 2).toBeCloseTo(card.top + card.height / 2, 0);
    expect(control.right).toBeLessThanOrEqual(host().right);
    for (const tab of tabs.getByRole("tab").elements())
      expect(tab.getBoundingClientRect().right).toBeLessThanOrEqual(card.right);
  }

  await screen.rerender(<Host width={260} />);
  await expect.element(picker).toBeVisible();
  expect(tabs.query()).toBeNull();
});

it("answers another thread's question into that thread's composer and opens it there", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q3 Back off exponentially/ }).click();
  await screen.getByRole("button", { name: "Add to message", exact: true }).click();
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

it("quotes another thread's question into that thread's message box and offers to go there", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  useComposerDraftStore.getState().setPrompt(elsewhere, "Before we go on:");
  using toast = vi.spyOn(toastManager, "add");
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q3 Back off exponentially/ }).click();
  await userEvent.tripleClick(screen.getByRole("heading", { name: "Back off exponentially?" }));
  await userEvent.click(page.getByRole("button", { name: "Cite selection in composer" }));

  const promptOf = (thread: typeof here) =>
    useComposerDraftStore.getState().getComposerDraft(thread)?.prompt ?? "";
  const [quote] = collectAssistantCitations(promptOf(elsewhere));
  expect(quote?.citation).toMatchObject({
    threadId: elsewhere.threadId,
    messageId: "thread-question:Q3",
    text: "Back off exponentially?",
  });
  expect(promptOf(elsewhere)).toMatch(/^Before we go on: \[/);
  expect(promptOf(here)).toBe("");
  // A quote answers nothing.
  expect(useComposerDraftStore.getState().getComposerDraft(elsewhere)?.artifactAnswers).toEqual([]);
  expect(screen.router?.state.location.pathname).toBe("/env-1/thread-a");

  const said = toast.mock.lastCall![0];
  expect(said.title).toBe("Quoted in Webhook backoff");
  await act(() => said.actionProps!.onClick!({} as never));
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-b"));
});

it("quotes nothing into a thread once this connection may no longer send to it", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  using _restore = { [Symbol.dispose]: () => void (sending.allowed = true) };
  using toast = vi.spyOn(toastManager, "add");
  const tool = () => <WaitingTool threadRef={here} active={false} onClose={() => {}} />;
  await using screen = await render(tool(), { router: "/env-1/thread-a" });
  await screen.getByRole("button", { name: /^Q3 Back off exponentially/ }).click();
  await expect
    .element(screen.getByRole("heading", { name: "Back off exponentially?" }))
    .toBeVisible();
  sending.allowed = false;
  await screen.rerender(tool());
  await userEvent.tripleClick(screen.getByRole("heading", { name: "Back off exponentially?" }));
  await userEvent.click(page.getByRole("button", { name: "Cite selection in composer" }));
  expect(toast.mock.lastCall![0].title).toBe("Not quoted");
  expect(useComposerDraftStore.getState().getComposerDraft(elsewhere)?.prompt ?? "").toBe("");
});

const send = (thread: typeof here, id: string) =>
  act(() =>
    markAnswersSent(thread, MessageId.make(`message-${id}`), {
      artifactAnswers: [
        threadQuestionAnswerRecord(thread.threadId, {
          ...question(id, "Picked"),
          answer: { chosenOptionIds: ["yes"], notes: "", submittedAt: null },
        })!,
      ],
      waitingItems: [],
    }),
  );
const openRow = () => document.querySelector('[data-waiting-row][aria-expanded="true"]');

it("moves on to another thread's question once the open one's answer is sent", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();

  // An answer that leaves elsewhere moves nothing under the reader.
  await send(elsewhere, "Q40");
  expect(openRow()?.getAttribute("aria-label")).toMatch(/^Q1 /);

  // Q2 is next in the list, but its thread is at work on the answer now.
  await send(here, "Q1");
  await vi.waitFor(() => expect(openRow()?.getAttribute("aria-label")).toMatch(/^Q3 /));
  await expect.element(screen.getByRole("radio", { name: /^Yes/ })).toHaveFocus();
});

/** Takes the options away from a question, so only its text answers it. */
function askForText(thread: typeof here, id: string) {
  const workspace = workspaces.get(thread.threadId) as ThreadWorkspace;
  workspaces.set(thread.threadId, {
    ...workspace,
    questions: workspace.questions.map((entry) =>
      entry.id === id ? { ...entry, options: [], recommendedOptionIds: [], answer: null } : entry,
    ),
  });
}

const deferrals = () =>
  commands.mock.calls.filter(([input]) => (input as { state?: string }).state === "deferred");

/** Closes the open card and waits for its note, as an unsaved one would show in the next test. */
// Chrome gives a key pressed before the page was opened the time 0. Read here, as fake timers
// replace the page's own.
const KEY_CLOCK_START = performance.timeOrigin + 60_000;

/**
 * Presses the keys of `text` 60 ms apart by their own clock, the first at `from` ms, however long
 * each takes to arrive. `userEvent` waits for each key's round trip, which a busy computer stretches.
 */
const pressKeys = (text: string, from = 0) =>
  Promise.all(
    [...text].map((key, index) =>
      cdp().send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key,
        text: key,
        modifiers: /[A-Z?]/.test(key) ? 8 : 0,
        timestamp: (KEY_CLOCK_START + from + index * 60) / 1000,
      }),
    ),
  );

async function closeSaved(thread: typeof here, id: string) {
  await userEvent.keyboard("{Escape}");
  const writer = questionDraftWriter(`${thread.environmentId}:${thread.threadId}`);
  await vi.waitFor(() => expect(writer.state(id).unsaved).toBeNull());
}

function renderList() {
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WaitingTool threadRef={here} active={false} onClose={() => {}} />
    </RegistryContext.Provider>,
    { router: "/env-1/thread-a" },
  );
}

it.each(["AWNING20", "summer jackets, no 3"])(
  "opens the next question without options in its text field, so %j is its answer",
  async (answer) => {
    setup();
    askForText(elsewhere, "Q3");
    await using screen = await renderList();
    await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
    await send(here, "Q1");
    const field = screen.getByRole("textbox", { name: "Note for Q3" });
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard(answer);
    await expect.element(field).toHaveValue(answer);
    expect(deferrals()).toEqual([]);
    expect(openRow()?.getAttribute("aria-label")).toMatch(/^Q3 /);
    await closeSaved(elsewhere, "Q3");
  },
);

it("takes the keyboard along with J and K, and leaves letters in a text field alone", async () => {
  setup();
  askForText(here, "Q2");
  await using screen = await renderList();
  await screen.getByRole("button", { name: /^Q3 Back off/ }).click();

  await userEvent.keyboard("k");
  const field = screen.getByRole("textbox", { name: "Note for Q2" });
  await expect.element(field).toHaveFocus();
  await userEvent.keyboard("jkn1");
  await expect.element(field).toHaveValue("jkn1");
  await userEvent.clear(field);

  // An answer begun at once stays with the question J opened.
  await userEvent.keyboard("{Escape}kjSPRING20");
  await expect.element(field).toHaveValue("SPRING20");
  await userEvent.keyboard("{Escape}kj, please");
  await expect.element(field).toHaveValue("SPRING20, please");

  // Escape leaves the field, and the list goes on from there.
  await userEvent.keyboard("{Escape}k");
  expect(openRow()?.getAttribute("aria-label")).toMatch(/^Q1 /);
  await expect.element(screen.getByRole("radio", { name: /^Yes/ })).toHaveFocus();
  await userEvent.keyboard("{Tab}");
  await expect.element(screen.getByRole("textbox", { name: "Note for Q1" })).toHaveFocus();
  await closeSaved(here, "Q2");
});

it("says that N snoozed the question, offers Undo and keeps the place in the list", async () => {
  setup();
  await using screen = await renderList();
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  await userEvent.keyboard("jn");
  await vi.waitFor(() =>
    expect(deferrals()).toEqual([[{ threadId: here.threadId, id: "Q2", state: "deferred" }]]),
  );
  await act(() => closedRows.set(["Q2"], true));
  const notice = screen.getByRole("status").filter({ hasText: "Q2 snoozed" });
  await expect.element(notice).toBeVisible();

  await userEvent.keyboard("j");
  expect(openRow()?.getAttribute("aria-label")).toMatch(/^Q3 /);
  await userEvent.keyboard("k");
  expect(openRow()?.getAttribute("aria-label")).toMatch(/^Q1 /);

  commands.mockClear();
  await notice.getByRole("button", { name: "Undo" }).click();
  expect(commands).toHaveBeenCalledWith({ threadId: here.threadId, id: "Q2", state: "open" });
  await act(() => closedRows.set([]));
  await expect.element(notice).not.toBeInTheDocument();
  expect(openRow()?.getAttribute("aria-label")).toMatch(/^Q2 /);
});

it.each(["not yet", "No", "keep both", "just the first", "why?"])(
  "types %j into the open question's note, whatever its first letter means to the panel",
  async (words) => {
    setup();
    await using screen = await renderList();
    await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
    await act(() => (screen.getByRole("radio", { name: /^Yes/ }).element() as HTMLElement).focus());
    await pressKeys(words);
    const field = screen.getByRole("textbox", { name: "Note for Q1" });
    await expect.element(field).toHaveValue(words);
    expect(deferrals()).toEqual([]);
    expect(openRow()?.getAttribute("aria-label")).toMatch(/^Q1 /);
    await closeSaved(here, "Q1");
  },
);

it.each([
  { place: "only", key: "J", id: "Q1", words: "just the first" },
  { place: "only", key: "K", id: "Q1", words: "keep both" },
  { place: "last", key: "J", id: "Q2", words: "just the first" },
  { place: "first", key: "K", id: "Q1", words: "keep both" },
])(
  "types $words into the $place question's note, where $key has nowhere to go",
  async ({ place, id, words }) => {
    setup();
    closedRows.set(["G1", "Q3", "Q4", ...(place === "only" ? ["Q2"] : [])]);
    await using screen = await renderList();
    await screen.getByRole("button", { name: new RegExp(`^${id} `) }).click();
    const field = screen.getByRole("textbox", { name: `Note for ${id}` });
    // By itself the key still does nothing.
    {
      using _timers = fakeTimers();
      await pressKeys(words[0]!);
      vi.advanceTimersByTime(5000);
    }
    expect(openRow()?.getAttribute("aria-label")?.startsWith(`${id} `)).toBe(true);
    await expect.element(field).toHaveValue("");
    await pressKeys(words, 5000);
    await expect.element(field).toHaveValue(words);
    expect(openRow()?.getAttribute("aria-label")?.startsWith(`${id} `)).toBe(true);
    await closeSaved(here, id);
  },
);

/** The chat beside the panel, with a message box that only takes text, and keeps no focus. */
function ChatStandIn({ typed }: { readonly typed: string[] }) {
  useChatShortcuts({
    enabled: true,
    keybindings: [],
    scriptKeybindings: [],
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      isWeb: true,
      isDesktop: false,
      modelPickerOpen: false,
    }),
    threadFindActive: false,
    composerRef: {
      current: {
        insertTextAtEnd: (text: string) => typed.push(text) > 0,
      } as Partial<ChatComposerHandle> as ChatComposerHandle,
    },
    branchToolbarRef: { current: null },
    closeThreadFind: () => {},
    commands: {},
    fallback: () => undefined,
  });
  return null;
}

it.each([
  { where: "in an empty list", words: "just" },
  { where: "in an empty list", words: "keep" },
  { where: "among the answered approvals", words: "just" },
  { where: "past the last question, closed again", words: "just" },
])("gives the message box $words whole $where", async ({ where, words }) => {
  setup();
  closedRows.set(["G1", "Q3", "Q4", ...(where === "in an empty list" ? ["Q1", "Q2"] : [])]);
  if (where === "among the answered approvals")
    useWaitingToolStore.setState({ answeredApprovals: true });
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  const typed: string[] = [];
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ChatStandIn typed={typed} />
      <WaitingTool threadRef={here} active={false} onClose={() => {}} />
    </RegistryContext.Provider>,
    { router: "/env-1/thread-a" },
  );
  const panel = screen.getByLabelText("Collaboration", { exact: true }).first();
  if (where === "past the last question, closed again") {
    await screen.getByRole("button", { name: /^Q2 / }).click();
    await userEvent.keyboard("{Escape}");
  } else await act(() => (panel.element() as HTMLElement).focus());

  // By itself the key still does nothing, and is no part of a word begun later.
  await pressKeys(words[0]!);
  await pressKeys("also", 5000);
  await vi.waitFor(() => expect(typed.join("")).toBe("also"));
  await pressKeys(words, 10_000);
  await vi.waitFor(() => expect(typed.join("")).toBe(`also${words}`));
  expect(openRow()).toBeFalsy();
});

it("gives letters typed on its tabs to the message box or the open question's note", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  const typed: string[] = [];
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ChatStandIn typed={typed} />
      <WaitingTool threadRef={here} active={false} onClose={() => {}} />
    </RegistryContext.Provider>,
    { router: "/env-1/thread-a" },
  );
  const tab = (name: RegExp) => screen.getByRole("tab", { name });
  const type = async (words: string, from: number) => {
    typed.length = 0;
    await pressKeys(words, from);
    await vi.waitFor(() => expect(typed.join("")).toBe(words));
  };
  await tab(/^Tasks/).click();
  await expect.element(tab(/^Tasks/)).toHaveFocus();
  await type("hello", 0);
  await type("just", 5000);
  await tab(/^Answers/).click();
  await type("hello", 10_000);

  // The tabs keep their own keys.
  typed.length = 0;
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(tab(/^Tasks/)).toHaveFocus();
  await expect.element(tab(/^Tasks/)).toHaveAttribute("aria-selected", "false");
  await userEvent.keyboard(" ");
  await expect.element(tab(/^Tasks/)).toHaveAttribute("aria-selected", "true");
  expect(typed).toEqual([]);

  await tab(/^Questions/).click();
  await screen.getByRole("button", { name: /^Q1 / }).click();
  await tab(/^Questions/).click();
  await pressKeys("hello", 20_000);
  await expect.element(screen.getByRole("textbox", { name: "Note for Q1" })).toHaveValue("hello");
  expect(typed).toEqual([]);
  await closeSaved(here, "Q1");
});

it.each([
  { key: "J", from: "F2", to: "F3", words: "just" },
  { key: "K", from: "F3", to: "F2", words: "keep" },
])(
  "gives the message box $words whole after $key moved to another flag",
  async ({ from, to, words }) => {
    setup();
    flagRows.set([flagRow("F2", "open"), flagRow("F3", "open")], []);
    snoozes.set({});
    setPanelThreadScope("questions", ALL_THREADS_SCOPE);
    useWaitingToolStore.setState({ tab: "flags" });
    const typed: string[] = [];
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ChatStandIn typed={typed} />
        <WaitingTool threadRef={here} active={false} onClose={() => {}} />
      </RegistryContext.Provider>,
      { router: "/env-1/thread-a" },
    );
    await screen.getByRole("button", { name: new RegExp(`^${from} `) }).click();
    await pressKeys(words);
    await vi.waitFor(() => expect(typed.join("")).toBe(words));
    expect(openRow()?.getAttribute("aria-label")?.startsWith(`${to} `)).toBe(true);
  },
);

it("puts a word begun with J into the question that J opens from a closed list", async () => {
  setup();
  closedRows.set(["G1", "Q3", "Q4"]);
  await using screen = await renderList();
  await act(() =>
    (
      screen.getByLabelText("Collaboration", { exact: true }).first().element() as HTMLElement
    ).focus(),
  );
  await pressKeys("just the first");
  await expect
    .element(screen.getByRole("textbox", { name: "Note for Q1" }))
    .toHaveValue("just the first");
  await closeSaved(here, "Q1");
});

it.each([
  { pressed: 120, arrives: 400, question: "Q1", note: "just the first" },
  { pressed: 250, arrives: 250, question: "Q1", note: "just the first" },
  { pressed: 900, arrives: 900, question: "Q2", note: "ust the first" },
])(
  "puts letters pressed $pressed ms after J, arriving after $arrives ms, into the note of $question",
  async ({ pressed, arrives, question, note }) => {
    setup();
    await using screen = await renderList();
    await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
    {
      using _timers = fakeTimers();
      await pressKeys("j");
      expect(openRow()?.getAttribute("aria-label")).toMatch(/^Q2 /);
      vi.advanceTimersByTime(arrives);
    }
    await pressKeys("ust the first", pressed);
    const field = screen.getByRole("textbox", { name: `Note for ${question}` });
    await expect.element(field).toHaveValue(note);
    expect(openRow()?.getAttribute("aria-label")?.startsWith(`${question} `)).toBe(true);
    await closeSaved(here, question);
  },
);

it.each(["1", "n"])(
  "opens the next question with %s when none is open, and acts only on the second press",
  async (key) => {
    setup();
    await using screen = await renderList();
    await act(() =>
      (screen.getByLabelText("Collaboration").first().element() as HTMLElement).focus(),
    );
    setPanelThreadScope("questions", { kind: "thread", thread: here });
    await expect.element(screen.getByRole("button", { name: /^Q1 / })).toBeVisible();
    await userEvent.keyboard(key);
    expect(openRow()?.getAttribute("aria-label")).toMatch(/^Q1 /);
    const option = screen.getByRole("radio", { name: /^Yes/ });
    await expect.element(option).toHaveFocus();
    expect(commands).not.toHaveBeenCalled();

    await userEvent.keyboard(key);
    if (key === "1")
      await vi.waitFor(() =>
        expect(commands).toHaveBeenCalledWith(
          expect.objectContaining({ answers: { Q1: { chosenOptionIds: ["yes"], notes: "" } } }),
        ),
      );
    else await vi.waitFor(() => expect(deferrals()).toHaveLength(1));
    await userEvent.keyboard("{Escape}");
    const writer = questionDraftWriter("env-1:thread-a");
    await vi.waitFor(() => expect(writer.state("Q1").unsaved).toBeNull());
  },
);

it.each(["20 per cent", "2 weeks", "nice idea"])(
  "keeps %j whole when it is typed with no question open",
  async (words) => {
    setup();
    await using screen = await renderList();
    await act(() => setPanelThreadScope("questions", { kind: "thread", thread: here }));
    await act(() =>
      (screen.getByLabelText("Collaboration").first().element() as HTMLElement).focus(),
    );
    await pressKeys(words);
    await expect.element(screen.getByRole("textbox", { name: "Note for Q1" })).toHaveValue(words);
    expect(deferrals()).toEqual([]);
    expect(screen.getByRole("radio", { checked: true }).elements()).toEqual([]);
    await closeSaved(here, "Q1");
  },
);

it("types into the note from the card's other controls, where N snoozes nothing", async () => {
  setup();
  askForText(here, "Q1");
  await using screen = await renderList();
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  await act(() => (screen.getByRole("checkbox").element() as HTMLElement).focus());
  await userEvent.keyboard("n");
  const field = screen.getByRole("textbox", { name: "Note for Q1" });
  await expect.element(field).toHaveFocus();
  await expect.element(field).toHaveValue("n");
  expect(deferrals()).toEqual([]);
  await closeSaved(here, "Q1");
});

it("offers Undo where the dismissed question stood, and Undo opens it again to be answered", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WaitingTool threadRef={here} active={false} onClose={() => {}} />
    </RegistryContext.Provider>,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  await screen.getByRole("button", { name: "Dismiss Q1" }).click();
  await act(() => closedRows.set(["Q1"]));
  const notice = screen.getByRole("status").filter({ hasText: "You dismissed Q1" });
  await expect.element(notice).toBeVisible();
  // Never the message box, where a second Enter would send what stands there.
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Collaboration");
  expect(notice.element().closest("li")?.querySelector("[data-waiting-row]")?.ariaLabel).toMatch(
    /^Q2 /,
  );

  // It stays put while the next one is read, so nothing moves under a click.
  await screen.getByRole("button", { name: /^Q2 Toast/ }).click();
  await expect.element(notice).toBeVisible();

  // Once the row below it has gone too, it stands last.
  await act(() => closedRows.set(["Q1", "Q2"]));
  await expect.element(notice).toBeVisible();

  // The filter's other threads have nothing to do with it.
  await act(() => setPanelThreadScope("questions", { kind: "thread", thread: elsewhere }));
  await expect.element(notice).not.toBeInTheDocument();
  // With nothing left in its own thread, it stands above the empty list.
  await act(() => {
    closedRows.set(["Q1", "Q2"]);
    setPanelThreadScope("questions", { kind: "thread", thread: here });
  });
  await expect.element(notice).toBeVisible();

  commands.mockClear();
  await notice.getByRole("button", { name: "Undo" }).click();
  expect(commands).toHaveBeenCalledWith({ threadId: here.threadId, id: "Q1", state: "open" });
  await act(() => closedRows.set(["Q2"]));
  await expect.element(notice).not.toBeInTheDocument();
  expect(openRow()?.getAttribute("aria-label")).toMatch(/^Q1 /);
  await expect.element(screen.getByRole("radio", { name: /^Yes/ })).toHaveFocus();
});

it.each([
  ["takes the keyboard once its question has loaded", "Loading…", false],
  ["takes the keyboard once the workspace holds it", "This question has closed.", false],
  ["leaves the keyboard alone when the user has gone on meanwhile", "Loading…", true],
])("a card opened to be answered %s", async (_name, until, goesOn) => {
  setup();
  const loaded = workspaces.get(here.threadId) as ThreadWorkspace;
  if (until === "Loading…") workspaces.delete(here.threadId);
  else workspaces.set(here.threadId, { ...loaded, questions: [] });
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  const openKey = "env-1:thread-a:questions:Q1";
  await act(() => {
    focusWaitingThread(here, here);
    focusOpenQuestionCard(here);
  });
  await expect.element(screen.getByText(until)).toBeVisible();
  // The key that led here may still be held.
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "F8", repeat: true, bubbles: true }),
  );
  if (goesOn) await userEvent.keyboard("x");
  workspaces.set(here.threadId, loaded);
  await act(() => useWaitingToolStore.setState({ openKey: null, focusThreadKey: null }));
  await act(() => useWaitingToolStore.setState({ openKey }));
  const option = screen.getByRole("radio", { name: /^Yes/ });
  await expect.element(option).toBeVisible();
  expect(document.activeElement === option.element()).toBe(!goesOn);
});

it("keeps the next question open when Enter is pressed twice to send", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  workspaces.delete(elsewhere.threadId);
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  await send(here, "Q1");
  // Its card is still loading as the second press arrives.
  await expect.element(screen.getByText("Loading…")).toBeVisible();
  await vi.waitFor(() => expect(document.activeElement).not.toBe(document.body));
  await userEvent.keyboard("{Enter}");
  expect(openRow()?.getAttribute("aria-label")).toMatch(/^Q3 /);
});

it("counts the answers not sent in every listed thread and steps through them, sending nothing", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  const next = screen.getByRole("button", { name: "2 answers not sent. Show the next one" });
  await expect.element(next).toHaveTextContent("2 not sent");
  await next.click();
  expect(openRow()?.getAttribute("aria-label")).toMatch(/^G1 /);
  await next.click();
  expect(openRow()?.getAttribute("aria-label")).toMatch(/^Q3 /);
  expect(screen.router?.state.location.pathname).toBe("/env-1/thread-a");

  // Already in its thread's message box, it only lacks Send, which is there.
  addQuestionAnswersToComposer(elsewhere, [
    threadQuestionAnswerRecord(elsewhere.threadId, {
      ...question("Q3", "Back off exponentially?"),
      answer: { chosenOptionIds: ["yes"], notes: "", submittedAt: null },
    })!,
  ]);
  await next.click();
  await next.click();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-b"));
  expect(commands).not.toHaveBeenCalled();
});

it("knows an answer on its way out from any message box, also with no question open", async () => {
  setup();
  await using screen = await render(
    <>
      <WaitingTool threadRef={here} active={false} onClose={() => {}} />
      <div data-chat-composer-stack="true" data-chat-composer-thread={scopedThreadKey(elsewhere)}>
        <button type="button">Send</button>
      </div>
    </>,
    { router: "/env-1/thread-a" },
  );
  const send = screen.getByRole("button", { name: "Send" });
  await expect.element(send).toBeVisible();
  expect(openRow()).toBeNull();
  expect(isSendingWaitingAnswer(send.element())).toBe(false);
  addQuestionAnswersToComposer(elsewhere, [
    threadQuestionAnswerRecord(elsewhere.threadId, {
      ...question("Q3", "Back off exponentially?"),
      answer: { chosenOptionIds: ["yes"], notes: "", submittedAt: null },
    })!,
  ]);
  expect(isSendingWaitingAnswer(send.element())).toBe(true);
});

it("counts one answer not sent, and says nothing of answers while none is drafted", async () => {
  const footer = (drafted: boolean) => (
    <UnsentAnswersFooter
      rows={[{ key: "Q1", itemKey: "Q1", threadKey: "t", drafted } as never]}
      openKey={null}
      onScreenKey={null}
      onShow={() => {}}
      onOpenThread={() => {}}
    />
  );
  await using screen = await render(footer(true));
  const next = screen.getByRole("button", { name: "1 answer not sent. Show the next one" });
  await expect.element(next).toHaveTextContent("1 not sent");
  await screen.rerender(footer(false));
  await expect.element(next).not.toBeInTheDocument();
  expect(screen.container.textContent).toBe("");
});

it("gives the keyboard to the answer's own message box, never to the thread left behind", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  const focusedOn: Array<string | undefined> = [];
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/$environmentId/$threadId",
        loader: ({ params }) => (params.threadId === "thread-b" ? arrived : undefined),
        component: () => (
          <>
            <div {...workspaceAreaProps("composer", 2)}>
              <button type="button">Attach files</button>
              <div
                role="textbox"
                aria-label="Reply"
                contentEditable
                suppressContentEditableWarning
                onFocus={() =>
                  focusedOn.push(
                    resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {})?.threadId,
                  )
                }
              >
                Text
              </div>
            </div>
            <WaitingTool threadRef={here} active={false} onClose={() => {}} />
          </>
        ),
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/env-1/thread-a"] }),
  });
  // router: false because this test's routes carry the thread, as the app's do.
  await using screen = await render(<RouterProvider router={router as never} />, { router: false });
  const stopFocus = startWorkspaceFocus();
  using _focus = { [Symbol.dispose]: stopFocus };
  // The control the area would return to if only the area were asked for.
  await screen.getByRole("button", { name: "Attach files" }).click();
  await screen.getByRole("button", { name: /^Q3 Back off exponentially/ }).click();
  await screen.getByRole("button", { name: "Add to message", exact: true }).click();
  await vi.waitFor(() => expect(router.state.status).toBe("pending"));
  // Still the first thread's message box: a key pressed now must not reach it.
  await userEvent.hover(screen.getByRole("button", { name: "Attach files" }));
  expect(focusedOn).toEqual([]);

  await act(() => arrive());
  await expect.element(screen.getByRole("textbox", { name: "Reply" })).toHaveFocus();
  expect(focusedOn).toEqual(["thread-b"]);
});

it("takes the notice about a waiting answer away once it was sent or taken back", () => {
  setup();
  using add = vi.spyOn(toastManager, "add");
  using close = vi.spyOn(toastManager, "close");
  const record = threadQuestionAnswerRecord(here.threadId, {
    ...question("Q1", "Keep the retry cap?"),
    answer: { chosenOptionIds: ["yes"], notes: "", submittedAt: null },
  })!;
  const notice = {
    title: "Q1's answer is in Retry toast's composer",
    description: "Next message.",
  };
  addQuestionAnswersToComposer(here, [record]);
  noticeQueuedAnswers(here, ["Q1"], notice);
  expect(add).toHaveBeenCalledTimes(1);
  useComposerDraftStore.getState().setPrompt(here, "More text");
  expect(close).not.toHaveBeenCalled();
  useComposerDraftStore.getState().clearComposerContent(here);
  expect(close).toHaveBeenCalledExactlyOnceWith(add.mock.results[0]!.value);

  // Beside the composer that shows the answer, the open list needs no notice.
  addQuestionAnswersToComposer(here, [record]);
  useToolSidebarStore.setState({ open: true, view: "questions" });
  noticeQueuedAnswers(here, ["Q1"], notice);
  expect(add).toHaveBeenCalledTimes(1);
});

it("keeps another thread's open row and tab when it opens that thread", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^Q4 Cap the delay/ }).click();
  await screen.getByRole("button", { name: "Show Q4 in chat" }).click();
  const reveal = vi.fn<(target: string) => boolean>(() => true);
  expect(servePendingQuestionReveal("env-1:thread-b", reveal)).toBe(true);
  expect(reveal.mock.calls.map(([target]) => target)).toEqual(["Q40"]);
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
  setPanelThreadScope("questions", { kind: "thread", thread: elsewhere });
  await using screen = await render(
    <div style={{ width: 280 }}>
      <WaitingTool threadRef={here} active={false} onClose={() => {}} />
    </div>,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: "Collaboration actions" }).click();
  await page.getByRole("menuitem", { name: "Refresh questions" }).click();
  expect(useComposerDraftStore.getState().getComposerDraft(elsewhere)?.prompt).toBeTruthy();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-b"));
});

it("names its keys above the button in a narrow panel, and beside it in a wide one", async () => {
  setup();
  setPanelThreadScope("questions", { kind: "thread", thread: here });
  const panel = (width: number) => (
    <div style={{ width, height: 600 }}>
      <WaitingTool threadRef={here} active={false} onClose={() => {}} />
    </div>
  );
  await using screen = await render(panel(280), { router: "/env-1/thread-a" });
  const keys = screen.getByText(/^J K move ·$/);
  const add = screen.getByRole("button", { name: /to message$/ }).last();
  await expect.element(keys).toBeVisible();
  const hint = keys.element().closest("p")!;
  const line = () => hint.getBoundingClientRect();
  const button = () => add.element().getBoundingClientRect();
  expect(hint.scrollWidth).toBeLessThanOrEqual(hint.clientWidth);
  expect(line().bottom).toBeLessThanOrEqual(button().top);
  await screen.rerender(panel(480));
  await vi.waitFor(() => expect(line().right).toBeLessThanOrEqual(button().left));
  expect(line().bottom).toBeGreaterThan(button().top);
});

it("opens the chosen thread when Answer queues its drafted answers", async () => {
  setup();
  setPanelThreadScope("questions", { kind: "thread", thread: elsewhere });
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: "Add 1 to message" }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-b"));
});

it("reports only the failure when Answer cannot save a drafted answer", async () => {
  setup();
  setPanelThreadScope("questions", { kind: "thread", thread: elsewhere });
  const writer = questionDraftWriter("env-1:thread-b");
  const saved = { chosenOptionIds: ["yes"], notes: "" };
  await writer.edit("Q3", saved, { notes: "Up to a minute" }, async () => null);
  // Answer sends the refused edit again; the server still refuses it.
  refusal.drafts = true;
  // The writer is module state, so a failed assertion must not leave Q3 failed for later tests.
  await using _saved = {
    [Symbol.asyncDispose]: async () => {
      refusal.drafts = false;
      await writer.edit("Q3", saved, {}, async () => workspaces.get("thread-b") as ThreadWorkspace);
    },
  };
  using toast = vi.spyOn(toastManager, "add");
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: "Add 1 to message" }).click();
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

it("says on its row what a question was answered, and when the message holds it", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  const design = workspaces.get("thread-c") as ThreadWorkspace;
  workspaces.set("thread-c", {
    ...design,
    questions: design.questions.map((entry) =>
      entry.id === "Q7" ? { ...entry, answer: null } : entry,
    ),
  });
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  const row = (ref: string) => screen.getByRole("button", { name: new RegExp(`^${ref} `) });
  await expect.element(row("Q3")).toHaveAccessibleName(/, drafted: Yes$/);
  await expect.element(row("Q1")).not.toHaveAccessibleName(/drafted|in message/);
  // One choice of the design is still to be made, so its row still waits.
  await expect.element(row("G1")).toHaveAccessibleName(/Settings page: 1 of 2 answered$/);

  const { questions } = workspaces.get("thread-b") as ThreadWorkspace;
  await act(() =>
    useComposerDraftStore
      .getState()
      .setArtifactAnswers(elsewhere, [threadQuestionAnswerRecord("thread-b", questions[0]!)!]),
  );
  await expect.element(row("Q3")).toHaveAccessibleName(/, in message: Yes$/);
  await expect.element(row("Q3").getByText("In message").first()).toBeInTheDocument();
});

it("adds each open draft to the message once, a note alone too, and none set aside", async () => {
  setup();
  const workspace = workspaces.get("thread-b") as ThreadWorkspace;
  const draft = { chosenOptionIds: [], notes: "Up to a minute", submittedAt: null };
  workspaces.set("thread-b", {
    ...workspace,
    questions: [
      { ...question("Q3", "Back off exponentially?"), answer: draft },
      { ...question("Q8", "Log each delay?"), state: "deferred", answer: draft },
    ],
  });
  await using screen = await render(tool(elsewhere), { router: "/env-1/thread-b" });
  await screen.getByRole("button", { name: "Add 1 to message" }).click();
  await expect.element(screen.getByRole("button", { name: "Add to message" })).toBeDisabled();
  const held = useComposerDraftStore.getState().getComposerDraft(elsewhere);
  expect(held?.waitingItems.map(({ key }) => key)).toEqual(["Q3"]);
  expect(held?.artifactAnswers).toEqual([]);
  await expect
    .element(screen.getByRole("button", { name: /^Q3 / }))
    .toHaveAccessibleName(/, in message: Note: Up to a minute$/);
});

it("steps past the folded Set aside rows with J", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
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

it("switches between tagged choices in the same open design group", async () => {
  setup();
  const focusChoice = (questionId: string) =>
    focusWaitingThread(designing, here, {
      tab: "questions",
      key: "env-1:thread-c:questions:G1",
      questionId,
    });
  focusChoice("Q6");
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  const choice = (number: number) =>
    screen.getByRole("button", { name: new RegExp(`^Choice ${number}:`) });
  await expect.element(choice(1)).toHaveAttribute("aria-current", "step");
  await act(() => focusChoice("Q7"));
  await expect.element(choice(2)).toHaveAttribute("aria-current", "step");
  await choice(1).click();
  await expect.element(choice(1)).toHaveAttribute("aria-current", "step");
  await act(() => focusChoice("Q7"));
  await expect.element(choice(2)).toHaveAttribute("aria-current", "step");
  const note = screen.getByRole("textbox");
  await userEvent.type(note, "Keep this draft");
  await screen.getByRole("button", { name: "All choices" }).click();
  await act(() => focusChoice("Q7"));
  await expect.element(screen.getByRole("textbox")).toHaveValue("Keep this draft");
  await vi.waitFor(() => expect(commands).toHaveBeenCalled());
  await screen.getByRole("button", { name: /^G1 Settings page layout/ }).click();
  expect(useWaitingToolStore.getState().openChoice).toBeNull();
});

it("shows a linked question that waits no more by itself, and opens no other in its place", async () => {
  setup();
  const workspace = workspaces.get("thread-b") as ThreadWorkspace;
  const link = (questionId: string) =>
    focusWaitingThread(elsewhere, here, {
      tab: "questions",
      key: `env-1:thread-b:questions:${questionId}`,
      questionId,
    });
  workspaces.set("thread-b", {
    ...workspace,
    questions: [
      ...workspace.questions,
      {
        ...question("Q1", "Which region?"),
        state: "answered",
        answeredBy: "user",
        answer: { chosenOptionIds: ["no"], notes: "Ask again later", submittedAt: null },
      },
    ],
  });
  link("Q1");
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  const past = screen.getByRole("region", { name: "Q1", exact: true });
  await expect
    .element(past.getByRole("status"))
    .toHaveTextContent("Q1 isn't waiting for you any more.");
  await expect.element(past.getByText("Ask again later").last()).toBeVisible();
  expect(document.querySelectorAll('[data-waiting-row][aria-expanded="true"]')).toHaveLength(0);
  await act(() => link("Q99"));
  await expect.element(screen.getByText("This question has closed.")).toBeVisible();
  expect(document.querySelectorAll('[data-waiting-row][aria-expanded="true"]')).toHaveLength(0);
});

it("says once where adding all put another thread's design answers", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  using toast = vi.spyOn(toastManager, "add");
  await using screen = await render(
    <WaitingTool threadRef={here} active={false} onClose={() => {}} />,
    { router: "/env-1/thread-a" },
  );
  await screen.getByRole("button", { name: /^G1 Settings page layout/ }).click();
  await screen.getByRole("button", { name: /message: G1$/ }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-c"));
  expect(toast.mock.calls).toEqual([
    [
      expect.objectContaining({
        type: "success",
        title: "2 responses in Settings page's composer",
      }),
    ],
  ]);
});

const quiet = { environmentId: ENV, threadId: "thread-d" as ThreadId };
const tool = (thread: typeof here, onClose = () => {}) => (
  <WaitingTool threadRef={thread} active={false} onClose={onClose} />
);
const expanded = () => document.querySelectorAll('[data-waiting-row][aria-expanded="true"]');

it("opens on the attached thread and widens to every thread from its filter", async () => {
  setup();
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  const filter = screen.getByRole("button", { name: "Show threads: This thread" });
  await expect.element(filter).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("Back off exponentially");
  await filter.click();
  await page.getByRole("menuitemradio", { name: "All threads" }).click();
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
});

it("puts a stopped thread above the questions and opens it", async () => {
  setup();
  requestRows.set([
    {
      key: "env-1:thread-b:request",
      thread: elsewhere,
      threadKey: "env-1:thread-b",
      threadTitle: "Webhook backoff",
      projectId: "project-1" as ProjectId,
      snoozedUntil: null,
      request: { kind: "approval", text: "Approve: npm publish", more: 0 },
    },
  ]);
  snoozes.set({});
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await using screen = await render(registryTool(here), { router: "/env-1/thread-a" });
  const stopped = screen.getByRole("button", { name: /^Approve: npm publish/ });
  await expect.element(stopped).toBeVisible();
  const rows = [...document.querySelectorAll("[data-waiting-row]")];
  expect(rows.indexOf(stopped.element())).toBe(0);
  await stopped.click();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env-1/thread-b"));
});

it("leads each thread in its filter and rows with the thread's symbol when it is loaded", async () => {
  setup();
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  const glyph = resolveThreadGlyph(elsewhere.threadId, 7);
  const symbol = `svg[aria-label="${glyph.colorName} ${glyph.name}"]`;
  await screen.getByRole("button", { name: "Show threads: This thread" }).click();
  const picked = page.getByRole("menuitemradio", { name: "Webhook backoff" });
  await expect.element(picked).toBeVisible();
  expect(picked.element().querySelector(symbol)).not.toBeNull();
  expect(
    page
      .getByRole("menuitemradio", { name: "Settings page" })
      .element()
      .querySelector("svg[aria-label]"),
  ).toBeNull();
  await picked.click();
  const row = screen.getByRole("button", { name: /^Q3 Back off/ });
  await expect.element(row).toBeVisible();
  expect(row.element().querySelector(symbol)).not.toBeNull();
  expect(
    screen
      .getByRole("button", { name: /^Show threads:/ })
      .element()
      .querySelector(symbol),
  ).not.toBeNull();
});

it("follows the attached thread, and keeps a picked thread or All threads", async () => {
  setup();
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  await screen.rerender(tool(elsewhere));
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
  expect(document.body.textContent).not.toContain("Keep the retry cap");
  setPanelThreadScope("questions", { kind: "thread", thread: here });
  await expect
    .element(screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("Back off exponentially");
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await screen.rerender(tool(here));
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }))
    .toBeVisible();
});

it("keeps the thread an opener named through a StrictMode mount", async () => {
  setup();
  focusWaitingThread(elsewhere, here);
  const onClose = vi.fn();
  await using screen = await render(<StrictMode>{tool(here, onClose)}</StrictMode>, {
    router: "/env-1/thread-a",
  });
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
  expect(document.body.textContent).not.toContain("Keep the retry cap");
  await screen.getByRole("tab", { name: /^Answers/ }).click();
  screen.container.querySelector<HTMLElement>('[aria-label="Collaboration"]')!.focus();
  await userEvent.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("keeps All threads when the tool moves from the side area to a tile", async () => {
  setup();
  const side = await render(tool(here), { router: "/env-1/thread-a" });
  await side.getByRole("button", { name: "Show threads: This thread" }).click();
  await page.getByRole("menuitemradio", { name: "All threads" }).click();
  await side.unmount();
  side.container.remove();
  await using tile = await render(tool(here), { router: "/env-1/thread-a" });
  await expect
    .element(tile.getByRole("button", { name: "Show threads: All threads" }))
    .toBeVisible();
  await expect.element(tile.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
});

it("leaves the other copy's scope when one of two copies closes", async () => {
  setup();
  const first = await render(tool(here), { router: "/env-1/thread-a" });
  await using second = await render(tool(here), { router: "/env-1/thread-a" });
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await first.unmount();
  first.container.remove();
  // The first container is gone, so the second is found from the page.
  expect(second.container.isConnected).toBe(true);
  await expect
    .element(page.getByRole("button", { name: "Show threads: All threads" }))
    .toBeVisible();
});

it("closes on Escape once a thread switch hides the open row", async () => {
  setup();
  const onClose = vi.fn();
  await using screen = await render(tool(here, onClose), { router: "/env-1/thread-a" });
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  await screen.rerender(tool(elsewhere, onClose));
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
  screen.container.querySelector<HTMLElement>('[aria-label="Collaboration"]')?.focus();
  await userEvent.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("expands no row when Show all threads widens an empty thread's list", async () => {
  setup();
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  await screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }).click();
  await screen.rerender(tool(quiet));
  await screen.getByRole("button", { name: "Show all threads" }).click();
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
  expect(expanded()).toHaveLength(0);
});

it("shows This thread with a way to every thread when nothing waits in it", async () => {
  setup();
  await using screen = await render(tool(quiet), { router: "/env-1/thread-d" });
  await expect
    .element(screen.getByRole("button", { name: "Show threads: This thread" }))
    .toBeVisible();
  // The badge counts the other threads' questions, so the panel must not say that none wait.
  await expect.element(screen.getByText("No questions in this thread")).toBeVisible();
  await expect.element(screen.getByText("3 other threads are waiting on you.")).toBeVisible();
  await screen.getByRole("button", { name: "Show all threads" }).click();
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
});

it("names the one other thread that has stopped, and claims nothing once it moves on", async () => {
  setup();
  requestRows.set([
    {
      key: "env-1:thread-b:request",
      thread: elsewhere,
      threadKey: "env-1:thread-b",
      threadTitle: "Webhook backoff",
      projectId: "project-1" as ProjectId,
      snoozedUntil: null,
      request: { kind: "approval", text: "Approve: npm publish", more: 0 },
    },
  ]);
  const later = "2999-01-01T00:00:00.000Z";
  snoozes.set({ [here.threadId]: later, [designing.threadId]: later });
  await using screen = await render(registryTool(quiet), { router: "/env-1/thread-d" });
  await expect.element(screen.getByText("1 other thread is waiting on you.")).toBeVisible();

  act(() => {
    requestRows.set([]);
    snoozes.set({
      [here.threadId]: later,
      [designing.threadId]: later,
      [elsewhere.threadId]: later,
    });
  });
  await expect.element(screen.getByText("No questions are waiting on you")).toBeVisible();
  await expect.element(screen.getByText(/other thread/)).not.toBeInTheDocument();
});

it("offers no Decisions tab, and opens Questions for a Decisions tab an older build stored", async () => {
  setup();
  // Older builds stored this tab; it is no longer a Collaboration tab.
  useWaitingToolStore.setState({ tab: "decisions" as never });
  await using screen = await render(tool(here), { router: "/env-1/thread-a" });
  await expect
    .element(screen.getByRole("tab", { name: /^Questions/ }))
    .toHaveAttribute("aria-selected", "true");
  expect(
    screen
      .getByRole("tablist", { name: "Collaboration tabs" })
      .getByRole("tab")
      .elements()
      .map((item) => item.textContent),
  ).not.toContainEqual(expect.stringContaining("Decisions"));
});

it("keeps tracked history available from all threads without a selected chat", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  cards.set([ENV]);
  useWaitingToolStore.setState({ tab: "answers" });
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WaitingTool threadRef={null} active={false} onClose={() => {}} />
    </RegistryContext.Provider>,
    { router: "/env-1/thread-a" },
  );
  await expect.element(screen.getByText("Tracked answer history")).toBeVisible();
});

it("keeps every tab and the chosen one whether or not any environment has waiting cards on", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  cards.set([], false);
  useWaitingToolStore.setState({ tab: "answers" });
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>{tool(here)}</RegistryContext.Provider>,
    { router: "/env-1/thread-a" },
  );
  const answers = screen.getByRole("tab", { name: /^Answers/ });
  const offNote = "Turn on agent questions for an environment";
  await expect.element(answers).toHaveAttribute("aria-selected", "true");
  expect(document.body.textContent).not.toContain(offNote);

  act(() => cards.set([]));
  await expect.element(screen.getByText(offNote, { exact: false })).toBeVisible();
  await expect.element(answers).toHaveAttribute("aria-selected", "true");
  expect(useWaitingToolStore.getState().tab).toBe("answers");

  act(() => cards.set([ENV]));
  await expect.element(answers).toHaveAttribute("aria-selected", "true");
  expect(document.body.textContent).not.toContain(offNote);
});

const registryTool = (thread: typeof here) => (
  <RegistryContext.Provider value={appAtomRegistry}>{tool(thread)}</RegistryContext.Provider>
);

it("leaves snoozed threads out of every thread's lists and counts until Show snoozed threads", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  snoozes.set({ [elsewhere.threadId]: "2999-01-01T00:00:00.000Z" });
  await using screen = await render(registryTool(here), { router: "/env-1/thread-a" });
  await expect
    .element(screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("Back off exponentially");
  await screen.getByRole("tab", { name: "Questions 3" }).click();
  act(() => useWaitingToolStore.setState({ showSnoozed: true }));
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
  await screen.getByRole("button", { name: "Show threads: All threads" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Show snoozed threads" }).click();
  await expect
    .element(screen.getByRole("button", { name: /^Q3 Back off/ }))
    .not.toBeInTheDocument();
});

it("offers snoozed threads' questions from an empty list when every waiting thread is snoozed", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  const later = "2999-01-01T00:00:00.000Z";
  snoozes.set({ [here.threadId]: later, [elsewhere.threadId]: later, [designing.threadId]: later });
  await using screen = await render(registryTool(here), { router: "/env-1/thread-a" });
  await expect.element(screen.getByText("No questions are waiting on you")).toBeVisible();
  await screen.getByRole("button", { name: "Show 5 in snoozed threads" }).click();
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
});

it("keeps a snoozed thread's rows when the filter names that thread", async () => {
  setup();
  snoozes.set({ [here.threadId]: "2999-01-01T00:00:00.000Z" });
  await using screen = await render(registryTool(here), { router: "/env-1/thread-a" });
  await expect
    .element(screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }))
    .toBeVisible();
});

it("returns a snoozed thread's rows to every thread's list when its snooze ends", async () => {
  setup();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  using _timers = fakeTimers({ now: new Date("2026-12-09T12:00:00.000Z") });
  snoozes.set({ [elsewhere.threadId]: "2026-12-09T12:05:00.000Z" });
  await using screen = await render(registryTool(here), { router: "/env-1/thread-a" });
  await expect
    .element(screen.getByRole("button", { name: /^Q1 Keep the retry cap/ }))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("Back off exponentially");
  act(() => void vi.advanceTimersByTime(5 * 60_000));
  await expect.element(screen.getByRole("button", { name: /^Q3 Back off/ })).toBeVisible();
});

const flagRow = (ref: string, state: "open" | "received"): WaitingToolRow => ({
  key: `${ENV}:${elsewhere.threadId}:flags:${ref}`,
  tab: "flags",
  thread: elsewhere,
  threadKey: `${ENV}:${elsewhere.threadId}`,
  threadTitle: "Webhook backoff",
  projectId: "project-1" as ProjectId,
  ref,
  itemKey: ref,
  title: `Reply ${ref}`,
  since: "2026-12-09T10:00:00.000Z",
  blocksThread: false,
  snoozedUntil: null,
  flagState: state,
});

/** thread-b's shell lists a full set of flags, F2 open; its workspace also holds the older F1. */
function setupFullFlags() {
  const settled = Array.from({ length: THREAD_FLAG_ROWS_LIMIT - 1 }, (_, index) =>
    flagRow(`F${index + 3}`, "received"),
  );
  flagRows.set([flagRow("F2", "open")], settled);
  cappedShells.set([
    {
      environmentId: ENV,
      id: elsewhere.threadId,
      title: "Webhook backoff",
      archivedAt: null,
      waitingFlags: Array.from({ length: THREAD_FLAG_ROWS_LIMIT }, (_, index) => ({
        ref: `F${index + 2}`,
        reason: "",
        state: "received",
        since: "2026-12-09T10:00:00.000Z",
      })),
    },
  ]);
  const older: ThreadFlag = {
    id: "F1",
    reason: "Reply F1, flagged first",
    source: { kind: "passage" },
    createdAt: "2026-12-08T10:00:00.000Z",
    runId: null,
  };
  const listed: ThreadFlag = { ...older, id: "F2", reason: "Reply F2" };
  workspaces.set("thread-b", { ...(workspaces.get("thread-b") as object), flags: [older, listed] });
}

it("reads a full thread's older flags, goal or none, only when asked, without counting them", async () => {
  setup();
  setupFullFlags();
  snoozes.set({});
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  useWaitingToolStore.setState({ tab: "flags" });
  await using screen = await render(registryTool(here), { router: "/env-1/thread-a" });
  const tabs = screen.getByRole("tab", { name: /^Flagged/ });
  await expect.element(tabs).toHaveAccessibleName(/Flagged 1/);
  await expect.element(screen.getByText("Older flags in Webhook backoff")).toBeVisible();
  expect(workspaceReads).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Show" }).click();
  const older = screen.getByRole("button", { name: /^F1 Reply F1, flagged first/ });
  await expect.element(older).toBeVisible();
  expect(screen.getByRole("button", { name: /^F2 Reply F2/ }).elements()).toHaveLength(1);
  await expect.element(tabs).toHaveAccessibleName(/Flagged 1/);

  await older.click();
  await expect.element(older).toHaveAttribute("aria-expanded", "true");
  workspaceReads.mockClear();
  await screen.getByRole("button", { name: "Got it F1" }).click();
  expect(workspaceReads).toHaveBeenCalled();
});

it("keeps a flag open under the fold after Got it, until the fold is closed", async () => {
  setup();
  flagRows.set([flagRow("F2", "open")], [flagRow("F3", "received")]);
  snoozes.set({});
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  useWaitingToolStore.setState({ tab: "flags" });
  await using screen = await render(registryTool(here), { router: "/env-1/thread-a" });
  await screen.getByRole("button", { name: /^F2 Reply F2/ }).click();
  await expect.element(screen.getByRole("button", { name: "Got it F2" })).toBeVisible();

  flagRows.set([], [flagRow("F2", "received"), flagRow("F3", "received")]);
  act(() => snoozes.set({}));
  const fold = screen.getByRole("button", { name: /^Received and dismissed/ });
  await expect.element(fold).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByRole("button", { name: "Got it F2" })).toBeVisible();

  await fold.click();
  await expect.element(fold).toHaveAttribute("aria-expanded", "false");
  expect(document.body.textContent).not.toContain("Got it F2");
});

it("keeps a snoozed full thread's older flags out of every thread's list until Show snoozed threads", async () => {
  setup();
  setupFullFlags();
  snoozes.set({ [elsewhere.threadId]: "2999-01-01T00:00:00.000Z" });
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  useWaitingToolStore.setState({ tab: "flags" });
  await using screen = await render(registryTool(here), { router: "/env-1/thread-a" });
  await expect.element(screen.getByText("Nothing is flagged for you")).toBeVisible();
  expect(document.body.textContent).not.toContain("Older flags in");
  act(() => useWaitingToolStore.setState({ showSnoozed: true }));
  await expect.element(screen.getByText("Older flags in Webhook backoff")).toBeVisible();
  expect(workspaceReads).not.toHaveBeenCalled();
});

const stoppedThread = (thread: typeof here, threadTitle: string, text: string) => ({
  key: `${thread.threadId}:request`,
  thread,
  threadKey: `${thread.environmentId}:${thread.threadId}`,
  threadTitle,
  projectId: "project-1" as ProjectId,
  snoozedUntil: null,
  request: { kind: "approval" as const, text, more: 0 },
});

it("labels what blocks a thread only while something in the list does not", async () => {
  setup();
  requestRows.set([
    stoppedThread(here, "Retry toast", "Approve: Run a script"),
    stoppedThread(elsewhere, "Webhook backoff", "Approve: Delete a branch"),
  ]);
  closedRows.set(["G1", "Q1", "Q2", "Q3", "Q4"]);
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await using screen = await render(
    <div style={{ width: 480, height: 600 }}>{registryTool(here)}</div>,
    { router: "/env-1/thread-a" },
  );
  const stopped = screen.getByRole("button", { name: /^Approve: Run a script.*blocks its thread/ });
  await expect.element(stopped).toBeVisible();
  const labels = () =>
    screen
      .getByText("Blocks thread")
      .elements()
      .filter((label) => label.checkVisibility()).length;
  expect(labels()).toBe(0);
  await act(() => closedRows.set(["G1", "Q2", "Q3", "Q4"]));
  await expect.element(screen.getByRole("button", { name: /^Q1 / })).toBeVisible();
  expect(labels()).toBe(2);
});

it("leaves a stopped thread's name the line it stands in, in a narrow panel", async () => {
  setup();
  const title = "Webhook backoff for slow receivers";
  requestRows.set([stoppedThread(elsewhere, title, "Approve: Run a script")]);
  projects.shown = [
    { id: "project-1", environmentId: ENV, title: "Checkout and payments service" },
  ];
  onTestFinished(() => void (projects.shown = []));
  snoozes.set({});
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  await using screen = await render(
    <div style={{ width: 300, height: 600 }}>{registryTool(here)}</div>,
    { router: "/env-1/thread-a" },
  );
  const row = screen.getByRole("button", { name: /^Approve: Run a script/ });
  await expect.element(row).toBeVisible();
  const line = row.element().getBoundingClientRect().width;
  expect(row.getByText(title).element().getBoundingClientRect().width).toBeGreaterThan(line * 0.45);
});

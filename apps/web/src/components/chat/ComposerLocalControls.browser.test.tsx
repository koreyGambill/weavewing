import { createMemoryHistory } from "@tanstack/react-router";
import { commentExchanges, type CommentView } from "@weave/client-runtime/comments";
import { executeAtomQuery } from "@weave/client-runtime/state/runtime";
import { scopeThreadRef, scopedThreadKey } from "@weave/client-runtime/environment";
import {
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  AuthStandardClientScopes,
  type Comment,
  type CommentEntry,
  CommentId,
  type DiffCommentTarget,
  ProjectId,
  ThreadId,
  THREAD_FLAG_ROWS_LIMIT,
  type DecisionList,
  type MessageFollowUp,
  type MessageFollowUpUpdateInput,
  MessageId,
  NodeId,
  ProviderSessionId,
  RuntimeRequestId,
  ScheduledTaskId,
  type ScheduledTaskSummary,
  type ScheduledTaskSummaryListResult,
  type ThreadFlag,
  type ThreadQuestion,
  type ThreadWorkspace,
  type ThreadFlagWaitingRow,
  type ThreadUpdateFlagInput,
  TurnItemId,
  WS_METHODS,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import {
  assistantCitationFromLocation,
  messageRevealFromLocation,
} from "~/lib/assistantCitationNavigation";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import { openCommentAtom } from "~/state/comments";
import { serverEnvironment } from "~/state/server";
import { environmentSession } from "~/state/session";
import { usePromptStashStore } from "~/promptStashStore";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { removeQuestionAnswerFromComposer } from "../questions/questionComposer";
import { useWaitingToolStore } from "../questions/waitingToolState";
import { openThreadInstructions } from "../decisions/decisionReveal";
import { ComposerLocalControls } from "./ComposerLocalControls";
import type { ThreadGoals } from "../initiative/GoalsStrip";
import {
  ENVIRONMENT_ID,
  answerRpc,
  answerStream,
  emitThreadShell,
  installFakeEnvironment,
  setFakeServerSettings,
  threadWithHistory,
  threadWithQuestion,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Goals come from the environment's group projection; a test that needs them sets them here.
const goalsFixture = vi.hoisted(() => ({ value: null as ThreadGoals | null }));
vi.mock(import("../initiative/GoalsStrip"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useThreadGoals: (ref) => {
      const real = actual.useThreadGoals(ref);
      return goalsFixture.value ?? real;
    },
  };
});

const commentFixture = vi.hoisted(() => ({ views: null as ReadonlyArray<CommentView> | null }));
vi.mock(import("~/state/comments"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useThreadCommentViews: (ref) => {
      const live = actual.useThreadCommentViews(ref);
      return ref === null ? live : (commentFixture.views ?? live);
    },
  };
});

// A subagent's approval comes from its own thread; a test that needs one sets it here.
const childApprovals = vi.hoisted(() => ({ value: null as unknown }));
vi.mock(import("~/state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    childThreadApprovalsAtom: (ref) =>
      (childApprovals.value as ReturnType<typeof actual.childThreadApprovalsAtom> | null) ??
      actual.childThreadApprovalsAtom(ref),
  };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const NO_DECISIONS: DecisionList = { decisions: [], scopes: [], replaced: [] };
const item = (kind: "question" | "task", ref: string) => ({
  kind,
  ref,
  key: ref,
  title: `Item ${ref}`,
  state: "open" as const,
});

// Here: a question, a task, and a decision and a record proposal that stay quiet. Another thread
// waits on three more.
const current: FakeThread = {
  ...threadWithHistory("local-current", 1),
  title: "Current thread",
  shell: {
    waitingCounts: { question: 1, task: 1, live: 2, liveQuestions: 1 },
    waiting: [item("question", "Q1"), item("task", "T1")],
    pendingDecisionCount: 1,
    recordDraftCount: 1,
  },
};
const busy: FakeThread = {
  ...threadWithHistory("local-busy", 1),
  title: "Busy thread",
  shell: {
    waitingCounts: { question: 2, task: 1, live: 3, liveQuestions: 2 },
    waiting: [item("question", "Q4"), item("question", "Q5"), item("task", "T9")],
    pendingDecisionCount: 2,
  },
};
const threadRef = scopeThreadRef(ENVIRONMENT_ID, current.id);
// The current thread with its task done.
const withoutTasks: NonNullable<FakeThread["shell"]> = {
  ...current.shell,
  waitingCounts: { question: 1, task: 0, live: 1, liveQuestions: 1 },
  waiting: [item("question", "Q1")],
};

async function mountApp(threadId = current.id) {
  setFakeServerSettings({ waitingCardsEnabled: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useToolSidebarStore.setState({ open: false, pinned: false, locked: null, maximized: false });
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}`] }),
  );
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false });
  return Object.assign(app, { router });
}

const questions = () => page.getByRole("button", { name: /^Questions:/ });
const tasks = () => page.getByRole("button", { name: /^Tasks:/ });
const decisions = () => page.getByRole("button", { name: /^Decisions/ });
const area = (name: string) => page.getByRole("region", { name });
// The buttons above the composer; the quick look's outlet stays mounted without them.
const ITEMS_ROW =
  '[data-composer-local-controls] [role="group"][aria-label="This thread\'s items"]';

it("updates an open question’s turn age when the next user prompt arrives", async () => {
  const dated = {
    ...current,
    shell: {
      ...current.shell,
      waiting: [{ ...item("question", "Q1"), since: "2026-03-17T19:12:29.000Z" }],
    },
  };
  using _environment = installFakeEnvironment([dated, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  let turns = 0;
  using _ages = answerRpc(WS_METHODS.threadUserTurnAges, () =>
    Effect.sync(() => ({ threads: [{ threadId: dated.id, turns: [turns] }] })),
  );
  await using _app = await mountApp();
  await questions().click();
  const popup = area("Questions in this thread");
  await expect.element(popup.getByText("This turn")).toBeVisible();
  const shell = {
    ...dated.shell,
    latestUserAuthoredMessageAt: DateTime.makeUnsafe("2026-03-17T19:13:00.000Z"),
    hasQueuedRun: true,
  };
  turns = 1;
  await emitThreadShell({ ...dated, shell });
  await expect.element(popup.getByText("1 turn ago")).toBeVisible();

  // The next queued run starts while a later prompt still owns the latest timestamp.
  turns = 2;
  await emitThreadShell({ ...dated, shell: { ...shell, activeRunId: dated.runs[0]!.id } });
  await expect.element(popup.getByText("2 turns ago")).toBeVisible();

  // A rewind retains the last run. Another rewind can change only the visible item count.
  turns = 1;
  const rewound = { ...shell, status: "rolled_back" as const, hasQueuedRun: false };
  await emitThreadShell({ ...dated, shell: rewound });
  await expect.element(popup.getByText("1 turn ago")).toBeVisible();
  turns = 0;
  await emitThreadShell({ ...dated, shell: { ...rewound, visibleItemCount: 0 } });
  await expect.element(popup.getByText("This turn")).toBeVisible();
});

it("counts only this thread's questions and tasks, leaving decisions and proposals quiet", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();

  await expect.element(page.getByRole("button", { name: "Questions: 1 question" })).toBeVisible();
  await expect.element(questions()).toHaveTextContent("Questions1");
  await expect.element(tasks()).toHaveAccessibleName("Tasks: 1 task");
  await expect.element(tasks()).toHaveTextContent("Tasks1");
  // A decision to confirm and a record proposal get no button and no count.
  await expect.element(decisions()).not.toBeInTheDocument();
  const row = page.getByRole("group", { name: "This thread's items" });
  expect(row.getByRole("button").elements()).toHaveLength(2);
  // Nothing from other threads, and no scope to choose.
  await expect.element(page.getByText("All threads")).not.toBeInTheDocument();
  await expect.element(page.getByText("This thread", { exact: true })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: /^Goals/ })).not.toBeInTheDocument();
});

it("switches the one open area between kinds without closing it or losing the draft", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  const stashId = "local-controls-stash";
  usePromptStashStore.getState().stashEntry({
    id: stashId,
    createdAt: "2026-01-01T00:00:00.000Z",
    prompt: "A saved prompt",
    attachments: [],
    files: [],
    droppedImageNames: [],
    records: [],
  });
  using _stash = {
    [Symbol.dispose]: () => usePromptStashStore.getState().takeEntry(stashId),
  };
  await using _app = await mountApp();
  act(() => useComposerDraftStore.getState().setPrompt(threadRef, "Keep this draft"));
  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("Keep this draft");

  await questions().click();
  await expect.element(questions()).toHaveAttribute("aria-expanded", "true");
  const questionArea = area("Questions in this thread");
  await expect.element(questionArea.getByRole("button", { name: "Q1: Item Q1" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "T1: Item T1" })).not.toBeInTheDocument();

  const stashButton = page
    .getByRole("group", { name: "This thread's items" })
    .getByRole("button", { name: "Stashed prompts: 1" });
  const stashMenu = page.getByRole("list", { name: "Stashed prompts" });
  await stashButton.click();
  await expect.element(questionArea).not.toBeInTheDocument();
  await expect.element(stashMenu).toBeVisible();
  expect(stashMenu.element().closest("[data-composer-banner-surface]")).toHaveAttribute(
    "data-composer-banner-surface",
    "detached",
  );
  await questions().click();
  await expect.element(stashMenu).not.toBeInTheDocument();
  await expect.element(questionArea).toBeVisible();

  await tasks().click();
  await expect.element(questions()).toHaveAttribute("aria-expanded", "false");
  await expect.element(questionArea).not.toBeInTheDocument();
  await expect
    .element(area("Tasks in this thread").getByRole("button", { name: "T1: Item T1" }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Q1: Item Q1" })).not.toBeInTheDocument();
  expect(document.querySelectorAll("[data-composer-local-area]")).toHaveLength(1);
  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("Keep this draft");

  // The selected button closes the area, and Escape closes it back onto its button.
  await tasks().click();
  await expect.element(area("Tasks in this thread")).not.toBeInTheDocument();
  await questions().click();
  await area("Questions in this thread").getByRole("button", { name: "Q1: Item Q1" }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(area("Questions in this thread")).not.toBeInTheDocument();
  expect(document.activeElement).toBe(questions().element());
  expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
    "Keep this draft",
  );
  await page.viewport(320, 760);
  await expect.element(stashButton).toBeVisible();
  await vi.waitFor(() =>
    expect(stashButton.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      window.innerWidth,
    ),
  );
  await stashButton.click();
  await stashMenu.getByRole("button", { name: "Delete stashed prompt" }).click();
  await expect.element(stashButton).not.toBeInTheDocument();
});

it("keeps only the buttons with something to show, and no row once nothing here waits", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();
  await expect.element(tasks()).toBeVisible();

  await emitThreadShell({ ...current, shell: withoutTasks });
  await expect.element(tasks()).not.toBeInTheDocument();
  await expect.element(questions()).toBeVisible();

  // A decision to confirm and a record proposal alone keep no row.
  await emitThreadShell({
    ...current,
    shell: { pendingDecisionCount: 1, recordDraftCount: 1 },
  });
  await expect.element(questions()).not.toBeInTheDocument();
  await expect.element(tasks()).not.toBeInTheDocument();
  await vi.waitFor(() => expect(document.querySelector(ITEMS_ROW)).toBeNull());
});

it("leaves record proposals to Context's Overrides, keeping the draft", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();
  act(() => useComposerDraftStore.getState().setPrompt(threadRef, "Keep this draft"));
  await expect.element(questions()).toBeVisible();
  await expect.element(decisions()).not.toBeInTheDocument();

  act(() => openThreadInstructions(threadRef));
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await expect
    .element(panel.getByRole("tab", { name: "Overrides" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(panel.getByRole("group", { name: "Overrides controls" })).toBeVisible();
  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("Keep this draft");
  // Questions and tasks keep their buttons beside the open panel.
  await expect.element(questions()).toHaveAccessibleName("Questions: 1 question");
  await expect.element(tasks()).toHaveAccessibleName("Tasks: 1 task");
});

it("keeps every button on screen and usable in a narrow composer", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();
  await page.viewport(320, 760);
  for (const button of [questions(), tasks()]) {
    await expect.element(button).toBeVisible();
    await vi.waitFor(() =>
      expect(button.element().getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth),
    );
  }
  await tasks().click();
  await expect.element(area("Tasks in this thread")).toBeVisible();
});

const answers = () => page.getByRole("button", { name: /^Answers:/ });
const goalsButton = () => page.getByRole("button", { name: "Goals: 1 goal", exact: true });

const marksButton = () => page.getByRole("button", { name: /^Marks:/ });
const mark = (
  id: string,
  extra: Partial<MessageFollowUp> = {},
  thread: FakeThread = current,
): MessageFollowUp => ({
  id,
  threadId: thread.id,
  threadTitle: thread.title,
  messageId: MessageId.make(`message-${id}`),
  todo: true,
  excerpt: `Mark ${id}`,
  flaggedAt: "2026-01-01T00:00:00.000Z",
  doneAt: null,
  ...extra,
});

// Every kind at once: a question, a ready and an owed answer, and a task. Its decision and record
// proposal add no button.
const everything: FakeThread = {
  ...current,
  shell: {
    ...current.shell,
    waitingCounts: { question: 1, task: 1, live: 2, liveQuestions: 1, answer: 1, owed: 1 },
    waitingAnswers: [
      { ref: "A1", title: "Ready answer", state: "answered" },
      { ref: "A2", title: "Owed answer", state: "owed" },
    ],
  },
};
const helping = {
  kind: "helping",
  goal: { id: "goal-1", name: "Ship the row" },
  initiative: { id: "initiative-1", name: "Composer" },
  lead: { environmentId: ENVIRONMENT_ID, threadId: busy.id },
} as unknown as ThreadGoals;

it("counts answers ready on Answers alone and lists them apart from questions", async () => {
  using _environment = installFakeEnvironment([everything, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();

  await expect.element(questions()).toHaveAccessibleName("Questions: 1 question");
  await expect.element(questions()).toHaveTextContent("Questions1");
  await expect.element(answers()).toHaveAccessibleName("Answers: 1 answer to read");
  await expect.element(answers()).toHaveTextContent("Answers1");
  const order = [...document.querySelectorAll(`${ITEMS_ROW} button`)];
  expect(order.map((button) => button.textContent?.replace(/\d+$/, ""))).toEqual([
    "Questions",
    "Answers",
    "Tasks",
  ]);

  await questions().click();
  await expect.element(area("Questions in this thread")).toBeVisible();
  await expect.element(page.getByText("Ready answer")).not.toBeInTheDocument();

  await answers().click();
  const answerArea = area("Answers in this thread");
  await expect.element(answerArea.getByText("Ready answer")).toBeVisible();
  // An owed answer waits on the agent, so it stays in Collaboration.
  await expect.element(answerArea.getByText("Owed answer")).not.toBeInTheDocument();
  await expect.element(answerArea.getByText("1 answer to read, 1 answer owed")).toBeVisible();
  await expect
    .element(answerArea.getByRole("button", { name: "Q1: Item Q1" }))
    .not.toBeInTheDocument();
});

it("points what each area leaves out to that kind's own view", async () => {
  // The design group lists two of four waiting questions. Its snoozed choice does not count.
  const capped: FakeThread = {
    ...current,
    shell: {
      ...current.shell,
      waiting: [
        { ...item("question", "Q1"), group: "G1" },
        { ...item("question", "Q2"), group: "G1" },
        { ...item("question", "Q3"), group: "G1", state: "deferred" },
        item("task", "T1"),
      ],
      waitingCounts: { question: 4, task: 2, live: 7, liveQuestions: 5 },
    },
  };
  using _environment = installFakeEnvironment([capped, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();

  await questions().click();
  const questionArea = area("Questions in this thread");
  await expect.element(questionArea.getByText("2 more not listed here. See them in")).toBeVisible();
  await expect
    .element(questionArea.getByRole("button", { name: "Questions", exact: true }))
    .toBeVisible();
  await expect
    .element(questionArea.getByRole("button", { name: "Marks", exact: true }))
    .not.toBeInTheDocument();

  await tasks().click();
  const taskArea = area("Tasks in this thread");
  await expect.element(taskArea.getByText("1 more not listed here. See them in")).toBeVisible();
  await expect.element(taskArea.getByRole("button", { name: "Tasks", exact: true })).toBeVisible();
  await expect
    .element(taskArea.getByRole("button", { name: "Questions", exact: true }))
    .not.toBeInTheDocument();
});

it("leaves snoozed and discussed items to Collaboration, below the composer", async () => {
  // A task keeps the row; the only question is snoozed and another task is being discussed.
  const snoozed: FakeThread = {
    ...current,
    shell: {
      waitingCounts: { question: 0, task: 1, discussing: 1, live: 3, liveQuestions: 1 },
      waiting: [
        { ...item("question", "Q1"), state: "deferred" },
        item("task", "T1"),
        { ...item("task", "T2"), state: "discussing" },
      ],
    },
  };
  using _environment = installFakeEnvironment([snoozed, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();

  await expect.element(tasks()).toHaveAccessibleName("Tasks: 1 task");
  await expect.element(questions()).not.toBeInTheDocument();
  await tasks().click();
  const taskArea = area("Tasks in this thread");
  await expect.element(taskArea.getByRole("button", { name: "T1: Item T1" })).toBeVisible();
  await expect
    .element(taskArea.getByRole("button", { name: "T2: Item T2" }))
    .not.toBeInTheDocument();
  await expect.element(taskArea.getByText("1 discussing")).toBeVisible();

  // Collaboration counts only what waits on the user, so the snoozed and discussed items leave it.
  const collaboration = page.getByRole("button", { name: "Collaboration quick look (1 waiting)" });
  await vi.waitFor(() => expect(collaboration.element().textContent).toBe("1"));
  await collaboration.click();
  // It opens in the quick look, in place of Tasks, and the panel keeps the history.
  const collaborationArea = area("Collaboration in this thread");
  await expect.element(collaborationArea).toBeVisible();
  await expect.element(area("Tasks in this thread")).not.toBeInTheDocument();
  await expect.element(collaboration).toHaveAttribute("aria-expanded", "true");
  await collaborationArea.getByRole("tab", { name: /Tasks/ }).click();
  await expect
    .element(collaborationArea.getByRole("button", { name: "T1: Item T1" }))
    .toBeVisible();
  await collaborationArea.getByRole("button", { name: "Open in panel" }).click();
  await vi.waitFor(() =>
    expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "questions" }),
  );
  expect(useWaitingToolStore.getState().tab).toBe("tasks");
  await expect
    .element(collaborationArea.getByRole("tab", { name: /Tasks/ }))
    .toHaveAttribute("aria-selected", "true");
});

it("clears the row once the thread is caught up, keeping Collaboration below", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();
  await expect.element(questions()).toBeVisible();

  // Everything left is snoozed or discussed.
  await emitThreadShell({
    ...current,
    shell: {
      waitingCounts: { question: 0, task: 0, discussing: 1, live: 2, liveQuestions: 1 },
      waiting: [
        { ...item("question", "Q1"), state: "deferred" },
        { ...item("task", "T1"), state: "discussing" },
      ],
    },
  });
  await vi.waitFor(() => expect(document.querySelector(ITEMS_ROW)).toBeNull());
  // The composer row's own control; the side area offers Collaboration too.
  const collaboration = () =>
    document.querySelector<HTMLElement>('[data-composer-row-item="collaboration"] button');
  await vi.waitFor(() => expect(collaboration()?.checkVisibility()).toBe(true));
  // Nothing waits, so the control keeps its icon and shows no zero.
  expect(collaboration()!.textContent).toBe("");
});

it("keeps a kind closed when its content leaves and comes back", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();

  await tasks().click();
  await expect.element(area("Tasks in this thread")).toBeVisible();
  await emitThreadShell({ ...current, shell: withoutTasks });
  await expect.element(tasks()).not.toBeInTheDocument();
  await emitThreadShell(current);
  await expect.element(tasks()).toHaveAttribute("aria-expanded", "false");
  expect(document.querySelector("[data-composer-local-area]")).toBeNull();
});

it("moves focus into each kind's list and closes on Escape from the list or the row", async () => {
  goalsFixture.value = helping;
  try {
    using _environment = installFakeEnvironment([current, busy]);
    using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
    await using _app = await mountApp();

    await tasks().click();
    await expect.element(page.getByRole("group", { name: "Tasks" })).toHaveFocus();
    await questions().click();
    await expect.element(page.getByRole("group", { name: "Questions" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(area("Questions in this thread")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(questions().element());

    await expect.element(goalsButton()).toBeVisible();
    expect(document.querySelector(ITEMS_ROW)?.contains(goalsButton().element())).toBe(true);
    await expect
      .element(page.getByRole("button", { name: "Goals", exact: true }))
      .not.toBeInTheDocument();
    goalsButton().element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(area("Arc goals")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(area("Arc goals")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(goalsButton().element());
  } finally {
    goalsFixture.value = null;
  }
});

it("fits all four pills and the navigation on one line in a 390 px window", async () => {
  using _environment = installFakeEnvironment([everything, busy], { messageBookmarks: true });
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  using _marks = answerRpc(WS_METHODS.messageFollowUpsList, () => Effect.succeed([mark("m1")]));
  await using _app = await mountApp();
  await page.viewport(390, 760);
  const buttons = [
    questions(),
    answers(),
    tasks(),
    marksButton(),
    ...["Previous prompt", "Next prompt", "Scroll to end"].map((name) =>
      page.getByRole("button", { name, exact: true }),
    ),
  ];
  for (const button of buttons) await expect.element(button).toBeVisible();
  await vi.waitFor(() => {
    const rects = buttons.map((button) => button.element().getBoundingClientRect());
    expect(new Set(rects.map((rect) => Math.round(rect.top))).size).toBe(1);
    for (const rect of rects) {
      expect(rect.right).toBeLessThanOrEqual(window.innerWidth);
      expect(rect.height).toBeGreaterThanOrEqual(24);
    }
  });
  // Labels give way to icon and count, and the names stay whole.
  await expect.element(answers()).toHaveAccessibleName("Answers: 1 answer to read");
  await expect.element(answers()).toHaveAttribute("title", "Answers");
  await answers().click();
  await expect.element(area("Answers in this thread")).toBeVisible();
  // The area opens above the row, so the buttons and the composer below stay on screen.
  await vi.waitFor(() => {
    const row = document.querySelector("[data-composer-local-controls]")!;
    const composer = page
      .getByTestId("composer-editor")
      .element()
      .closest('[data-slot="composer-shell"]')!
      .getBoundingClientRect();
    expect(row.contains(area("Answers in this thread").element())).toBe(true);
    expect(
      area("Answers in this thread").element().getBoundingClientRect().top,
    ).toBeGreaterThanOrEqual(0);
    expect(answers().element().getBoundingClientRect().bottom).toBeLessThanOrEqual(composer.top);
    expect(composer.bottom).toBeLessThanOrEqual(window.innerHeight);
  });
});

it("keeps Tasks and navigation when the composer asks the agent's question", async () => {
  const asking: FakeThread = {
    ...threadWithQuestion("local-current", "Which branch?"),
    title: "Current thread",
    shell: current.shell!,
  };
  using _environment = installFakeEnvironment([asking, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();

  await expect.element(page.getByText("Which branch?").first()).toBeVisible();
  await expect.element(questions()).not.toBeInTheDocument();
  await expect.element(tasks()).toBeVisible();
  await expect.element(page.getByRole("group", { name: "Timeline navigation" })).toBeVisible();
});

it("opens Collaboration on Answers with no question held open, so Escape closes it", async () => {
  using _environment = installFakeEnvironment([everything, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();

  await answers().click();
  await area("Answers in this thread").getByRole("button", { name: "Open in panel" }).click();
  const waiting = () =>
    document.querySelector<HTMLElement>('[aria-label="Collaboration"][tabindex]');
  await vi.waitFor(() => expect(waiting()).not.toBeNull());
  expect(useWaitingToolStore.getState().tab).toBe("answers");
  waiting()!.focus();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(waiting()).toBeNull());
});

it("opens omitted answers in Collaboration", async () => {
  // Three answers to read, but only one row listed.
  const capped: FakeThread = {
    ...everything,
    shell: {
      ...everything.shell,
      waitingCounts: { ...everything.shell!.waitingCounts!, answer: 3 },
    },
  };
  using _environment = installFakeEnvironment([capped, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();

  await answers().click();
  const answerArea = area("Answers in this thread");
  await expect.element(answerArea.getByText("2 more not listed here. See them in")).toBeVisible();
  await answerArea.getByRole("button", { name: "Answers", exact: true }).click();
  await vi.waitFor(() =>
    expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "questions" }),
  );
  expect(useRightPanelStore.getState().byThreadKey).toEqual({});
});

it("keeps the keyboard in the list after Got it closes an answer", async () => {
  const twoReady: FakeThread = {
    ...current,
    shell: {
      ...current.shell,
      waitingCounts: { ...current.shell!.waitingCounts!, answer: 2 },
      waitingAnswers: [
        { ref: "A1", title: "First answer", state: "answered" },
        { ref: "A3", title: "Second answer", state: "answered" },
      ],
    },
  };
  using _environment = installFakeEnvironment([twoReady, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  const reply = Deferred.makeUnsafe<void>();
  using _update = answerRpc(WS_METHODS.threadUpdateAsk, () =>
    Deferred.await(reply).pipe(
      Effect.as({
        id: "A1",
        question: "First answer?",
        askedInMessageId: "message-1",
        state: "closed",
        createdAt: "2026-01-01T00:00:00.000Z",
        closedAt: "2026-01-01T00:00:00.000Z",
        answers: [],
        followUps: [],
      }),
    ),
  );
  await using _app = await mountApp();

  await answers().click();
  await page.getByRole("button", { name: "Got it A1" }).click();
  // The shell may remove the settled row before the command reply arrives.
  await emitThreadShell({
    ...twoReady,
    shell: {
      ...twoReady.shell,
      waitingCounts: { ...twoReady.shell!.waitingCounts!, answer: 1 },
      waitingAnswers: twoReady.shell!.waitingAnswers!.slice(1),
    },
  });
  await expect.element(page.getByRole("button", { name: "Got it A1" })).not.toBeInTheDocument();
  Deferred.doneUnsafe(reply, Effect.void);
  await vi.waitFor(() =>
    expect(document.activeElement?.closest("[data-waiting-row]")?.textContent).toContain(
      "Second answer",
    ),
  );
});

it("steps aside for this thread's approval but not for a subagent's", async () => {
  const requestId = RuntimeRequestId.make("local-current-approval");
  const last = current.items.at(-1)!;
  const approving: FakeThread = {
    ...current,
    items: [
      ...current.items,
      {
        ...last,
        id: TurnItemId.make("local-current-approval-item"),
        ordinal: last.ordinal + 1,
        status: "waiting",
        type: "approval_request",
        requestId,
        requestKind: "command",
        prompt: "Allow pwd?",
      } as FakeThread["items"][number],
    ],
    runtimeRequests: [
      {
        id: requestId,
        nodeId: NodeId.make("local-current-node"),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: {
          type: "live",
          providerSessionId: ProviderSessionId.make("local-current-session"),
        },
        createdAt: last.startedAt!,
        resolvedAt: null,
      },
    ],
  };
  {
    using _environment = installFakeEnvironment([approving, busy]);
    using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
    await using _app = await mountApp();
    await expect.element(page.getByText("Allow pwd?").first()).toBeVisible();
    await expect.element(questions()).not.toBeInTheDocument();
  }

  childApprovals.value = Atom.make([
    {
      thread: { environmentId: ENVIRONMENT_ID, threadId: busy.id },
      title: "Busy thread",
      approval: {
        requestId: RuntimeRequestId.make("child-approval"),
        requestKind: "command",
        detail: "Run the compiler",
        createdAt: "2026-01-01T00:00:00.000Z",
        responseCapability: "live",
      },
      status: "waiting",
    },
  ]);
  try {
    using _environment = installFakeEnvironment([current, busy]);
    using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
    await using _app = await mountApp();
    await expect.element(page.getByText("Run the compiler")).toBeVisible();
    await expect.element(questions()).toBeVisible();
  } finally {
    childApprovals.value = null;
  }
});

it("lists active Marks above the composer, with Done and Snooze, and keeps snoozed ones in Marks", async () => {
  // Its own thread, so no earlier test's cached list stands in for this one.
  const marked: FakeThread = { ...threadWithHistory("local-marks", 1), title: "Marked thread" };
  const markedRef = scopeThreadRef(ENVIRONMENT_ID, marked.id);
  let marks = [
    mark("m1", {}, marked),
    mark("m2", {}, marked),
    mark("later", { remindAt: "2999-01-01T09:00:00.000Z" }, marked),
  ];
  const updates: MessageFollowUpUpdateInput[] = [];
  using _environment = installFakeEnvironment([marked, busy], {
    messageBookmarks: true,
    messageBookmarkReminders: true,
  });
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  using _list = answerRpc(WS_METHODS.messageFollowUpsList, () => Effect.sync(() => marks));
  // The agent's checklist, empty, so Marks has a thread view to show its own section in.
  using _checklist = answerRpc(WS_METHODS.threadListRead, () =>
    Effect.succeed([
      {
        threadId: marked.id,
        threadTitle: marked.title,
        revision: 1,
        items: [],
        summaryNotes: "",
        childPreamble: "",
      },
    ]),
  );
  using _update = answerRpc(
    WS_METHODS.messageFollowUpsUpdate,
    (input: MessageFollowUpUpdateInput) =>
      Effect.sync(() => {
        updates.push(input);
        marks = marks.flatMap((entry) => {
          if (entry.id !== input.bookmarkId) return [entry];
          if (input.action === "done") return [{ ...entry, doneAt: "2026-01-02T00:00:00.000Z" }];
          if (input.action === "reopen") return [{ ...entry, doneAt: null }];
          if (input.action !== "remind") return [entry];
          const { remindAt: _cleared, ...rest } = entry;
          return [input.remindAt === undefined ? rest : { ...rest, remindAt: input.remindAt }];
        });
        return null;
      }),
  );
  await using _app = await mountApp(marked.id);

  // Only the two active to-dos count; the snoozed one waits for its time.
  await expect.element(marksButton()).toHaveAccessibleName("Marks: 2 to-dos");
  await marksButton().click();
  const marksArea = area("Marks in this thread");
  await expect.element(marksArea.getByRole("group", { name: "Marks" })).toHaveFocus();
  await expect
    .element(marksArea.getByRole("button", { name: "Jump to mark: Mark m1" }))
    .toBeVisible();
  await expect.element(marksArea.getByText("Mark later")).not.toBeInTheDocument();

  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await marksArea.getByRole("button", { name: "Done: Mark m1" }).click();
  await expect.element(marksButton()).toHaveAccessibleName("Marks: 1 to-do");
  await undo.click();
  expect(updates.at(-1)).toMatchObject({ action: "reopen", bookmarkId: "m1" });
  await expect.element(marksButton()).toHaveAccessibleName("Marks: 2 to-dos");
  await expect.element(undo).not.toBeInTheDocument();
  await marksArea.getByRole("button", { name: "Snooze mark: Mark m1" }).click();
  await page.getByRole("menuitem", { name: /^Tomorrow/ }).click();
  await expect.element(marksButton()).toHaveAccessibleName("Marks: 1 to-do");
  await undo.click();
  expect(updates.at(-1)).toMatchObject({ action: "remind", bookmarkId: "m1" });
  expect(updates.at(-1)).not.toHaveProperty("remindAt");
  await expect.element(marksButton()).toHaveAccessibleName("Marks: 2 to-dos");
  await expect.element(undo).not.toBeInTheDocument();

  await marksArea.getByRole("button", { name: "Done: Mark m1" }).click();
  await expect.element(marksArea.getByText("Mark m1")).not.toBeInTheDocument();
  expect(updates.at(-1)).toMatchObject({ action: "done", bookmarkId: "m1" });
  await expect.element(marksButton()).toHaveAccessibleName("Marks: 1 to-do");

  await marksArea.getByRole("button", { name: "Snooze mark: Mark m2" }).click();
  await page.getByRole("menuitem", { name: /^Tomorrow/ }).click();
  expect(updates.at(-1)).toMatchObject({ action: "remind", bookmarkId: "m2" });
  expect(updates.at(-1)!.remindAt).toEqual(expect.any(String));
  // Caught up: no Marks button, and no row.
  await vi.waitFor(() => expect(document.querySelector(ITEMS_ROW)).toBeNull());

  // Marks keeps the snoozed ones, with when they come back and a way to bring one back now.
  await act(() => useThreadContextSidebarStore.getState().show("checklist", { thread: markedRef }));
  const tool = page.getByRole("region", { name: "Marks", exact: true }).first();
  await expect.element(tool.getByText("Mark later")).toBeVisible();
  await expect.element(tool.getByText(/^Snoozed until/).first()).toBeVisible();
  await tool.getByRole("button", { name: "Actions for Mark later" }).click();
  const before = updates.length;
  {
    using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.setSystemTime(Date.now() + 3 * 86400000);
    await page.getByRole("menuitem", { name: /^Tomorrow/ }).click();
    await expect.element(page.getByRole("menuitem", { name: "Unsnooze" })).not.toBeInTheDocument();
    expect(updates).toHaveLength(before);
  }
  await tool.getByRole("button", { name: "Actions for Mark later" }).click();
  await page.getByRole("menuitem", { name: "Unsnooze" }).click();
  expect(updates.at(-1)).toEqual({
    threadId: marked.id,
    messageId: "message-later",
    action: "remind",
    bookmarkId: "later",
  });
  await expect.element(marksButton()).toHaveAccessibleName("Marks: 1 to-do");
});

const flagRow = (
  ref: string,
  state: ThreadFlagWaitingRow["state"],
  reason = `Reply ${ref} ready to forward`,
): ThreadFlagWaitingRow => ({ ref, reason, state, since: "2026-01-01T00:00:00.000Z" });
const storedFlag = (row: ThreadFlagWaitingRow): ThreadFlag => ({
  id: row.ref,
  reason: row.reason,
  source: { kind: "passage" },
  createdAt: row.since,
  runId: null,
});
// Nothing here asks or tasks the user; an agent flagged one passage and the user got another.
const flagged: FakeThread = {
  ...threadWithHistory("local-flagged", 1),
  title: "Flagged thread",
  shell: { waitingFlags: [flagRow("F2", "open"), flagRow("F1", "received", "Earlier summary")] },
};

it("opens a thread with only flags on Flagged, with a quiet signal and the flag's own actions", async () => {
  const updates: Array<ThreadUpdateFlagInput> = [];
  using _environment = installFakeEnvironment([flagged]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  using _source = answerRpc(WS_METHODS.threadFlagSource, () =>
    Effect.succeed({
      flag: storedFlag(flagged.shell!.waitingFlags![0]!),
      text: "Thanks, the release ships Friday.",
      fromCopy: true,
    }),
  );
  using _update = answerRpc(WS_METHODS.threadUpdateFlag, (input: ThreadUpdateFlagInput) => {
    updates.push(input);
    return Effect.succeed({
      ...storedFlag(flagged.shell!.waitingFlags![0]!),
      receivedAt: "2026-01-02T00:00:00.000Z",
    });
  });
  await using _app = await mountApp(flagged.id);

  // A flag holds up no agent: no button above the composer and no number below it.
  const collaboration = page.getByRole("button", { name: "Collaboration quick look (1 flagged)" });
  await expect.element(collaboration).toBeVisible();
  expect(collaboration.element().textContent).toBe("");
  expect(document.querySelector(ITEMS_ROW)).toBeNull();

  await collaboration.click();
  const collaborationArea = area("Collaboration in this thread");
  await expect
    .element(collaborationArea.getByRole("tab", { name: /^Flagged\s*1$/ }))
    .toHaveAttribute("aria-selected", "true");
  await collaborationArea.getByRole("button", { name: /^F2 Reply F2 ready to forward/ }).click();
  await expect
    .element(collaborationArea.getByText("Thanks, the release ships Friday."))
    .toBeVisible();
  await collaborationArea.getByRole("button", { name: "Got it", exact: true }).click();
  await vi.waitFor(() =>
    expect(updates).toEqual([{ threadId: flagged.id, id: "F2", action: "receive" }]),
  );
  await expect
    .element(collaborationArea.getByRole("button", { name: /Received and dismissed/ }))
    .toBeVisible();

  await collaborationArea.getByRole("button", { name: "Open in panel" }).click();
  await vi.waitFor(() =>
    expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "questions" }),
  );
  expect(useWaitingToolStore.getState().tab).toBe("flags");
});

it("offers a full flag list's older flags instead of calling Flagged empty", async () => {
  const full: FakeThread = {
    ...flagged,
    shell: {
      waitingFlags: Array.from({ length: THREAD_FLAG_ROWS_LIMIT }, (_, index) =>
        flagRow(`F${index + 1}`, "received"),
      ),
    },
  };
  using _environment = installFakeEnvironment([full]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp(full.id);

  // Nothing is open, so the control stays plain and Collaboration opens on Questions.
  const collaboration = () =>
    document.querySelector<HTMLElement>('[data-composer-row-item="collaboration"] button');
  await vi.waitFor(() =>
    expect(collaboration()?.getAttribute("aria-label")).toBe("Collaboration quick look"),
  );
  await userEvent.click(collaboration()!);
  const collaborationArea = area("Collaboration in this thread");
  await collaborationArea.getByRole("tab", { name: /^Flagged/ }).click();
  await expect.element(collaborationArea.getByText("Nothing is flagged")).not.toBeInTheDocument();
  await collaborationArea
    .getByRole("button", { name: `Received and dismissed ${THREAD_FLAG_ROWS_LIMIT}` })
    .click();
  await expect.element(collaborationArea.getByText("Older flags in Flagged thread")).toBeVisible();
  await expect
    .element(collaborationArea.getByRole("button", { name: "Show", exact: true }))
    .toBeVisible();
});

it("keeps a thread's side chats under Agents' Related tab, apart from its agent counts", async () => {
  const parent: FakeThread = { ...threadWithHistory("local-parent", 1), title: "Parent thread" };
  const side: FakeThread = {
    ...threadWithHistory("local-side", 1),
    title: "Side question",
    sideChatOf: parent.id,
  };
  using _environment = installFakeEnvironment([parent, side]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  using _panels = {
    [Symbol.dispose]: () => useRightPanelStore.getState().removeThread(parentRef),
  };
  await using _app = await mountApp(parent.id);

  // No agent was delegated, so Agents shows no count but stays reachable.
  const agents = page.getByRole("button", { name: "Agents: related chats" });
  await expect.element(agents).toBeVisible();
  await agents.click();
  const agentsArea = area("Agents in this thread");
  await expect
    .element(agentsArea.getByRole("tab", { name: "Related" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(agentsArea.getByRole("tab", { name: /^Running\s*0$/ })).toBeVisible();
  await agentsArea.getByRole("button", { name: /Side question/ }).click();
  // The side chat opens in a tile beside the chat, showing its own conversation.
  await expect.element(page.getByText(/^Answer 0 for local-side/)).toBeVisible();
});

it("keeps prompt navigation and the draft usable while a quick look is expanded", async () => {
  const long = { ...current, ...threadWithHistory("local-current", 20) };
  using _environment = installFakeEnvironment([long, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();
  await expect.element(questions()).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  act(() => useComposerDraftStore.getState().setPrompt(threadRef, "Keep this draft"));
  await questions().click();
  const questionArea = area("Questions in this thread");
  const previous = page.getByRole("button", { name: "Previous prompt" });
  const next = page.getByRole("button", { name: "Next prompt" });
  const end = page.getByRole("button", { name: "Scroll to end" });
  const initialButtonTop = end.element().getBoundingClientRect().top;
  await questionArea.getByRole("button", { name: "Expand" }).click();
  await expect.element(questionArea.getByRole("button", { name: "Restore" })).toBeVisible();
  const canvas = document.querySelector<HTMLElement>("[data-chat-canvas]")!;
  await vi.waitFor(() => {
    const rect = questionArea.element().getBoundingClientRect();
    expect(rect.bottom).toBeLessThanOrEqual(end.element().getBoundingClientRect().top);
    expect(rect.top).toBeGreaterThanOrEqual(canvas.getBoundingClientRect().top);
    expect(end.element().getBoundingClientRect().top).toBeCloseTo(initialButtonTop, 0);
  });

  const scroller = document.querySelector<HTMLElement>(".messages-timeline-scroll")!;
  await vi.waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(0));
  const before = scroller.scrollTop;
  await editor.click();
  await expect.element(previous).toHaveAttribute("aria-disabled", "false");
  await previous.click();
  const promptAtTop = () =>
    [...scroller.querySelectorAll<HTMLElement>('[data-message-role="user"]')].find((row) => {
      const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      return top >= 0 && top < 60;
    })?.dataset.messageId;
  await vi.waitFor(() => {
    expect(scroller.scrollTop).toBeLessThan(before);
    expect(promptAtTop()).toBeDefined();
  });
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveTextContent("Keep this draft");
  await expect.element(questionArea).toBeVisible();
  const previousId = promptAtTop();
  const afterPrevious = scroller.scrollTop;
  await expect.element(next).toHaveAttribute("aria-disabled", "false");
  await next.click();
  await vi.waitFor(() => {
    expect(scroller.scrollTop).toBeGreaterThan(afterPrevious);
    expect(
      promptAtTop() !== undefined ||
        scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1,
    ).toBe(true);
    expect(promptAtTop()).not.toBe(previousId);
  });
  await previous.click();
  await expect.element(end).toHaveAttribute("aria-disabled", "false");
  await end.click();
  await expect.element(end).toHaveAttribute("aria-disabled", "true");
  await expect.element(next).toHaveAttribute("aria-disabled", "true");
  expect(document.querySelector("[data-scroll-to-end]")).toBeNull();
  await expect.element(questionArea).toBeVisible();
  await expect.element(editor).toHaveFocus();
  await questionArea.getByRole("button", { name: "Restore" }).click();
  await expect.element(questionArea.getByRole("button", { name: "Expand" })).toBeVisible();
});

it.each([
  ["questions", questions, "Questions in this thread"],
  ["tasks", tasks, "Tasks in this thread"],
] as const)("opens %s in the Collaboration panel on its own tab", async (tab, button, name) => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();
  await button().click();
  await area(name).getByRole("button", { name: "Open in panel" }).click();
  await vi.waitFor(() =>
    expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "questions" }),
  );
  expect(useWaitingToolStore.getState().tab).toBe(tab);
  // The panel, not a tile beside the chat.
  expect(useRightPanelStore.getState().byThreadKey).toEqual({});
});

it.each([
  ["closes an unpinned", false],
  ["keeps a pinned", true],
] as const)(
  "opens the panel beside the quick look, then %s quick look on a click in the panel",
  async (_case, pinned) => {
    using _environment = installFakeEnvironment([current, busy]);
    using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
    await using _app = await mountApp();
    await tasks().click();
    const quickLook = area("Tasks in this thread");
    if (pinned) await quickLook.getByRole("button", { name: "Pin" }).click();
    await quickLook.getByRole("button", { name: "Open in panel" }).click();
    const panel = page.getByRole("complementary", { name: "Side panel" });
    await expect
      .element(panel.getByRole("tab", { name: /^Tasks/ }))
      .toHaveAttribute("aria-selected", "true");
    // Both show the task until the next click elsewhere.
    const quickLookTask = quickLook.getByRole("button", { name: "T1: Item T1" });
    await expect.element(quickLookTask).toBeVisible();
    await expect.element(panel.getByText("Item T1").first()).toBeVisible();
    await expect
      .element(quickLook.getByRole("button", { name: pinned ? "Unpin" : "Pin" }))
      .toBeVisible();

    await panel.getByText("Item T1").first().click();
    if (pinned) await expect.element(quickLookTask).toBeVisible();
    else await expect.element(quickLook).not.toBeInTheDocument();
  },
);

it("counts every Collaboration tab, zero included, and adds history only on request", async () => {
  const withHistory: FakeThread = {
    ...current,
    shell: {
      ...current.shell,
      waiting: [
        item("question", "Q1"),
        { ...item("question", "Q2"), state: "settled" },
        { ...item("question", "Q3"), state: "deferred" },
        item("task", "T1"),
      ],
    },
  };
  using _environment = installFakeEnvironment([withHistory, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();
  const collaboration = page.getByRole("button", { name: /^Collaboration quick look \(/ });
  await collaboration.click();
  const collaborationArea = area("Collaboration in this thread");
  for (const name of [/^Questions\s*1$/, /^Answers\s*0$/, /^Tasks\s*1$/, /^Flagged\s*0$/])
    await expect.element(collaborationArea.getByRole("tab", { name })).toBeVisible();
  await expect.element(collaborationArea.getByText("Item Q2")).not.toBeInTheDocument();

  const historyToggle = collaborationArea.getByRole("button", { name: "History" });
  const tabs = collaborationArea.getByRole("tablist", { name: "Collaboration views" });
  expect(tabs.element().parentElement?.contains(historyToggle.element())).toBe(true);
  await expect.element(historyToggle).toHaveAttribute("aria-pressed", "false");
  await historyToggle.click();
  await expect.element(historyToggle).toHaveAttribute("aria-pressed", "true");
  const earlier = collaborationArea.getByRole("region", { name: "Earlier questions" });
  await expect.element(earlier.getByText("Item Q2")).toBeVisible();
  await expect.element(earlier.getByText(/^Answered/)).toBeVisible();
  await expect.element(earlier.getByText(/^Snoozed/)).toBeVisible();
  // History never adds to what waits.
  await expect
    .element(collaborationArea.getByRole("tab", { name: /^Questions\s*1$/ }))
    .toBeVisible();

  // The choice belongs to this thread and outlasts closing the quick look.
  await collaborationArea.getByRole("button", { name: "Close Collaboration" }).click();
  await collaboration.click();
  await expect
    .element(area("Collaboration in this thread").getByRole("button", { name: "History" }))
    .toHaveAttribute("aria-pressed", "true");
  historyToggle.element().focus();
  await userEvent.keyboard(" ");
  await expect.element(historyToggle).toHaveAttribute("aria-pressed", "false");
});

it("shows earlier questions from the workspace after the last waiting row leaves", async () => {
  const thread = threadWithHistory("history-only", 1);
  const at = "2026-03-17T19:12:28.000Z";
  const workspace: ThreadWorkspace = {
    threadId: thread.id,
    revision: 1,
    questions: [
      {
        id: "Q1",
        prompt: "Which build should ship?",
        options: [],
        recommendedOptionIds: [],
        multiSelect: false,
        state: "answered",
        createdAt: at,
        closedAt: at,
        answer: { chosenOptionIds: [], notes: "The latest build", submittedAt: at },
        answeredBy: "user",
        replacedBy: null,
      },
      {
        id: "Q2",
        prompt: "Should we wait?",
        options: [],
        recommendedOptionIds: [],
        multiSelect: false,
        state: "withdrawn",
        createdAt: at,
        closedAt: at,
        answer: null,
        answeredBy: null,
        replacedBy: null,
      },
    ],
    items: [],
    artifacts: [],
    summaryNotes: "",
    childPreamble: "",
    updatedAt: at,
  };
  using _environment = installFakeEnvironment([thread]);
  let unavailable = true;
  using _workspace = answerRpc(WS_METHODS.threadWorkspaceGet, () =>
    unavailable ? Effect.fail("Workspace unavailable") : Effect.succeed(workspace),
  );
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp(thread.id);
  const composer = page.getByTestId("composer-editor");
  await expect.element(composer).toBeVisible();
  const stack = page.elementLocator(
    composer.element().closest<HTMLElement>("[data-chat-composer-stack]")!,
  );
  const opener = stack.getByRole("button", { name: "Collaboration quick look", exact: true });
  await expect.element(opener).toBeVisible();
  await opener.click();
  const popup = area("Collaboration in this thread");
  const history = popup.getByRole("button", { name: "History" });
  await expect.element(history).toBeVisible();
  await history.click();
  const earlier = popup.getByRole("region", { name: "Earlier questions" });
  await expect.element(earlier.getByText("Could not load earlier questions.")).toBeVisible();
  unavailable = false;
  await earlier.getByRole("button", { name: "Retry" }).click();
  await expect.element(earlier.getByText("Which build should ship?")).toBeVisible();
  await expect.element(earlier.getByText("Answered")).toBeVisible();
  await expect.element(earlier.getByText("Withdrawn")).toBeVisible();
  await expect.element(earlier.getByRole("heading")).toHaveTextContent("Earlier (2)");
  await expect.element(popup.getByRole("tab", { name: /^Questions\s*0$/ })).toBeVisible();
});

it("offers picked answers until a message takes them, and marks those one left without", async () => {
  const at = "2026-03-17T19:12:28.000Z";
  const question = (id: string, prompt: string, label: string): ThreadQuestion => ({
    id,
    prompt,
    options: [{ id: "pick", label, description: "" }],
    recommendedOptionIds: [],
    multiSelect: false,
    state: "open",
    createdAt: at,
    closedAt: null,
    answer: { chosenOptionIds: ["pick"], notes: "", submittedAt: null },
    answeredBy: null,
    replacedBy: null,
  });
  const workspace: ThreadWorkspace = {
    threadId: current.id,
    revision: 1,
    questions: [
      question("Q1", "How should shipping be charged?", "Flat fee"),
      question("Q2", "Should the door be open?", "Open"),
    ],
    items: [],
    artifacts: [],
    summaryNotes: "",
    childPreamble: "",
    updatedAt: at,
  };
  using _environment = installFakeEnvironment([current, busy]);
  using _workspace = answerRpc(WS_METHODS.threadWorkspaceGet, () => Effect.succeed(workspace));
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();
  const row = page.getByRole("group", { name: "This thread's items" });
  const add = row.getByRole("button", { name: /^Add \d to message$/ });

  await row.getByRole("button", { name: "Add 2 to message" }).click();
  await expect.element(add).not.toBeInTheDocument();
  // Taken out before it was sent, the answer waits again.
  act(() => removeQuestionAnswerFromComposer(threadRef, "Q2"));
  await expect.element(add).toHaveAccessibleName("Add 1 to message");
  await expect.element(add).not.toHaveAccessibleDescription();

  await page.getByRole("button", { name: "Submit message" }).click();
  // The workspace still calls both drafts: Q1 is on its way, and Q2 was left out.
  await expect
    .element(add)
    .toHaveAccessibleDescription("Your last message went out without an answer you picked");
  await expect.element(add).toHaveAccessibleName("Add 1 to message");
  await questions().click();
  await expect
    .element(area("Questions in this thread").getByRole("button", { name: "Add 1 to message" }))
    .toBeVisible();
});

it("keeps a pinned quick look through leaving the thread and coming back", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using app = await mountApp();
  const press = async (button: ReturnType<typeof page.getByRole>) => {
    await expect.element(button).toBeVisible();
    await act(() => (button.element() as HTMLButtonElement).click());
  };
  await press(tasks());
  await press(area("Tasks in this thread").getByRole("button", { name: "Pin" }));
  await act(() => app.router.navigate({ href: `/${ENVIRONMENT_ID}/${busy.id}` }));
  await expect.element(area("Tasks in this thread")).not.toBeInTheDocument();
  await act(() => app.router.navigate({ href: `/${ENVIRONMENT_ID}/${current.id}` }));
  await expect.element(area("Tasks in this thread")).toBeVisible();
  await expect
    .element(area("Tasks in this thread").getByRole("button", { name: "Unpin" }))
    .toBeVisible();

  // Unpinned, leaving the thread closes it.
  await press(area("Tasks in this thread").getByRole("button", { name: "Unpin" }));
  await act(() => app.router.navigate({ href: `/${ENVIRONMENT_ID}/${busy.id}` }));
  // The app keeps the last conversation, hidden, until the next one is drawn. Coming back before
  // that would not have left it.
  await vi.waitFor(() => expect(document.querySelector("[data-composer-local-area]")).toBeNull());
  await act(() => app.router.navigate({ href: `/${ENVIRONMENT_ID}/${current.id}` }));
  await expect.element(tasks()).toBeVisible();
  await new Promise<void>((resolve) => {
    const check = () => {
      if (document.querySelector("[data-composer-local-area]") !== null) return;
      observer.disconnect();
      resolve();
    };
    const observer = new MutationObserver(check);
    onTestFinished(() => observer.disconnect());
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: ["data-composer-local-area"],
    });
    check();
  });
  expect(document.querySelector("[data-composer-local-area]")).toBeNull();
});

it("reveals an older server prompt outside the loaded timeline window", async () => {
  const thread = threadWithHistory("prompt-index-test", 1);
  const older = MessageId.make("unloaded-user-prompt");
  using _environment = installFakeEnvironment([thread]);
  using _turns = answerRpc(WS_METHODS.threadUserTurnsGet, () =>
    Effect.succeed({
      turns: [
        {
          messageId: older,
          createdAt: "2026-01-01T00:00:00.000Z",
          text: "Earlier prompt",
          replyText: null,
        },
        {
          messageId: MessageId.make("prompt-index-test-user-0"),
          createdAt: "2026-03-17T00:00:00.000Z",
          text: "Loaded prompt",
          replyText: null,
        },
      ],
    }),
  );
  await using app = await mountApp(thread.id);
  const previous = page.getByRole("button", { name: "Previous prompt" });
  await expect.element(previous).toHaveAttribute("aria-disabled", "false");
  await previous.click();
  await vi.waitFor(() =>
    expect(messageRevealFromLocation(app.router.state.location.href)).toEqual({
      threadId: thread.id,
      messageId: older,
    }),
  );
});

type EntryDraft = Omit<CommentEntry, "commentId" | "threadId" | "updatedAt">;
const revisedView = (
  number: number,
  revisedAt: string,
  anchor: Comment["anchor"],
  entries: ReadonlyArray<EntryDraft>,
): CommentView => {
  const id = CommentId.make(`C${500 + number}`);
  return {
    number,
    exchanges: commentExchanges(
      entries.map((entry) => ({
        ...entry,
        commentId: id,
        threadId: current.id,
        updatedAt: entry.createdAt,
      })),
    ),
    comment: {
      id,
      threadId: current.id,
      anchor,
      state: "open",
      check: { state: "revised", forkThreadId: null, updatedAt: revisedAt },
      note: null,
      revisedAt,
      createdAt: "2026-12-18T09:00:00.000Z",
      updatedAt: revisedAt,
    },
  };
};
const diffAnchor = (target: DiffCommentTarget, path: string): Comment["anchor"] => ({
  kind: "diff",
  target,
  path,
  side: "new",
  start: 3,
  end: 5,
  lines: "const retries = 3;",
  before: "",
  after: "",
});
const asked = (ordinal: number, kind: "question" | "reply", text: string): EntryDraft => ({
  ordinal,
  kind,
  author: { kind: "user" },
  depth: "short",
  status: "complete",
  text,
  createdAt: "2026-12-18T09:00:00.000Z",
});
/** A quick answer, or the check's revision written at `revisedAt`. */
const answered = (
  ordinal: number,
  answers: number,
  text: string,
  revisedAt?: string,
  supersedes?: number,
): EntryDraft => ({
  ordinal,
  kind: "answer",
  answers,
  ...(supersedes === undefined ? {} : { supersedes }),
  author:
    revisedAt === undefined
      ? { kind: "quick", model: "fast" }
      : { kind: "check", threadId: ThreadId.make("check-fork") },
  depth: "short",
  status: "complete",
  text,
  createdAt: revisedAt ?? "2026-12-18T09:00:00.000Z",
});

it("shows each revised answer in Updates and clears only the one marked read", async () => {
  const pullRequest = {
    type: "pullRequest",
    projectId: ProjectId.make("project-a"),
    repository: "example/widgets",
    number: 12,
    headSha: "abc123",
  } as const;
  using _environment = installFakeEnvironment([current, busy]);
  commentFixture.views = [
    // The question was revised; a later reply has its own quick answer.
    revisedView(
      1,
      "2026-12-18T10:00:00.000Z",
      diffAnchor({ type: "workspace", scope: "branch" }, "src/retry.ts"),
      [
        asked(0, "question", "Why three retries?"),
        answered(1, 0, "Because the old client did."),
        answered(2, 0, "The server caps retries at three.", "2026-12-18T10:00:00.000Z", 1),
        asked(3, "reply", "Can it be configured?"),
        answered(4, 3, "Not without a restart."),
      ],
    ),
    // Both exchanges were revised; the newest revision rewrote the reply's answer.
    revisedView(2, "2026-12-18T12:00:00.000Z", diffAnchor(pullRequest, "lib/queue.ts"), [
      asked(0, "question", "Is this queue ordered?"),
      answered(1, 0, "Yes.", "2026-12-18T11:00:00.000Z"),
      asked(2, "reply", "Even across workers?"),
      answered(3, 2, "Yes, across workers too."),
      answered(4, 2, "Only within one worker; workers race.", "2026-12-18T12:00:00.000Z", 3),
    ]),
    // The revision arrived before its answer entry.
    revisedView(
      3,
      "2026-12-18T09:30:00.000Z",
      diffAnchor({ type: "workspace", scope: "branch" }, "src/cache.ts"),
      [asked(0, "question", "Does this cache expire?")],
    ),
  ];
  const openDiff = vi.spyOn(useRightPanelStore.getState(), "open");
  const openPullRequest = vi.spyOn(useRightPanelStore.getState(), "openPullRequest");
  // Holds the open card while no diff view reads it.
  const unsubscribe = appAtomRegistry.subscribe(openCommentAtom, () => {});
  try {
    await using _app = await render(
      <AppAtomRegistryProvider>
        <div data-chat-composer-stack>
          <ComposerLocalControls threadRef={threadRef} waiting={null} commentsEnabled />
          <div data-slot="composer-shell">
            <textarea aria-label="Test draft" defaultValue="Keep me" />
          </div>
        </div>
      </AppAtomRegistryProvider>,
    );
    const updates = page.getByRole("button", { name: /^Updates:/ });
    const panel = area("Updates in this thread");
    const item = (number: number) =>
      panel.getByRole("listitem").filter({ hasText: `Comment #${number}` });
    await updates.click();
    await expect.element(item(1).getByText("The server caps retries at three.")).toBeVisible();
    await expect.element(item(1).getByText("Why three retries?")).toBeVisible();
    await expect.element(item(1).getByText("Not without a restart.")).not.toBeInTheDocument();
    await expect.element(item(2).getByText("Only within one worker; workers race.")).toBeVisible();
    await expect.element(item(2).getByText("Even across workers?")).toBeVisible();
    await expect.element(item(2).getByText("lib/queue.ts")).toBeVisible();
    await expect.element(item(2).getByText("Yes.", { exact: true })).not.toBeInTheDocument();
    await expect.element(item(3).getByText(/revised answer hasn’t arrived/)).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(updates).toHaveAccessibleName("Updates: 3 updates");
    await updates.click();
    await panel.getByRole("button", { name: "Go to the original of comment #1" }).click();
    expect(openDiff).toHaveBeenCalledWith(threadRef, "diff");
    await panel.getByRole("button", { name: "Go to the original of comment #2" }).click();
    expect(openPullRequest).toHaveBeenCalledWith(threadRef, {
      projectId: pullRequest.projectId,
      repository: pullRequest.repository,
      number: pullRequest.number,
      detailTab: "code",
    });
    expect(appAtomRegistry.get(openCommentAtom)).toEqual({
      threadKey: scopedThreadKey(threadRef),
      commentId: CommentId.make("C502"),
      surface: "pull-request-code",
    });
    await expect.element(updates).toHaveAccessibleName("Updates: 3 updates");
    await expect.element(item(2).getByText("Only within one worker; workers race.")).toBeVisible();

    const markRead = panel.getByRole("button", { name: "Mark comment #2 read" });
    markRead.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(updates).toHaveAccessibleName("Updates: 2 updates");
    await expect.element(item(2)).not.toBeInTheDocument();
    await expect.element(item(1).getByText("The server caps retries at three.")).toBeVisible();
    await expect.element(item(3)).toBeVisible();
    await expect.element(panel.getByRole("button", { name: "Mark comment #1 read" })).toHaveFocus();
    const last = panel.getByRole("button", { name: "Mark comment #3 read" });
    last.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(panel.getByRole("button", { name: "Mark comment #1 read" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("textbox", { name: "Test draft" })).toHaveFocus();
    await expect.element(updates).not.toBeInTheDocument();
  } finally {
    commentFixture.views = null;
    unsubscribe();
    openDiff.mockRestore();
    openPullRequest.mockRestore();
  }
});

it("keeps the draft and the revision when jumping to a commented message", async () => {
  const messageId = MessageId.make("older-assistant-message");
  using _environment = installFakeEnvironment([current, busy]);
  commentFixture.views = [
    revisedView(
      4,
      "2026-12-18T10:00:00.000Z",
      {
        kind: "message",
        messageId,
        text: "the build uses a cache",
        start: 0,
        end: 22,
        prefix: "",
        suffix: "",
      },
      [
        asked(0, "question", "Which cache?"),
        answered(1, 0, "A remote one."),
        answered(2, 0, "The local disk cache.", "2026-12-18T10:00:00.000Z", 1),
      ],
    ),
  ];
  try {
    await using app = await render(
      <div data-chat-composer-stack>
        <ComposerLocalControls threadRef={threadRef} waiting={null} commentsEnabled />
      </div>,
    );
    act(() => useComposerDraftStore.getState().setPrompt(threadRef, "Keep this draft"));
    const updates = page.getByRole("button", { name: /^Updates:/ });
    const panel = area("Updates in this thread");
    await updates.click();
    await expect.element(panel.getByText("“the build uses a cache”")).toBeVisible();
    await panel.getByRole("button", { name: "Go to the original of comment #4" }).click();
    await vi.waitFor(() =>
      expect(assistantCitationFromLocation(app.router!.state.location.href)).toMatchObject({
        threadId: current.id,
        messageId,
        text: "the build uses a cache",
      }),
    );
    await expect.element(panel.getByText("The local disk cache.")).toBeVisible();
    await expect.element(updates).toHaveAccessibleName("Updates: 1 update");
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
      "Keep this draft",
    );
  } finally {
    commentFixture.views = null;
  }
});

const SEND_TIME = "2099-09-02T15:30:00.000Z";
const scheduledTab = () => page.getByRole("button", { name: /^Scheduled:/ });
const scheduledArea = () => area("Scheduled messages in this thread");
const scheduledMessage = (
  id: string,
  preview: string,
  attachmentCount = 0,
): ScheduledTaskSummary => ({
  id: ScheduledTaskId.make(id),
  title: "Scheduled message",
  threadId: current.id,
  enabled: true,
  schedule: { type: "once", runAt: SEND_TIME },
  nextRunAt: SEND_TIME,
  wake: true,
  message: { preview, attachmentCount },
});

function answerScheduledSummaries() {
  const stream = answerStream<ScheduledTaskSummaryListResult>(
    WS_METHODS.scheduledTasksSubscribeSummaries,
  );
  // The shared registry can still hold the previous test's subscription.
  appAtomRegistry.refresh(
    serverEnvironment.scheduledTaskSummariesLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  return stream;
}

function answerScheduledDetails(
  id: ScheduledTaskId,
  message: { readonly text: string; readonly attachments: ReadonlyArray<never> },
) {
  const details = answerRpc(WS_METHODS.scheduledTasksSubscribe, () =>
    Stream.make({ tasks: [{ id, message }] }),
  );
  appAtomRegistry.refresh(
    serverEnvironment.scheduledTasksLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  return details;
}

it("shows this thread's scheduled count and removes the tab and its area at zero", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using summaries = answerScheduledSummaries();
  await using _app = await mountApp();
  const first = scheduledMessage("scheduled-first", "First message");
  const second = scheduledMessage("scheduled-second", "Second message", 2);
  const elsewhere = {
    ...scheduledMessage("scheduled-elsewhere", "Different thread"),
    threadId: busy.id,
  };

  await act(() => summaries.emit({ tasks: [first, second, elsewhere] }));
  await expect.element(scheduledTab()).toHaveAccessibleName("Scheduled: 2 scheduled messages");
  await scheduledTab().click();
  await expect.element(scheduledArea().getByText("First message")).toBeVisible();
  await expect.element(scheduledArea().getByText("2 files")).toBeVisible();
  await expect
    .element(
      scheduledArea()
        .getByText(/^Sends in/)
        .first(),
    )
    .toBeVisible();
  await expect.element(scheduledArea().getByText(/2099/).first()).toBeVisible();
  await expect.element(scheduledArea().getByText("Different thread")).not.toBeInTheDocument();

  await act(() => summaries.emit({ tasks: [elsewhere] }));
  await expect.element(scheduledTab()).not.toBeInTheDocument();
  await expect.element(scheduledArea()).not.toBeInTheDocument();
});

it("names a scheduled message's picture in the list and in its details", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using summaries = answerScheduledSummaries();
  const text = "Paint ![door.png](weave-context://v1/image/image_door) blue";
  const door = scheduledMessage("door", `${text.slice(0, 40)}…`, 1);
  using _details = answerScheduledDetails(door.id, { text, attachments: [] });
  await using _app = await mountApp();
  await act(() => summaries.emit({ tasks: [door] }));
  await scheduledTab().click();
  await expect.element(scheduledArea().getByText("Paint door.png…")).toBeVisible();
  await scheduledArea()
    .getByRole("button", { name: /Show scheduled message/ })
    .click();
  await expect
    .element(
      page
        .getByRole("dialog", { name: "Scheduled message details" })
        .getByText("Paint door.png blue"),
    )
    .toBeVisible();
});

it("opens the full scheduled message and supports Send now, Cancel, and Edit into the draft", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using summaries = answerScheduledSummaries();
  const send = scheduledMessage("send", "Send this");
  const cancel = scheduledMessage("cancel", "Cancel this", 1);
  const original = "Full scheduled message text";
  const message = { text: original, attachments: [] };
  const edit = {
    ...scheduledMessage("edit", "Full scheduled…"),
    nextRunAt: null,
    wakeError: "Previous attempt failed",
  };
  using _details = answerScheduledDetails(edit.id, message);
  const runNow = vi.fn((input: { readonly id: ScheduledTaskId }) =>
    Effect.promise(() => summaries.emit({ tasks: [cancel, edit] })).pipe(
      Effect.as({ task: { id: input.id } }),
    ),
  );
  const remove = vi.fn((input: { readonly id: ScheduledTaskId }) =>
    Effect.promise(() => summaries.emit({ tasks: input.id === cancel.id ? [edit] : [] })).pipe(
      Effect.as({ id: input.id, ...(input.id === edit.id ? { message } : {}) }),
    ),
  );
  using _runNow = answerRpc(WS_METHODS.scheduledTasksRunNow, runNow);
  using _remove = answerRpc(WS_METHODS.scheduledTasksDelete, remove);
  await using _app = await mountApp();
  await act(() => summaries.emit({ tasks: [send, cancel, edit] }));
  await scheduledTab().click();

  const row = (text: string) => scheduledArea().getByRole("listitem").filter({ hasText: text });
  await expect
    .element(row("Full scheduled…").getByText("Not sent: Previous attempt failed"))
    .toBeVisible();
  await row("Full scheduled…")
    .getByRole("button", { name: /Show scheduled message/ })
    .click();
  await expect
    .element(page.getByRole("dialog", { name: "Scheduled message details" }).getByText(original))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");

  const attachedEdit = row("Cancel this").getByRole("button", { name: "Edit scheduled message" });
  await expect.element(attachedEdit).toBeDisabled();
  await page.elementLocator(attachedEdit.element().parentElement!).hover();
  await expect
    .element(page.getByText("Messages with files can be sent now or cancelled."))
    .toBeVisible();
  await row("Send this").getByRole("button", { name: "Send now" }).click();
  await expect.element(scheduledTab()).toHaveAccessibleName("Scheduled: 2 scheduled messages");
  expect(runNow).toHaveBeenCalledWith({ id: send.id });
  await row("Cancel this").getByRole("button", { name: "Cancel scheduled message" }).click();
  await expect.element(scheduledTab()).toHaveAccessibleName("Scheduled: 1 scheduled message");

  const editor = page.getByTestId("composer-editor");
  await act(() => useComposerDraftStore.getState().setPrompt(threadRef, "Keep this draft"));
  const editButton = row("Full scheduled…").getByRole("button", { name: "Edit scheduled message" });
  await expect.element(editButton).toBeDisabled();
  await page.elementLocator(editButton.element().parentElement!).hover();
  await expect.element(page.getByText("Send or clear the composer's draft first.")).toBeVisible();
  await act(() => useComposerDraftStore.getState().setPrompt(threadRef, ""));
  await editButton.click();
  await expect.element(editor).toHaveTextContent(original);
  expect(remove.mock.calls).toEqual([[{ id: cancel.id }], [{ id: edit.id }]]);
});

it("keeps the Scheduled area available when a question blocks editing", async () => {
  const asking: FakeThread = {
    ...threadWithQuestion("local-current", "Which branch?"),
    shell: current.shell!,
  };
  using _environment = installFakeEnvironment([asking]);
  using summaries = answerScheduledSummaries();
  await using _app = await mountApp();
  await act(() =>
    summaries.emit({ tasks: [scheduledMessage("asked", "Message after the question")] }),
  );
  await expect.element(page.getByText("Which branch?").first()).toBeVisible();
  await scheduledTab().click();

  const edit = scheduledArea().getByRole("button", { name: "Edit scheduled message" });
  await expect.element(edit).toBeDisabled();
  await page.elementLocator(edit.element().parentElement!).hover();
  await expect.element(page.getByText("Answer or dismiss the question first.")).toBeVisible();
  await expect.element(scheduledArea().getByRole("button", { name: "Send now" })).toBeEnabled();
  await expect
    .element(scheduledArea().getByRole("button", { name: "Cancel scheduled message" }))
    .toBeEnabled();
});

it("shows scheduled messages on a read-only connection with their mutations disabled", async () => {
  const scopes: AuthEnvironmentScope[] = AuthStandardClientScopes.filter(
    (scope) => scope !== AuthOrchestrationOperateScope,
  );
  using _environment = installFakeEnvironment([current], { scopes });
  using summaries = answerScheduledSummaries();
  await using _app = await mountApp();
  const session = environmentSession.sessionStateAtom(ENVIRONMENT_ID);
  await using restore = new AsyncDisposableStack();
  restore.defer(async () => {
    scopes.splice(0, scopes.length, ...AuthStandardClientScopes);
    await executeAtomQuery(appAtomRegistry, session, { refresh: true });
  });
  await act(() => executeAtomQuery(appAtomRegistry, session, { refresh: true }));
  await act(() => summaries.emit({ tasks: [scheduledMessage("read-only", "Still readable")] }));
  await scheduledTab().click();

  await expect.element(scheduledArea().getByText("Still readable")).toBeVisible();
  for (const name of ["Send now", "Edit scheduled message", "Cancel scheduled message"]) {
    await expect.element(scheduledArea().getByRole("button", { name })).toBeDisabled();
  }
});

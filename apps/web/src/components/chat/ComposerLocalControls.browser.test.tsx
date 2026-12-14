import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { type DecisionList, WS_METHODS } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useToolSidebarStore } from "../../toolSidebarStore";
import type { ThreadGoals } from "../initiative/GoalsStrip";
import {
  ENVIRONMENT_ID,
  answerRpc,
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

// Here: a question, a task, a decision and a record proposal. Another thread waits on three more.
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

async function mountApp() {
  setFakeServerSettings({ waitingCardsEnabled: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useToolSidebarStore.setState({ open: false, pinned: false, locked: null, maximized: false });
  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${current.id}`] }),
  );
  await router.load();
  return render(<AppRoot router={router} />, { router: false });
}

const questions = () => page.getByRole("button", { name: /^Questions:/ });
const tasks = () => page.getByRole("button", { name: /^Tasks:/ });
const decisions = () => page.getByRole("button", { name: /^Decisions:/ });
const area = (name: string) => page.getByRole("region", { name });

it("counts only this thread's items, one compact button per kind", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();

  await expect.element(page.getByRole("button", { name: "Questions: 1 question" })).toBeVisible();
  await expect.element(questions()).toHaveTextContent("Questions1");
  await expect.element(tasks()).toHaveAccessibleName("Tasks: 1 task");
  await expect.element(tasks()).toHaveTextContent("Tasks1");
  await expect
    .element(decisions())
    .toHaveAccessibleName("Decisions: 1 decision to confirm, 1 record proposal to review");
  await expect.element(decisions()).toHaveTextContent("Decisions2");
  // Nothing from other threads, and no scope to choose.
  await expect.element(page.getByText("All threads")).not.toBeInTheDocument();
  await expect.element(page.getByText("This thread", { exact: true })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: /^Goals/ })).not.toBeInTheDocument();
  const row = questions().element().parentElement!;
  expect(row.contains(tasks().element()) && row.contains(decisions().element())).toBe(true);
});

it("switches the one open area between kinds without closing it or losing the draft", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();
  act(() => useComposerDraftStore.getState().setPrompt(threadRef, "Keep this draft"));
  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("Keep this draft");

  await questions().click();
  await expect.element(questions()).toHaveAttribute("aria-expanded", "true");
  const questionArea = area("Questions in this thread");
  await expect.element(questionArea.getByRole("button", { name: "Q1: Item Q1" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "T1: Item T1" })).not.toBeInTheDocument();

  await tasks().click();
  await expect.element(questions()).toHaveAttribute("aria-expanded", "false");
  await expect.element(questionArea).not.toBeInTheDocument();
  await expect
    .element(area("Tasks in this thread").getByRole("button", { name: "T1: Item T1" }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Q1: Item Q1" })).not.toBeInTheDocument();

  await decisions().click();
  const decisionArea = area("Decisions in this thread");
  await expect
    .element(decisionArea.getByRole("button", { name: "1 decision to confirm in Decisions" }))
    .toBeVisible();
  await expect
    .element(decisionArea.getByRole("button", { name: "1 record proposal to review in Decisions" }))
    .toBeVisible();
  expect(document.querySelectorAll("[data-composer-local-area]")).toHaveLength(1);
  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("Keep this draft");

  // The selected button closes the area, and Escape closes it back onto its button.
  await decisions().click();
  await expect.element(decisionArea).not.toBeInTheDocument();
  await questions().click();
  await area("Questions in this thread").getByRole("button", { name: "Q1: Item Q1" }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(area("Questions in this thread")).not.toBeInTheDocument();
  expect(document.activeElement).toBe(questions().element());
  expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
    "Keep this draft",
  );
});

it("keeps only the buttons with something to show, and no row once nothing here waits", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();
  await expect.element(tasks()).toBeVisible();

  await emitThreadShell({
    ...current,
    shell: { ...current.shell, recordDraftCount: 0, pendingDecisionCount: 0 },
  });
  await expect.element(decisions()).not.toBeInTheDocument();
  await expect.element(questions()).toBeVisible();

  await emitThreadShell({ ...current, shell: {} });
  await expect.element(questions()).not.toBeInTheDocument();
  await expect.element(tasks()).not.toBeInTheDocument();
  expect(document.querySelector("[data-composer-local-controls]")).toBeNull();
});

it("opens record proposals in the Decisions panel", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();
  const panel = page.getByRole("complementary", { name: "Side panel" });

  await decisions().click();
  await page.getByRole("button", { name: "1 record proposal to review in Decisions" }).click();
  await expect.element(panel.getByRole("group", { name: "Decisions controls" })).toBeVisible();
});

it("keeps every button on screen and usable in a narrow composer", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();
  await page.viewport(320, 760);
  for (const button of [questions(), tasks(), decisions()]) {
    await expect.element(button).toBeVisible();
    await vi.waitFor(() =>
      expect(button.element().getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth),
    );
  }
  await decisions().click();
  await expect.element(area("Decisions in this thread")).toBeVisible();
});

const answers = () => page.getByRole("button", { name: /^Answers:/ });
const goalsButton = () => page.getByRole("button", { name: "Goals", exact: true });

// Every kind at once: a question, a ready and an owed answer, a task, a decision, and goals.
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
  await expect.element(answers()).toHaveAccessibleName("Answers: 1 answer to read, 1 answer owed");
  await expect.element(answers()).toHaveTextContent("Answers1");
  const order = [
    ...document.querySelectorAll("[data-composer-local-controls] [role=group] button"),
  ];
  expect(order.map((button) => button.textContent?.replace(/\d+$/, ""))).toEqual([
    "Questions",
    "Answers",
    "Tasks",
    "Decisions",
  ]);

  await questions().click();
  await expect.element(area("Questions in this thread")).toBeVisible();
  await expect.element(page.getByText("Ready answer")).not.toBeInTheDocument();

  await answers().click();
  const answerArea = area("Answers in this thread");
  await expect.element(answerArea.getByText("Ready answer")).toBeVisible();
  await expect.element(answerArea.getByText("Owed answer")).toBeVisible();
  await expect.element(answerArea.getByText("1 answer to read, 1 answer owed")).toBeVisible();
  await expect
    .element(answerArea.getByRole("button", { name: "Q1: Item Q1" }))
    .not.toBeInTheDocument();
});

it("points what each area leaves out to that kind's own view", async () => {
  // Three questions and two tasks wait, but only Q1 and T1 are listed.
  const capped: FakeThread = {
    ...current,
    shell: {
      ...current.shell,
      waitingCounts: { question: 3, task: 2, live: 5, liveQuestions: 3 },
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
    .element(questionArea.getByRole("button", { name: "Checklist", exact: true }))
    .not.toBeInTheDocument();

  await tasks().click();
  const taskArea = area("Tasks in this thread");
  await expect.element(taskArea.getByText("1 more not listed here. See them in")).toBeVisible();
  await expect
    .element(taskArea.getByRole("button", { name: "Checklist", exact: true }))
    .toBeVisible();
  await expect
    .element(taskArea.getByRole("button", { name: "Questions", exact: true }))
    .not.toBeInTheDocument();
});

it("names snoozed questions on a Questions button with no question waiting", async () => {
  // A task keeps the row; the only question is snoozed.
  const snoozed: FakeThread = {
    ...current,
    shell: {
      waitingCounts: { question: 0, task: 1, live: 2, liveQuestions: 1 },
      waiting: [{ ...item("question", "Q1"), state: "deferred" }, item("task", "T1")],
    },
  };
  using _environment = installFakeEnvironment([snoozed, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();

  await expect.element(questions()).toHaveAccessibleName("Questions: 1 snoozed");
  await questions().click();
  await expect.element(area("Questions in this thread").getByText("1 snoozed")).toBeVisible();
});

it("keeps a kind closed when its content leaves and comes back", async () => {
  using _environment = installFakeEnvironment([current, busy]);
  using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
  await using _app = await mountApp();

  await decisions().click();
  await expect.element(area("Decisions in this thread")).toBeVisible();
  await emitThreadShell({
    ...current,
    shell: { ...current.shell, recordDraftCount: 0, pendingDecisionCount: 0 },
  });
  await expect.element(decisions()).not.toBeInTheDocument();
  await emitThreadShell(current);
  await expect.element(decisions()).toHaveAttribute("aria-expanded", "false");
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
    await decisions().click();
    await expect.element(page.getByRole("group", { name: "Decisions" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(area("Decisions in this thread")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(decisions().element());

    // Goals has no list to focus, so focus stays on its button, and Escape there closes it.
    await goalsButton().click();
    await expect.element(area("Initiative goals")).toBeVisible();
    expect(document.activeElement).toBe(goalsButton().element());
    await userEvent.keyboard("{Escape}");
    await expect.element(area("Initiative goals")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(goalsButton().element());
  } finally {
    goalsFixture.value = null;
  }
});

it("fits all five buttons on one line in a 390 px window", async () => {
  goalsFixture.value = helping;
  try {
    using _environment = installFakeEnvironment([everything, busy]);
    using _decisions = answerRpc(WS_METHODS.decisionsList, () => Effect.succeed(NO_DECISIONS));
    await using _app = await mountApp();
    await page.viewport(390, 760);
    const buttons = [questions(), answers(), tasks(), decisions(), goalsButton()];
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
    await expect
      .element(answers())
      .toHaveAccessibleName("Answers: 1 answer to read, 1 answer owed");
    await expect.element(answers()).toHaveAttribute("title", "Answers");
    await answers().click();
    await expect.element(area("Answers in this thread")).toBeVisible();
    // The area opens above the row, so the buttons and the composer below stay on screen.
    await vi.waitFor(() => {
      const row = document.querySelector("[data-composer-local-controls]")!;
      const composer = row.nextElementSibling!.getBoundingClientRect();
      expect(
        area("Answers in this thread").element().getBoundingClientRect().top,
      ).toBeGreaterThanOrEqual(0);
      expect(answers().element().getBoundingClientRect().bottom).toBeLessThanOrEqual(composer.top);
      expect(composer.bottom).toBeLessThanOrEqual(window.innerHeight);
    });
  } finally {
    goalsFixture.value = null;
  }
});

it("steps aside while the composer asks the agent's question", async () => {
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
  expect(document.querySelector("[data-composer-local-controls]")).toBeNull();
});

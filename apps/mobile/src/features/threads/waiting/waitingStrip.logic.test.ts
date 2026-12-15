import {
  threadWaitingAttention,
  type ThreadWaitingAttention,
} from "@weave/client-runtime/waiting-attention";
import {
  EnvironmentId,
  ThreadId,
  type WaitingCounts,
  type WaitingItemSummary,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  groupWaitingRows,
  waitingAttentionPhrase,
  waitingBadgeLabel,
  waitingEverywhere,
  localControlTabs,
  waitingSummary,
  withQuestionRows,
  waitingThreadRows,
  offlineEnvironmentLabels,
  waitingMachineLabels,
} from "./waitingStrip.logic";

const row = (overrides: Partial<WaitingItemSummary> & Pick<WaitingItemSummary, "kind" | "ref">) =>
  ({
    key: overrides.ref,
    title: `Title ${overrides.ref}`,
    state: "open",
    ...overrides,
  }) as WaitingItemSummary;

const counts = (overrides: Partial<WaitingCounts>): WaitingCounts => ({
  question: 0,
  task: 0,
  ...overrides,
});

describe("waitingSummary", () => {
  it("hides when nothing waits and nothing is discussed", () => {
    expect(waitingSummary(undefined, undefined)).toBeNull();
    expect(waitingSummary([], counts({ discussing: 0, live: 0 }))).toBeNull();
  });

  it("counts one item", () => {
    expect(
      waitingSummary([row({ kind: "task", ref: "T1" })], counts({ task: 1, live: 1 })),
    ).toEqual({
      counts: [{ kind: "task", count: 1 }],
      discussing: 0,
      total: 1,
      unlisted: 0,
      unlistedBy: { questions: 0, answers: 0, tasks: 0 },
      hasQuestions: false,
    });
  });

  it("takes counts from waitingCounts when the rows are capped", () => {
    const rows = Array.from({ length: 30 }, (_, index) =>
      row({ kind: "task", ref: `T${index + 1}` }),
    );
    const summary = waitingSummary(
      rows,
      counts({ question: 2, task: 43, discussing: 1, live: 46 }),
    );
    expect(summary?.counts).toEqual([
      { kind: "question", count: 2 },
      { kind: "task", count: 43 },
    ]);
    expect(summary?.total).toBe(45);
    expect(summary?.unlisted).toBe(16);
    expect(summary?.unlistedBy).toEqual({ questions: 16, answers: 0, tasks: 16 });
  });

  it("splits the rows the capped list leaves out by kind once the live questions are counted", () => {
    const rows = [
      row({ kind: "question", ref: "Q1" }),
      ...Array.from({ length: 30 }, (_, index) => row({ kind: "task", ref: `T${index + 1}` })),
    ];
    const summary = waitingSummary(
      rows,
      counts({ question: 3, task: 43, answer: 2, live: 46, liveQuestions: 3 }),
      1,
    );
    expect(summary?.unlistedBy).toEqual({ questions: 2, answers: 1, tasks: 13 });
    expect(summary?.unlisted).toBe(16);
    expect(summary?.hasQuestions).toBe(true);
  });

  it("falls back to the rows for discussing and claims nothing unlisted when an older server omits them", () => {
    const rows = [
      row({ kind: "task", ref: "T1" }),
      row({ kind: "task", ref: "T2", state: "discussing" }),
      row({ kind: "task", ref: "T3", state: "settled" }),
    ];
    expect(waitingSummary(rows, counts({ task: 1 }))).toEqual({
      counts: [{ kind: "task", count: 1 }],
      discussing: 1,
      total: 1,
      unlisted: 0,
      unlistedBy: { questions: 0, answers: 0, tasks: 0 },
      hasQuestions: false,
    });
    // Only a discussion remains, so the strip still shows.
    expect(waitingSummary(rows.slice(1), counts({}))?.discussing).toBe(1);
  });

  it("counts tracked answers to read and owed, and the answers the sheet does not list", () => {
    expect(waitingSummary([], counts({ owed: 2, live: 0 }))).toEqual({
      counts: [],
      discussing: 0,
      owedAnswers: 2,
      total: 0,
      unlisted: 2,
      unlistedBy: { questions: 0, answers: 2, tasks: 0 },
      hasQuestions: false,
    });
    expect(waitingSummary([], counts({ answer: 3, owed: 4, live: 0 }), 5)).toMatchObject({
      answersToRead: 3,
      owedAnswers: 4,
      total: 3,
      unlisted: 2,
    });
    expect(waitingSummary([], counts({ answer: 1 }), null)?.unlisted).toBe(0);
  });
});

describe("groupWaitingRows", () => {
  it("groups still-waiting rows by kind in strip order and drops closed ones", () => {
    const groups = groupWaitingRows([
      row({ kind: "task", ref: "T1" }),
      row({ kind: "question", ref: "Q1", state: "dismissed" }),
      row({ kind: "question", ref: "Q2", state: "deferred" }),
    ]);
    expect(groups.map((group) => [group.kind, group.items.map((item) => item.ref)])).toEqual([
      ["question", ["Q2"]],
      ["task", ["T1"]],
    ]);
  });

  it("lists a design group as one row titled by the group, opening its first choice waiting on the user", () => {
    const [questions] = groupWaitingRows([
      row({ kind: "question", ref: "Q1", group: "G1", groupTitle: "Settings layout", sent: true }),
      row({ kind: "question", ref: "Q2" }),
      row({ kind: "question", ref: "Q3", group: "G1", groupTitle: "Settings layout" }),
    ]);
    expect(questions!.items.map((item) => [item.ref, item.key, item.title])).toEqual([
      ["G1", "Q3", "Settings layout"],
      ["Q2", "Q2", "Title Q2"],
    ]);
  });
});

it("speaks every kind a row marks, decisions included, and nothing for a row with none", () => {
  expect(
    waitingBadgeLabel(
      threadWaitingAttention(
        { waitingCounts: counts({ question: 1, task: 2 }), pendingDecisionCount: 1 },
        true,
      ),
    ),
  ).toBe("4 waiting on you: 1 question, 2 tasks, 1 decision");
  expect(
    waitingBadgeLabel(threadWaitingAttention({ waitingCounts: counts({ discussing: 1 }) }, true)),
  ).toBeNull();
});

describe("withQuestionRows", () => {
  it("lists all 31 open questions past the thread's 30-row cap and keeps its task rows", () => {
    const capped = [
      ...Array.from({ length: 29 }, (_, index) => row({ kind: "question", ref: `Q${index + 1}` })),
      row({ kind: "task", ref: "T1" }),
    ];
    const loaded = Array.from({ length: 31 }, (_, index) =>
      row({ kind: "question", ref: `Q${index + 1}` }),
    );
    const rows = withQuestionRows(capped, loaded);
    const groups = groupWaitingRows(rows);
    expect(groups.map((group) => [group.kind, group.items.length])).toEqual([
      ["question", 31],
      ["task", 1],
    ]);
    expect(groups[0]?.items.at(-1)?.ref).toBe("Q31");
    expect(waitingSummary(rows, counts({ question: 31, task: 1, live: 32 }))?.unlisted).toBe(0);
  });

  it("keeps the thread's rows until the questions have loaded", () => {
    const capped = [row({ kind: "question", ref: "Q1" })];
    expect(withQuestionRows(capped, undefined)).toBe(capped);
  });
});

const attention = (overrides: Partial<ThreadWaitingAttention>): ThreadWaitingAttention => {
  const base = { questions: 0, tasks: 0, answers: 0, decisions: 0, proposals: 0, ...overrides };
  return {
    ...base,
    total: base.questions + base.tasks + base.answers + base.decisions + base.proposals,
  };
};

describe("waitingAttentionPhrase", () => {
  it("names every kind that needs the user, singular and plural", () => {
    expect(
      waitingAttentionPhrase(
        attention({ questions: 1, tasks: 2, answers: 1, decisions: 2, proposals: 1 }),
      ),
    ).toBe("1 question, 2 tasks, 1 answer to read, 2 decisions, 1 draft to review");
  });

  it("is empty when nothing needs the user", () => {
    expect(waitingAttentionPhrase(attention({}))).toBe("");
  });
});

describe("waitingEverywhere", () => {
  it("hides when nothing in any thread needs the user, even with a machine offline", () => {
    expect(waitingEverywhere({ allThreads: 0, threads: 0, offline: [] })).toBeNull();
    expect(waitingEverywhere({ allThreads: 0, threads: 0, offline: ["Desktop"] })).toBeNull();
  });

  it("counts what waits across threads", () => {
    expect(waitingEverywhere({ allThreads: 7, threads: 3, offline: [] })).toEqual({
      count: "7",
      label: "7 waiting on you in 3 threads",
      stale: null,
    });
    expect(waitingEverywhere({ allThreads: 1, threads: 1, offline: [] })?.label).toBe(
      "1 waiting on you in 1 thread",
    );
  });

  it("says the count is last known while a machine is offline", () => {
    expect(
      waitingEverywhere({ allThreads: 3, threads: 2, offline: ["Desktop", "Laptop"] }),
    ).toEqual({
      count: "3",
      label: "3 waiting on you in 2 threads. Last known counts from Desktop, Laptop, offline now",
      stale: "Last known counts from Desktop, Laptop, offline now",
    });
  });
});

describe("localControlTabs", () => {
  const tabsFor = (
    rows: ReadonlyArray<WaitingItemSummary>,
    waitingCounts: WaitingCounts | undefined,
    extra: { answerRows?: number; decisions?: number; proposals?: number; goals?: boolean } = {},
  ) =>
    localControlTabs({
      summary: waitingSummary(rows, waitingCounts),
      groups: groupWaitingRows(rows),
      answerRows: extra.answerRows ?? 0,
      decisions: extra.decisions ?? 0,
      proposals: extra.proposals ?? 0,
      goals: extra.goals ?? false,
    });

  it("shows every kind in order with what waits on the user as its count", () => {
    const tabs = tabsFor(
      [
        row({ kind: "question", ref: "Q1" }),
        row({ kind: "question", ref: "Q2", state: "discussing" }),
        row({ kind: "question", ref: "Q3", state: "deferred" }),
        row({ kind: "task", ref: "T1" }),
        row({ kind: "task", ref: "T2" }),
      ],
      counts({ question: 1, task: 2, answer: 3, owed: 1, discussing: 1, live: 5 }),
      { answerRows: 4, decisions: 2, proposals: 1, goals: true },
    );
    expect(tabs).toEqual([
      {
        kind: "questions",
        label: "Questions",
        count: 1,
        spoken: "1 question, 1 discussing, 1 deferred",
      },
      { kind: "answers", label: "Answers", count: 3, spoken: "3 answers to read, 1 answer owed" },
      { kind: "tasks", label: "Tasks", count: 2, spoken: "2 tasks" },
      {
        kind: "decisions",
        label: "Decisions",
        count: 3,
        spoken: "2 decisions to confirm, 1 record proposal to review",
      },
      { kind: "goals", label: "Goals", count: 0, spoken: "" },
    ]);
  });

  it("shows only kinds with something to list, at zero when only the agent owes them", () => {
    const tabs = tabsFor(
      [row({ kind: "question", ref: "Q1", state: "deferred" })],
      counts({ owed: 2, live: 1, liveQuestions: 1 }),
    );
    expect(tabs.map((tab) => [tab.kind, tab.count, tab.spoken])).toEqual([
      ["questions", 0, "1 deferred"],
      ["answers", 0, "2 answers owed"],
    ]);
  });

  it("keeps Questions while a live question the rows leave out still waits", () => {
    const tabs = tabsFor([], counts({ discussing: 1, live: 1, liveQuestions: 1 }));
    expect(tabs.map((tab) => tab.kind)).toEqual(["questions"]);
  });

  it("shows decisions and goals while waiting cards are off and shows nothing for an idle thread", () => {
    expect(tabsFor([], undefined, { proposals: 2, goals: true }).map((tab) => tab.kind)).toEqual([
      "decisions",
      "goals",
    ]);
    expect(tabsFor([], undefined)).toEqual([]);
  });
});

describe("waitingThreadRows", () => {
  const env = EnvironmentId.make("env");
  const other = EnvironmentId.make("other");
  const shell = (id: string, overrides: Record<string, unknown> = {}) => ({
    environmentId: env,
    id: ThreadId.make(id),
    title: `Thread ${id}`,
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null as string | null,
    ...overrides,
  });

  it("lists threads needing the user, the most recently changed first", () => {
    const rows = waitingThreadRows(
      [
        shell("old", { pendingDecisionCount: 1, updatedAt: "2026-01-01T00:00:00.000Z" }),
        shell("quiet"),
        shell("new", { recordDraftCount: 2, updatedAt: "2026-01-03T00:00:00.000Z" }),
        shell("mid", {
          waitingCounts: counts({ question: 1 }),
          updatedAt: "2026-01-02T00:00:00.000Z",
        }),
      ],
      { waitingCardsEnvironmentIds: [env] },
    );
    expect(rows.map((row) => [row.title, row.attention.total])).toEqual([
      ["Thread new", 2],
      ["Thread mid", 1],
      ["Thread old", 1],
    ]);
  });

  it("leaves out archived threads, and questions where waiting cards are off", () => {
    const rows = waitingThreadRows(
      [
        shell("archived", { pendingDecisionCount: 1, archivedAt: "2026-01-02T00:00:00.000Z" }),
        shell("cards-off", { environmentId: other, waitingCounts: counts({ task: 2 }) }),
        shell("decision-off", { environmentId: other, pendingDecisionCount: 1 }),
      ],
      { waitingCardsEnvironmentIds: [env] },
    );
    expect(rows.map((row) => row.title)).toEqual(["Thread decision-off"]);
  });
});

describe("offlineEnvironmentLabels", () => {
  it("names enabled machines that are not connected, never disabled ones", () => {
    expect(
      offlineEnvironmentLabels([
        { environmentLabel: "Laptop", isEnabled: true, connectionState: "connected" },
        { environmentLabel: "Desktop", isEnabled: true, connectionState: "connecting" },
        { environmentLabel: "Old box", isEnabled: false, connectionState: "disconnected" },
      ]),
    ).toEqual(["Desktop"]);
  });
});

describe("waitingMachineLabels", () => {
  const environment = (id: string, isEnabled: boolean, connectionState: string) => ({
    environmentId: EnvironmentId.make(id),
    environmentLabel: `Machine ${id}`,
    isEnabled,
    connectionState,
  });

  it("labels every enabled machine, offline ones included, once there are two", () => {
    expect(
      waitingMachineLabels([
        environment("a", true, "connected"),
        environment("b", true, "connecting"),
        environment("c", false, "disconnected"),
      ]),
    ).toEqual(
      new Map([
        [EnvironmentId.make("a"), "Machine a"],
        [EnvironmentId.make("b"), "Machine b"],
      ]),
    );
  });

  it("labels nothing with one enabled machine, however many are disabled", () => {
    expect(
      waitingMachineLabels([
        environment("a", true, "connected"),
        environment("c", false, "disconnected"),
      ]),
    ).toBeNull();
  });
});

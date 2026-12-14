import type { ThreadWaitingAttention } from "@weave/client-runtime/waiting-attention";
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
  waitingCountsPhrase,
  waitingScopeStrip,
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

it("phrases counts per kind and speaks nothing for a row with none waiting", () => {
  expect(waitingCountsPhrase(counts({ question: 1, task: 2 }))).toBe("1 question, 2 tasks");
  expect(waitingBadgeLabel(counts({ task: 2 }))).toBe("2 waiting on you: 2 tasks");
  expect(waitingBadgeLabel(counts({ discussing: 1 }))).toBeNull();
  expect(waitingBadgeLabel(undefined)).toBeNull();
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

describe("waitingScopeStrip", () => {
  it("hides when nothing anywhere needs the user and nothing is discussed", () => {
    expect(
      waitingScopeStrip({
        thisThread: attention({}),
        allThreads: 0,
        threads: 0,
        offline: [],
        summary: null,
      }),
    ).toBeNull();
  });

  it("shows this thread's count inside the all-threads count", () => {
    expect(
      waitingScopeStrip({
        thisThread: attention({ questions: 1, decisions: 1 }),
        allThreads: 7,
        threads: 3,
        offline: [],
        summary: null,
      }),
    ).toEqual({
      thisThread: {
        count: "2",
        label: "This thread: 2 waiting on you: 1 question, 1 decision",
      },
      allThreads: {
        count: "7",
        label: "All threads: 7 waiting on you in 3 threads, including this one",
      },
      notes: [],
      stale: null,
    });
  });

  it("shows zero for this thread while other threads need the user", () => {
    const strip = waitingScopeStrip({
      thisThread: attention({}),
      allThreads: 7,
      threads: 2,
      offline: [],
      summary: null,
    });
    expect(strip?.thisThread).toEqual({
      count: "0",
      label: "This thread: nothing waiting on you",
    });
    expect(strip?.allThreads).toEqual({
      count: "7",
      label: "All threads: 7 waiting on you in 2 threads",
    });
  });

  it("says the all-threads count is last known while a machine is offline", () => {
    const strip = waitingScopeStrip({
      thisThread: attention({ tasks: 1 }),
      allThreads: 3,
      threads: 2,
      offline: ["Desktop", "Laptop"],
      summary: null,
    });
    expect(strip?.allThreads).toEqual({
      count: "3",
      label:
        "All threads: 3 waiting on you in 2 threads, including this one. Last known counts from Desktop, Laptop, offline now",
    });
    expect(strip?.stale).toBe("Last known counts from Desktop, Laptop, offline now");
  });

  it("hides while nothing waits, even with a machine offline", () => {
    const strip = waitingScopeStrip({
      thisThread: attention({}),
      allThreads: 0,
      threads: 0,
      offline: ["Desktop"],
      summary: null,
    });
    expect(strip).toBeNull();
  });

  it("never shows fewer for all threads than for this thread", () => {
    const strip = waitingScopeStrip({
      thisThread: attention({ questions: 3 }),
      allThreads: 1,
      threads: 0,
      offline: [],
      summary: null,
    });
    expect(strip?.allThreads.count).toBe("3");
  });

  it("keeps discussing and owed answers visible while nothing waits on the user", () => {
    const strip = waitingScopeStrip({
      thisThread: attention({}),
      allThreads: 0,
      threads: 0,
      offline: [],
      summary: { counts: [], discussing: 2, owedAnswers: 1, total: 0, unlisted: 0 },
    });
    expect(strip?.notes).toEqual(["1 answer owed", "2 discussing"]);
    expect(strip?.thisThread.count).toBe("0");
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

  it("lists threads needing the user, this thread first, then the most recently changed", () => {
    const rows = waitingThreadRows(
      [
        shell("old", { pendingDecisionCount: 1, updatedAt: "2026-01-01T00:00:00.000Z" }),
        shell("quiet"),
        shell("new", { recordDraftCount: 2, updatedAt: "2026-01-03T00:00:00.000Z" }),
        shell("here", { waitingCounts: counts({ question: 1 }) }),
      ],
      {
        waitingCardsEnvironmentIds: [env],
        current: { environmentId: env, threadId: ThreadId.make("here") },
      },
    );
    expect(rows.map((row) => [row.title, row.isCurrent, row.attention.total])).toEqual([
      ["Thread here", true, 1],
      ["Thread new", false, 2],
      ["Thread old", false, 1],
    ]);
  });

  it("leaves out archived threads, and questions where waiting cards are off", () => {
    const rows = waitingThreadRows(
      [
        shell("archived", { pendingDecisionCount: 1, archivedAt: "2026-01-02T00:00:00.000Z" }),
        shell("cards-off", { environmentId: other, waitingCounts: counts({ task: 2 }) }),
        shell("decision-off", { environmentId: other, pendingDecisionCount: 1 }),
      ],
      { waitingCardsEnvironmentIds: [env], current: null },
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

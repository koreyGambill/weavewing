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
  actionableWaitingGroups,
  groupWaitingRows,
  listedActionableCount,
  waitingAttentionPhrase,
  waitingBadgeLabel,
  waitingEverywhere,
  localControlTabs,
  waitingSummary,
  withQuestionRows,
  waitingThreadRows,
  splitSnoozedWaitingRows,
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

it("speaks every kind a row marks and nothing for a row with none", () => {
  expect(
    waitingBadgeLabel(
      threadWaitingAttention({ waitingCounts: counts({ question: 1, task: 2 }) }, true),
    ),
  ).toBe("3 waiting on you: 1 question, 2 tasks");
  expect(
    waitingBadgeLabel(threadWaitingAttention({ waitingCounts: counts({ discussing: 1 }) }, true)),
  ).toBeNull();
});

describe("actionableWaitingGroups", () => {
  it("keeps only rows waiting on the user, and a design group while any choice waits", () => {
    const groups = actionableWaitingGroups(
      groupWaitingRows([
        row({ kind: "question", ref: "Q1", group: "G1", groupTitle: "Layout", sent: true }),
        row({ kind: "question", ref: "Q2", group: "G1", groupTitle: "Layout" }),
        row({ kind: "question", ref: "Q3", group: "G1", groupTitle: "Layout" }),
        row({ kind: "question", ref: "Q4", group: "G2", groupTitle: "Icons", state: "deferred" }),
        row({ kind: "question", ref: "Q5", state: "discussing" }),
        row({ kind: "question", ref: "Q6", sent: true }),
        row({ kind: "question", ref: "Q7" }),
        row({ kind: "task", ref: "T1", state: "discussing" }),
      ]),
    );
    expect(groups.map((group) => [group.kind, group.items.map((item) => item.ref)])).toEqual([
      ["question", ["G1", "Q7"]],
    ]);
    // Q2 and Q3 wait in the one Layout row, so nothing is left to call unlisted.
    expect(listedActionableCount(groups)).toBe(3);
  });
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
  const base = { request: null, questions: 0, tasks: 0, answers: 0, ...overrides };
  const total = base.questions + base.tasks + base.answers + (base.request === null ? 0 : 1);
  return { ...base, total };
};

describe("waitingAttentionPhrase", () => {
  it("names every kind that needs the user, singular and plural", () => {
    expect(waitingAttentionPhrase(attention({ questions: 1, tasks: 2, answers: 1 }))).toBe(
      "1 question, 2 tasks, 1 answer to read",
    );
  });

  it("is empty when nothing needs the user", () => {
    expect(waitingAttentionPhrase(attention({}))).toBe("");
  });

  it("names a request first, and leaves it to the row's status when it is all there is", () => {
    const both = attention({ request: "approval", tasks: 2 });
    expect(waitingBadgeLabel(both)).toBe("3 waiting on you: 1 approval, 2 tasks");
    expect(waitingBadgeLabel(attention({ request: "input" }))).toBeNull();
  });
});

describe("waitingEverywhere", () => {
  it("hides when nothing in any thread needs the user, even with a machine offline", () => {
    expect(
      waitingEverywhere({ allThreads: 0, threads: 0, snoozedThreads: 0, flagged: 0, offline: [] }),
    ).toBeNull();
    expect(
      waitingEverywhere({
        allThreads: 0,
        threads: 0,
        snoozedThreads: 0,
        flagged: 0,
        offline: ["Desktop"],
      }),
    ).toBeNull();
  });

  it("keeps an entry without a number while only snoozed threads hold something", () => {
    expect(
      waitingEverywhere({ allThreads: 0, threads: 0, snoozedThreads: 2, flagged: 0, offline: [] }),
    ).toEqual({ count: null, label: "2 snoozed threads, not counted", stale: null });
    expect(
      waitingEverywhere({ allThreads: 1, threads: 1, snoozedThreads: 2, flagged: 0, offline: [] })
        ?.count,
    ).toBe("1");
  });

  it("counts what waits across threads", () => {
    expect(
      waitingEverywhere({ allThreads: 7, threads: 3, snoozedThreads: 0, flagged: 0, offline: [] }),
    ).toEqual({
      count: "7",
      label: "7 waiting on you in 3 threads",
      stale: null,
    });
    expect(
      waitingEverywhere({ allThreads: 1, threads: 1, snoozedThreads: 0, flagged: 0, offline: [] })
        ?.label,
    ).toBe("1 waiting on you in 1 thread");
  });

  it("says the count is last known while a machine is offline", () => {
    expect(
      waitingEverywhere({
        allThreads: 3,
        threads: 2,
        snoozedThreads: 0,
        flagged: 0,
        offline: ["Desktop", "Laptop"],
      }),
    ).toEqual({
      count: "3",
      label: "3 waiting on you in 2 threads. Last known counts from Desktop, Laptop, offline now",
      stale: "Last known counts from Desktop, Laptop, offline now",
    });
  });
});

describe("waitingEverywhere with flagged passages", () => {
  it("shows an entry without a number when only flags are there", () => {
    expect(
      waitingEverywhere({ allThreads: 0, threads: 0, snoozedThreads: 0, flagged: 2, offline: [] }),
    ).toEqual({ count: null, label: "2 flagged for you", stale: null });
  });

  it("never adds flags to the count", () => {
    expect(
      waitingEverywhere({ allThreads: 1, threads: 1, snoozedThreads: 0, flagged: 3, offline: [] }),
    ).toEqual({
      count: "1",
      label: "1 waiting on you in 1 thread, 3 flagged for you",
      stale: null,
    });
  });
});

describe("localControlTabs", () => {
  const tabsFor = (
    rows: ReadonlyArray<WaitingItemSummary>,
    waitingCounts: WaitingCounts | undefined,
    extra: { marks?: number } = {},
  ) =>
    localControlTabs({
      summary: waitingSummary(rows, waitingCounts),
      marks: extra.marks ?? 0,
    });

  it("shows and speaks only what waits on the user, every actionable kind in a stable order", () => {
    const tabs = tabsFor(
      [
        row({ kind: "question", ref: "Q1" }),
        row({ kind: "question", ref: "Q2", state: "discussing" }),
        row({ kind: "question", ref: "Q3", state: "deferred" }),
        row({ kind: "task", ref: "T1" }),
        row({ kind: "task", ref: "T2" }),
      ],
      counts({ question: 1, task: 2, answer: 3, owed: 1, discussing: 1, live: 5 }),
      { marks: 2 },
    );
    expect(tabs).toEqual([
      { kind: "questions", label: "Questions", count: 1, spoken: "1 question" },
      { kind: "answers", label: "Answers", count: 3, spoken: "3 answers to read" },
      { kind: "tasks", label: "Tasks", count: 2, spoken: "2 tasks" },
      { kind: "marks", label: "Marks", count: 2, spoken: "2 open marks" },
    ]);
  });

  it("clears the row when only deferred, discussed or owed items remain", () => {
    expect(
      tabsFor(
        [
          row({ kind: "question", ref: "Q1", state: "deferred" }),
          row({ kind: "question", ref: "Q2", state: "discussing" }),
          row({ kind: "task", ref: "T1", state: "discussing" }),
        ],
        counts({ owed: 2, discussing: 2, live: 3, liveQuestions: 2 }),
      ),
    ).toEqual([]);
    expect(tabsFor([], counts({ discussing: 1, live: 1, liveQuestions: 1 }))).toEqual([]);
  });

  it("shows only marks while waiting cards are off and nothing for an idle thread", () => {
    expect(tabsFor([], undefined, { marks: 1 }).map((tab) => tab.kind)).toEqual(["marks"]);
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
        shell("old", {
          waitingCounts: counts({ task: 1 }),
          updatedAt: "2026-01-01T00:00:00.000Z",
        }),
        shell("quiet"),
        shell("new", {
          waitingCounts: counts({ question: 2 }),
          updatedAt: "2026-01-03T00:00:00.000Z",
        }),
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

  it("says the most urgent thing a thread waits for, in at most 20 words", () => {
    const item = (key: string, title: string, fields: object = {}) => ({
      kind: "question" as const,
      ref: key,
      key,
      title,
      state: "open" as const,
      ...fields,
    });
    const long = Array.from({ length: 25 }, (_, index) => `word${index + 1}`).join(" ");
    const asks = waitingThreadRows(
      [
        shell("several", {
          waitingCounts: counts({ question: 2, task: 1 }),
          waiting: [item("Q1", "Sent", { sent: true }), item("Q2", "Keep it?"), item("Q3", "Go?")],
        }),
        shell("long", { waitingCounts: counts({ question: 1 }), waiting: [item("Q1", long)] }),
        shell("stopped", {
          hasPendingApprovals: true,
          source: { pendingRuntimeRequest: { kind: "command", action: "npm test" } },
          waitingCounts: counts({ question: 1 }),
          waiting: [item("Q1", "Keep it?")],
        }),
        shell("wordless", { waitingCounts: counts({ answer: 1 }) }),
      ],
      { waitingCardsEnvironmentIds: [env] },
    );
    expect(Object.fromEntries(asks.map((row) => [row.title, [row.stopped, row.ask]]))).toEqual({
      "Thread several": [false, { text: "Keep it?", more: 2 }],
      "Thread long": [false, { text: `${long.split(" ").slice(0, 20).join(" ")}…`, more: 0 }],
      "Thread stopped": [true, { text: "Approve: npm test", more: 1 }],
      "Thread wordless": [false, undefined],
    });
  });

  it("names the question that opens, past the ones the unsent message already answers", () => {
    const item = (key: string, group?: string) => ({
      kind: "question",
      ref: key,
      key,
      title: `Prompt ${key}`,
      state: "open",
      ...(group === undefined ? {} : { group, groupTitle: "Header design" }),
    });
    const named = (waiting: ReadonlyArray<object>, ...answered: string[]) =>
      waitingThreadRows([shell("a", { waitingCounts: counts({ question: 3 }), waiting })], {
        waitingCardsEnvironmentIds: [env],
        answersInMessage: new Map([[`${env}:a`, new Set(answered)]]),
      })[0]?.ask;
    const questions = [item("Q5"), item("Q6"), item("Q7")];
    expect(named(questions)).toEqual({ text: "Prompt Q5", more: 2 });
    expect(named(questions, "Q5")).toEqual({ text: "Prompt Q6", more: 2 });
    expect(named(questions, "Q5", "Q6", "Q7")).toEqual({ text: "Prompt Q5", more: 2 });

    const design = [item("Q1", "D1"), item("Q2", "D1"), item("Q3")];
    expect(named(design, "Q1")?.text).toBe("Header design");
    expect(named(design, "Q1", "Q2")?.text).toBe("Prompt Q3");
  });

  it("names a message a restart holds, as what the thread has stopped on", () => {
    const question = { kind: "question", ref: "Q1", key: "Q1", title: "Keep it?", state: "open" };
    const rows = waitingThreadRows(
      [
        shell("asks", {
          waitingCounts: counts({ question: 1 }),
          waiting: [question],
          updatedAt: "2026-01-03T00:00:00.000Z",
        }),
        shell("unsent", { heldByRestart: "not-sent", updatedAt: "2026-01-02T00:00:00.000Z" }),
        shell("unsure", {
          heldByRestart: "maybe-received",
          waitingCounts: counts({ question: 1 }),
          waiting: [question],
        }),
        shell("approval", {
          heldByRestart: "not-sent",
          hasPendingApprovals: true,
          source: { pendingRuntimeRequest: { kind: "command", action: "npm test" } },
          updatedAt: "2025-12-31T00:00:00.000Z",
        }),
      ],
      { waitingCardsEnvironmentIds: [env] },
    );
    expect(rows.map((row) => [row.title, row.stopped, row.ask, row.attention.total])).toEqual([
      ["Thread unsent", true, { text: "Not sent", more: 0 }, 1],
      ["Thread unsure", true, { text: "Maybe not received", more: 1 }, 2],
      ["Thread approval", true, { text: "Approve: npm test", more: 0 }, 1],
      ["Thread asks", false, { text: "Keep it?", more: 0 }, 1],
    ]);
    expect(waitingAttentionPhrase(rows[1]!.attention)).toBe(
      "1 message held by a restart, 1 question",
    );
  });

  it("leaves out archived threads, questions where waiting cards are off, and proposals", () => {
    const rows = waitingThreadRows(
      [
        shell("archived", {
          waitingCounts: counts({ question: 1 }),
          archivedAt: "2026-01-02T00:00:00.000Z",
        }),
        shell("cards-off", { environmentId: other, waitingCounts: counts({ task: 2 }) }),
        shell("proposals", { pendingDecisionCount: 1, recordDraftCount: 2 }),
        shell("asking", { waitingCounts: counts({ question: 1 }) }),
      ],
      { waitingCardsEnvironmentIds: [env] },
    );
    expect(rows.map((row) => row.title)).toEqual(["Thread asking"]);
  });

  it("splits out threads snoozed at the clock and keeps those whose snooze has ended", () => {
    const rows = waitingThreadRows(
      [
        shell("awake", {
          waitingCounts: counts({ question: 1 }),
          updatedAt: "2026-01-04T00:00:00.000Z",
        }),
        shell("dozing", {
          waitingCounts: counts({ question: 1 }),
          snoozedUntil: "2026-01-05T13:00:00.000Z",
          updatedAt: "2026-01-03T00:00:00.000Z",
        }),
        shell("woken", {
          waitingCounts: counts({ question: 1 }),
          snoozedUntil: "2026-01-05T11:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        }),
      ],
      { waitingCardsEnvironmentIds: [env] },
    );
    const { awake, snoozed } = splitSnoozedWaitingRows(rows, "2026-01-05T12:00:00.000Z");
    expect(awake.map((row) => row.title)).toEqual(["Thread awake", "Thread woken"]);
    expect(snoozed.map((row) => row.title)).toEqual(["Thread dozing"]);
    const later = splitSnoozedWaitingRows(rows, "2026-01-05T14:00:00.000Z");
    expect(later.awake).toBe(rows);
    expect(later.snoozed).toEqual([]);
  });
});

describe("waitingThreadRows with flagged passages", () => {
  const env = EnvironmentId.make("env");
  const flag = (ref: string, state: "open" | "received" | "dismissed") => ({
    ref,
    reason: `${ref} reason`,
    state,
    since: "2026-01-01T00:00:00.000Z",
  });
  const shell = (id: string, overrides: Record<string, unknown> = {}) => ({
    environmentId: env,
    id: ThreadId.make(id),
    title: `Thread ${id}`,
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null as string | null,
    ...overrides,
  });

  it("lists a thread with only open flags, counting them apart from what waits", () => {
    const rows = waitingThreadRows(
      [
        shell("flags", { waitingFlags: [flag("F2", "open"), flag("F1", "dismissed")] }),
        shell("settled", { waitingFlags: [flag("F1", "received")] }),
        shell("both", {
          waitingCounts: counts({ task: 1 }),
          waitingFlags: [flag("F1", "open")],
        }),
      ],
      { waitingCardsEnvironmentIds: [env] },
    );
    expect(rows.map((row) => [row.title, row.attention.total, row.flagged])).toEqual([
      ["Thread flags", 0, 1],
      ["Thread both", 1, 1],
    ]);
  });

  it("leaves flags out where waiting cards are off", () => {
    expect(
      waitingThreadRows([shell("flags", { waitingFlags: [flag("F1", "open")] })], {
        waitingCardsEnvironmentIds: [],
      }),
    ).toEqual([]);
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

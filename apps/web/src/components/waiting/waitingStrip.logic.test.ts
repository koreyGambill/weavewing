import {
  MessageId,
  type ThreadQuestion,
  type WaitingCounts,
  type WaitingItemSummary,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  actionableWaitingGroups,
  collaborationHistory,
  earlierQuestions,
  groupWaitingItems,
  hasLiveQuestions,
  localControlTabs,
  trackedAnswerCountLabel,
  waitingAttentionLabel,
  waitingStripSummary,
  waitingRefreshKey,
} from "./waitingStrip.logic";

it("uses singular and plural tracked-answer labels", () => {
  expect(trackedAnswerCountLabel(1, "to read")).toBe("1 answer to read");
  expect(trackedAnswerCountLabel(1, "owed")).toBe("1 answer owed");
  expect(trackedAnswerCountLabel(2, "owed")).toBe("2 answers owed");
});

const item = (
  kind: WaitingItemSummary["kind"],
  ref: string,
  state: WaitingItemSummary["state"] = "open",
): WaitingItemSummary => ({ kind, ref, key: ref, title: ref, state });

it("refreshes when the waiting question's action key changes under the same reference", () => {
  const original = item("question", "Q1");
  expect(waitingRefreshKey([{ ...original, key: "Q3" }])).not.toBe(waitingRefreshKey([original]));
});

const counts = (partial: Partial<WaitingCounts>): WaitingCounts => ({
  question: 0,
  task: 0,
  discussing: 0,
  liveQuestions: 0,
  live: 0,
  ...partial,
});

it("includes answered asks in the user total and keeps owed asks visible outside that total", () => {
  expect(waitingStripSummary([], counts({ owed: 2, live: 0 }), 2)).toMatchObject({
    total: 0,
    owedAnswers: 2,
    unlisted: 0,
  });
  expect(waitingStripSummary([], counts({ answer: 3, owed: 4, live: 0 }), 2)).toMatchObject({
    total: 3,
    owedAnswers: 4,
    answersToRead: 3,
    unlisted: 5,
    unlistedBy: { questions: 0, answers: 5, tasks: 0 },
  });
});

describe("waitingStripSummary", () => {
  it("hides the strip when nothing waits on the user and nothing is discussed", () => {
    expect(waitingStripSummary(undefined, undefined)).toBeNull();
    expect(
      waitingStripSummary(
        [item("question", "Q1", "deferred"), item("task", "T1", "settled")],
        counts({ liveQuestions: 1, live: 1 }),
      ),
    ).toBeNull();
  });

  it("lists only kinds with items waiting and counts discussions apart", () => {
    expect(
      waitingStripSummary(
        [item("question", "Q1"), item("task", "T2", "discussing"), item("task", "T1")],
        counts({ question: 1, task: 1, discussing: 1, liveQuestions: 1, live: 3 }),
      ),
    ).toEqual({
      counts: [
        { kind: "question", count: 1 },
        { kind: "task", count: 1 },
      ],
      discussing: 1,
      total: 2,
      unlisted: 0,
      unlistedBy: { questions: 0, answers: 0, tasks: 0 },
      hasQuestions: true,
    });
  });

  it.each([31, 60])(
    "takes discussions, questions and what is left out from the counts with %i items",
    (size) => {
      // The row lists 30 tasks; a discussed task and a deferred question sit past the cap.
      const rows = Array.from({ length: 30 }, (_, index) => item("task", `T${index}`));
      const summary = waitingStripSummary(
        rows,
        counts({ task: size - 2, discussing: 1, liveQuestions: 1, live: size }),
      );
      expect(summary).toMatchObject({
        discussing: 1,
        hasQuestions: true,
        unlisted: size - 30,
        // The one live question is past the cap too, so the rest are tasks.
        unlistedBy: { questions: 1, answers: 0, tasks: size - 31 },
        total: size - 2,
      });
    },
  );
});

describe("counts stored before the exact numbers were kept", () => {
  it("derives discussions, questions and the overflow from the rows until the rebuild", () => {
    const rows = [
      item("question", "Q1", "deferred"),
      item("task", "T-discussed", "discussing"),
      ...Array.from({ length: 28 }, (_, index) => item("task", `T${index}`)),
    ];
    // As a thread stored before this change decodes: only the per-kind open counts.
    const stored = { question: 0, task: 28 };
    expect(waitingStripSummary(rows, stored)).toEqual({
      counts: [{ kind: "task", count: 28 }],
      discussing: 1,
      total: 28,
      unlisted: 0,
      unlistedBy: { questions: 0, answers: 0, tasks: 0 },
      hasQuestions: true,
    });
    expect(hasLiveQuestions(rows, stored)).toBe(true);
    // A discussion alone keeps the strip, as it did before the numbers existed.
    expect(
      waitingStripSummary([item("task", "T1", "discussing")], { question: 0, task: 0 }),
    ).toMatchObject({ discussing: 1, total: 0 });
    // Present numbers win over the rows, even when they are zero.
    expect(hasLiveQuestions(rows, counts({ task: 28, live: 30 }))).toBe(false);
  });
});

describe("groupWaitingItems", () => {
  it("groups still-waiting items as questions, then tasks, leaving closed ones out", () => {
    expect(
      groupWaitingItems([
        item("task", "T1"),
        item("question", "Q2", "dismissed"),
        item("question", "Q1", "deferred"),
      ]).map((group) => [group.kind, group.items.map((entry) => entry.ref)]),
    ).toEqual([
      ["question", ["Q1"]],
      ["task", ["T1"]],
    ]);
  });

  it("shows a design group as one item where its first choice stood, opening a choice waiting on the user", () => {
    const [questions] = groupWaitingItems([
      { ...item("question", "Q1", "discussing"), group: "G1" },
      item("question", "Q2"),
      { ...item("question", "Q3"), group: "G1" },
      { ...item("question", "Q4", "deferred"), group: "G1" },
    ]);
    expect(
      questions!.items.map((entry) => [entry.ref, entry.key, entry.members?.map((m) => m.key)]),
    ).toEqual([
      ["G1", "Q3", ["Q1", "Q3", "Q4"]],
      ["Q2", "Q2", undefined],
    ]);
  });

  it("titles a design group's item with the group's title, or its lead choice's before servers sent one", () => {
    const choice = (ref: string, groupTitle?: string): WaitingItemSummary => ({
      ...item("question", ref),
      title: `How should ${ref} sit?`,
      group: ref === "Q3" ? "G2" : "G1",
      ...(groupTitle === undefined ? {} : { groupTitle }),
    });
    const [questions] = groupWaitingItems([
      choice("Q1", "Settings page layout"),
      choice("Q2", "Settings page layout"),
      choice("Q3"),
    ]);
    expect(questions!.items.map((entry) => [entry.ref, entry.title])).toEqual([
      ["G1", "Settings page layout"],
      ["G2", "How should Q3 sit?"],
    ]);
  });
});

describe("waitingAttentionLabel", () => {
  it("names each kind needing the user, in the row's icon order", () => {
    expect(
      waitingAttentionLabel({
        request: "approval",
        questions: 1,
        answers: 2,
        tasks: 1,
        total: 5,
      }),
    ).toBe("5 waiting on you: 1 approval, 1 question, 2 answers to read, 1 task");
  });
});

describe("localControlTabs", () => {
  const tabs = (rows: ReadonlyArray<WaitingItemSummary>, partial: Partial<WaitingCounts>) =>
    localControlTabs({
      summary: waitingStripSummary(rows, counts(partial)),
      marks: 0,
    });

  it("gives each kind the user can act on its own button and count, in a fixed order", () => {
    const rows = [item("task", "T1"), item("question", "Q1"), item("task", "T2", "discussing")];
    expect(
      localControlTabs({
        summary: waitingStripSummary(rows, counts({ question: 1, task: 1, answer: 1 })),
        marks: 2,
      }),
    ).toEqual([
      { kind: "questions", label: "Questions", count: 1, spoken: "1 question" },
      { kind: "answers", label: "Answers", count: 1, spoken: "1 answer to read" },
      { kind: "tasks", label: "Tasks", count: 1, spoken: "1 task" },
      { kind: "marks", label: "Marks", count: 2, spoken: "2 to-dos" },
    ]);
  });

  it("leaves out what is only discussed, snoozed or owed", () => {
    expect(tabs([item("question", "Q1", "discussing")], { discussing: 1 })).toEqual([]);
    expect(tabs([item("question", "Q1", "deferred")], { liveQuestions: 1, live: 1 })).toEqual([]);
    expect(tabs([], { owed: 2 })).toEqual([]);
  });

  it("counts answers ready on Answers alone and never on Questions", () => {
    expect(tabs([item("question", "Q1")], { question: 1, answer: 2, owed: 1, live: 1 })).toEqual([
      { kind: "questions", label: "Questions", count: 1, spoken: "1 question" },
      { kind: "answers", label: "Answers", count: 2, spoken: "2 answers to read" },
    ]);
  });

  it("shows no button when nothing in the thread waits", () => {
    expect(tabs([], {})).toEqual([]);
  });
});

describe("actionableWaitingGroups", () => {
  it("keeps only items waiting on the user, dropping kinds left empty", () => {
    const groups = groupWaitingItems([
      item("question", "Q1"),
      item("question", "Q2", "deferred"),
      item("question", "Q3", "discussing"),
      { ...item("question", "Q4"), sent: true },
      item("task", "T1", "discussing"),
    ]);
    expect(actionableWaitingGroups(groups)).toEqual([
      { kind: "question", items: [item("question", "Q1")] },
    ]);
  });
});

describe("collaborationHistory", () => {
  const row = (
    kind: WaitingItemSummary["kind"],
    ref: string,
    state: WaitingItemSummary["state"],
    extra: Partial<WaitingItemSummary> = {},
  ): WaitingItemSummary => ({ kind, ref, key: ref, title: `Item ${ref}`, state, ...extra });

  it("lists only what no longer waits, saying where each stands", () => {
    const waiting = [
      row("question", "Q1", "open"),
      row("question", "Q2", "settled"),
      row("question", "Q3", "deferred", { snooze: { kind: "turns", turns: 5 } as never }),
      row("question", "Q4", "open", { key: "Q9", sent: true }),
      row("task", "T1", "open"),
      row("task", "T2", "discussing"),
    ];
    expect(collaborationHistory("questions", waiting, undefined)).toEqual([
      { key: "Q2", ref: "Q2", title: "Item Q2", status: "Answered" },
      {
        key: "Q3",
        ref: "Q3",
        title: "Item Q3",
        status: "Snoozed",
        snooze: { kind: "turns", turns: 5 },
      },
      { key: "Q9", ref: "Q4", title: "Item Q4", status: "Answer sent" },
    ]);
    expect(collaborationHistory("tasks", waiting, undefined).map((entry) => entry.status)).toEqual([
      "Discussing",
    ]);
  });

  it("keeps answers to read out of history and lists asks still owed", () => {
    const answers = [
      { ref: "A1", title: "Ready", state: "answered" as const },
      { ref: "A2", title: "Pending", state: "owed" as const },
    ];
    expect(collaborationHistory("answers", undefined, answers as never)).toEqual([
      { key: "A2", ref: "A2", title: "Pending", status: "Owed" },
    ]);
  });
});

it("keeps open questions out of history and shows how earlier questions left the queue", () => {
  const at = "2026-03-17T19:12:28.000Z";
  const q: ThreadQuestion = {
    id: "Q1",
    prompt: "Continue?",
    options: [],
    recommendedOptionIds: [],
    multiSelect: false,
    state: "open",
    createdAt: at,
    closedAt: null,
    answer: null,
    answeredBy: null,
    replacedBy: null,
  };
  const rows = earlierQuestions([
    q,
    {
      ...q,
      id: "Q2",
      state: "deferred",
      snooze: { since: at, wake: { until: "turns", turns: 2 } },
    },
    { ...q, id: "Q3", state: "withdrawn", userChangedAt: at },
    { ...q, id: "Q4", state: "replaced", replacedBy: "Q5" },
    { ...q, id: "Q5", sentInMessageId: MessageId.make("sent") },
    {
      ...q,
      id: "Q7",
      state: "replaced",
      replacedBy: "Q8",
      answeredBy: "user",
      answer: { chosenOptionIds: [], notes: "First", submittedAt: at },
    },
    {
      ...q,
      id: "Q8",
      state: "answered",
      answeredBy: "user",
      answer: { chosenOptionIds: [], notes: "Corrected", submittedAt: at },
    },
    { ...q, id: "Q6", kind: "task", discussedInMessageId: MessageId.make("discussion") },
  ]);
  expect(rows.map(({ ref, status }) => [ref, status])).toEqual([
    ["Q6 · Task", "Discussing"],
    ["Q7", "Answered"],
    ["Q5", "Answer sent"],
    ["Q4", "Replaced"],
    ["Q3", "Dismissed"],
    ["Q2", "Snoozed"],
  ]);
  expect(rows.at(-1)?.snooze).toEqual({ until: "turns", turns: 2 });
});

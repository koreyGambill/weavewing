import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { MessageId } from "./baseSchemas.ts";
import type { ListItem, ThreadQuestion } from "./threadWorkspace.ts";
import {
  questionWaitingItems,
  sameWaitingItems,
  taskWaitingItems,
  WAITING_ITEMS_LIMIT,
  WaitingCounts,
  WaitingItemSummary,
  waitingDisplayRows,
  waitingMirror,
  waitingTotal,
  waitingTotalWithAnswers,
  type WaitingItemState,
} from "./waitingItems.ts";
import { TrackedAnswerWaitingRow } from "./trackedAnswers.ts";

const item = (
  kind: WaitingItemSummary["kind"],
  ref: string,
  state: WaitingItemState = "open",
  extra: Partial<WaitingItemSummary> = {},
): WaitingItemSummary => ({ kind, ref, key: ref, title: ref, state, ...extra });

describe("waitingMirror", () => {
  it("keeps answer counts exact when answer and task rows share the cap", () => {
    const mirror = waitingMirror(
      [item("task", "T1")],
      Array.from({ length: 40 }, (_, index) => ({
        ref: `A${index + 1}`,
        title: "Tracked question",
        state: index < 31 ? ("answered" as const) : ("owed" as const),
      })),
    );
    expect(mirror.waiting.length + (mirror.waitingAnswers?.length ?? 0)).toBe(30);
    expect(mirror.waitingCounts).toMatchObject({ answer: 31, owed: 9, task: 1, live: 1 });
    expect(waitingTotal(mirror.waitingCounts)).toBe(1);
    expect(waitingTotalWithAnswers(mirror.waitingCounts)).toBe(32);
    const answerOnly = waitingMirror(
      [],
      [{ ref: "A1", title: "Tracked question", state: "answered" }],
    ).waitingCounts;
    expect(answerOnly).toMatchObject({ answer: 1, owed: 0, live: 0 });
    expect(waitingTotal(answerOnly)).toBe(0);
    expect(waitingTotalWithAnswers(answerOnly)).toBe(1);
  });
  it("counts only open items nobody has sent an answer for, and keeps the rest exact", () => {
    const { waitingCounts } = waitingMirror([
      item("question", "Q1"),
      item("question", "Q2", "deferred"),
      item("question", "Q3", "open", { sent: true }),
      item("question", "Q4", "discussing"),
      item("question", "Q5", "dismissed", { userChangedAt: "2026-11-20T12:00:00.000Z" }),
      item("task", "T1"),
      item("task", "T2", "settled"),
    ]);
    expect(waitingCounts).toEqual({
      question: 1,
      task: 1,
      discussing: 1,
      liveQuestions: 4,
      live: 5,
    });
  });

  it("groups by kind and keeps closed questions the user changed", () => {
    const { waiting } = waitingMirror([
      item("task", "T1"),
      item("question", "Q2", "dismissed", { userChangedAt: "2026-11-20T12:00:00.000Z" }),
      item("question", "Q1"),
    ]);
    expect(waiting.map((entry) => entry.ref)).toEqual(["Q2", "Q1", "T1"]);
  });

  it("keeps every question and caps the other kinds, with exact counts", () => {
    const items = [
      item("question", "Q0", "deferred"),
      item("question", "Q1", "discussing"),
      item("question", "Q2", "open", { sent: true }),
      ...Array.from({ length: WAITING_ITEMS_LIMIT + 4 }, (_, index) => item("task", `T${index}`)),
    ];
    const { waiting, waitingCounts } = waitingMirror(items);
    expect(waiting.filter((entry) => entry.kind === "question")).toHaveLength(3);
    expect(waiting.filter((entry) => entry.kind !== "question")).toHaveLength(WAITING_ITEMS_LIMIT);
    expect(waitingCounts).toMatchObject({
      task: WAITING_ITEMS_LIMIT + 4,
      discussing: 1,
      liveQuestions: 3,
      live: WAITING_ITEMS_LIMIT + 7,
    });
  });
});

const decodeCounts = Schema.decodeUnknownSync(WaitingCounts);
const encodeCounts = Schema.encodeSync(WaitingCounts);

describe("WaitingCounts", () => {
  it("reads counts stored before the exact numbers were kept as missing, not zero", () => {
    expect(decodeCounts({ question: 1, qa: 0, task: 2 })).toEqual({
      question: 1,
      task: 2,
    });
  });

  it("always sends the retired qa count as zero for mobile builds that require it", () => {
    expect(encodeCounts({ question: 1, task: 2, live: 3 })).toEqual({
      question: 1,
      qa: 0,
      task: 2,
      live: 3,
    });
  });
});

describe("waitingDisplayRows", () => {
  it("lists at most the limit, preferring what waits on the user, grouped by kind", () => {
    const rows = waitingDisplayRows([
      item("question", "Q0", "deferred"),
      item("question", "Q9", "dismissed", { userChangedAt: "2026-11-20T12:00:00.000Z" }),
      ...Array.from({ length: WAITING_ITEMS_LIMIT }, (_, index) => item("task", `T${index}`)),
    ]);
    expect(rows).toHaveLength(WAITING_ITEMS_LIMIT);
    expect(rows.every((row) => row.kind === "task")).toBe(true);
  });
});

describe("questionWaitingItems", () => {
  const question = (id: string, patch: Partial<ThreadQuestion> = {}): ThreadQuestion => ({
    id,
    prompt: `Should ${id} ship?`,
    options: [],
    recommendedOptionIds: [],
    multiSelect: false,
    state: "open",
    createdAt: "2026-01-01T00:00:00.000Z",
    closedAt: null,
    answer: null,
    answeredBy: null,
    replacedBy: null,
    ...patch,
  });
  const message = MessageId.make("message-1");

  it("keeps the original reference and latest action key through dismissal and reopening", () => {
    const at = "2026-01-02T00:00:00.000Z";
    const prompt = "Should it ship?";
    const original = question("Q1", {
      prompt,
      state: "replaced",
      replacedBy: "Q2",
      answeredBy: "user",
      answer: { chosenOptionIds: [], notes: "Ship", submittedAt: at },
    });
    const parent = { ...original, id: "Q2", replacedBy: "Q3" };
    const latest = question("Q3", { prompt });
    expect(questionWaitingItems({ questions: [parent, latest] })).toMatchObject([
      { ref: "Q2", key: "Q3" },
    ]);
    expect(
      questionWaitingItems({ questions: [{ ...parent, answer: null }, latest] }),
    ).toMatchObject([{ ref: "Q3", key: "Q3" }]);
    for (const current of [latest, { ...latest, state: "withdrawn" as const, userChangedAt: at }]) {
      expect(questionWaitingItems({ questions: [original, parent, current] })).toMatchObject([
        { ref: "Q1", key: "Q3" },
      ]);
    }
  });

  it("maps each waiting question with its sent and discussing marks, and user dismissals", () => {
    expect(
      questionWaitingItems({
        questions: [
          question("Q1"),
          question("Q2", { state: "deferred", userChangedAt: "2026-01-02T00:00:00.000Z" }),
          question("Q3", { sentInMessageId: message }),
          question("Q4", { state: "deferred", discussedInMessageId: message }),
          question("Q5", { state: "withdrawn", userChangedAt: "2026-01-02T00:00:00.000Z" }),
          question("Q6", { state: "withdrawn" }),
          question("Q7", { state: "answered" }),
        ],
      }),
    ).toEqual([
      {
        kind: "question",
        ref: "Q1",
        key: "Q1",
        title: "Should Q1 ship?",
        since: "2026-01-01T00:00:00.000Z",
        state: "open",
      },
      {
        kind: "question",
        ref: "Q2",
        key: "Q2",
        title: "Should Q2 ship?",
        since: "2026-01-01T00:00:00.000Z",
        state: "deferred",
        userChangedAt: "2026-01-02T00:00:00.000Z",
      },
      {
        kind: "question",
        ref: "Q3",
        key: "Q3",
        title: "Should Q3 ship?",
        since: "2026-01-01T00:00:00.000Z",
        state: "open",
        sent: true,
      },
      {
        kind: "question",
        ref: "Q4",
        key: "Q4",
        title: "Should Q4 ship?",
        since: "2026-01-01T00:00:00.000Z",
        state: "discussing",
        deferred: true,
      },
      {
        kind: "question",
        ref: "Q5",
        key: "Q5",
        title: "Should Q5 ship?",
        since: "2026-01-01T00:00:00.000Z",
        state: "dismissed",
        settledBy: "user",
        userChangedAt: "2026-01-02T00:00:00.000Z",
      },
    ]);
  });

  it("marks a pick or note that no message carries yet", () => {
    const answer = (
      chosenOptionIds: string[],
      notes: string,
      submittedAt: string | null = null,
    ) => ({
      answer: { chosenOptionIds, notes, submittedAt },
    });
    const rows = questionWaitingItems({
      questions: [
        question("Q1", answer(["yes"], "")),
        question("Q2", { state: "deferred", ...answer([], "Later") }),
        question("Q3", answer([], "  ")),
        question("Q4", { ...answer(["yes"], ""), sentInMessageId: message }),
        question("Q5", { ...answer(["yes"], "Why?"), discussedInMessageId: message }),
        question("Q6"),
      ],
    });
    expect(rows.filter((row) => row.drafted).map((row) => row.ref)).toEqual(["Q1", "Q2"]);
    expect(
      sameWaitingItems(
        rows,
        rows.map(({ drafted: _drafted, ...row }) => row),
      ),
    ).toBe(false);
  });

  it("names each choice's design group and its title", () => {
    const design = (groupId: string) => ({ design: { groupId, options: [] } });
    const rows = questionWaitingItems({
      questions: [question("Q1", design("G1")), question("Q2", design("G2")), question("Q3")],
      designGroups: [
        {
          id: "G1",
          title: "Settings page layout",
          summary: "",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    expect(rows.map((row) => [row.ref, row.group, row.groupTitle])).toEqual([
      ["Q1", "G1", "Settings page layout"],
      ["Q2", "G2", undefined],
      ["Q3", undefined, undefined],
    ]);
  });
});

describe("taskWaitingItems", () => {
  const task = (id: string, patch: Partial<ListItem> = {}): ListItem => ({
    id,
    text: `Task ${id}`,
    state: "open",
    owner: "you",
    createdAt: "2026-01-01T00:00:00.000Z",
    doneAt: null,
    details: "",
    parentId: null,
    links: [],
    ref: `T${id}`,
    ...patch,
  });

  it("maps only the user's open tasks, discussing while the user took one into chat", () => {
    expect(
      taskWaitingItems({
        items: [
          task("1"),
          task("2", { discussedInMessageId: MessageId.make("message-1") }),
          task("3", { state: "done" }),
          task("4", { owner: "agent" }),
        ],
      }),
    ).toEqual([
      {
        kind: "task",
        ref: "T1",
        key: "1",
        title: "Task 1",
        since: "2026-01-01T00:00:00.000Z",
        state: "open",
      },
      {
        kind: "task",
        ref: "T2",
        key: "2",
        title: "Task 2",
        since: "2026-01-01T00:00:00.000Z",
        state: "discussing",
      },
    ]);
  });
});

const decodeItem = Schema.decodeUnknownSync(WaitingItemSummary);
const decodeAnswer = Schema.decodeUnknownSync(TrackedAnswerWaitingRow);
// The row schemas as clients built before the field existed declare them.
const decodeOlderItem = Schema.decodeUnknownSync(
  WaitingItemSummary.mapFields(({ since: _since, ...fields }) => fields),
);
const decodeOlderAnswer = Schema.decodeUnknownSync(
  TrackedAnswerWaitingRow.mapFields(({ since: _since, ...fields }) => fields),
);

describe("waiting row timestamps", () => {
  const row = { kind: "question", ref: "Q1", key: "Q1", title: "Ship?", state: "open" };
  const answer = { ref: "A1", title: "Why?", state: "answered" };
  const since = "2026-01-01T00:00:00.000Z";

  it("decodes rows from older servers, which send no time", () => {
    expect(decodeItem(row)).toEqual(row);
    expect(decodeAnswer(answer)).toEqual(answer);
  });

  it("lets older clients decode rows that carry a time", () => {
    expect(decodeOlderItem({ ...row, since })).toEqual(row);
    expect(decodeOlderAnswer({ ...answer, since })).toEqual(answer);
  });
});

describe("design groups in Waiting", () => {
  const choice = (ref: string, state: WaitingItemState, extra: Partial<WaitingItemSummary> = {}) =>
    item("question", ref, state, { group: "G1", ...extra });

  it("counts each choice of a design group as its own row, so counts minus rows stay right", () => {
    const { waiting, waitingCounts } = waitingMirror([
      choice("Q1", "open"),
      choice("Q2", "open"),
      choice("Q3", "discussing"),
      item("question", "Q4"),
      item("question", "Q5", "open", { group: "G2", sent: true }),
      item("task", "T1"),
    ]);
    expect(waiting.map((row) => [row.ref, row.group])).toEqual([
      ["Q1", "G1"],
      ["Q2", "G1"],
      ["Q3", "G1"],
      ["Q4", undefined],
      ["Q5", "G2"],
      ["T1", undefined],
    ]);
    expect(waitingCounts).toMatchObject({
      question: 3,
      task: 1,
      discussing: 1,
      liveQuestions: 5,
      live: 6,
    });
    // A client listing the first three rows shows the rest as "+N more".
    expect(waitingTotal(waitingCounts) - 3).toBe(1);
    expect((waitingCounts.live ?? 0) - waitingDisplayRows(waiting).length).toBe(0);
  });

  it("lets older clients decode a grouped row as a plain question row", () => {
    const decodeBeforeGroups = Schema.decodeUnknownSync(
      WaitingItemSummary.mapFields(({ group: _group, groupTitle: _title, ...fields }) => fields),
    );
    const row = { kind: "question", ref: "Q1", key: "Q1", title: "Tabs?", state: "open" };
    expect(decodeBeforeGroups({ ...row, group: "G1", groupTitle: "Settings layout" })).toEqual(row);
  });
});

const decodeSummary = Schema.decodeUnknownSync(WaitingItemSummary);

describe("question targets", () => {
  const goal = "00000000-0000-4000-8000-000000000001";
  const asked = {
    id: "Q1",
    prompt: "Ship it?",
    options: [],
    recommendedOptionIds: [],
    multiSelect: false,
    state: "open",
    createdAt: "2026-12-01T00:00:00.000Z",
    closedAt: null,
    answer: null,
    answeredBy: null,
    replacedBy: null,
  } as unknown as ThreadQuestion;

  it("carries a question's target onto its row, apart from its design group", () => {
    const rows = questionWaitingItems({
      questions: [
        { ...asked, design: { groupId: "G1", options: [] } } as ThreadQuestion,
        { ...asked, id: "Q2", targetGroupId: goal } as ThreadQuestion,
      ],
      designGroups: [{ id: "G1", title: "Layout", summary: "", createdAt: asked.createdAt }],
    });
    expect(rows.map((row) => [row.ref, row.group, row.targetGroupId])).toEqual([
      ["Q1", "G1", undefined],
      ["Q2", undefined, goal],
    ]);
    expect(decodeSummary(rows[1])).toMatchObject({
      targetGroupId: goal,
    });
  });

  it("treats a retagged row as a change, so the mirror is rebuilt", () => {
    const untagged = questionWaitingItems({ questions: [asked] });
    const tagged = questionWaitingItems({
      questions: [{ ...asked, targetGroupId: goal } as ThreadQuestion],
    });
    expect(sameWaitingItems(untagged, tagged)).toBe(false);
    expect(
      sameWaitingItems(
        tagged,
        tagged.map((row) => ({ ...row })),
      ),
    ).toBe(true);
  });
});

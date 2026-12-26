import type {
  ThreadQuestion,
  ThreadWorkspace,
  WaitingCounts,
  WaitingItemSummary,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  closedQuestionOutcome,
  createQuestionDraftSaver,
  createQuestionDraftSavers,
  designGroupAnswerRecords,
  questionAfterSave,
  waitingRefreshKey,
  workspaceQuestionRows,
  toggleQuestionOption,
  type QuestionDraft,
  QUESTION_SNOOZE_CHOICES,
  snoozeChoiceWake,
} from "./questionCard.logic";

const options = [
  { id: "a", label: "Alpha", description: "" },
  { id: "b", label: "Beta", description: "" },
  { id: "c", label: "Gamma", description: "" },
];

const question = (overrides: Partial<ThreadQuestion> = {}): ThreadQuestion => ({
  id: "Q1",
  prompt: "Pick one",
  options,
  recommendedOptionIds: [],
  multiSelect: false,
  state: "open",
  createdAt: "2026-01-01T00:00:00.000Z",
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
  ...overrides,
});

const workspace = (revision: number, questions: ThreadQuestion[]) =>
  ({ revision, questions }) as unknown as ThreadWorkspace;

describe("toggleQuestionOption", () => {
  it.each([
    { multiSelect: false, chosen: [], tap: "b", next: ["b"] },
    { multiSelect: false, chosen: ["a"], tap: "b", next: ["b"] },
    { multiSelect: false, chosen: ["b"], tap: "b", next: [] },
    { multiSelect: true, chosen: ["c"], tap: "a", next: ["a", "c"] },
    { multiSelect: true, chosen: ["a", "c"], tap: "a", next: ["c"] },
  ])("multiSelect $multiSelect, $chosen tapped $tap gives $next", (row) => {
    expect(
      toggleQuestionOption({ options, multiSelect: row.multiSelect }, row.chosen, row.tap),
    ).toEqual(row.next);
  });
});

describe("closedQuestionOutcome", () => {
  it.each([
    { state: "open" as const, answer: null, replacedBy: null, outcome: null },
    { state: "deferred" as const, answer: null, replacedBy: null, outcome: null },
    {
      state: "answered" as const,
      answer: { chosenOptionIds: ["c", "a"], notes: " soon ", submittedAt: "2026-01-02T00:00:00Z" },
      replacedBy: null,
      outcome: "Alpha, Gamma · “soon”",
    },
    {
      state: "answered" as const,
      answer: {
        chosenOptionIds: ["a"],
        notes: "soon\n\nbut   not\tyet",
        submittedAt: "2026-01-02T00:00:00Z",
      },
      replacedBy: null,
      outcome: "Alpha · “soon but not yet”",
    },
    {
      state: "answered" as const,
      answer: { chosenOptionIds: [], notes: "", submittedAt: "2026-01-02T00:00:00Z" },
      replacedBy: null,
      outcome: "Answered",
    },
    {
      state: "withdrawn" as const,
      answer: null,
      replacedBy: null,
      userChangedAt: "2026-01-02T00:00:00Z",
      outcome: "Dismissed",
    },
    // The agent withdrew it: it keeps its full card, so it can still be answered.
    { state: "withdrawn" as const, answer: null, replacedBy: null, outcome: null },
    { state: "replaced" as const, answer: null, replacedBy: "Q4", outcome: "Replaced by Q4" },
  ])("$state reads $outcome", ({ outcome, ...fields }) => {
    expect(closedQuestionOutcome(question(fields))).toBe(outcome);
  });
});

describe("waitingRefreshKey", () => {
  const run = { runId: "run-1", completedAt: null };
  const counts: WaitingCounts = { question: 1, task: 1, liveQuestions: 1 };
  const row = (key: string, extra: Partial<WaitingItemSummary> = {}): WaitingItemSummary => ({
    kind: "question",
    ref: key,
    key,
    title: `Question ${key}`,
    state: "open",
    ...extra,
  });
  const taskRow: WaitingItemSummary = {
    kind: "task",
    ref: "T1",
    key: "t1",
    title: "x",
    state: "open",
  };
  const key = waitingRefreshKey(run, [row("Q1"), taskRow], counts);

  it("changes when one open question replaces another though the counts stay equal", () => {
    expect(waitingRefreshKey(run, [row("Q2"), taskRow], counts)).not.toBe(key);
  });

  it("changes when a deferred question with a queued answer reopens though the counts stay equal", () => {
    const queued = { ...counts, question: 0 };
    expect(waitingRefreshKey(run, [row("Q1", { state: "open", sent: true })], queued)).not.toBe(
      waitingRefreshKey(run, [row("Q1", { state: "deferred", sent: true })], queued),
    );
  });

  it.each([
    {
      change: "a question dismissed",
      next: () => waitingRefreshKey(run, [taskRow], { ...counts, question: 0, liveQuestions: 0 }),
    },
    {
      change: "the run ending",
      next: () =>
        waitingRefreshKey(
          { ...run, completedAt: "2026-01-01T00:00:00Z" },
          [row("Q1"), taskRow],
          counts,
        ),
    },
  ])("changes on $change", ({ next }) => {
    expect(next()).not.toBe(key);
  });

  it("changes when a task closes, listed or past the listed rows", () => {
    expect(waitingRefreshKey(run, [row("Q1")], counts)).not.toBe(key);
    expect(waitingRefreshKey(run, [row("Q1"), taskRow], { ...counts, task: 0 })).not.toBe(key);
    const discussed = { ...counts, task: 0, live: 2 };
    expect(waitingRefreshKey(run, [row("Q1")], { ...discussed, live: 1 })).not.toBe(
      waitingRefreshKey(run, [row("Q1")], discussed),
    );
  });
});

describe("workspaceQuestionRows", () => {
  const since = "2026-01-01T00:00:00.000Z";
  it("lists open and deferred questions as the server does, and leaves closed ones out", () => {
    expect(
      workspaceQuestionRows({
        questions: [
          question({ id: "Q1", prompt: "Pick one" }),
          question({ id: "Q2", state: "deferred", sentInMessageId: "m1" as never }),
          question({
            id: "Q3",
            state: "deferred",
            discussedInMessageId: "m2" as never,
            snooze: { wake: { until: "needed" }, note: "Before billing.", since },
          }),
          question({ id: "Q4", state: "answered" }),
          question({ id: "Q5", state: "withdrawn", userChangedAt: since }),
        ],
      }),
    ).toEqual([
      { kind: "question", ref: "Q1", key: "Q1", title: "Pick one", since, state: "open" },
      {
        kind: "question",
        ref: "Q2",
        key: "Q2",
        title: "Pick one",
        since,
        state: "deferred",
        sent: true,
      },
      {
        kind: "question",
        ref: "Q3",
        key: "Q3",
        title: "Pick one",
        since,
        state: "discussing",
        deferred: true,
        snooze: { until: "needed" },
      },
    ]);
  });

  it("names a design choice's group and the group's title", () => {
    const [row] = workspaceQuestionRows({
      questions: [question({ id: "Q1", design: { groupId: "G1", options: [] } })],
      designGroups: [{ id: "G1", title: "Settings layout", summary: "", createdAt: since }],
    });
    expect(row).toMatchObject({ key: "Q1", group: "G1", groupTitle: "Settings layout" });
  });
});

describe("designGroupAnswerRecords", () => {
  const picked = (id: string, choice: string, revision = 1) =>
    question({
      id,
      answer: { chosenOptionIds: [choice], notes: "", submittedAt: null, draftRevision: revision },
    });
  const shown = workspace(3, [picked("Q1", "a"), question({ id: "Q2" }), picked("Q3", "c")]);
  const answer = (input: Partial<Parameters<typeof designGroupAnswerRecords>[0]> = {}) =>
    designGroupAnswerRecords({
      threadId: "thread",
      workspace: shown,
      questionIds: ["Q1", "Q2", "Q3"],
      flushed: [{ saved: null }, { saved: null }, { saved: null }],
      discussing: new Set(),
      ...input,
    });

  it("gives each picked choice's answer once and leaves unpicked ones out", () => {
    expect(answer()?.map((record) => [record.questionId, record.choice])).toEqual([
      ["Q1", "Alpha"],
      ["Q3", "Gamma"],
    ]);
  });

  it("reads picks from the newest saved workspace when one is newer than the one shown", () => {
    const saved = workspace(5, [picked("Q1", "a"), picked("Q2", "b", 2), picked("Q3", "c")]);
    const older = workspace(4, [picked("Q1", "a")]);
    expect(
      answer({ flushed: [{ saved: older }, { saved: saved }, { saved: null }] })?.map(
        (record) => record.questionId,
      ),
    ).toEqual(["Q1", "Q2", "Q3"]);
  });

  it("only answers the group's choices and skips ones the composer is discussing", () => {
    expect(
      answer({ questionIds: ["Q1", "Q3"], discussing: new Set(["Q3"]) })?.map(
        (record) => record.questionId,
      ),
    ).toEqual(["Q1"]);
  });

  it("is null when any choice's save failed, so nothing goes in the composer", () => {
    expect(answer({ flushed: [{ saved: null }, null, { saved: null }] })).toBeNull();
  });
});

describe("questionAfterSave", () => {
  const shown = question({ prompt: "Shown" });
  it("uses the saved question only when its workspace is newer than the one shown", () => {
    const saved = question({ prompt: "Saved" });
    expect(questionAfterSave(shown, 4, { saved: workspace(5, [saved]) })).toBe(saved);
    expect(questionAfterSave(shown, 5, { saved: workspace(5, [saved]) })).toBe(shown);
    expect(questionAfterSave(shown, 4, { saved: null })).toBe(shown);
  });
  it("is null when the last save failed", () => {
    expect(questionAfterSave(shown, 4, null)).toBeNull();
  });
});

const manualTimers = () => {
  const queue: Array<() => void> = [];
  return {
    timers: {
      set: (run: () => void) => {
        queue.push(run);
        return queue.length as unknown as ReturnType<typeof setTimeout>;
      },
      clear: (timer: ReturnType<typeof setTimeout>) => {
        queue[(timer as unknown as number) - 1] = () => {};
      },
    },
    fire: () => queue.splice(0).forEach((run) => run()),
  };
};
const base: QuestionDraft = { chosenOptionIds: [], notes: "" };

describe("createQuestionDraftSaver", () => {
  it("sends a waiting note together with a later choice, in one write", async () => {
    const writes: QuestionDraft[] = [];
    const saver = createQuestionDraftSaver<number>(
      async (draft) => (writes.push(draft), writes.length),
      { timers: manualTimers().timers },
    );
    const note = saver.edit(base, { notes: "because" }, 600);
    const choice = saver.edit(base, { chosenOptionIds: ["a"] });
    expect(await Promise.all([note, choice])).toEqual([true, true]);
    expect(writes).toEqual([{ chosenOptionIds: ["a"], notes: "because" }]);
  });

  it("flush sends a waiting note and reports the newest save", async () => {
    const writes: QuestionDraft[] = [];
    const saver = createQuestionDraftSaver<number>(async (draft) => (writes.push(draft), 7), {
      timers: manualTimers().timers,
    });
    void saver.edit(base, { notes: "draft" }, 600);
    expect(saver.pending()).toEqual({ chosenOptionIds: [], notes: "draft" });
    expect(await saver.flush()).toEqual({ saved: 7 });
    expect(writes).toEqual([{ chosenOptionIds: [], notes: "draft" }]);
    expect(saver.pending()).toBeNull();
  });

  it("keeps a failed write's values and sends them again on the next flush", async () => {
    const writes: QuestionDraft[] = [];
    let online = false;
    const saver = createQuestionDraftSaver<number>(
      async (draft) => {
        writes.push(draft);
        return online ? 9 : null;
      },
      { timers: manualTimers().timers },
    );
    expect(await saver.edit(base, { chosenOptionIds: ["b"], notes: "why" })).toBe(false);
    expect(saver.pending()).toEqual({ chosenOptionIds: ["b"], notes: "why" });
    expect(await saver.flush()).toBeNull();
    online = true;
    expect(await saver.flush()).toEqual({ saved: 9 });
    expect(writes).toEqual([
      { chosenOptionIds: ["b"], notes: "why" },
      { chosenOptionIds: ["b"], notes: "why" },
      { chosenOptionIds: ["b"], notes: "why" },
    ]);
    expect(saver.pending()).toBeNull();
  });

  it("keeps a newer saved edit when an older write fails after it was sent", async () => {
    const writes: QuestionDraft[] = [];
    let releaseFirst: () => void = () => {};
    const firstGate = new Promise<void>((resolve) => (releaseFirst = resolve));
    const saver = createQuestionDraftSaver<number>(
      async (draft) => {
        writes.push(draft);
        if (writes.length === 1) {
          await firstGate;
          return null;
        }
        return writes.length;
      },
      { timers: manualTimers().timers },
    );
    const first = saver.edit(base, { chosenOptionIds: ["a"] });
    const second = saver.edit(base, { notes: "newer" });
    releaseFirst();
    expect(await Promise.all([first, second])).toEqual([false, true]);
    expect(saver.pending()).toBeNull();
    expect(await saver.flush()).toEqual({ saved: null });
    expect(writes).toEqual([
      { chosenOptionIds: ["a"], notes: "" },
      { chosenOptionIds: ["a"], notes: "newer" },
    ]);
  });

  it("merges an edit made while a save is in flight over the values in flight", async () => {
    const writes: QuestionDraft[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const saver = createQuestionDraftSaver<number>(
      async (draft) => {
        writes.push(draft);
        if (writes.length === 1) await gate;
        return writes.length;
      },
      { timers: manualTimers().timers },
    );
    const first = saver.edit(base, { chosenOptionIds: ["a"] });
    const second = saver.edit(base, { notes: "and why" });
    release();
    await Promise.all([first, second]);
    expect(writes).toEqual([
      { chosenOptionIds: ["a"], notes: "" },
      { chosenOptionIds: ["a"], notes: "and why" },
    ]);
  });
});

describe("createQuestionDraftSavers", () => {
  const setup = () => {
    const writes: QuestionDraft[] = [];
    let created = 0;
    let gate: Promise<void> | null = null;
    const savers = createQuestionDraftSavers<string, ThreadWorkspace>(
      (key) => key,
      () => {
        created += 1;
        return async (draft) => {
          writes.push(draft);
          await gate;
          return workspace(writes.length, []);
        };
      },
      manualTimers().timers,
    );
    const hold = (gated: boolean) => {
      let open: () => void = () => {};
      gate = gated ? new Promise<void>((resolve) => (open = resolve)) : null;
      return () => open();
    };
    return { savers, writes, created: () => created, hold };
  };

  it("carries a note queued after a remount across a settling write into the next flush", async () => {
    const { savers, writes, hold } = setup();
    const releaseFirst = savers.hold("Q1");
    const settle = hold(true);
    const choice = savers.draft("Q1").edit(base, { chosenOptionIds: ["a"] });
    releaseFirst();
    // The remounted card renders before its hold, and the write settles in between.
    const remounted = savers.draft("Q1");
    expect(remounted.pending()).toEqual({ chosenOptionIds: ["a"], notes: "" });
    hold(false);
    settle();
    await choice;
    const releaseSecond = savers.hold("Q1");
    void remounted.edit({ chosenOptionIds: ["a"], notes: "" }, { notes: "queued" }, 600);
    expect(await savers.draft("Q1").flush()).not.toBeNull();
    expect(writes).toEqual([
      { chosenOptionIds: ["a"], notes: "" },
      { chosenOptionIds: ["a"], notes: "queued" },
    ]);
    releaseSecond();
  });

  it("reports a failed flush as null, and an idle question as nothing saved", async () => {
    const savers = createQuestionDraftSavers<string, number>(
      (key) => key,
      () => async () => null,
      manualTimers().timers,
    );
    expect(await savers.draft("Q1").flush()).toEqual({ saved: null });
    const release = savers.hold("Q1");
    void savers.draft("Q1").edit(base, { notes: "unsaved" }, 600);
    expect(await savers.draft("Q1").flush()).toBeNull();
    release();
  });

  it("shares one saver while one card replaces another, as a question moves section", async () => {
    const { savers, writes, created } = setup();
    const releaseWaiting = savers.hold("Q1");
    void savers.draft("Q1").edit(base, { notes: "half typed" }, 600);
    const releaseDeferred = savers.hold("Q1");
    releaseWaiting();
    void savers.draft("Q1").edit(base, { chosenOptionIds: ["b"] }, 600);
    await savers.draft("Q1").flush();
    expect(writes).toEqual([{ chosenOptionIds: ["b"], notes: "half typed" }]);
    expect(created()).toBe(1);
    releaseDeferred();
  });

  it("drops an idle saver once unheld, keeps one with a waiting write until it finishes", async () => {
    const { savers, created } = setup();
    const release = savers.hold("Q1");
    await savers.draft("Q1").edit(base, { notes: "saved" });
    // Idle: the finished write's workspace is not kept for a later flush.
    expect(await savers.draft("Q1").flush()).toEqual({ saved: null });
    release();
    expect(savers.draft("Q1").pending()).toBeNull();

    const waiting = savers.draft("Q2").edit(base, { notes: "typed then closed" }, 600);
    expect(savers.draft("Q2").pending()).toEqual({
      chosenOptionIds: [],
      notes: "typed then closed",
    });
    await savers.draft("Q2").flush();
    await waiting;
    void savers.draft("Q2").edit(base, { notes: "again" }, 600);
    // Q1 once, Q2 twice: the finished, unheld Q2 saver was dropped and made again.
    expect(created()).toBe(3);
  });
});

describe("snoozeChoiceWake", () => {
  it("wakes each Snooze choice as the desktop's matching entry does", () => {
    const now = new Date(2026, 11, 10, 22, 30);
    expect(QUESTION_SNOOZE_CHOICES.map((choice) => snoozeChoiceWake(choice.id, now))).toEqual([
      { until: "reopened" },
      { until: "turns", turns: 5 },
      { until: "time", at: new Date(2026, 11, 10, 23, 30).toISOString() },
      { until: "time", at: new Date(2026, 11, 11, 2, 30).toISOString() },
      { until: "time", at: new Date(2026, 11, 11, 9, 0).toISOString() },
    ]);
    expect(snoozeChoiceWake("forever", now)).toBeNull();
  });
});

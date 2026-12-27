import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  ThreadQuestion,
  ThreadQuestionStateUpdate,
  ThreadQuestionUpdateInput,
  ThreadWorkspace,
  threadDesignGroup,
  threadQuestionListTitle,
  threadQuestionTitle,
} from "./threadWorkspace.ts";

const decodeQuestion = Schema.decodeUnknownSync(ThreadQuestion);
const decodeWorkspace = Schema.decodeUnknownSync(ThreadWorkspace);

const question = {
  id: "Q1",
  prompt: "Which team owns the staging alerts channel?",
  options: [],
  recommendedOptionIds: [],
  multiSelect: false,
  state: "answered",
  createdAt: "2026-01-01T00:00:00.000Z",
  closedAt: "2026-01-02T00:00:00.000Z",
  answer: { chosenOptionIds: [], notes: "Platform", submittedAt: "2026-01-02T00:00:00.000Z" },
  answeredBy: "agent",
  replacedBy: null,
};

describe("ThreadQuestion", () => {
  it("decodes a question written before it could name the message it was answered from", () => {
    const decoded = decodeQuestion(question);
    expect(decoded.settledFromMessageId).toBeUndefined();
    expect(
      decodeWorkspace({
        threadId: "thread-1",
        revision: 1,
        items: [],
        artifacts: [],
        questions: [question],
        summaryNotes: "",
        childPreamble: "",
        updatedAt: null,
      }).questions[0]?.state,
    ).toBe("answered");
  });

  it("keeps the message an agent recorded the answer from", () => {
    expect(
      decodeQuestion({ ...question, settledFromMessageId: "message-7" }).settledFromMessageId,
    ).toBe("message-7");
  });
});

// The schemas as clients built before design groups declare them.
const OlderQuestion = ThreadQuestion.mapFields(({ design: _design, ...fields }) => fields);
const decodeOlderWorkspace = Schema.decodeUnknownSync(
  ThreadWorkspace.mapFields(({ designGroups: _groups, questions: _questions, ...fields }) => ({
    ...fields,
    questions: Schema.Array(OlderQuestion),
  })),
);
const encodeWorkspace = Schema.encodeSync(ThreadWorkspace);

describe("design groups", () => {
  const grouped = {
    ...question,
    id: "Q2",
    state: "open",
    closedAt: null,
    answer: null,
    answeredBy: null,
    options: [
      { id: "tabs", label: "Tabs", description: "One section at a time." },
      { id: "scroll", label: "One scroll", description: "Every section on one page." },
    ],
    recommendedOptionIds: ["tabs"],
    design: {
      groupId: "G1",
      options: [
        { optionId: "tabs", cost: "A click", mockAttachmentId: "thread-1-page-html" },
        { optionId: "scroll", marks: ["current"], futureField: true },
      ],
      futureField: "ignored",
    },
  };
  const workspace = {
    threadId: "thread-1",
    revision: 2,
    items: [],
    artifacts: [],
    questions: [
      question,
      grouped,
      { ...grouped, id: "Q3", state: "replaced", replacedBy: "Q4" },
      { ...question, id: "Q4", state: "open", closedAt: null, answer: null, answeredBy: null },
    ],
    designGroups: [
      { id: "G1", title: "Settings layout", summary: "", createdAt: "2026-01-01T00:00:00.000Z" },
    ],
    summaryNotes: "",
    childPreamble: "",
    updatedAt: null,
  };

  it("reads a group with its current choices in the order they were asked", () => {
    const decoded = decodeWorkspace(workspace);
    const found = threadDesignGroup(decoded, "G1");
    expect(found?.group.title).toBe("Settings layout");
    expect(found?.questions.map((entry) => entry.id)).toEqual(["Q2"]);
    expect(found?.questions[0]?.design?.options[1]).toEqual({
      optionId: "scroll",
      marks: ["current"],
    });
    expect(threadDesignGroup(decoded, "G2")).toBeUndefined();
  });

  it("lets a client built before design groups open the thread and see plain questions", () => {
    const decoded = decodeOlderWorkspace(
      JSON.parse(JSON.stringify(encodeWorkspace(decodeWorkspace(workspace)))),
    );
    expect(decoded).not.toHaveProperty("designGroups");
    expect(decoded.questions[1]).toEqual({
      id: "Q2",
      prompt: question.prompt,
      options: grouped.options,
      recommendedOptionIds: ["tabs"],
      multiSelect: false,
      state: "open",
      createdAt: question.createdAt,
      closedAt: null,
      answer: null,
      answeredBy: null,
      replacedBy: null,
    });
  });
});

describe("snoozed questions", () => {
  const snoozed = {
    ...question,
    state: "deferred",
    closedAt: null,
    answer: null,
    answeredBy: null,
    snooze: {
      wake: { until: "time", at: "2026-12-10T14:00:00.000Z" },
      note: "After the release.",
      since: "2026-12-10T10:00:00.000Z",
    },
  };
  // The question and update schemas as clients/servers built before snoozes declare them.
  const decodeOlderQuestion = Schema.decodeUnknownSync(
    ThreadQuestion.mapFields(({ snooze: _snooze, ...fields }) => fields),
  );
  const decodeOlderUpdate = Schema.decodeUnknownSync(
    ThreadQuestionStateUpdate.mapFields(
      ({ snooze: _snooze, targetGroupId: _target, ...fields }) => fields,
    ),
  );

  it("reads a deferred question stored before snoozes as one with no wake condition", () => {
    const { snooze: _snooze, ...stored } = snoozed;
    expect(decodeQuestion(stored)).toMatchObject({ state: "deferred" });
    expect(decodeQuestion(stored).snooze).toBeUndefined();
  });

  it("keeps each wake condition, and lets an older client see a plain deferred question", () => {
    for (const wake of [
      { until: "reopened" },
      { until: "turns", turns: 5 },
      { until: "time", at: "2026-12-10T14:00:00.000Z" },
      { until: "needed" },
    ])
      expect(
        decodeQuestion({ ...snoozed, snooze: { ...snoozed.snooze, wake } }).snooze?.wake,
      ).toEqual(wake);
    expect(() =>
      decodeQuestion({
        ...snoozed,
        snooze: { ...snoozed.snooze, wake: { until: "turns", turns: 0 } },
      }),
    ).toThrow();
    const older = decodeOlderQuestion(snoozed);
    expect(older.state).toBe("deferred");
    expect(older).not.toHaveProperty("snooze");
    const olderUpdate = decodeOlderUpdate({
      threadId: "thread-1",
      id: "Q1",
      state: "deferred",
      snooze: { wake: { until: "turns", turns: 3 }, note: "Later" },
    });
    expect(olderUpdate).toEqual({ threadId: "thread-1", id: "Q1", state: "deferred" });
  });
});

describe("threadQuestionTitle", () => {
  it("adds an ellipsis only when words or characters were dropped", () => {
    expect(threadQuestionTitle("Ship the\nfix  today?")).toBe("Ship the fix today?");
    expect(threadQuestionTitle("One two three four five six seven eight nine")).toBe(
      "One two three four five six seven eight…",
    );
    expect(threadQuestionTitle(`${"x".repeat(90)}`)).toBe(`${"x".repeat(80)}…`);
  });

  it("keeps enough of a question in a list to read it there", () => {
    const prompt = "Which of the two pictures goes with the post about the new checkout?";
    expect(threadQuestionListTitle(prompt)).toBe(prompt);
    expect(threadQuestionListTitle(`${prompt} ${prompt}`)).toBe(
      `${prompt} Which of the two pictures goes with…`,
    );
  });
});

describe("question targets", () => {
  const goal = "00000000-0000-4000-8000-000000000001";
  const decodeUpdate = Schema.decodeUnknownSync(ThreadQuestionUpdateInput);
  const decodeOlderQuestion = Schema.decodeUnknownSync(
    ThreadQuestion.mapFields(({ targetGroupId: _target, ...fields }) => fields),
  );
  const decodeOlderUpdate = Schema.decodeUnknownSync(
    ThreadQuestionStateUpdate.mapFields(({ targetGroupId: _target, ...fields }) => fields),
  );

  it("keeps a question's target, and lets an older client read it as untagged", () => {
    expect(decodeQuestion({ ...question, targetGroupId: goal }).targetGroupId).toBe(goal);
    expect(() => decodeQuestion({ ...question, targetGroupId: "G1" })).toThrow();
    expect(decodeOlderQuestion({ ...question, targetGroupId: goal })).not.toHaveProperty(
      "targetGroupId",
    );
  });

  it("takes a state change or a target change, never both or neither", () => {
    const base = { threadId: "thread-1", id: "Q1" };
    expect(decodeUpdate({ ...base, state: "withdrawn" })).toEqual({ ...base, state: "withdrawn" });
    expect(decodeUpdate({ ...base, targetGroupId: goal })).toEqual({
      ...base,
      targetGroupId: goal,
    });
    expect(decodeUpdate({ ...base, targetGroupId: null })).toEqual({
      ...base,
      targetGroupId: null,
    });
    expect(() => decodeUpdate({ ...base, state: "open", targetGroupId: goal })).toThrow();
    expect(() => decodeUpdate({ ...base, targetGroupId: goal, answer: { notes: "" } })).toThrow();
    expect(() =>
      decodeUpdate({ ...base, targetGroupId: goal, snooze: { wake: { until: "needed" } } }),
    ).toThrow();
    expect(() => decodeUpdate(base)).toThrow();
    // A server from before targets refuses a retag instead of applying something else.
    expect(() => decodeOlderUpdate({ ...base, targetGroupId: goal })).toThrow();
  });
});

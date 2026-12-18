import { GroupId, MessageId, type ListItem, type ThreadQuestion } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";
import { goalQuestionContext, waitingContextInput } from "./waitingContext.ts";

const question = (id: string, patch: Partial<ThreadQuestion> = {}): ThreadQuestion => ({
  id,
  prompt: `Question ${id}?`,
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
const task = (ref: string, patch: Partial<ListItem> = {}): ListItem => ({
  id: `task-${ref}`,
  text: `Task ${ref}`,
  state: "open",
  owner: "you",
  createdAt: "2026-01-01T00:00:00.000Z",
  doneAt: null,
  details: "",
  parentId: null,
  links: [],
  ref,
  ...patch,
});
const before = "2026-01-02T00:00:00.000Z";
const after = "2026-01-03T00:00:00.000Z";

describe("waitingContextInput", () => {
  it("lists every waiting kind on a user's turn, with discussing and sent marks", () => {
    const input = waitingContextInput({
      questions: [
        question("Q1"),
        question("Q2", {
          state: "deferred",
          discussedInMessageId: MessageId.make("m"),
          snooze: {
            wake: { until: "turns", turns: 3 },
            note: "After the refactor.",
            since: before,
          },
        }),
        question("Q3", { sentInMessageId: MessageId.make("m") }),
        question("Q4", { state: "answered" }),
      ],
      tasks: [
        task("T1", { discussedInMessageId: MessageId.make("m") }),
        task("T2", { state: "done" }),
        task("T3", { owner: "agent" }),
      ],
      userTurn: true,
      sinceMs: Date.parse(before),
    });
    expect(input.waiting).toEqual([
      { kind: "question", ref: "Q1", title: "Question Q1?", state: "open" },
      {
        kind: "question",
        ref: "Q2",
        title: "Question Q2?",
        state: "discussing",
        deferred: true,
        snooze: { wake: { until: "turns", turns: 3 }, note: "After the refactor." },
      },
      { kind: "question", ref: "Q3", title: "Question Q3?", state: "open", sent: true },
      { kind: "task", ref: "T1", title: "Task T1", state: "discussing" },
    ]);
  });

  it("names only what the user changed after their previous message", () => {
    const input = waitingContextInput({
      questions: [
        question("Q1", { state: "withdrawn", userChangedAt: after }),
        question("Q2", { state: "deferred", userChangedAt: before }),
        question("Q3", { state: "deferred", userChangedAt: after }),
      ],
      tasks: [
        task("T1", { state: "done", settledBy: "user", userChangedAt: after }),
        task("T2", { state: "dropped", settledBy: "user", userChangedAt: after }),
        task("Weave", { state: "done", settledBy: "agent" }),
      ],
      userTurn: true,
      sinceMs: Date.parse(before),
    });
    expect(input.changes.map(({ ref, change }) => `${change} ${ref}`)).toEqual([
      "withdrew Q1",
      "snoozed Q3",
      "done T1",
      "cancelled T2",
    ]);
  });

  it("gives a turn without the user's message nothing that waits on the user", () => {
    const input = waitingContextInput({
      questions: [question("Q1", { state: "withdrawn", userChangedAt: after })],
      tasks: [task("T1")],
      userTurn: false,
      sinceMs: null,
    });
    expect(input).toEqual({ waiting: [], changes: [] });
  });

  it("leaves out each kind the session has no tools for", () => {
    const input = waitingContextInput({
      questions: [question("Q1")],
      tasks: [task("T1")],
      userTurn: true,
      sinceMs: null,
      available: { questions: false, lists: true },
    });
    expect(input.waiting.map((item) => item.ref)).toEqual(["T1"]);
    const noLists = waitingContextInput({
      questions: [question("Q1")],
      tasks: [task("T1")],
      userTurn: true,
      sinceMs: null,
      available: { questions: true, lists: false },
    });
    expect(noLists.waiting.map((item) => item.ref)).toEqual(["Q1"]);
  });
});

it("restores every open question without shortening it and keeps snoozes out", () => {
  const active = GroupId.make("00000000-0000-4000-8000-000000000001");
  const paused = GroupId.make("00000000-0000-4000-8000-000000000002");
  const prompt = "  Full wording\n" + "a".repeat(500);
  const questions = [
    ...Array.from({ length: 15 }, (_, i) =>
      question(`Q${i + 1}`, { prompt, targetGroupId: active }),
    ),
    question("Q20", { state: "deferred", targetGroupId: active }),
    question("Q21", { targetGroupId: paused }),
    question("Q22"),
  ];
  const result = goalQuestionContext(
    questions,
    new Map([
      [active, { status: "active", userResumedAt: null }],
      [paused, { status: "paused", userResumedAt: null }],
    ]),
    true,
    Infinity,
  );
  expect(result.restored).toHaveLength(16);
  expect(result.restored[14]?.prompt).toBe(prompt);
  expect(result.restored[15]?.id).toBe("Q22");
  expect(result.routine.map(({ id }) => id)).toEqual(["Q20"]);
});

it("restores a resumed goal once while leaving unrelated questions in routine context", () => {
  const goal = GroupId.make("00000000-0000-4000-8000-000000000001");
  const closed = GroupId.make("00000000-0000-4000-8000-000000000002");
  const questions = [
    question("Q1", { targetGroupId: goal }),
    question("Q2", { targetGroupId: goal, state: "deferred" }),
    question("Q3"),
    question("Q4", { targetGroupId: closed, userChangedAt: after }),
  ];
  const goals = new Map([
    [goal, { status: "active", userResumedAt: after }],
    [closed, { status: "done", userResumedAt: null }],
  ]);
  const first = goalQuestionContext(questions, goals, false, Date.parse(before));
  expect(first.restored.map(({ id }) => id)).toEqual(["Q1"]);
  expect(first.routine.map(({ id }) => id)).toEqual(["Q2", "Q3"]);
  const next = goalQuestionContext(questions, goals, false, Date.parse(after));
  expect(next.restored).toEqual([]);
});

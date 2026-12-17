import { describe, expect, it } from "vite-plus/test";

import {
  adjacentQueueStep,
  nextQueuedQuestion,
  queueSwipeDirection,
  questionQueueProgress,
  questionQueueOrder,
  questionQueueSteps,
  questionWaitsInQueue,
} from "./questionQueue.logic";

const question = (id: string, state: string, sentInMessageId?: string) =>
  ({ id, state, ...(sentInMessageId === undefined ? {} : { sentInMessageId }) }) as Parameters<
    typeof questionWaitsInQueue
  >[0];

it("queues only open questions no sent message carries", () => {
  expect(questionWaitsInQueue(question("Q1", "open"))).toBe(true);
  expect(questionWaitsInQueue(question("Q2", "open", "message-1"))).toBe(false);
  for (const state of ["answered", "withdrawn", "deferred", "replaced"])
    expect(questionWaitsInQueue(question("Q3", state))).toBe(false);
});

it("keeps a question visited in the queue in its place after it closes", () => {
  const questions = [
    question("Q1", "answered"),
    question("Q2", "deferred"),
    question("Q3", "open"),
    question("Q4", "withdrawn"),
  ];
  expect(questionQueueOrder(questions, new Set())).toEqual(["Q3"]);
  expect(questionQueueOrder(questions, new Set(["Q2"]))).toEqual(["Q2", "Q3"]);
});

it("moves to the next open question without an answer in the message", () => {
  const order = ["Q1", "Q2", "Q3", "Q4"];
  const waiting = new Set(["Q1", "Q3", "Q4"]);
  expect(nextQueuedQuestion(order, waiting, new Set(), null)).toBe("Q1");
  expect(nextQueuedQuestion(order, waiting, new Set(["Q1"]), null)).toBe("Q3");
  expect(nextQueuedQuestion(order, waiting, new Set(["Q3"]), "Q1")).toBe("Q4");
});

it("ends the queue after the last open question, leaving skipped ones behind", () => {
  expect(nextQueuedQuestion(["Q1", "Q2"], new Set(["Q1", "Q2"]), new Set(), "Q2")).toBeNull();
  expect(nextQueuedQuestion(["Q1"], new Set(["Q1"]), new Set(["Q1"]), null)).toBeNull();
});

describe("questionQueueSteps", () => {
  const questions = [
    question("Q1", "open"),
    question("Q2", "open"),
    question("Q3", "open", "message-1"),
    question("Q4", "answered"),
    question("Q5", "deferred"),
    question("Q6", "withdrawn"),
  ];
  const order = ["Q1", "Q2", "Q3", "Q4", "Q5", "Q6"];

  it("tells answers in the message from open and sent questions, and leaves set-aside ones out", () => {
    expect(questionQueueSteps(questions, order, new Set(["Q2"]), null)).toEqual([
      { id: "Q1", kind: "open" },
      { id: "Q2", kind: "in-message" },
      { id: "Q3", kind: "sent" },
      { id: "Q4", kind: "sent" },
    ]);
  });

  it("keeps the shown question in place after it is set aside, without counting it", () => {
    const steps = questionQueueSteps(questions, order, new Set(), "Q5");
    expect(steps.map((step) => step.id)).toEqual(["Q1", "Q2", "Q3", "Q4", "Q5"]);
    expect(questionQueueProgress(steps)).toEqual({ open: 2, inMessage: 0, sent: 2 });
  });

  it("counts each kind once", () => {
    const steps = questionQueueSteps(questions, order, new Set(["Q1", "Q3"]), null);
    expect(questionQueueProgress(steps)).toEqual({ open: 1, inMessage: 1, sent: 2 });
  });
});

describe("adjacentQueueStep", () => {
  const steps = ["Q1", "Q2", "Q3"];

  it("moves to the neighbouring question whatever its answer, both ways", () => {
    expect(adjacentQueueStep(steps, "Q2", "next")).toBe("Q3");
    expect(adjacentQueueStep(steps, "Q2", "previous")).toBe("Q1");
  });

  it("goes from the last question to the review and back", () => {
    expect(adjacentQueueStep(steps, "Q3", "next")).toBe("review");
    expect(adjacentQueueStep(steps, "review", "previous")).toBe("Q3");
  });

  it("stops before the first question and after the review", () => {
    expect(adjacentQueueStep(steps, "Q1", "previous")).toBeNull();
    expect(adjacentQueueStep(steps, "review", "next")).toBeNull();
    expect(adjacentQueueStep([], "review", "previous")).toBeNull();
  });

  it("does not move from a question that left the queue", () => {
    expect(adjacentQueueStep(steps, "Q9", "next")).toBeNull();
  });
});

describe("queueSwipeDirection", () => {
  it("reads a long horizontal drag left as next and right as previous", () => {
    expect(queueSwipeDirection({ translationX: -80, translationY: 6, velocityX: -100 })).toBe(
      "next",
    );
    expect(queueSwipeDirection({ translationX: 80, translationY: -6, velocityX: 100 })).toBe(
      "previous",
    );
  });

  it("takes a short fast flick", () => {
    expect(queueSwipeDirection({ translationX: -30, translationY: 0, velocityX: -900 })).toBe(
      "next",
    );
  });

  it("ignores short, slow, diagonal and reversed drags", () => {
    expect(queueSwipeDirection({ translationX: -30, translationY: 0, velocityX: -100 })).toBeNull();
    expect(
      queueSwipeDirection({ translationX: -80, translationY: 70, velocityX: -900 }),
    ).toBeNull();
    expect(queueSwipeDirection({ translationX: -30, translationY: 0, velocityX: 900 })).toBeNull();
  });
});

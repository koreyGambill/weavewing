import { expect, it } from "vite-plus/test";

import {
  nextQueuedQuestion,
  questionQueueOrder,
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

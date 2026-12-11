import type { ThreadQuestion } from "@weave/contracts";

type QueueFields = Pick<ThreadQuestion, "id" | "state" | "sentInMessageId">;

/** Open and not yet carried by a sent message, so the queue offers it. */
export function questionWaitsInQueue(question: QueueFields): boolean {
  return question.state === "open" && question.sentInMessageId === undefined;
}

/**
 * The queue's questions in the thread's order: those still waiting, and those `visited` here, so a
 * question that closed while the queue was open keeps its place and the position stays stable.
 */
export function questionQueueOrder(
  questions: ReadonlyArray<QueueFields>,
  visited: ReadonlySet<string>,
): string[] {
  return questions.flatMap((question) =>
    questionWaitsInQueue(question) || visited.has(question.id) ? [question.id] : [],
  );
}

/**
 * The next question to show after `afterId`, or from the start when null: the first in `order`
 * that still waits and has no answer in the message. Null when none is left, so the queue shows
 * its review.
 */
export function nextQueuedQuestion(
  order: ReadonlyArray<string>,
  waiting: ReadonlySet<string>,
  answered: ReadonlySet<string>,
  afterId: string | null,
): string | null {
  const from = afterId === null ? 0 : order.indexOf(afterId) + 1;
  return order.slice(from).find((id) => waiting.has(id) && !answered.has(id)) ?? null;
}

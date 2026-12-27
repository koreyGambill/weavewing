import {
  threadQuestionAnswerable,
  type ThreadQuestion,
  type WaitingItemSummary,
} from "@weave/contracts";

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

/**
 * The questions whose answers in the message the review lists and Send carries, in the thread's
 * order: those still waiting, and deferred or agent-withdrawn ones added from elsewhere. One that
 * waited while the queue was open (`seen`) and was set aside since is left out.
 */
export function questionReviewAnswers<
  Q extends QueueFields & Pick<ThreadQuestion, "userChangedAt">,
>(questions: ReadonlyArray<Q>, seen: ReadonlySet<string>, answered: ReadonlySet<string>): Q[] {
  return questions.filter(
    (question) =>
      answered.has(question.id) &&
      (questionWaitsInQueue(question) ||
        (!seen.has(question.id) &&
          question.sentInMessageId === undefined &&
          threadQuestionAnswerable(question))),
  );
}

/** Where a question in the queue stands: still to answer, answered in the unsent message, or sent. */
export type QueueStepKind = "open" | "in-message" | "sent";

export interface QueueStep {
  readonly id: string;
  /** Null for the shown question once it was deferred or dismissed, which no count includes. */
  readonly kind: QueueStepKind | null;
}

/**
 * The questions Previous, Next and a swipe move through, in `order`: open ones, whatever their
 * draft, and sent ones, but not those set aside since, except `currentId` so the shown question
 * never drops out from under the user.
 */
export function questionQueueSteps(
  questions: ReadonlyArray<QueueFields>,
  order: ReadonlyArray<string>,
  answered: ReadonlySet<string>,
  currentId: string | null,
): QueueStep[] {
  const byId = new Map<string, QueueFields>();
  for (const question of questions) {
    const { id } = question;
    if (!byId.has(id)) byId.set(id, question);
  }
  return order.flatMap((id) => {
    const question = byId.get(id);
    if (question === undefined) return [];
    const kind: QueueStepKind | null =
      question.sentInMessageId !== undefined || question.state === "answered"
        ? "sent"
        : questionWaitsInQueue(question)
          ? answered.has(id)
            ? "in-message"
            : "open"
          : null;
    return kind !== null || id === currentId ? [{ id, kind }] : [];
  });
}

/** How many of the steps are still open, answered in the message, and sent. */
export function questionQueueProgress(steps: ReadonlyArray<QueueStep>) {
  const count = (kind: QueueStepKind) => steps.filter((step) => step.kind === kind).length;
  return { open: count("open"), inMessage: count("in-message"), sent: count("sent") };
}

/**
 * The step beside `at`: the next past the last question is the review, and the previous from the
 * review is the last question. Null at either end, or when `at` left the queue.
 */
export function adjacentQueueStep(
  stepIds: ReadonlyArray<string>,
  at: string | "review",
  direction: "previous" | "next",
): string | "review" | null {
  if (at === "review") return direction === "previous" ? (stepIds.at(-1) ?? null) : null;
  const index = stepIds.indexOf(at);
  if (index === -1) return null;
  if (direction === "previous") return stepIds[index - 1] ?? null;
  return stepIds[index + 1] ?? "review";
}

const SWIPE_COMMIT_DISTANCE = 56;
const FLICK_MIN_DISTANCE = 24;
const FLICK_MIN_VELOCITY = 600;

/**
 * What a finished horizontal drag asks for: left is the next question, right the previous one.
 * It must travel mostly sideways, and far enough or fast enough in the direction it moved.
 */
export function queueSwipeDirection(drag: {
  readonly translationX: number;
  readonly translationY: number;
  readonly velocityX: number;
}): "previous" | "next" | null {
  const distance = Math.abs(drag.translationX);
  if (distance <= Math.abs(drag.translationY) * 1.5) return null;
  const flick =
    distance >= FLICK_MIN_DISTANCE &&
    Math.abs(drag.velocityX) >= FLICK_MIN_VELOCITY &&
    Math.sign(drag.velocityX) === Math.sign(drag.translationX);
  if (distance < SWIPE_COMMIT_DISTANCE && !flick) return null;
  return drag.translationX < 0 ? "next" : "previous";
}

/**
 * The question the queue opens on, from the thread's waiting rows, as the thread list names it:
 * the one asked for, or the first that waits on the user and has no answer in the message yet.
 */
export function knownWaitingQuestion(
  waiting: ReadonlyArray<WaitingItemSummary> | undefined,
  startQuestionId: string | undefined,
  inComposer: ReadonlyMap<string, "answer" | "discuss">,
): WaitingItemSummary | null {
  const questions = (waiting ?? []).filter((item) => item.kind === "question");
  if (startQuestionId !== undefined)
    return questions.find((item) => item.key === startQuestionId) ?? null;
  const open = questions.filter((item) => item.state === "open" && item.sent !== true);
  return open.find((item) => inComposer.get(item.key) !== "answer") ?? null;
}

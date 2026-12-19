import { resolveUserMessagePresentation } from "@weave/client-runtime/user-message";
import {
  composerAnsweredQuestionIds,
  questionCorrectionChains,
} from "@weave/client-runtime/state/thread-questions";
import {
  isWaitingItemState,
  type ArtifactAnswerContextRecord,
  type QuestionCorrectionChain,
  type ThreadQuestion,
  type WaitingItemSummary,
} from "@weave/contracts";

import type { TimelineEntry } from "../../session-logic";
import { collapseWaitingGroups } from "@weave/client-runtime/design-groups";

const HANDOFF_ITEM_PREFIX = "thread-handoff:";

type QuestionsEntry = Extract<TimelineEntry, { readonly kind: "thread-questions" }>;

/**
 * Ids of questions still waiting (open, deferred, or discussing), excluding dismissed/closed ones.
 * A design group gives one id, the choice its Waiting item opens, since its card shows them all.
 */
export function waitingQuestionIds(
  waiting: ReadonlyArray<WaitingItemSummary> | undefined,
): ReadonlyArray<string> {
  return collapseWaitingGroups(
    (waiting ?? []).filter((item) => item.kind === "question" && isWaitingItemState(item.state)),
  ).map((item) => item.key);
}

function isHandoffEntry(entry: TimelineEntry): boolean {
  if (entry.kind === "message" || entry.kind === "event") {
    return (
      entry.id.startsWith(HANDOFF_ITEM_PREFIX) ||
      entry.projectedItem?.item.id.startsWith(HANDOFF_ITEM_PREFIX) === true
    );
  }
  if (entry.kind === "work") {
    return (
      entry.id.startsWith(HANDOFF_ITEM_PREFIX) ||
      entry.entry.projectedItem?.item.id.startsWith(HANDOFF_ITEM_PREFIX) === true
    );
  }
  return false;
}

/**
 * Places one `thread-questions` row per waiting question that has no `question_ask` tool item in
 * `entries`, keyed by `threadKey` and question id. Anchors after the last handoff entry when
 * present; otherwise prepends once `historyComplete` is true so earlier-turn search still runs.
 */
export function withUnplacedQuestionCards(
  entries: ReadonlyArray<TimelineEntry>,
  questionIds: ReadonlyArray<string>,
  historyComplete: boolean,
  threadKey: string,
  questions: readonly ThreadQuestion[] = [],
): ReadonlyArray<TimelineEntry> {
  if (questionIds.length === 0) return entries;
  const placed = new Set(
    entries.flatMap((entry) => (entry.kind === "thread-questions" ? entry.questionIds : [])),
  );
  const corrections = questionCorrectionChains(questions);
  const anchors = new Set(questionIds.map((id) => corrections.get(id)?.prior[0]?.id ?? id));
  const unplaced = [...anchors].filter((id) => !placed.has(id));
  if (unplaced.length === 0) return entries;

  let handoffBoundaryIndex = -1;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (isHandoffEntry(entries[index]!)) {
      handoffBoundaryIndex = index;
      break;
    }
  }

  if (handoffBoundaryIndex >= 0) {
    const insertAt = handoffBoundaryIndex + 1;
    const createdAt = entries[handoffBoundaryIndex]!.createdAt;
    const cards: QuestionsEntry[] = unplaced.map((id) => ({
      id: `questions:handoff:${threadKey}:${id}`,
      kind: "thread-questions",
      createdAt,
      runId: null,
      questionIds: [id],
    }));
    return [...entries.slice(0, insertAt), ...cards, ...entries.slice(insertAt)];
  }

  if (!historyComplete) return entries;

  const createdAt = entries[0]?.createdAt ?? "";
  const cards: QuestionsEntry[] = unplaced.map((id) => ({
    id: `questions:unplaced:${threadKey}:${id}`,
    kind: "thread-questions",
    createdAt,
    runId: null,
    questionIds: [id],
  }));
  return [...cards, ...entries];
}

type QuestionMessage = Pick<
  Extract<TimelineEntry, { kind: "message" }>,
  "message" | "projectedItem"
>;

export function localQuestionAnswers(
  { message, projectedItem }: QuestionMessage,
  threadId: string,
): ArtifactAnswerContextRecord[] {
  if (
    message.role !== "user" ||
    message.senderThreadId !== undefined ||
    (projectedItem !== undefined &&
      (projectedItem.visibility !== "local" || projectedItem.sourceThreadId !== threadId))
  )
    return [];
  const records = (message.context?.records ?? []).filter(
    (record): record is ArtifactAnswerContextRecord =>
      record.kind === "artifact-answer" &&
      "questionId" in record &&
      composerAnsweredQuestionIds(threadId, [record]).length > 0,
  );
  if (records.length === 0) return records;
  const { attribution, sender } = resolveUserMessagePresentation(message);
  return attribution === null && !sender ? records : [];
}

export function submittedCorrectionRef(
  record: ArtifactAnswerContextRecord,
  messageId: string,
  corrections: ReadonlyMap<string, QuestionCorrectionChain>,
): string | undefined {
  const chain = corrections.get(record.questionId);
  if (
    chain &&
    [chain.latest, ...chain.prior].some(
      (question) =>
        question.id === record.questionId &&
        question.prompt === record.question &&
        question.sentInMessageId === messageId,
    )
  )
    return chain.prior[0]?.id;
}

export function submittedCorrectionRefs(
  entries: ReadonlyArray<TimelineEntry>,
  threadId: string,
  questions: readonly ThreadQuestion[],
): string[] {
  const corrections = questionCorrectionChains(questions);
  if (corrections.size === 0) return [];
  return entries.flatMap((entry) =>
    entry.kind === "message"
      ? localQuestionAnswers(entry, threadId).flatMap((record) => {
          const ref = submittedCorrectionRef(record, entry.message.id, corrections);
          return ref === undefined ? [] : [ref];
        })
      : [],
  );
}

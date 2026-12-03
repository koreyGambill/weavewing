import type { TimelineEntry } from "../../session-logic";

const HANDOFF_ITEM_PREFIX = "thread-handoff:";

type QuestionsEntry = Extract<TimelineEntry, { readonly kind: "thread-questions" }>;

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
 * Places waiting questions that have no `question_ask` tool item in `entries` (such as questions
 * carried over by a thread handoff). Anchors after the last handoff entry when present; otherwise
 * prepends once `historyComplete` is true so earlier-turn search can still find real tool calls.
 */
export function withUnplacedQuestionCards(
  entries: ReadonlyArray<TimelineEntry>,
  waitingQuestionIds: ReadonlyArray<string>,
  historyComplete: boolean,
): ReadonlyArray<TimelineEntry> {
  if (waitingQuestionIds.length === 0) return entries;
  const placed = new Set(
    entries.flatMap((entry) => (entry.kind === "thread-questions" ? entry.questionIds : [])),
  );
  const unplaced = waitingQuestionIds.filter((id) => !placed.has(id));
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
    const card: QuestionsEntry = {
      id: "questions:handoff",
      kind: "thread-questions",
      createdAt: entries[handoffBoundaryIndex]!.createdAt,
      runId: null,
      questionIds: unplaced,
    };
    return [...entries.slice(0, insertAt), card, ...entries.slice(insertAt)];
  }

  if (!historyComplete) return entries;

  const card: QuestionsEntry = {
    id: "questions:start",
    kind: "thread-questions",
    createdAt: entries[0]?.createdAt ?? "",
    runId: null,
    questionIds: unplaced,
  };
  return [card, ...entries];
}

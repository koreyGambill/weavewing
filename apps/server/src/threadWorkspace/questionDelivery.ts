import {
  THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
  THREAD_QUESTIONS_ARTIFACT_ID,
  threadQuestionAnswerable,
  type ArtifactAnswerContextRecord,
  type ComposerContextRecord,
  type MessageId,
  type OrchestrationMessageContext,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type RunId,
  type ThreadQuestion,
  type ThreadQuestionSentNote,
  type WaitingItemContextRecord,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { collectComposerContextReferences } from "@weave/shared/composerContextReferences";

type Message = Pick<
  OrchestrationV2ConversationMessage,
  "id" | "role" | "createdBy" | "context" | "text" | "runId"
>;
type Run = Pick<
  OrchestrationV2Run,
  "id" | "status" | "userMessageId" | "inputMessageIds" | "mergedIntoRunId"
>;

/** `received` once the provider accepted the turn carrying the answer; until then it is sent. */
export interface QuestionDelivery {
  readonly messageId: MessageId;
  readonly received: boolean;
}

/**
 * The runs whose turn a provider accepted: a provider turn exists for one of their attempts.
 * Provider turns are recorded only from the adapter's own events, so a start the adapter refused
 * leaves none, even though the run was already marked running with a start time.
 */
export function runsWithProviderTurn(
  attempts: ReadonlyArray<Pick<OrchestrationV2RunAttempt, "id" | "runId">>,
  providerTurns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "runAttemptId">>,
): ReadonlySet<RunId> {
  const accepted = new Set(providerTurns.map((turn) => turn.runAttemptId));
  return new Set(
    attempts.filter((attempt) => accepted.has(attempt.id)).map((attempt) => attempt.runId),
  );
}

/** The runs that took one of these messages, and the runs those were merged into. */
export function runsOfMessages(
  messages: ReadonlyArray<Pick<Message, "id">>,
  runs: ReadonlyArray<Run>,
): ReadonlyArray<RunId> {
  const messageIds = new Set(messages.map((message) => message.id));
  const byId = new Map(runs.map((run) => [run.id, run]));
  const found = new Set<RunId>();
  for (const run of runs) {
    if (![run.userMessageId, ...(run.inputMessageIds ?? [])].some((id) => messageIds.has(id))) {
      continue;
    }
    let next: Run | undefined = run;
    while (next !== undefined && !found.has(next.id)) {
      found.add(next.id);
      next = next.mergedIntoRunId === undefined ? undefined : byId.get(next.mergedIntoRunId);
    }
  }
  return [...found];
}

type Reach = "none" | "sent" | "received";

const isQuestionReference = (
  record: ComposerContextRecord,
  questionId: string,
): record is WaitingItemContextRecord =>
  record.kind === "waiting-item" &&
  "itemKind" in record &&
  record.itemKind === "question" &&
  record.key === questionId;

/**
 * The card's Discuss reference to this question in the user's message, when its text cites it:
 * the provider text skips a record the text does not cite.
 */
function discussReference(
  message: Message,
  questionId: string,
): WaitingItemContextRecord | undefined {
  if (message.role !== "user" || message.createdBy !== "user") return undefined;
  const record = message.context?.records.find((entry): entry is WaitingItemContextRecord =>
    isQuestionReference(entry, questionId),
  );
  if (record === undefined) return undefined;
  const cited = collectComposerContextReferences(message.text).some(
    (occurrence) => occurrence.contextId === record.contextId,
  );
  return cited ? record : undefined;
}

function runReach(
  run: Run,
  runs: ReadonlyArray<Run>,
  accepted: ReadonlySet<RunId>,
  depth = 0,
): Reach {
  if (run.mergedIntoRunId !== undefined) {
    const target = runs.find((candidate) => candidate.id === run.mergedIntoRunId);
    return target === undefined || depth > 8 ? "none" : runReach(target, runs, accepted, depth + 1);
  }
  if (accepted.has(run.id)) return "received";
  // Not accepted yet: sent while the run can still start it, never delivered once it ended.
  return ["preparing", "queued", "starting", "running", "waiting"].includes(run.status)
    ? "sent"
    : "none";
}

function messageReach(
  message: Message,
  runs: ReadonlyArray<Run>,
  accepted: ReadonlySet<RunId>,
): Reach {
  let reach: Reach = "none";
  for (const run of runs) {
    if (run.userMessageId !== message.id && !run.inputMessageIds?.includes(message.id)) continue;
    const next = runReach(run, runs, accepted);
    if (next === "received") return next;
    if (next === "sent") reach = next;
  }
  return reach;
}

/**
 * Where each answerable question's current draft has gone: the user message carrying an answer
 * record for that draft revision and content, and whether a provider accepted that message's turn. A question whose
 * message was cancelled or edited to drop the record has no entry, so it waits on the user again.
 */
export function questionDeliveries(
  questions: ReadonlyArray<ThreadQuestion>,
  messages: ReadonlyArray<Message>,
  runs: ReadonlyArray<Run>,
  accepted: ReadonlySet<RunId>,
): ReadonlyMap<string, QuestionDelivery> {
  const deliveries = new Map<string, QuestionDelivery>();
  for (const question of questions) {
    if (!threadQuestionAnswerable(question)) continue;
    const answer = question.answer;
    if (answer === null) continue;
    for (const message of messages) {
      if (message.role !== "user" || message.createdBy !== "user") continue;
      const carries = message.context?.records.some(
        (record) =>
          record.kind === "artifact-answer" &&
          "artifactId" in record &&
          record.artifactId === THREAD_QUESTIONS_ARTIFACT_ID &&
          record.questionId === question.id &&
          record.answerRevision === (answer.draftRevision ?? 0) &&
          // A queued message edited under the same revision carries a different answer.
          record.choice ===
            question.options
              .filter((option) => answer.chosenOptionIds.includes(option.id))
              .map((option) => option.label)
              .join(", ") &&
          record.note === answer.notes,
      );
      if (!carries) continue;
      const reach = messageReach(message, runs, accepted);
      if (reach === "none") continue;
      deliveries.set(question.id, { messageId: message.id, received: reach === "received" });
      if (reach === "received") break;
    }
  }
  return deliveries;
}

/** The saved answers a message carries. One its text no longer cites never reaches the agent. */
function questionAnswers({ context, text }: Pick<Message, "context" | "text">) {
  const records = (context?.records ?? []).filter(
    (record): record is ArtifactAnswerContextRecord =>
      record.kind === "artifact-answer" &&
      "artifactId" in record &&
      record.artifactId === THREAD_QUESTIONS_ARTIFACT_ID,
  );
  if (records.length === 0) return records;
  const cited = new Set(
    collectComposerContextReferences(text).map((occurrence) => occurrence.contextId),
  );
  return records.filter((record) => cited.has(record.contextId));
}

const answerKey = (answer: ArtifactAnswerContextRecord) =>
  JSON.stringify([answer.questionId, answer.answerRevision, answer.choice, answer.note]);

/**
 * The user's messages that carry one of these very answers, by draft revision and content. A
 * changed answer and one to a reopened question have a new revision.
 */
export function messagesWithSameAnswers<M extends Message>(
  message: Pick<Message, "id" | "context" | "text">,
  messages: ReadonlyArray<M>,
): ReadonlyArray<M> {
  const keys = new Set(questionAnswers(message).map(answerKey));
  if (keys.size === 0) return [];
  return messages.filter(
    (sent) =>
      sent.id !== message.id &&
      sent.role === "user" &&
      sent.createdBy === "user" &&
      questionAnswers(sent).some((answer) => keys.has(answerKey(answer))),
  );
}

/** Whether a message answers any question with a saved draft. */
export const answersQuestions = (message: Pick<Message, "context" | "text">) =>
  questionAnswers(message).length > 0;

/**
 * Whether a message is on its way to the agent or surely reached it. A message that joined or
 * restarted a turn did not if the turn ended first, though an earlier attempt was accepted. When
 * in doubt it did not, since an answer sent twice does less harm than one held back.
 */
function surelyReaches(
  message: Pick<Message, "id">,
  runs: ReadonlyArray<Run>,
  attempts: ReadonlyArray<Pick<OrchestrationV2RunAttempt, "id" | "runId" | "attemptOrdinal">>,
  providerTurns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "runAttemptId">>,
): boolean {
  const byId = new Map(runs.map((run) => [run.id, run]));
  return runs.some((run) => {
    if (run.userMessageId !== message.id && !run.inputMessageIds?.includes(message.id))
      return false;
    let target: Run | undefined = run;
    for (let depth = 0; target?.mergedIntoRunId !== undefined && depth <= 8; depth++)
      target = byId.get(target.mergedIntoRunId);
    if (target === undefined || target.mergedIntoRunId !== undefined) return false;
    if (IN_PROGRESS.has(target.status) || target.status === "completed") return true;
    if (target.status === "rolled_back" || target.userMessageId !== message.id) return false;
    const last = attempts
      .filter((attempt) => attempt.runId === target.id)
      .reduce<(typeof attempts)[number] | undefined>(
        (latest, attempt) =>
          latest === undefined || attempt.attemptOrdinal > latest.attemptOrdinal ? attempt : latest,
        undefined,
      );
    return last !== undefined && providerTurns.some((turn) => turn.runAttemptId === last.id);
  });
}

/** The questions whose very answer in `message` another of `same` already takes to the agent. */
export function answersAlreadySent(
  message: Pick<Message, "context" | "text">,
  same: ReadonlyArray<Message>,
  ...records: [
    runs: Parameters<typeof surelyReaches>[1],
    attempts: Parameters<typeof surelyReaches>[2],
    providerTurns: Parameters<typeof surelyReaches>[3],
  ]
): ReadonlyArray<string> {
  const taken = new Set(
    same
      .filter((sent) => surelyReaches(sent, ...records))
      .flatMap((sent) => questionAnswers(sent).map(answerKey)),
  );
  return questionAnswers(message)
    .filter((answer) => taken.has(answerKey(answer)))
    .map((answer) => answer.questionId);
}

/** A comment the user sent on a waiting question; `clearNote` once its turn took the note. */
export interface QuestionDiscussion {
  readonly messageId: MessageId;
  readonly clearNote: boolean;
}

/**
 * Where each waiting question's discussion is: the user message carrying a comment on its current
 * note, the message recorded as discussing it, or the answer the agent reopened to discuss. A
 * comment's note clears once a provider accepted its turn, while the draft still holds it; a
 * message whose run ended unstarted discusses nothing.
 */
export function questionDiscussions(
  questions: ReadonlyArray<ThreadQuestion>,
  messages: ReadonlyArray<Message>,
  runs: ReadonlyArray<Run>,
  accepted: ReadonlySet<RunId>,
): ReadonlyMap<string, QuestionDiscussion> {
  const discussions = new Map<string, QuestionDiscussion>();
  for (const question of questions) {
    if (question.state !== "open" && question.state !== "deferred") continue;
    const answer = question.answer;
    const recordOf = (message: Message, artifactId: string) =>
      message.role === "user" && message.createdBy === "user"
        ? message.context?.records.find(
            (record) =>
              record.kind === "artifact-answer" &&
              "artifactId" in record &&
              record.artifactId === artifactId &&
              record.questionId === question.id,
          )
        : undefined;
    const commentOf = (message: Message) => recordOf(message, THREAD_QUESTION_COMMENTS_ARTIFACT_ID);
    const isCurrent = (message: Message) => {
      const record = commentOf(message);
      return (
        answer !== null &&
        record !== undefined &&
        "answerRevision" in record &&
        record.answerRevision === (answer.draftRevision ?? 0) &&
        record.note === answer.notes &&
        answer.notes.trim() !== ""
      );
    };
    // The recorded message counts only once its note has gone; a queued one must still match. An
    // answer the agent reopened keeps its note, which the user can still send as an answer.
    const consumed = (message: Message) =>
      message.id === question.discussedInMessageId &&
      (((answer === null || answer.notes === "") && commentOf(message) !== undefined) ||
        recordOf(message, THREAD_QUESTIONS_ARTIFACT_ID) !== undefined);
    // A Discuss reference keeps the question discussing while its message can still reach the agent.
    const referenced = messages.find(
      (message) =>
        message.id === question.discussedInMessageId &&
        discussReference(message, question.id) !== undefined &&
        messageReach(message, runs, accepted) !== "none",
    );
    let found: QuestionDiscussion | undefined =
      referenced === undefined ? undefined : { messageId: referenced.id, clearNote: false };
    for (const message of messages) {
      const current = isCurrent(message);
      if (!current && !consumed(message)) continue;
      const reach = messageReach(message, runs, accepted);
      if (reach === "none" || (!current && reach !== "received")) continue;
      const received = reach === "received";
      found = { messageId: message.id, clearNote: received && current };
      if (current && received) break;
    }
    if (found !== undefined) discussions.set(question.id, found);
  }
  return discussions;
}

/** A note a user message's Discuss reference carried for one question. */
export interface DiscussNote {
  readonly questionId: string;
  readonly note: string;
}

/**
 * The notes a user message's question Discuss references carry, as its text cites them. A
 * question the same message also answers is left out: its answer carries the draft's note.
 */
export function citedDiscussNotes(
  text: string,
  context: Pick<OrchestrationMessageContext, "records"> | undefined,
): DiscussNote[] {
  const records = context?.records ?? [];
  const cited = new Set(
    collectComposerContextReferences(text).map((occurrence) => occurrence.contextId),
  );
  const answered = new Set(
    records.flatMap((record) =>
      record.kind === "artifact-answer" &&
      "artifactId" in record &&
      record.artifactId === THREAD_QUESTIONS_ARTIFACT_ID
        ? [record.questionId]
        : [],
    ),
  );
  return records.flatMap((record) =>
    cited.has(record.contextId) &&
    record.kind === "waiting-item" &&
    "itemKind" in record &&
    record.itemKind === "question" &&
    record.note !== undefined &&
    record.note.trim() !== "" &&
    !answered.has(record.key)
      ? [{ questionId: record.key, note: record.note }]
      : [],
  );
}

const IN_PROGRESS: ReadonlySet<string> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

/**
 * Every note the user sent about a question, oldest first, with how far its message got. A
 * message that joined a running turn counts as received only once that turn completed, since the
 * adapter can still decline it until then.
 */
export function questionSentNotes(
  messages: ReadonlyArray<Message & Pick<OrchestrationV2ConversationMessage, "createdAt">>,
  runs: ReadonlyArray<Run>,
  accepted: ReadonlySet<RunId>,
): ThreadQuestionSentNote[] {
  const runsById = new Map(runs.map((run) => [run.id, run]));
  const runsByMessage = new Map<string, Run[]>();
  for (const run of runs)
    for (const messageId of new Set([run.userMessageId, ...(run.inputMessageIds ?? [])])) {
      const list = runsByMessage.get(messageId);
      if (list === undefined) runsByMessage.set(messageId, [run]);
      else list.push(run);
    }
  const settledRun = (run: Run): Run | undefined => {
    let current: Run | undefined = run;
    for (let depth = 0; current?.mergedIntoRunId !== undefined && depth <= 8; depth++)
      current = runsById.get(current.mergedIntoRunId);
    return current?.mergedIntoRunId === undefined ? current : undefined;
  };
  const delivery = (messageId: string): ThreadQuestionSentNote["delivery"] => {
    let best: ThreadQuestionSentNote["delivery"] = "unsent";
    for (const run of runsByMessage.get(messageId) ?? []) {
      const target = settledRun(run);
      if (target === undefined) continue;
      const own = target === run && run.userMessageId === messageId;
      const next = !accepted.has(target.id)
        ? IN_PROGRESS.has(target.status)
          ? "sent"
          : "unsent"
        : own || target.status === "completed"
          ? "received"
          : "sent";
      if (next === "received") return next;
      if (next === "sent") best = next;
    }
    return best;
  };
  const sent: ThreadQuestionSentNote[] = [];
  for (const message of messages) {
    if (message.role !== "user" || message.createdBy !== "user" || !message.context) continue;
    const cited = new Set(
      collectComposerContextReferences(message.text).map((occurrence) => occurrence.contextId),
    );
    for (const record of message.context.records) {
      if (!cited.has(record.contextId)) continue;
      const about =
        record.kind === "waiting-item" && "itemKind" in record && record.itemKind === "question"
          ? { questionId: record.key, note: record.note ?? "" }
          : record.kind === "artifact-answer" &&
              "artifactId" in record &&
              record.artifactId === THREAD_QUESTION_COMMENTS_ARTIFACT_ID
            ? { questionId: record.questionId, note: record.note }
            : null;
      if (about === null || about.note.trim() === "") continue;
      sent.push({
        ...about,
        messageId: message.id,
        sentAt: DateTime.formatIso(message.createdAt),
        delivery: delivery(message.id),
      });
    }
  }
  return sent;
}

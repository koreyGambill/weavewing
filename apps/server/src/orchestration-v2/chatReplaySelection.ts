import {
  type ChatReplayPriority,
  type ComposerContextRecord,
  type EnvironmentId,
  isCompactionCommandMessage,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2HistoricalMessage,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type RunId,
  type TurnItemId,
} from "@weave/contracts";
import { historicalMessage, historyCost } from "@weave/provider-core/server/handoffBudget";
import {
  projectComposerContextForProvider,
  stripAttachmentOnlyBootstrapPrompt,
} from "@weave/shared/composerContextReferences";
import { sentMessageContext, threadQuestionReferenceMode } from "@weave/shared/sentContext";

/** Why a chat item that passed the filters is not in the selection. */
export type ChatReplayOmission =
  /** Alone it costs more than the whole budget. */
  | "too_long"
  /** It fit no longer once newer or higher-priority chat was kept. */
  | "budget";

export interface ChatReplayInput {
  /** Visible items the caller may read for this thread, oldest first. */
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal">>;
  /** The conversation's `contextBoundaryOrdinal`; items of earlier runs are left out. */
  readonly fromRunOrdinal: number;
  /** Items of this run and later are left out, so the turn being started is never replayed. */
  readonly beforeRunOrdinal: number;
  readonly receivingEnvironmentId: EnvironmentId | null;
  /** The replay's header exactly as it will be sent; its cost counts against the budget. */
  readonly context: string;
  /** Estimated tokens for header and chat together; zero turns replay off. */
  readonly budgetTokens: number;
  readonly priority: ChatReplayPriority;
}

export interface ChatReplaySelection {
  /** Whole messages in chronological order. */
  readonly messages: ReadonlyArray<OrchestrationV2HistoricalMessage>;
  /** `historyCost` of the messages with the header, or zero when nothing is replayed. */
  readonly costTokens: number;
  /** Distinct runs with a kept message; items imported without a run count as one. */
  readonly runsRepresented: number;
  readonly userMessages: { readonly kept: number; readonly available: number };
  readonly omitted: ReadonlyArray<{
    readonly itemId: TurnItemId;
    readonly reason: ChatReplayOmission;
  }>;
  /** Items before the cutoff that are not chat: tool output, internal or synthetic messages. */
  readonly excludedItems: number;
}

const SHORT_REPLY_CHARS = 280;
const EXPLICIT_CORRECTION =
  /^(?:correction:|do not\b|don't\b|please don't\b|i revoke permission to\b)\s+\S+\s+(?!(?:it|that|this|them|so)\b)\S/i;

interface Candidate {
  readonly message: OrchestrationV2HistoricalMessage;
  readonly answersQuestionCard: boolean;
}

/** Keeps only the references that answer, comment on or discuss the thread's own questions. */
function questionRecords(records: ReadonlyArray<ComposerContextRecord>) {
  return records.filter(
    (record) => !("payload" in record) && threadQuestionReferenceMode(record) !== null,
  );
}

/** The fields that say who sent a prompt, shared by user turn items and conversation messages. */
type PromptFields = Pick<
  OrchestrationV2ConversationMessage,
  | "createdBy"
  | "origin"
  | "senderThreadId"
  | "linkedSender"
  | "scheduledTaskId"
  | "delegatedCompletion"
  | "workflowScript"
  | "text"
  | "attachments"
>;

/**
 * Whether a prompt is one the user wrote themselves, rather than one a schedule, another agent, a
 * workflow or a compaction command sent.
 */
export function isOrdinaryUserPrompt(item: PromptFields): boolean {
  return (
    item.createdBy === "user" &&
    (item.origin === undefined || item.origin.kind === "user") &&
    item.senderThreadId === undefined &&
    item.linkedSender === undefined &&
    item.scheduledTaskId === undefined &&
    item.delegatedCompletion === undefined &&
    item.workflowScript !== true &&
    !isCompactionCommandMessage({ role: "user", ...item })
  );
}

function chatCandidate(
  item: OrchestrationV2TurnItem,
  receivingEnvironmentId: EnvironmentId | null,
): Candidate | null {
  if (item.type === "assistant_message") {
    // An interrupted, failed or unfinished reply may stop mid-sentence or never have reached the agent.
    if (
      item.status !== "completed" ||
      item.streaming ||
      item.textOmitted ||
      item.phase === "commentary" ||
      item.phase === "partial_answer"
    )
      return null;
    if (item.text.trim() === "") return null;
    const message = historicalMessage(item, receivingEnvironmentId);
    return message === null ? null : { message, answersQuestionCard: false };
  }
  if (item.status === "cancelled" || item.status === "failed") return null;
  if (item.type !== "user_message" || item.textOmitted || !isOrdinaryUserPrompt(item)) return null;
  const sent = sentMessageContext(item);
  const records = questionRecords(sent.records);
  // Other references and attachments are not replayed; their markers say what was referenced.
  const text = projectComposerContextForProvider({
    text: stripAttachmentOnlyBootstrapPrompt(sent.text),
    records,
  }).trim();
  if (text === "") return null;
  const message = historicalMessage(item, receivingEnvironmentId);
  return message === null
    ? null
    : { message: { ...message, text }, answersQuestionCard: records.length > 0 };
}

/**
 * Groups chat into units kept or dropped whole. Short replies to an assistant question
 * carry that question, while explicit corrections can fit on their own.
 */
function replayUnits(candidates: ReadonlyArray<Candidate>): number[][] {
  const units: number[][] = [];
  let question: number[] | undefined;
  candidates.forEach((candidate, index) => {
    const { role, text } = candidate.message;
    const correction = role === "user" && EXPLICIT_CORRECTION.test(text);
    const shortReply =
      role === "user" && !candidate.answersQuestionCard && text.length <= SHORT_REPLY_CHARS;
    if (shortReply && !correction && question !== undefined) {
      question.push(index);
      return;
    }
    const unit = [index];
    units.push(unit);
    if (!correction)
      question = role === "assistant" && text.trimEnd().endsWith("?") ? unit : undefined;
  });
  return units;
}

/**
 * Selects whole user and assistant chat from a bounded recent conversation for a replay, within
 * a token budget that includes the header. Tool activity, reasoning, internal and agent-sent
 * messages, attachments and the turn being started are never replayed. Context-dependent
 * short replies are kept or dropped with the assistant message they answer.
 */
export function selectChatReplay(input: ChatReplayInput): ChatReplaySelection {
  const ordinalByRunId = new Map<RunId, number>(input.runs.map((run) => [run.id, run.ordinal]));
  const before = input.items.filter((item) => {
    // Imported items have no run and precede every run.
    const ordinal = item.runId === null ? 0 : ordinalByRunId.get(item.runId);
    return (
      ordinal !== undefined && ordinal >= input.fromRunOrdinal && ordinal < input.beforeRunOrdinal
    );
  });
  const candidates = before.flatMap((item) => {
    const candidate = chatCandidate(item, input.receivingEnvironmentId);
    return candidate === null ? [] : [candidate];
  });
  const units = replayUnits(candidates);
  const kept = new Set<number>();
  const reasons = new Map<number, ChatReplayOmission>();
  const messagesOf = (indices: Iterable<number>) =>
    [...indices].toSorted((a, b) => a - b).map((index) => candidates[index]!.message);
  const costOf = (indices: Iterable<number>) => historyCost(messagesOf(indices), input.context);

  const tryKeep = (unit: ReadonlyArray<number>) => {
    if (input.budgetTokens <= 0) return false;
    if (costOf(unit) > input.budgetTokens) {
      for (const index of unit) reasons.set(index, "too_long");
      return false;
    }
    if (costOf([...kept, ...unit]) > input.budgetTokens) return false;
    for (const index of unit) kept.add(index);
    return true;
  };

  const newestFirst = units.toReversed();
  if (input.priority === "chronological") {
    for (const unit of newestFirst) if (!tryKeep(unit)) break;
  } else {
    const userSide = (unit: ReadonlyArray<number>) =>
      unit.some((index) => candidates[index]!.message.role === "user");
    for (const unit of newestFirst) if (userSide(unit)) tryKeep(unit);
    for (const unit of newestFirst) if (!userSide(unit)) tryKeep(unit);
  }

  const messages = messagesOf(kept);
  return {
    messages,
    costTokens: messages.length === 0 ? 0 : costOf(kept),
    runsRepresented: new Set(messages.map((message) => message.runId)).size,
    userMessages: {
      kept: messages.filter((message) => message.role === "user").length,
      available: candidates.filter((candidate) => candidate.message.role === "user").length,
    },
    omitted: candidates.flatMap((candidate, index) =>
      kept.has(index)
        ? []
        : [{ itemId: candidate.message.itemId, reason: reasons.get(index) ?? "budget" }],
    ),
    excludedItems: before.length - candidates.length,
  };
}

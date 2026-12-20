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
  /** The budget excluded it directly or withheld it because a user message could not be kept. */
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
  readonly inlineLimit?: {
    readonly messageChars: (messages: ReadonlyArray<OrchestrationV2HistoricalMessage>) => number;
    readonly remainingChars: number;
  };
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
// A named path is evidence of a target in the message itself. Otherwise a short reply
// in a question exchange may need the preceding message to establish its target.
const PATH_TOKEN = /(?:^|[\s`"'(])((?:\.\.?\/|\/)?[\w.-]+(?:\/[\w.-]+)+)/g;

function hasNamedPath(text: string): boolean {
  for (const [, path] of text.matchAll(PATH_TOKEN)) {
    if (path === undefined || /^\d+(?:\/\d+)+\.?$/.test(path)) continue;
    // A single slash can also occur in prose. Look for a path prefix, nested
    // segments, a file extension, or a versioned directory such as docs/v1.
    if (/^(?:\.\.?\/|\/)|\/.*\/|\w\.[a-z]\w*|\/[a-z]+\d+\b/i.test(path)) return true;
  }
  return false;
}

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
  });
  if (text.trim() === "") return null;
  const message = historicalMessage(item, receivingEnvironmentId);
  return message === null
    ? null
    : { message: { ...message, text }, answersQuestionCard: records.length > 0 };
}

/**
 * Groups adjacent chat into units kept or dropped whole. A reply with a named
 * target can start a unit, and dependent follow-ups stay with the latest unit.
 */
function replayUnits(candidates: ReadonlyArray<Candidate>): number[][] {
  const units: number[][] = [];
  let inQuestionExchange = false;
  candidates.forEach((candidate, index) => {
    const { role, text } = candidate.message;
    const previous = units.at(-1);
    const shortReply =
      role === "user" && !candidate.answersQuestionCard && text.length <= SHORT_REPLY_CHARS;
    if (previous !== undefined && inQuestionExchange && shortReply && !hasNamedPath(text)) {
      previous.push(index);
      return;
    }
    units.push([index]);
    if (!shortReply) inQuestionExchange = role === "assistant" && text.trimEnd().endsWith("?");
  });
  return units;
}

/**
 * Selects whole user and assistant chat from a bounded recent conversation for a replay, within
 * a token budget that includes the header. Tool activity, reasoning, internal and agent-sent
 * messages, attachments and the turn being started are never replayed. Context-dependent replies
 * travel with the preceding unit in a question exchange.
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
  let charsLeft = input.inlineLimit?.remainingChars ?? Infinity;

  const keepIfItFits = (unit: ReadonlyArray<number>) => {
    if (input.budgetTokens <= 0) return false;
    const chars = input.inlineLimit?.messageChars(messagesOf(unit)) ?? 0;
    if (
      costOf(unit) > input.budgetTokens ||
      chars > (input.inlineLimit?.remainingChars ?? Infinity)
    ) {
      for (const index of unit) reasons.set(index, "too_long");
      return false;
    }
    if (chars > charsLeft || costOf([...kept, ...unit]) > input.budgetTokens) return false;
    charsLeft -= chars;
    for (const index of unit) kept.add(index);
    return true;
  };

  const newestFirst = units.toReversed();
  const userSide = (unit: ReadonlyArray<number>) =>
    unit.some((index) => candidates[index]!.message.role === "user");
  let oldestEligibleIndex = 0;
  const tryKeep = (unit: ReadonlyArray<number>) => {
    const first = unit[0]!;
    if (first < oldestEligibleIndex) return false;
    if (keepIfItFits(unit)) return true;
    // Older chat could carry instructions superseded by the missing user text.
    if (userSide(unit)) oldestEligibleIndex = unit.at(-1)! + 1;
    return false;
  };

  const recentUsers = candidates
    .flatMap((candidate, index) => (candidate.message.role === "user" ? [index] : []))
    .slice(-2);
  const remaining = newestFirst.filter((unit) => {
    if (!recentUsers.some((index) => unit.includes(index))) return true;
    tryKeep(unit);
    return false;
  });

  if (input.priority === "chronological") {
    for (const unit of remaining) if (!tryKeep(unit)) break;
  } else {
    for (const unit of remaining) if (userSide(unit)) tryKeep(unit);
    for (const unit of remaining) if (!userSide(unit)) tryKeep(unit);
  }

  if (![...kept].some((index) => candidates[index]!.message.role === "user")) kept.clear();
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

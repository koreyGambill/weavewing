import {
  type ChatReplayPriority,
  type ComposerContextRecord,
  isCompactionCommandMessage,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type RunId,
  type TurnItemId,
} from "@weave/contracts";
import {
  estimateTextTokens,
  historicalMessage,
  missingUserMessagesNote,
  quotedBody,
  type ShortenedText,
  shortenText,
} from "@weave/provider-core/server/handoffBudget";
import { quotedText } from "@weave/provider-core/server/quotedText";
import {
  bringsUsersAnswer,
  isUnknownSender,
  messageSender,
  UNKNOWN_SENDER_WARNING,
  usersWords,
} from "@weave/provider-core/server/turnOriginText";
import {
  projectComposerContextForProvider,
  stripAttachmentOnlyBootstrapPrompt,
  withAgentFileNames,
} from "@weave/shared/composerContextReferences";
import { sentMessageContext, threadQuestionReferenceMode } from "@weave/shared/sentContext";
import * as DateTime from "effect/DateTime";

/** One replayed message: who said what, and when. */
export interface ChatReplayMessage {
  readonly itemId: TurnItemId;
  readonly runId: RunId | null;
  readonly role: "user" | "assistant";
  readonly at: DateTime.Utc;
  readonly text: string;
  /** Who sent it, when it is not surely the speaker: a review answer, or an unknown sender. */
  readonly sender?: string;
  /** Nobody recorded who wrote `text`. */
  readonly unknown?: true;
  /** Set when the middle of a long message was left out of `text`. */
  readonly shortened?: ShortenedText;
  /** `text` is a request by the agent that the user declined. */
  readonly declined?: true;
  /** What the user wrote when they declined the request in `text`. */
  readonly note?: string;
}

/** Messages from the user that a replay leaves out, all of them before its first message. */
export interface ChatReplayGap {
  readonly count: number;
  /** Whether older messages exist that were never read, so `count` may be too low. */
  readonly atLeast: boolean;
  /** Whether some may not be the user's. */
  readonly unknown?: true;
}

const NO_GAP: ChatReplayGap = { count: 0, atLeast: false };

/**
 * The replayed messages as sent, one line each, with speaker and UTC time outside the text. Notes of
 * what is missing stand on lines of their own.
 */
export function renderChatReplayMessages(
  messages: ReadonlyArray<ChatReplayMessage>,
  gap: ChatReplayGap = NO_GAP,
): string {
  const lines = messages.map(({ role, at, text, sender, unknown, shortened, declined, note }) => {
    const time = DateTime.formatIso(at).slice(0, 16).replace("T", " ");
    const label = sender ?? (role === "user" ? "User" : "Assistant");
    const cut = declined && shortened !== undefined ? " (shortened here)" : "";
    return `\n${label}${cut} ${time}: ${quotedBody(text, shortened)}${note === undefined ? "" : `\nThe user's note on that: ${quotedText(note)}`}${unknown ? `\n[${UNKNOWN_SENDER_WARNING}]` : ""}`;
  });
  const note =
    gap.count === 0 ? "" : missingUserMessagesNote(gap.count, "earlier", gap.atLeast, gap.unknown);
  return note + lines.join("");
}

/** Estimated tokens of a replay with its frame, encoded as a request carries it. */
export function chatReplayCost(
  messages: ReadonlyArray<ChatReplayMessage>,
  context: string,
  gap: ChatReplayGap = NO_GAP,
): number {
  return estimateTextTokens(JSON.stringify(context + renderChatReplayMessages(messages, gap)));
}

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
  /** The replay's header exactly as it will be sent; its cost counts against the budget. */
  readonly context: string;
  /** Estimated tokens for header and chat together; zero turns replay off. */
  readonly budgetTokens: number;
  /** Characters the rendered messages may use, when the provider limits a prompt's length. */
  readonly maxMessageChars?: number;
  readonly priority: ChatReplayPriority;
  /** Whether the thread has older messages that `items` lacks. */
  readonly hasEarlier?: boolean;
}

export interface ChatReplaySelection {
  /** Messages in chronological order, whole unless marked as shortened. */
  readonly messages: ReadonlyArray<ChatReplayMessage>;
  /** What to note ahead of the messages. */
  readonly gap: ChatReplayGap;
  /** `chatReplayCost` of the messages with the header and gap, or zero when nothing is replayed. */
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
  readonly message: ChatReplayMessage;
  /** It names what it answers, so it needs no message before it. */
  readonly answersQuestionCard: boolean;
  readonly from?: "review" | "unknown";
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
function isOrdinaryUserPrompt(item: PromptFields): boolean {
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

function chatCandidate(item: OrchestrationV2TurnItem): Candidate | null {
  const said = { itemId: item.id, runId: item.runId, at: item.startedAt ?? item.updatedAt };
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
    return {
      message: { ...said, role: "assistant", text: item.text },
      answersQuestionCard: false,
    };
  }
  if (item.type === "approval_request") {
    const declined = historicalMessage(item, null);
    if (declined === null) return null;
    return {
      message: {
        ...said,
        role: "user",
        text: declined.text,
        sender: "The user declined to let you",
        declined: true,
        ...(declined.declineNote === undefined ? {} : { note: declined.declineNote }),
      },
      answersQuestionCard: true,
    };
  }
  if (item.status === "cancelled" || item.status === "failed") return null;
  if (item.type !== "user_message" || item.textOmitted) return null;
  if (item.declinedRequestId !== undefined) return null;
  if (bringsUsersAnswer(item.origin))
    return {
      message: { ...said, role: "user", text: item.text, sender: messageSender(item)! },
      answersQuestionCard: true,
      from: "review",
    };
  const unknown = isUnknownSender(item.origin);
  if (unknown ? isCompactionCommandMessage({ role: "user", ...item }) : !isOrdinaryUserPrompt(item))
    return null;
  const sent = sentMessageContext(item);
  const records = questionRecords(sent.records);
  // Other references and attachments are not replayed; their markers say what was referenced.
  const text = projectComposerContextForProvider({
    text: withAgentFileNames({
      text: stripAttachmentOnlyBootstrapPrompt(sent.text),
      context: sent,
      attachments: item.attachments,
    }),
    records,
  });
  if (text.trim() === "") return null;
  return {
    message: {
      ...said,
      role: "user",
      text,
      ...(unknown ? { sender: messageSender(item)!, unknown: true as const } : {}),
    },
    answersQuestionCard: records.length > 0,
    ...(unknown ? { from: "unknown" as const } : {}),
  };
}

/** Whose words of an item a replay may carry, or null when it leaves the item out. */
export const replayedRole = (item: OrchestrationV2TurnItem) =>
  chatCandidate(item)?.message.role ?? null;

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
 * Selects the chat to replay within the budget. A user message that is too long, or a question a
 * short answer depends on, keeps its beginning and end. No older user message is kept once a newer
 * one is missing, because that one may have corrected it.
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
    const candidate = chatCandidate(item);
    return candidate === null ? [] : [candidate];
  });
  const units = replayUnits(candidates);
  const kept = new Set<number>();
  const reasons = new Map<number, ChatReplayOmission>();
  const shortened = new Map<number, ChatReplayMessage>();
  const messagesOf = (indices: Iterable<number>, changed = shortened) =>
    [...indices]
      .toSorted((a, b) => a - b)
      .map((index) => changed.get(index) ?? candidates[index]!.message);
  const availableUserMessages = candidates.filter(({ message }) => message.role === "user").length;
  const keptUserMessages = (messages: ReadonlyArray<ChatReplayMessage>) =>
    messages.filter((message) => message.role === "user").length;
  const gapOf = (messages: ReadonlyArray<ChatReplayMessage>): ChatReplayGap => ({
    count: availableUserMessages - keptUserMessages(messages),
    atLeast: input.hasEarlier === true,
    ...(candidates.some(({ from }) => from === "unknown") ? { unknown: true as const } : {}),
  });
  const costOf = (messages: ReadonlyArray<ChatReplayMessage>) =>
    chatReplayCost(messages, input.context, gapOf(messages));
  const charsOf = (messages: ReadonlyArray<ChatReplayMessage>) =>
    renderChatReplayMessages(messages, gapOf(messages)).length;
  const maxChars = input.maxMessageChars ?? Infinity;
  const fits = (
    messages: ReadonlyArray<ChatReplayMessage>,
    tokens = input.budgetTokens,
    chars = maxChars,
  ) => costOf(messages) <= tokens && charsOf(messages) <= chars;

  const keep = (unit: ReadonlyArray<number>) => {
    for (const index of unit) kept.add(index);
    return true;
  };
  const keepIfItFits = (unit: ReadonlyArray<number>) => {
    if (input.budgetTokens <= 0) return false;
    if (fits(messagesOf([...kept, ...unit]))) return keep(unit);
    if (!fits(messagesOf(unit))) for (const index of unit) reasons.set(index, "too_long");
    return false;
  };
  // Only the first message of a unit can be long; the rest are short replies to it.
  const keepShortened = (unit: ReadonlyArray<number>) => {
    if (input.budgetTokens <= 0) return false;
    const index = unit[0]!;
    const whole = candidates[index]!.message;
    // Of a review answer only the user's words are shortened, and they go whole if they fit.
    const message =
      candidates[index]!.from === "review" ? { ...whole, text: usersWords(whole.text) } : whole;
    if (message !== whole) {
      if (message.text === "") return false;
      const words = new Map(shortened).set(index, message);
      if (fits(messagesOf([...kept, ...unit], words))) {
        shortened.set(index, message);
        return keep(unit);
      }
    }
    const now = messagesOf(kept);
    const freeTokens = input.budgetTokens - costOf(now);
    const freeChars = maxChars - charsOf(now);
    // Half of the free room leaves space for older messages; a small remainder is used whole.
    for (const share of [1 / 2, 1]) {
      const tokens = input.budgetTokens - freeTokens * (1 - share);
      const chars = share === 1 ? maxChars : maxChars - freeChars / 2;
      const part = shortenText(message.text, freeTokens * share, (candidate) =>
        fits(
          messagesOf(
            [...kept, ...unit],
            new Map(shortened).set(index, { ...message, ...candidate }),
          ),
          tokens,
          // Without a character limit both sides are infinite and leave no number to compare.
          Number.isFinite(maxChars) ? chars : Infinity,
        ),
      );
      if (part === null) continue;
      shortened.set(index, { ...message, ...part });
      return keep(unit);
    }
    return false;
  };

  const newestFirst = units.toReversed();
  const userSide = (unit: ReadonlyArray<number>) =>
    unit.some((index) => candidates[index]!.message.role === "user");
  let oldestEligibleIndex = 0;
  const tryKeep = (unit: ReadonlyArray<number>) => {
    const first = unit[0]!;
    if (first < oldestEligibleIndex) return false;
    if (keepIfItFits(unit) || (userSide(unit) && keepShortened(unit))) return true;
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
    gap: gapOf(messages),
    costTokens: messages.length === 0 ? 0 : costOf(messages),
    runsRepresented: new Set(messages.map((message) => message.runId)).size,
    userMessages: {
      kept: keptUserMessages(messages),
      available: availableUserMessages,
    },
    omitted: candidates.flatMap((candidate, index) =>
      kept.has(index)
        ? []
        : [{ itemId: candidate.message.itemId, reason: reasons.get(index) ?? "budget" }],
    ),
    excludedItems: before.length - candidates.length,
  };
}

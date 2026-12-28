import {
  isListedThreadLineage,
  type EnvironmentId,
  type OrchestrationV2HeldByRestart,
  type ThreadId,
  type WaitingCounts,
  type WaitingItemSummary,
} from "@weave/contracts";

import { collapseWaitingGroups } from "./designGroups.ts";
import { scopedThreadKey } from "./environment/index.ts";
import type { EnvironmentThreadShell } from "./state/models.ts";
import { APPROVAL_KIND_COPY } from "./state/threadRequests.ts";
import { threadRaisedHandWhileSnoozed } from "./state/threadSettled.ts";

/** The shell fields that say what a thread has stopped on; absent ones ask nothing. */
export type ThreadRequestSource = Partial<
  Pick<
    EnvironmentThreadShell,
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "pendingSubagentRequest"
    | "heldByRestart"
    | "lineage"
  >
> & { readonly source?: Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest"> };

/** How a thread's row names a message that a restart holds. */
export const HELD_BY_RESTART_TEXT = {
  "not-sent": "Not sent",
  "maybe-received": "Maybe not received",
} as const satisfies Record<OrchestrationV2HeldByRestart, string>;

/** What a thread has stopped on until the user approves, answers, or sends a held message. */
export interface ThreadRequest {
  readonly kind: "approval" | "input" | "held";
  /** What it asks, in its own words where it gave some. */
  readonly text: string;
  /** The questions it asks beyond the one in `text`. */
  readonly more: number;
}

/**
 * The request a thread has stopped on, an approval before a question; null when none. It speaks for
 * its helpers and side chats too, whose words are on their own rows, and never repeats a secret
 * card's words.
 */
export function threadRequest(thread: ThreadRequestSource): ThreadRequest | null {
  const own = thread.source?.pendingRuntimeRequest;
  if (thread.hasPendingApprovals) {
    const text = own?.action
      ? `Approve: ${own.action}`
      : own && own.kind in APPROVAL_KIND_COPY
        ? APPROVAL_KIND_COPY[own.kind as keyof typeof APPROVAL_KIND_COPY].label
        : "Needs approval";
    return { kind: "approval", text, more: 0 };
  }
  if (thread.pendingSubagentRequest === "approval")
    return { kind: "approval", text: "Subagent needs approval", more: 0 };
  if (!thread.hasPendingUserInput && thread.pendingSubagentRequest == null)
    return thread.heldByRestart === undefined
      ? null
      : { kind: "held", text: HELD_BY_RESTART_TEXT[thread.heldByRestart], more: 0 };
  const asked = thread.hasPendingUserInput && own?.userOnly !== true ? own?.action : undefined;
  return {
    kind: "input",
    text: asked ?? "Waiting for your answer",
    more: asked === undefined ? 0 : (own?.moreQuestions ?? 0),
  };
}

/** The thread-shell fields that say what waits on the user; both clients' shells carry them. */
export interface WaitingAttentionSource extends ThreadRequestSource {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly archivedAt: string | null;
  readonly waitingCounts?: WaitingCounts | undefined;
}

/**
 * What waits on the user in one thread, each item once. Deferred, discussing, sent and owed items
 * wait on someone else, and proposals wait quietly in the thread's Instructions, so neither counts.
 */
export interface ThreadWaitingAttention {
  /** One in `total` however much it asks, since one visit to the thread sets it going again. */
  readonly request: ThreadRequest["kind"] | null;
  /** Open and unsent, one per question even inside a design group. */
  readonly questions: number;
  readonly tasks: number;
  /** Tracked answers to read. */
  readonly answers: number;
  readonly total: number;
}

const NOTHING: ThreadWaitingAttention = {
  request: null,
  questions: 0,
  tasks: 0,
  answers: 0,
  total: 0,
};

/**
 * Counts one thread. Cards count only where waiting cards are on, as the strip shows them; a
 * request counts either way. A helper or side chat has no row of its own, so its request counts
 * on its parent and not again here.
 */
export function threadWaitingAttention(
  shell: Pick<WaitingAttentionSource, "waitingCounts"> & ThreadRequestSource,
  waitingCardsOn: boolean,
): ThreadWaitingAttention {
  const counts = waitingCardsOn ? shell.waitingCounts : undefined;
  const questions = counts?.question ?? 0;
  const tasks = counts?.task ?? 0;
  const answers = counts?.answer ?? 0;
  const listed = shell.lineage === undefined || isListedThreadLineage(shell.lineage);
  const request = (listed && threadRequest(shell)?.kind) || null;
  const total = questions + tasks + answers + (request === null ? 0 : 1);
  return total === 0 ? NOTHING : { request, questions, tasks, answers, total };
}

const NONE_ANSWERED: ReadonlySet<string> = new Set();

/** What a thread waits for, in its own words, and how much more waits behind it. */
export interface ThreadWaitingAsk {
  /** Set when the thread has stopped on it. */
  readonly request: ThreadRequest["kind"] | null;
  readonly text: string;
  readonly more: number;
}

/**
 * The most urgent thing a thread waits for: its request, or its first open card. A card in
 * `answered`, by key, already has its answer in the user's unsent message, so another goes first.
 */
export function threadWaitingAsk(
  thread: Pick<WaitingAttentionSource, "waitingCounts"> &
    ThreadRequestSource & { readonly waiting?: ReadonlyArray<WaitingItemSummary> | undefined },
  waitingCardsOn: boolean,
  answered: ReadonlySet<string> = NONE_ANSWERED,
): ThreadWaitingAsk | null {
  const attention = threadWaitingAttention(thread, waitingCardsOn);
  const request = threadRequest(thread);
  if (request !== null)
    return {
      request: request.kind,
      text: request.text,
      more: request.more + waitingCards(attention),
    };
  const cards = waitingCardsOn
    ? collapseWaitingGroups(
        (thread.waiting ?? []).filter((item) => item.state === "open" && item.sent !== true),
      )
    : [];
  const first =
    cards.find((card) => (card.members ?? [card]).some(({ key }) => !answered.has(key))) ??
    cards[0];
  if (first === undefined) return null;
  const covered = first.members?.length ?? 1;
  return { request: null, text: first.title, more: Math.max(0, attention.total - covered) };
}

/** The cards in a thread's count, for a place that shows its request in another way. */
export const waitingCards = (attention: ThreadWaitingAttention): number =>
  attention.total - (attention.request === null ? 0 : 1);

/**
 * A shell as every list of waiting threads reads it. A thread that raised its hand is no longer
 * snoozed, and a task delegated from another computer (`underParent`, by thread key) leaves its
 * request to the parent that shows it.
 */
export function waitingListShell(
  shell: EnvironmentThreadShell,
  underParent: ReadonlySet<string>,
): EnvironmentThreadShell {
  const awake = shell.snoozedUntil != null && threadRaisedHandWhileSnoozed(shell);
  const carried =
    underParent.has(scopedThreadKey({ environmentId: shell.environmentId, threadId: shell.id })) &&
    threadRequest(shell) !== null;
  if (!awake && !carried) return shell;
  return {
    ...shell,
    ...(awake ? { snoozedUntil: null } : {}),
    ...(carried
      ? { hasPendingApprovals: false, hasPendingUserInput: false, pendingSubagentRequest: null }
      : {}),
  };
}

/** Threads that have stopped come first, then the most recently changed. */
export const byWaitingUrgency = (
  a: { readonly stopped: boolean; readonly updatedAtMs: number },
  b: { readonly stopped: boolean; readonly updatedAtMs: number },
) => Number(b.stopped) - Number(a.stopped) || b.updatedAtMs - a.updatedAtMs;

/** A kind a thread row marks with its own icon, as the composer's buttons name them. */
export type WaitingAttentionKind = "questions" | "answers" | "tasks";

export interface WaitingAttentionPart {
  readonly kind: WaitingAttentionKind;
  readonly count: number;
}

/**
 * The kinds of card needing the user in the composer's order, each with its count; empty kinds are
 * left out, and so is a request, which the row's status already says.
 */
export function waitingAttentionParts(
  attention: ThreadWaitingAttention,
): ReadonlyArray<WaitingAttentionPart> {
  const parts: ReadonlyArray<WaitingAttentionPart> = [
    { kind: "questions", count: attention.questions },
    { kind: "answers", count: attention.answers },
    { kind: "tasks", count: attention.tasks },
  ];
  return parts.filter((part) => part.count > 0);
}

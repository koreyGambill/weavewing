import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  MessageId,
  OrchestrationV2ProjectedTurnItem,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import {
  rewindToReplyPointRefusal,
  rewindToReplyThreadRefusal,
  type RewindToReplyProjection,
} from "@t3tools/shared/orchestrationV2RewindToReply";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../state/atom-registry";

export const REWIND_WITH_SUMMARY_CONFIRMATION = {
  title: "Rewind and keep a summary?",
  message:
    "This runs one agent turn that writes a summary of the later turns. Then this conversation continues from this reply, the later messages move into Earlier conversation, and the summary goes to the agent with your next message. Your files and draft stay as they are.",
  confirmText: "Summarize and rewind",
} as const;

const BUSY_REASON = "Finish the current turn and queued work before rewinding.";

/** The reply a feed row may rewind to: a settled final answer of the thread on screen. */
export function rewindWithSummaryReply(
  threadId: ThreadId,
  projectedItem: OrchestrationV2ProjectedTurnItem,
): { readonly runId: RunId; readonly messageId: MessageId } | null {
  const { item } = projectedItem;
  if (
    projectedItem.sourceThreadId !== threadId ||
    item.type !== "assistant_message" ||
    item.status !== "completed" ||
    item.streaming ||
    item.phase === "commentary" ||
    item.phase === "partial_answer" ||
    item.runId === null
  ) {
    return null;
  }
  return { runId: item.runId, messageId: item.messageId };
}

/** How a saved rewind summary reads in the feed; `markdown` is null when nothing was saved. */
export function rewindSummaryPresentation(item: {
  readonly title: string | null;
  readonly summary: string | undefined;
}): { readonly label: string; readonly markdown: string | null } {
  const summary = item.summary?.trim() ?? "";
  return {
    label: item.title?.trim() || "Context rewind summary",
    markdown: summary.length === 0 ? null : summary,
  };
}

export type RewindWithSummaryState =
  | { readonly kind: "hidden" }
  | { readonly kind: "running" }
  | { readonly kind: "blocked"; readonly reason: string }
  | { readonly kind: "ready" };

/**
 * Whether a reply offers Rewind and keep a summary. A reply that can never be a rewind point
 * hides the action; work that will finish, here or on another client, only blocks it.
 */
export function resolveRewindWithSummaryState(input: {
  readonly supported: boolean;
  readonly live: boolean;
  readonly canOperate: boolean;
  readonly projection: RewindToReplyProjection | null;
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly hasQueuedMessages: boolean;
  readonly inFlightMessageId: MessageId | null;
}): RewindWithSummaryState {
  if (!input.supported || !input.canOperate || input.projection === null) return { kind: "hidden" };
  if (input.inFlightMessageId === input.messageId) return { kind: "running" };
  if (rewindToReplyPointRefusal(input.projection, input.runId, input.messageId) !== null) {
    return { kind: "hidden" };
  }
  if (input.inFlightMessageId !== null) {
    return {
      kind: "blocked",
      reason: "A rewind with a summary is already running in this thread.",
    };
  }
  if (!input.live) {
    return {
      kind: "blocked",
      reason: "Wait for the thread to reconnect and finish syncing before rewinding.",
    };
  }
  const threadRefusal = rewindToReplyThreadRefusal(input.projection);
  if (threadRefusal !== null) return { kind: "blocked", reason: threadRefusal };
  if (input.hasQueuedMessages) return { kind: "blocked", reason: BUSY_REASON };
  return { kind: "ready" };
}

const inFlightAtomFamily = Atom.family((_threadKey: string) =>
  Atom.make<MessageId | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel("mobile:rewind-with-summary-in-flight"),
  ),
);

/**
 * The reply whose summary rewind this client is waiting on in a thread, keyed by scoped thread
 * key. It outlives the screen, so a thread reopened mid-summary still blocks sends.
 */
export function rewindWithSummaryInFlightAtom(threadKey: string) {
  return inFlightAtomFamily(threadKey);
}

/**
 * Runs one rewind with a summary unless one is already running in the thread or the reply stopped
 * being ready while the confirmation was open. Resolves after the summary turn, with the failure
 * to show or null.
 */
export async function runRewindWithSummary(input: {
  readonly threadKey: string;
  readonly messageId: MessageId;
  readonly ready: () => boolean;
  readonly rewind: () => Promise<AtomCommandResult<unknown, unknown>>;
}): Promise<string | null> {
  const inFlight = inFlightAtomFamily(input.threadKey);
  if (appAtomRegistry.get(inFlight) !== null || !input.ready()) return null;
  appAtomRegistry.set(inFlight, input.messageId);
  try {
    const result = await input.rewind();
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return null;
    const error = squashAtomCommandFailure(result);
    return error instanceof Error && error.message.length > 0
      ? error.message
      : "Could not rewind to this reply with a summary.";
  } finally {
    appAtomRegistry.set(inFlight, null);
  }
}

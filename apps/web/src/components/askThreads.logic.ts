import { isThreadWorking } from "@weave/client-runtime/state/thread-inbox";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@weave/client-runtime/state/models";
import type { WorkStatus } from "@weave/client-runtime/work-status";
import { ASK_THREADS_MAX, type ScopedThreadRef } from "@weave/contracts";

import { resolveThreadStatusPill } from "./Sidebar.logic";

/**
 * What a message does to a thread: a working one takes it along or reads it next, one that waits
 * for the user reads it after their answer, and any other wakes up for it.
 */
export type AskEffect = "working" | "waiting" | "wakes";

export const askEffect = (thread: EnvironmentThreadShell): AskEffect =>
  (thread.hasPendingApprovals || thread.hasPendingUserInput) &&
  // A question can outlive its turn; a message then starts the next turn without the answer.
  threadRuntimeIsActive(thread.runtime)
    ? "waiting"
    : isThreadWorking(thread)
      ? "working"
      : "wakes";

export const ASK_EFFECT_LABELS: Record<AskEffect, string> = {
  working: "Gets it during or after its turn",
  waiting: "Gets it after you answer",
  wakes: "Will wake up",
};

/** The threads a message collected in `collector` can go to, and how many it cannot reach. */
export function askCandidates(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  collector: ScopedThreadRef,
): {
  readonly reachable: ReadonlyArray<EnvironmentThreadShell>;
  readonly elsewhere: number;
} {
  const others = threads.filter(
    (thread) =>
      thread.environmentId !== collector.environmentId || thread.id !== collector.threadId,
  );
  const reachable = others.filter((thread) => thread.environmentId === collector.environmentId);
  return { reachable, elsewhere: others.length - reachable.length };
}

const threadCount = (count: number) => `${count} ${count === 1 ? "thread" : "threads"}`;

/** What sending costs, or why it is not possible. */
export function askSummary(effects: ReadonlyArray<AskEffect>): {
  readonly text: string;
  readonly sendable: boolean;
} {
  if (effects.length === 0) return { text: "Choose at least one thread.", sendable: false };
  if (effects.length > ASK_THREADS_MAX)
    return {
      text: `Choose at most ${ASK_THREADS_MAX} threads. You have ${effects.length}.`,
      sendable: false,
    };
  const waking = effects.filter((effect) => effect === "wakes").length;
  const cost =
    waking === 0
      ? "No thread wakes up for this."
      : `${threadCount(waking)} will wake up and ${waking === 1 ? "use a turn" : "use a turn each"}.`;
  const later = effects.length > waking ? " The others may need one, too." : "";
  return {
    text: `${cost}${waking === 0 ? " Reading it may still take a turn each." : later} When the replies arrive, the agent in this thread uses a turn as well. Replies that take over five minutes come later and start another.`,
    sendable: true,
  };
}

/**
 * Why a thread that still owes a reply does not get to it by itself, with the thread list's symbols.
 * `null` as the thread means that the list no longer has it.
 */
export function replyHindrance(
  thread: EnvironmentThreadShell | null,
  activity: Parameters<typeof resolveThreadStatusPill>[0]["activity"],
): { readonly label: string; readonly status: WorkStatus } | null {
  if (thread === null) return { label: "Archived or deleted", status: "dropped" };
  const pill = resolveThreadStatusPill({ thread, activity });
  if (pill?.status === "needs you") return pill;
  // Still at it, or its message waits for a turn that goes on.
  if (pill !== null && pill.status !== "new reply") return null;
  // The list calms a failure down once it was opened, but the reply is still missing.
  if (thread.latestRun?.status === "failed") return { label: "Failed", status: "needs you" };
  return thread.latestRun?.status === "cancelled" || thread.latestRun?.status === "interrupted"
    ? { label: "Stopped", status: "dropped" }
    : null;
}

/** Why nothing more can be sent once the collecting thread is closed, and where replies are. */
export const askClosedText = (title: string, sentBefore: boolean) =>
  `"${title}" is archived or deleted, so it cannot collect replies. If it is archived, unarchive it to ${
    sentBefore
      ? "send the rest. Replies to what you already sent arrive there, too."
      : "send this message."
  }`;

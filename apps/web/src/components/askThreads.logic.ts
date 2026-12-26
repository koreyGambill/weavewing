import { isThreadWorking } from "@weave/client-runtime/state/thread-inbox";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { ASK_THREADS_MAX, type ScopedThreadRef } from "@weave/contracts";

/** What a message does to a thread: a working one takes it along, any other starts a turn for it. */
export type AskEffect = "working" | "waiting" | "wakes";

export const askEffect = (thread: EnvironmentThreadShell): AskEffect =>
  thread.hasPendingApprovals || thread.hasPendingUserInput
    ? "waiting"
    : isThreadWorking(thread)
      ? "working"
      : "wakes";

export const ASK_EFFECT_LABELS: Record<AskEffect, string> = {
  working: "Working now",
  waiting: "Waiting for you",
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
      ? "No thread wakes up to read this."
      : `${threadCount(waking)} will wake up, and each one uses a turn.`;
  return {
    text: `${cost} The replies arrive here together and start one turn. Those that take over five minutes follow later.`,
    sendable: true,
  };
}

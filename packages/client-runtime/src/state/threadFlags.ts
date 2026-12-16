import type {
  EnvironmentId,
  MessageFollowUpUpdateInput,
  ScopedThreadRef,
  ThreadFlagSourceResult,
  ThreadFlagWaitingRow,
  ThreadId,
} from "@weave/contracts";

import type { EnvironmentThreadShell } from "./models.ts";

/**
 * Saves a flag's source to Marks as a bookmark, not a to-do: the passage when the flag anchors
 * one, else the whole message or the card that showed the passage.
 */
export function threadFlagMarkInput(
  threadId: ThreadId,
  source: Pick<ThreadFlagSourceResult, "messageId" | "anchor">,
): MessageFollowUpUpdateInput {
  return {
    threadId,
    messageId: source.messageId,
    action: "flag",
    todo: false,
    ...(source.anchor === undefined ? {} : { anchor: source.anchor }),
  };
}

/** A flag tagged with a goal, as one thread's shell lists it. */
export interface GoalFlag {
  readonly thread: ScopedThreadRef;
  readonly threadTitle: string;
  readonly flag: ThreadFlagWaitingRow;
}

export type GoalFlagThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "title" | "archivedAt" | "waitingFlags"
>;

const groupKey = (environmentId: EnvironmentId, groupId: string) => `${environmentId}:${groupId}`;

const indexCache = new WeakMap<ReadonlyArray<GoalFlagThread>, ReadonlyMap<string, GoalFlag[]>>();

/**
 * Open and received flags by their goal, read once from unarchived shells, so a goal still finds a
 * passage after you received it. Dismissed flags are left out, and open ones come first.
 */
export function goalFlagIndex(threads: ReadonlyArray<GoalFlagThread>) {
  const cached = indexCache.get(threads);
  if (cached !== undefined) return cached;
  const byGroup = new Map<string, GoalFlag[]>();
  for (const shell of threads) {
    if (shell.archivedAt !== null) continue;
    const thread = { environmentId: shell.environmentId, threadId: shell.id };
    for (const flag of shell.waitingFlags ?? []) {
      if (flag.targetGroupId === undefined || flag.state === "dismissed") continue;
      const key = groupKey(shell.environmentId, flag.targetGroupId);
      byGroup.set(key, [...(byGroup.get(key) ?? []), { thread, threadTitle: shell.title, flag }]);
    }
  }
  for (const flags of byGroup.values())
    flags.sort((a, b) => Number(b.flag.state === "open") - Number(a.flag.state === "open"));
  indexCache.set(threads, byGroup);
  return byGroup;
}

const NO_FLAGS: ReadonlyArray<GoalFlag> = [];

export function goalFlags(
  index: ReadonlyMap<string, ReadonlyArray<GoalFlag>>,
  environmentId: EnvironmentId,
  groupId: string,
): ReadonlyArray<GoalFlag> {
  return index.get(groupKey(environmentId, groupId)) ?? NO_FLAGS;
}

import {
  THREAD_FLAG_ROWS_LIMIT,
  threadFlagWaitingRow,
  type EnvironmentId,
  type MessageFollowUpUpdateInput,
  type ScopedThreadRef,
  type ThreadFlag,
  type ThreadFlagSourceResult,
  type ThreadFlagWaitingRow,
  type ThreadId,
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

/** Open flags first, then the newest. */
const openThenNewest = (a: ThreadFlagWaitingRow, b: ThreadFlagWaitingRow) =>
  Number(b.state === "open") - Number(a.state === "open") || b.since.localeCompare(a.since);
const byOpenThenNewest = (a: GoalFlag, b: GoalFlag) => openThenNewest(a.flag, b.flag);

/**
 * Whether a thread's shell lists as many flags as it ever lists, so its older flags may be left
 * out and only its workspace has them all.
 */
export const threadFlagRowsCapped = (rows: ReadonlyArray<ThreadFlagWaitingRow> | undefined) =>
  (rows?.length ?? 0) >= THREAD_FLAG_ROWS_LIMIT;

/**
 * The flags in a thread's full workspace that its shell's rows, `listed`, leave out, open ones
 * first, then the newest, so a full shell never hides a flag and none is listed twice.
 */
export function earlierThreadFlags(
  listed: ReadonlyArray<Pick<ThreadFlagWaitingRow, "ref">>,
  workspaceFlags: ReadonlyArray<ThreadFlag>,
): ReadonlyArray<ThreadFlagWaitingRow> {
  const known = new Set(listed.map((row) => row.ref));
  return workspaceFlags
    .filter((flag) => !known.has(flag.id))
    .map(threadFlagWaitingRow)
    .sort(openThenNewest);
}

export interface GoalFlagIndex {
  readonly byGroup: ReadonlyMap<string, ReadonlyArray<GoalFlag>>;
  /**
   * Unarchived threads whose shell lists as many flags as it ever lists, so older flags, a goal's
   * among them, may be left out of it and need a read of the thread's workspace.
   */
  readonly capped: ReadonlyArray<GoalFlagThread>;
}

const indexCache = new WeakMap<ReadonlyArray<GoalFlagThread>, GoalFlagIndex>();

/**
 * Every flag by its goal, read once from unarchived shells, so a goal still finds a passage after
 * you received or dismissed it. Open ones come first.
 */
export function goalFlagIndex(threads: ReadonlyArray<GoalFlagThread>): GoalFlagIndex {
  const cached = indexCache.get(threads);
  if (cached !== undefined) return cached;
  const byGroup = new Map<string, GoalFlag[]>();
  const capped: GoalFlagThread[] = [];
  for (const shell of threads) {
    if (shell.archivedAt !== null) continue;
    const thread = { environmentId: shell.environmentId, threadId: shell.id };
    const rows = shell.waitingFlags ?? [];
    if (threadFlagRowsCapped(rows)) capped.push(shell);
    for (const flag of rows) {
      if (flag.targetGroupId === undefined) continue;
      const key = groupKey(shell.environmentId, flag.targetGroupId);
      byGroup.set(key, [...(byGroup.get(key) ?? []), { thread, threadTitle: shell.title, flag }]);
    }
  }
  for (const flags of byGroup.values()) flags.sort(byOpenThenNewest);
  const index = { byGroup, capped };
  indexCache.set(threads, index);
  return index;
}

const NO_FLAGS: ReadonlyArray<GoalFlag> = [];

export function goalFlags(
  index: GoalFlagIndex,
  environmentId: EnvironmentId,
  groupId: string,
): ReadonlyArray<GoalFlag> {
  return index.byGroup.get(groupKey(environmentId, groupId)) ?? NO_FLAGS;
}

/**
 * The goal's threads whose shell may leave its older flags out: capped threads that list one of
 * the goal's flags or that work on the goal. Each is read only when the user asks.
 */
export function goalCappedFlagThreads(
  index: GoalFlagIndex,
  environmentId: EnvironmentId,
  groupId: string,
  goalThreadIds: ReadonlyArray<ThreadId>,
): ReadonlyArray<GoalFlagThread> {
  return index.capped.filter(
    (shell) =>
      shell.environmentId === environmentId &&
      (goalThreadIds.includes(shell.id) ||
        (shell.waitingFlags ?? []).some((flag) => flag.targetGroupId === groupId)),
  );
}

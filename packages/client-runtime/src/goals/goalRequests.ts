import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";
import { scopedThreadKey } from "../environment/index.ts";
import { threadRuntimeIsActive, type EnvironmentThreadShell } from "../state/models.ts";

import { waitingRowKey } from "../designGroups.ts";

/** The shell fields the request index reads. */
export type GoalRequestThread = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "title"
  | "archivedAt"
  | "waiting"
  | "waitingCounts"
  | "runtime"
  | "hasQueuedRun"
>;

/**
 * Which environments this client can read tagged questions from: connected ones, and among those
 * the ones with agent questions turned on, since every other question surface hides the rest.
 */
export interface GoalRequestScope {
  readonly live: ReadonlySet<EnvironmentId>;
  readonly questionsOn: ReadonlyArray<EnvironmentId>;
}

/** An open question explicitly tagged with a goal or initiative. */
export interface GoalRequest {
  /** The question itself: environment, thread and question id. Counts dedupe on it. */
  readonly id: string;
  /** The Waiting row that shows it, which a design group's choices share. */
  readonly rowKey: string;
  readonly questionId: string;
  readonly thread: ScopedThreadRef;
  readonly threadTitle: string;
  /** The tagged question's own per-thread label and title, never a sibling's. */
  readonly ref: string;
  readonly title: string;
  /** Its thread has stopped with it open, so nothing moves until the user answers. */
  readonly blocking: boolean;
  readonly since: string | null;
}

export interface GoalRequestIndex {
  /** Requests by environment and tagged group id, blocking first, then the longest waiting. */
  readonly byGroup: ReadonlyMap<string, readonly GoalRequest[]>;
  /** Threads whose waiting rows past the display cap are not listed, so their tags are unknown. */
  readonly truncated: ReadonlySet<string>;
}

export const groupKey = (environmentId: EnvironmentId, groupId: string) =>
  `${environmentId}:${groupId}`;

/** The requests tagged with one group of one environment's projection. */
export function groupRequests(
  index: GoalRequestIndex,
  environmentId: EnvironmentId,
  groupId: string,
): readonly GoalRequest[] {
  return index.byGroup.get(groupKey(environmentId, groupId)) ?? [];
}

/** Whether tagged questions in `environmentId` can be read at all. */
export function questionsReadable(scope: GoalRequestScope, environmentId: EnvironmentId) {
  return scope.live.has(environmentId) && scope.questionsOn.includes(environmentId);
}

const time = (since: string | null) => (since === null ? 0 : Date.parse(since));

/** Questions that stop their thread first, then the longest waiting. */
function byUrgency(requests: readonly GoalRequest[]) {
  return [...requests].sort(
    (a, b) => Number(b.blocking) - Number(a.blocking) || time(a.since) - time(b.since),
  );
}

/** One open question of a thread, as the lists of requests hold it. */
export function goalRequest(
  shell: GoalRequestThread,
  item: NonNullable<GoalRequestThread["waiting"]>[number],
): GoalRequest {
  const thread = { environmentId: shell.environmentId, threadId: shell.id };
  const threadKey = scopedThreadKey(thread);
  return {
    id: `${threadKey}:${item.key}`,
    rowKey: waitingRowKey(threadKey, "questions", item),
    questionId: item.key,
    thread,
    threadTitle: shell.title,
    ref: item.ref,
    title: item.title,
    blocking: !(threadRuntimeIsActive(shell.runtime) || shell.hasQueuedRun === true),
    since: item.since ?? null,
  };
}

const indexCache = new WeakMap<
  ReadonlyArray<GoalRequestThread>,
  { scope: GoalRequestScope; index: GoalRequestIndex }
>();

/**
 * Open, unsent questions by their explicit goal or initiative tag, read once from readable,
 * unarchived shells. A tag is checked against its own environment's groups, so it is keyed by that
 * environment too. Thread membership never attributes a question, each tagged design choice counts
 * on its own while opening its group's Waiting row, and a tag naming a gone group is never looked up.
 */
export function goalRequestIndex(
  threads: ReadonlyArray<GoalRequestThread>,
  scope: GoalRequestScope,
): GoalRequestIndex {
  const cached = indexCache.get(threads);
  if (cached?.scope.live === scope.live && cached.scope.questionsOn === scope.questionsOn)
    return cached.index;
  const byGroup = new Map<string, Map<string, GoalRequest>>();
  const truncated = new Set<string>();
  for (const shell of threads) {
    if (!questionsReadable(scope, shell.environmentId) || shell.archivedAt !== null) continue;
    const threadKey = scopedThreadKey({ environmentId: shell.environmentId, threadId: shell.id });
    const open = (shell.waiting ?? []).filter(
      (item) => item.kind === "question" && item.state === "open" && item.sent !== true,
    );
    if ((shell.waitingCounts?.question ?? 0) > open.length) truncated.add(threadKey);
    for (const item of open) {
      if (item.targetGroupId === undefined) continue;
      const request = goalRequest(shell, item);
      const key = groupKey(shell.environmentId, item.targetGroupId);
      const requests = byGroup.get(key) ?? new Map<string, GoalRequest>();
      requests.set(request.id, request);
      byGroup.set(key, requests);
    }
  }
  const index = {
    byGroup: new Map(
      [...byGroup].map(([key, requests]) => [key, byUrgency([...requests.values()])]),
    ),
    truncated,
  };
  indexCache.set(threads, { scope, index });
  return index;
}

/** A linked thread whose current state this client cannot read. */
export interface GoalUnavailableLink {
  readonly thread: ScopedThreadRef;
  /** Not connected; questions turned off there; not sent yet; or more waiting than it lists. */
  readonly reason: "offline" | "questions off" | "not loaded" | "truncated";
}

/**
 * Linked threads whose tags this client cannot fully read, so an empty request list there is not
 * proof that nothing tagged waits. Links never add requests, only this doubt.
 */
export function goalUnavailableLinks(
  links: ReadonlyArray<{ readonly thread: ScopedThreadRef; readonly loaded: boolean }>,
  scope: GoalRequestScope,
  index: GoalRequestIndex,
): GoalUnavailableLink[] {
  const seen = new Set<string>();
  return links.flatMap(({ thread, loaded }): GoalUnavailableLink[] => {
    const key = scopedThreadKey(thread);
    if (seen.has(key)) return [];
    seen.add(key);
    if (!scope.live.has(thread.environmentId)) return [{ thread, reason: "offline" }];
    if (!scope.questionsOn.includes(thread.environmentId))
      return [{ thread, reason: "questions off" }];
    if (!loaded) return [{ thread, reason: "not loaded" }];
    return index.truncated.has(key) ? [{ thread, reason: "truncated" }] : [];
  });
}

/** Distinct questions across groups, each once however many lists hold it. */
export function distinctRequests(lists: ReadonlyArray<readonly GoalRequest[]>) {
  return byUrgency([...new Map(lists.flat().map((request) => [request.id, request])).values()]);
}

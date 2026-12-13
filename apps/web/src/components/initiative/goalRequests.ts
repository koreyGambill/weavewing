import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@weave/client-runtime/state/models";

import { waitingRowKey } from "../questions/waitingTool.logic";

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

/** An open question explicitly tagged with a goal or initiative, as the Waiting row it opens. */
export interface GoalRequest {
  /** The Waiting row key: environment, thread and question, or the row of its design group. */
  readonly key: string;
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
  /** Requests by tagged group id, blocking first, then the longest waiting. */
  readonly byGroup: ReadonlyMap<string, readonly GoalRequest[]>;
  /** Threads whose waiting rows past the display cap are not listed, so their tags are unknown. */
  readonly truncated: ReadonlySet<string>;
}

const time = (since: string | null) => (since === null ? 0 : Date.parse(since));

/** Questions that stop their thread first, then the longest waiting. */
function byUrgency(requests: readonly GoalRequest[]) {
  return requests.toSorted(
    (a, b) => Number(b.blocking) - Number(a.blocking) || time(a.since) - time(b.since),
  );
}

const indexCache = new WeakMap<
  ReadonlyArray<GoalRequestThread>,
  { live: ReadonlySet<EnvironmentId>; index: GoalRequestIndex }
>();

/**
 * Open, unsent questions by their explicit goal or initiative tag, read once from live, unarchived
 * shells. Thread membership never attributes a question, a tagged design choice opens its group's
 * Waiting row without its untagged siblings, and a tag naming a gone group is never looked up.
 */
export function goalRequestIndex(
  threads: ReadonlyArray<GoalRequestThread>,
  liveEnvironments: ReadonlySet<EnvironmentId>,
): GoalRequestIndex {
  const cached = indexCache.get(threads);
  if (cached?.live === liveEnvironments) return cached.index;
  const byGroup = new Map<string, Map<string, GoalRequest>>();
  const truncated = new Set<string>();
  for (const shell of threads) {
    if (!liveEnvironments.has(shell.environmentId) || shell.archivedAt !== null) continue;
    const thread = { environmentId: shell.environmentId, threadId: shell.id };
    const threadKey = scopedThreadKey(thread);
    const items = shell.waiting ?? [];
    const open = items.filter(
      (item) => item.kind === "question" && item.state === "open" && item.sent !== true,
    );
    if ((shell.waitingCounts?.question ?? 0) > open.length) truncated.add(threadKey);
    const running = threadRuntimeIsActive(shell.runtime) || shell.hasQueuedRun === true;
    for (const item of open) {
      if (item.targetGroupId === undefined) continue;
      const request: GoalRequest = {
        key: waitingRowKey(threadKey, "questions", item),
        thread,
        threadTitle: shell.title,
        ref: item.ref,
        title: item.title,
        blocking: !running,
        since: item.since ?? null,
      };
      const requests = byGroup.get(item.targetGroupId) ?? new Map<string, GoalRequest>();
      if (!requests.has(request.key)) requests.set(request.key, request);
      byGroup.set(item.targetGroupId, requests);
    }
  }
  const index = {
    byGroup: new Map(
      [...byGroup].map(([groupId, requests]) => [groupId, byUrgency([...requests.values()])]),
    ),
    truncated,
  };
  indexCache.set(threads, { live: liveEnvironments, index });
  return index;
}

/** A linked thread whose current state this client cannot read. */
export interface GoalUnavailableLink {
  readonly thread: ScopedThreadRef;
  /** Not connected; connected but not sent yet; or more waiting than its listed rows. */
  readonly reason: "offline" | "not loaded" | "truncated";
}

/**
 * The goal's linked threads whose tags this client cannot fully read, so an empty request list
 * there is not proof that nothing tagged waits. Links never add requests, only this doubt.
 */
export function goalUnavailableLinks(
  links: ReadonlyArray<{ readonly thread: ScopedThreadRef; readonly loaded: boolean }>,
  liveEnvironments: ReadonlySet<EnvironmentId>,
  index: GoalRequestIndex,
): GoalUnavailableLink[] {
  const seen = new Set<string>();
  return links.flatMap(({ thread, loaded }): GoalUnavailableLink[] => {
    const key = scopedThreadKey(thread);
    if (seen.has(key)) return [];
    seen.add(key);
    if (!liveEnvironments.has(thread.environmentId)) return [{ thread, reason: "offline" }];
    if (!loaded) return [{ thread, reason: "not loaded" }];
    return index.truncated.has(key) ? [{ thread, reason: "truncated" }] : [];
  });
}

/** Distinct requests across groups, each Waiting row once however many tags it carries. */
export function distinctRequests(lists: ReadonlyArray<readonly GoalRequest[]>) {
  return byUrgency([...new Map(lists.flat().map((request) => [request.key, request])).values()]);
}

import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { isShownUnderParent } from "@weave/client-runtime/state/threads";
import { resolveThreadActivityTimestamp } from "@weave/client-runtime/state/thread-sort";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { WorkspaceVisit } from "./workspaceNavigation";

/** How many threads either Recent Threads view lists. */
export const RECENT_THREADS_LIMIT = 100;

export type RecentThreadsView = "visited" | "activity";

type ActivityThread = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "title"
  | "archivedAt"
  | "lineage"
  | "latestUserMessageAt"
  | "latestRun"
  | "updatedAt"
>;

/**
 * The threads the sidebar lists, newest activity first, by the same timestamp
 * the sidebar shows on each row.
 */
export function orderThreadsByRecentActivity(
  threads: ReadonlyArray<ActivityThread>,
  delegatedUnderParent: ReadonlySet<string>,
  limit = RECENT_THREADS_LIMIT,
): WorkspaceVisit[] {
  return threads
    .flatMap((thread) => {
      const ref = { environmentId: thread.environmentId, threadId: thread.id };
      if (
        thread.archivedAt !== null ||
        isShownUnderParent(ref, thread.lineage, delegatedUnderParent)
      ) {
        return [];
      }
      const timestamp = resolveThreadActivityTimestamp(thread);
      return [
        {
          visit: { ref, title: thread.title },
          key: scopedThreadKey(ref),
          activityMs: timestamp === null ? Number.NEGATIVE_INFINITY : Date.parse(timestamp),
        },
      ];
    })
    .sort(
      (left, right) =>
        right.activityMs - left.activityMs ||
        (left.key < right.key ? -1 : left.key > right.key ? 1 : 0),
    )
    .slice(0, limit)
    .map(({ visit }) => visit);
}

import {
  EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadPullRequestLink,
} from "@weave/contracts";
import {
  resolveThreadCurrentPullRequestLink,
  resolveThreadPullRequestChains,
} from "@weave/client-runtime/thread-pull-requests";

export function pullRequestWorkPanelRef(
  board: ScopedThreadRef,
  thread: ScopedThreadRef | null,
): ScopedThreadRef {
  if (thread === null) return board;
  return {
    ...board,
    environmentId: EnvironmentId.make(
      `work-pr-${encodeURIComponent(JSON.stringify([board.environmentId, thread.environmentId, thread.threadId]))}`,
    ),
  };
}

export function pullRequestWorkChains(links: ReadonlyArray<ThreadPullRequestLink>) {
  const current = resolveThreadCurrentPullRequestLink(links);
  return current === null
    ? []
    : resolveThreadPullRequestChains(links).filter((chain) => chain.layers.includes(current));
}

interface ListQueryScope {
  readonly environmentId: EnvironmentId;
  readonly projectIds?: ReadonlyArray<ProjectId>;
}

export function pullRequestWorkListScope(
  thread: ScopedThreadRef | null,
  showProject: boolean,
  projectId: ProjectId | undefined,
  queries: ReadonlyArray<ListQueryScope>,
): ReadonlyArray<ListQueryScope> {
  if (thread === null) return queries;
  if (!showProject || projectId === undefined) return [];
  return queries
    .filter(({ environmentId }) => environmentId === thread.environmentId)
    .map(({ environmentId }) => ({ environmentId, projectIds: [projectId] }));
}

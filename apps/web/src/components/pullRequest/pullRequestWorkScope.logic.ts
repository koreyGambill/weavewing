import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@weave/contracts";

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

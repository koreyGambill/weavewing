import type {
  OrchestrationV2OlderSettledCount,
  OrchestrationV2OlderSettledHomeCount,
  ProjectId,
} from "@weave/contracts";

export interface OlderSettledCounts {
  readonly counts: ReadonlyArray<OrchestrationV2OlderSettledCount>;
  readonly countsByHome?: ReadonlyArray<OrchestrationV2OlderSettledHomeCount>;
}

/** Sums older settled threads per project, and per home too once any is listed outside the first profile. */
export function sumOlderSettled(
  rows: Iterable<OrchestrationV2OlderSettledHomeCount>,
): OlderSettledCounts {
  const byProject = new Map<ProjectId, number>();
  const byHome = new Map<string, OrchestrationV2OlderSettledHomeCount>();
  let hasHomes = false;
  for (const { projectId, homeProfileId, shownInProfileIds, count } of rows) {
    byProject.set(projectId, (byProject.get(projectId) ?? 0) + count);
    hasHomes ||= homeProfileId !== undefined || (shownInProfileIds?.length ?? 0) > 0;
    const key = JSON.stringify([projectId, homeProfileId ?? null, shownInProfileIds ?? []]);
    byHome.set(key, {
      projectId,
      ...(homeProfileId === undefined ? {} : { homeProfileId }),
      ...(shownInProfileIds === undefined ? {} : { shownInProfileIds }),
      count: (byHome.get(key)?.count ?? 0) + count,
    });
  }
  return {
    counts: Array.from(byProject, ([projectId, count]) => ({ projectId, count })),
    ...(hasHomes ? { countsByHome: [...byHome.values()] } : {}),
  };
}

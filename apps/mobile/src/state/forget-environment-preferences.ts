import type { EnvironmentId } from "@weave/contracts";

import type { Preferences } from "../persistence/mobile-preferences";

/** What to change so the preferences no longer point at a server the device forgot. */
export function preferencesWithoutEnvironment(
  preferences: Preferences,
  environmentId: EnvironmentId,
): Partial<Preferences> {
  const others = <T>(record: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(
      Object.entries(record).filter(
        ([key]) => key !== environmentId && !key.startsWith(`${environmentId}:`),
      ),
    );
  const {
    environmentThemeCache,
    environmentDefaultsApplied,
    environmentAccents,
    lastThreadProject,
    overrideReceiptsSeenThrough,
    pullRequestListFilters,
    threadListFilters,
    workspaceSelections,
  } = preferences;
  const { threads, pullRequests, ...otherSelections } = workspaceSelections ?? {};
  return {
    ...(environmentThemeCache?.environmentId === environmentId
      ? { environmentThemeCache: undefined }
      : {}),
    ...(environmentDefaultsApplied === undefined
      ? {}
      : { environmentDefaultsApplied: others(environmentDefaultsApplied) }),
    ...(environmentAccents === undefined ? {} : { environmentAccents: others(environmentAccents) }),
    ...(overrideReceiptsSeenThrough === undefined
      ? {}
      : { overrideReceiptsSeenThrough: others(overrideReceiptsSeenThrough) }),
    ...(lastThreadProject?.environmentId === environmentId ? { lastThreadProject: undefined } : {}),
    ...(threadListFilters?.environmentId === environmentId
      ? { threadListFilters: undefined }
      : threadListFilters?.arcs === undefined
        ? {}
        : {
            threadListFilters: {
              ...threadListFilters,
              arcs: threadListFilters.arcs.filter((arc) => !arc.startsWith(`${environmentId}:`)),
            },
          }),
    ...(pullRequestListFilters === undefined
      ? {}
      : {
          pullRequestListFilters: {
            environmentId:
              pullRequestListFilters.environmentId === environmentId
                ? null
                : pullRequestListFilters.environmentId,
            controls: others(pullRequestListFilters.controls),
          },
        }),
    ...(workspaceSelections === undefined
      ? {}
      : {
          workspaceSelections: {
            ...otherSelections,
            ...(threads === undefined || threads.environmentId === environmentId
              ? {}
              : { threads }),
            ...(pullRequests === undefined || pullRequests.environmentId === environmentId
              ? {}
              : { pullRequests }),
          },
        }),
  };
}

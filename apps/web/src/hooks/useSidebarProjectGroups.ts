import { orderItemsByPreferredIds, sortSidebarV2ProjectGroups } from "../components/Sidebar.logic";
import {
  buildProjectGroups,
  buildProjectPresentationByRef,
  getProjectOrderKey,
  selectProjectGroupingSettings,
  type ProjectGroupPresentation,
} from "@weave/client-runtime/state/project-grouping";
import { deriveEnvironmentHomeDirectory } from "@weave/client-runtime/state/projects";
import { scratchProjectFolderLabel } from "@weave/client-runtime/operations/projects";
import type { ScopedProjectRef } from "@weave/contracts";
import {
  buildSidebarProjectSnapshots,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../state/environments";
import {
  useDelegatedUnderParent,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
} from "../state/entities";
import { legacyProjectCwdPreferenceKey, useUiStateStore } from "../uiStateStore";
import { useClientSettings } from "./useSettings";

/** `fixedOrder` keeps the user's dragged folder order whatever the sort setting says. */
export function useSidebarProjectGroups(options?: { readonly fixedOrder?: boolean }) {
  return useSortedProjectGroups(useUnsortedProjectGroups(options), options);
}

function useProjectSortOrder(options?: { readonly fixedOrder?: boolean }) {
  const setting = useClientSettings((settings) => settings.sidebarProjectSortOrder);
  return options?.fixedOrder === true ? "manual" : setting;
}

/** Orders the groups by the threads in them, so any thread's change makes a new list of groups. */
export function useSortedProjectGroups(
  groups: readonly SidebarProjectSnapshot[],
  options?: { readonly fixedOrder?: boolean },
) {
  // Activity order lags a running thread's streaming ticks until its next
  // real change; reading every tick re-rendered the whole sidebar with it.
  const threads = useQuietThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const sortOrder = useProjectSortOrder(options);
  return sortSidebarV2ProjectGroups(groups, threads, sortOrder, delegatedUnderParent);
}

/** The groups with everything but their order by activity, which no thread's change makes anew. */
export function useUnsortedProjectGroups(options?: { readonly fixedOrder?: boolean }) {
  const projects = useProjects();
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const sortOrder = useProjectSortOrder(options);
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const environments = useEnvironmentIdentities();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const serverConfigs = useServerConfigs();
  const orderedProjects = orderItemsByPreferredIds({
    items: projects,
    preferredIds: projectOrder,
    getId: getProjectOrderKey,
    getPreferenceIds: (project) => [
      getProjectOrderKey(project),
      legacyProjectCwdPreferenceKey(project.workspaceRoot),
    ],
  });
  const labels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  return buildSidebarProjectSnapshots({
    projects: sortOrder === "manual" ? orderedProjects : projects,
    groupScratchProjects: true,
    scratchLabel: (project) =>
      scratchProjectFolderLabel(project, serverConfigs.get(project.environmentId)),
    resolveHomeDirectory: (environmentId) =>
      deriveEnvironmentHomeDirectory(serverConfigs.get(environmentId)),
    settings: groupingSettings,
    primaryEnvironmentId,
    resolveEnvironmentLabel: (environmentId) => labels.get(environmentId) ?? null,
  });
}

/** Unified label, icon, and pin presentation per `${environmentId}:${projectId}` across all surfaces. */
export function useProjectPresentationByRef(): ReadonlyMap<string, ProjectGroupPresentation> {
  const projects = useProjects();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const serverConfigs = useServerConfigs();
  const groups = buildProjectGroups({
    projects,
    groupScratchProjects: true,
    scratchLabel: (project) =>
      scratchProjectFolderLabel(project, serverConfigs.get(project.environmentId)),
    resolveHomeDirectory: (environmentId) =>
      deriveEnvironmentHomeDirectory(serverConfigs.get(environmentId)),
    settings: groupingSettings,
  });
  return buildProjectPresentationByRef(groups);
}

export function useProjectPresentation(
  projectRef: ScopedProjectRef | null,
): ProjectGroupPresentation | null {
  const byRef = useProjectPresentationByRef();
  if (projectRef === null) return null;
  return byRef.get(`${projectRef.environmentId}:${projectRef.projectId}`) ?? null;
}

import {
  buildProjectGroups,
  pickableProjectGroups,
  resolveScratchProjectScopeKey,
  resolveVisibleProjectGroupLabels,
  type HomeDirectoryResolver,
  type ProjectGroupIcon,
} from "@t3tools/client-runtime/state/project-grouping";
import { deriveEnvironmentHomeDirectory } from "@t3tools/client-runtime/state/projects";
import { scratchProjectFolderLabel } from "@t3tools/client-runtime/operations/projects";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  getThreadSortTimestamp,
  toSortableTimestamp,
} from "@t3tools/client-runtime/state/thread-sort";
import type {
  EnvironmentId,
  ScopedProjectRef,
  ServerConfig,
  SidebarProjectGroupingMode,
  SidebarProjectSortOrder,
} from "@t3tools/contracts";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

import { scopedProjectKey } from "../../lib/scopedEntities";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";

export type HomeProjectSortOrder = Exclude<SidebarProjectSortOrder, "manual">;

export interface HomeProjectScope {
  readonly key: string;
  readonly title: string;
  readonly icon: ProjectGroupIcon;
  readonly representative: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectRefs: ReadonlyArray<ScopedProjectRef>;
  readonly pinned: boolean;
  readonly pinnedAt: string | null;
  readonly archived: boolean;
}

export type PresentedEnvironmentProject = EnvironmentProject & {
  readonly icon?: ProjectGroupIcon;
};

/** Projects raw per-machine projects through their logical scope presentation. */
export function buildPresentedProjectByKey(
  scopes: ReadonlyArray<HomeProjectScope>,
  projects: ReadonlyArray<EnvironmentProject>,
): Map<string, PresentedEnvironmentProject> {
  const byKey = new Map<string, PresentedEnvironmentProject>();
  for (const project of projects) {
    byKey.set(scopedProjectKey(project.environmentId, project.id), project);
  }
  for (const scope of scopes) {
    for (const project of scope.projects) {
      byKey.set(scopedProjectKey(project.environmentId, project.id), {
        ...project,
        title: scope.title,
        faviconPath: scope.icon.faviconPath,
        projectIcon: scope.icon.projectIcon,
        pinnedAt: scope.pinnedAt,
        icon: scope.icon,
      });
    }
  }
  return byKey;
}

function getProjectSortTimestamp(
  project: EnvironmentProject,
  sortOrder: HomeProjectSortOrder,
): number {
  return sortOrder === "created_at"
    ? (toSortableTimestamp(project.createdAt) ?? Number.NEGATIVE_INFINITY)
    : (toSortableTimestamp(project.updatedAt) ??
        toSortableTimestamp(project.createdAt) ??
        Number.NEGATIVE_INFINITY);
}

export function buildHomeProjectScopes(input: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly environmentId: EnvironmentId | null;
  readonly projectGroupingMode: SidebarProjectGroupingMode;
  readonly serverConfigs?: ReadonlyMap<EnvironmentId, ServerConfig>;
  readonly resolveHomeDirectory?: HomeDirectoryResolver;
}): ReadonlyArray<HomeProjectScope> {
  const resolveHomeDirectory =
    input.resolveHomeDirectory ??
    (input.serverConfigs
      ? (environmentId: EnvironmentId) =>
          deriveEnvironmentHomeDirectory(input.serverConfigs?.get(environmentId))
      : undefined);
  const scratchLabel = input.serverConfigs
    ? (project: EnvironmentProject) =>
        scratchProjectFolderLabel(project, input.serverConfigs?.get(project.environmentId))
    : undefined;
  const scopedEntries = buildProjectGroups({
    projects: input.projects,
    groupScratchProjects: true,
    ...(scratchLabel ? { scratchLabel } : {}),
    ...(resolveHomeDirectory ? { resolveHomeDirectory } : {}),
    settings: {
      sidebarProjectGroupingMode: input.projectGroupingMode,
      sidebarProjectGroupingOverrides: {},
    },
  }).flatMap((group) => {
    const members =
      input.environmentId === null
        ? group.members
        : group.members.filter((member) => member.project.environmentId === input.environmentId);
    if (members.length === 0) return [];
    const representative =
      members.find(
        (member) =>
          member.project.environmentId === group.representative.environmentId &&
          member.project.id === group.representative.id,
      )?.project ?? members[0]!.project;
    return [
      {
        allMembers: group.members.map((member) => member.project),
        scope: {
          key: group.key,
          title: group.label,
          icon: group.icon,
          representative,
          projects: members.map((member) => member.project),
          projectRefs:
            input.environmentId === null
              ? group.memberProjectRefs
              : group.memberProjectRefs.filter((ref) => ref.environmentId === input.environmentId),
          pinned: group.pinned,
          pinnedAt: group.pinnedAt,
          archived: members.every((member) => member.project.archivedAt != null),
        } satisfies HomeProjectScope,
      },
    ];
  });
  if (input.environmentId === null) {
    return scopedEntries.map((entry) => entry.scope);
  }
  const visibleLabels = resolveVisibleProjectGroupLabels(
    scopedEntries.map((entry) => ({
      key: entry.scope.key,
      label: entry.scope.title,
      representative: entry.scope.representative,
      members: entry.allMembers,
      archived: entry.scope.archived,
    })),
  );
  return scopedEntries.map((entry, index) => {
    const title = visibleLabels[index] ?? entry.scope.title;
    if (title === entry.scope.title) return entry.scope;
    return {
      ...entry.scope,
      title,
      icon: { ...entry.scope.icon, title },
    };
  });
}

/** The scope the thread list's project filter shows; an archived or unknown key shows all projects. */
export function resolveHomeProjectFilterScope(
  scopes: ReadonlyArray<HomeProjectScope>,
  projects: ReadonlyArray<EnvironmentProject>,
  options: {
    readonly selectedProjectKey: string | null;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
): HomeProjectScope | null {
  // A legacy per-environment scratch key resolves here; the stored value is only
  // rewritten when the user picks a filter.
  const key = resolveScratchProjectScopeKey(options.selectedProjectKey, projects, {
    sidebarProjectGroupingMode: options.projectGroupingMode,
    sidebarProjectGroupingOverrides: {},
  });
  return pickableProjectGroups(scopes).find((scope) => scope.key === key) ?? null;
}

export function findHomeProjectScope(
  scopes: ReadonlyArray<HomeProjectScope>,
  key: string | null,
): HomeProjectScope | null {
  if (key === null) {
    return null;
  }
  return (
    scopes.find((scope) => scope.key === key) ??
    scopes.find((scope) =>
      scope.projectRefs.some(
        (projectRef) => scopedProjectKey(projectRef.environmentId, projectRef.projectId) === key,
      ),
    ) ??
    null
  );
}

export function sortHomeProjectScopes(input: {
  readonly scopes: ReadonlyArray<HomeProjectScope>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly projectSortOrder: HomeProjectSortOrder;
}): ReadonlyArray<HomeProjectScope> {
  const scopeKeyByProjectRef = new Map(
    input.scopes.flatMap((scope) =>
      scope.projectRefs.map(
        (projectRef) =>
          [scopedProjectKey(projectRef.environmentId, projectRef.projectId), scope.key] as const,
      ),
    ),
  );
  const latestActivityByScope = new Map<string, number>();
  const recordActivity = (scopeKey: string | undefined, timestamp: number) => {
    if (!scopeKey || !Number.isFinite(timestamp)) return;
    latestActivityByScope.set(
      scopeKey,
      Math.max(latestActivityByScope.get(scopeKey) ?? Number.NEGATIVE_INFINITY, timestamp),
    );
  };

  for (const thread of input.threads) {
    if (thread.archivedAt !== null) continue;
    recordActivity(
      scopeKeyByProjectRef.get(scopedProjectKey(thread.environmentId, thread.projectId)),
      getThreadSortTimestamp(thread, input.projectSortOrder),
    );
  }
  for (const pendingTask of input.pendingTasks) {
    recordActivity(
      scopeKeyByProjectRef.get(scopedProjectKey(pendingTask.environmentId, pendingTask.projectId)),
      Date.parse(pendingTask.createdAt),
    );
  }

  return Arr.sort(
    input.scopes,
    Order.mapInput(
      Order.Struct({
        timestamp: Order.flip(Order.Number),
        title: Order.String,
        key: Order.String,
      }),
      (scope: HomeProjectScope) => ({
        timestamp:
          latestActivityByScope.get(scope.key) ??
          Math.max(
            ...scope.projects.map((project) =>
              getProjectSortTimestamp(project, input.projectSortOrder),
            ),
          ),
        title: scope.title,
        key: scope.key,
      }),
    ),
  );
}

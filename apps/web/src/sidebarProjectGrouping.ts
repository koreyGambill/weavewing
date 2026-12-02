import type {
  EnvironmentId,
  ScopedProjectRef,
  SidebarProjectGroupingMode,
} from "@t3tools/contracts";
import {
  buildProjectGroups,
  buildProjectPresentationByRef,
  derivePhysicalProjectKey,
  resolveScratchProjectScopeKey,
  resolveVisibleProjectGroupLabels,
  type HomeDirectoryResolver,
  type ProjectGroupIcon,
  type ProjectGroupPresentation,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { Project } from "./types";

export const PROJECT_GROUPING_MODE_LABELS: Record<SidebarProjectGroupingMode, string> = {
  repository: "Group by repository",
  repository_path: "Group by repository path",
  separate: "Keep separate",
};

export function withProjectGroupingOverride(
  overrides: Readonly<Record<string, SidebarProjectGroupingMode>> | undefined,
  overrideKey: string,
  selection: SidebarProjectGroupingMode | "inherit",
): Record<string, SidebarProjectGroupingMode> {
  const next = { ...overrides };
  if (selection === "inherit") delete next[overrideKey];
  else next[overrideKey] = selection;
  return next;
}

export type EnvironmentPresence = "local-only" | "remote-only" | "mixed";

export interface SidebarProjectGroupMember extends Project {
  physicalProjectKey: string;
  environmentLabel: string | null;
}

export interface SidebarProjectSnapshot extends Project {
  projectKey: string;
  displayName: string;
  icon: ProjectGroupIcon;
  groupedProjectCount: number;
  environmentPresence: EnvironmentPresence;
  allRemoteMembersAreDesktopLocal: boolean;
  allRemoteMembersAreWsl: boolean;
  memberProjects: readonly SidebarProjectGroupMember[];
  memberProjectRefs: readonly ScopedProjectRef[];
  remoteEnvironmentLabels: readonly string[];
  pinned: boolean;
  pinnedAt: string | null;
  archived: boolean;
}

export type PresentedProject = Project & { readonly icon?: ProjectGroupIcon | undefined };

export function buildSidebarProjectPresentationByRef(
  groups: ReadonlyArray<SidebarProjectSnapshot>,
): Map<string, ProjectGroupPresentation> {
  return buildProjectPresentationByRef(
    groups.map((group) => ({
      key: group.projectKey,
      label: group.displayName,
      icon: group.icon,
      pinned: group.pinned,
      pinnedAt: group.pinnedAt,
      archived: group.archived,
      memberProjectRefs: group.memberProjectRefs,
    })),
  );
}

/** Projects a raw per-machine project through its logical group's unified presentation. */
export function applyProjectGroupPresentation(
  project: Project,
  presentation: ProjectGroupPresentation | undefined,
): PresentedProject {
  if (!presentation) return project;
  return {
    ...project,
    title: presentation.label,
    faviconPath: presentation.icon.faviconPath,
    projectIcon: presentation.icon.projectIcon,
    pinnedAt: presentation.pinnedAt,
    icon: presentation.icon,
  };
}

export function projectGroupsSpanEnvironments(
  groups: ReadonlyArray<Pick<SidebarProjectSnapshot, "memberProjects">>,
): boolean {
  const environmentIds = new Set<EnvironmentId>();
  for (const group of groups) {
    for (const member of group.memberProjects) {
      environmentIds.add(member.environmentId);
      if (environmentIds.size > 1) return true;
    }
  }
  return false;
}

export interface SidebarProjectPickerEntry {
  group: SidebarProjectSnapshot;
  targetProject: SidebarProjectGroupMember;
  activeMembers: ReadonlyArray<SidebarProjectGroupMember>;
  isPreferred: boolean;
}

export function getSidebarProjectSettingsKey(
  group: SidebarProjectSnapshot,
  settings: ProjectGroupingSettings,
  projects: ReadonlyArray<Project>,
  projectRef?: ScopedProjectRef,
  resolveHomeDirectory?: HomeDirectoryResolver,
): string {
  if (!group.isScratch) return group.projectKey;
  const project =
    group.memberProjects.find(
      (member) =>
        member.environmentId === projectRef?.environmentId && member.id === projectRef.projectId,
    ) ??
    group.memberProjects.find((member) => member.environmentId === projectRef?.environmentId) ??
    group;
  return (
    buildPhysicalToLogicalProjectKeyMap({
      projects,
      settings,
      primaryEnvironmentId: null,
      ...(resolveHomeDirectory ? { resolveHomeDirectory } : {}),
    }).get(derivePhysicalProjectKey(project)) ?? group.projectKey
  );
}

export function resolveSidebarProjectScopeKey(input: {
  readonly groups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly key: string | null;
  readonly settings?: ProjectGroupingSettings;
  readonly canClearMissingScope?: boolean;
}): string | null {
  if (input.key === null) return null;
  const group =
    input.groups.find((candidate) => candidate.projectKey === input.key) ??
    input.groups.find(
      (candidate) =>
        candidate.isScratch &&
        resolveScratchProjectScopeKey(input.key, candidate.memberProjects, input.settings) ===
          candidate.projectKey,
    );
  return group?.projectKey ?? (input.canClearMissingScope ? null : input.key);
}

export function resolveSidebarProjectScopeKeys(input: {
  readonly groups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly keys: ReadonlyArray<string>;
  readonly settings?: ProjectGroupingSettings;
  readonly canClearMissingScope?: boolean;
}): string[] {
  return [
    ...new Set(input.keys.flatMap((key) => resolveSidebarProjectScopeKey({ ...input, key }) ?? [])),
  ];
}

export function buildPhysicalToLogicalProjectKeyMap(input: {
  projects: ReadonlyArray<Project>;
  settings: ProjectGroupingSettings;
  primaryEnvironmentId: EnvironmentId | null;
  resolveHomeDirectory?: HomeDirectoryResolver;
}): Map<string, string> {
  const mapping = new Map<string, string>();
  const groups = buildProjectGroups({
    projects: input.projects,
    settings: input.settings,
    preferredEnvironmentId: input.primaryEnvironmentId,
    ...(input.resolveHomeDirectory ? { resolveHomeDirectory: input.resolveHomeDirectory } : {}),
  });
  for (const group of groups) {
    for (const member of group.members) {
      mapping.set(member.physicalProjectKey, group.key);
    }
  }
  return mapping;
}

export function buildSidebarProjectSnapshots(input: {
  projects: ReadonlyArray<Project>;
  settings: ProjectGroupingSettings;
  groupScratchProjects?: boolean;
  scratchLabel?: (project: Project) => string | null;
  resolveHomeDirectory?: HomeDirectoryResolver;
  primaryEnvironmentId: EnvironmentId | null;
  resolveEnvironmentLabel: (environmentId: EnvironmentId) => string | null;
  isDesktopLocalEnvironment?: (environmentId: EnvironmentId) => boolean;
  isWslEnvironment?: (environmentId: EnvironmentId) => boolean;
}): SidebarProjectSnapshot[] {
  return buildProjectGroups({
    projects: input.projects,
    groupScratchProjects: input.groupScratchProjects ?? false,
    ...(input.scratchLabel ? { scratchLabel: input.scratchLabel } : {}),
    ...(input.resolveHomeDirectory ? { resolveHomeDirectory: input.resolveHomeDirectory } : {}),
    settings: input.settings,
    preferredEnvironmentId: input.primaryEnvironmentId,
  }).map((group): SidebarProjectSnapshot => {
    const members = group.members.map(
      ({ physicalProjectKey, project }): SidebarProjectGroupMember => ({
        ...project,
        physicalProjectKey,
        environmentLabel: input.resolveEnvironmentLabel(project.environmentId),
      }),
    );
    const representative =
      members.find(
        (member) =>
          member.environmentId === group.representative.environmentId &&
          member.id === group.representative.id,
      ) ?? members[0]!;

    const hasLocal =
      input.primaryEnvironmentId !== null &&
      members.some((member) => member.environmentId === input.primaryEnvironmentId);
    const hasRemote =
      input.primaryEnvironmentId !== null
        ? members.some((member) => member.environmentId !== input.primaryEnvironmentId)
        : false;
    const remoteMembers = members.filter(
      (member) =>
        input.primaryEnvironmentId !== null && member.environmentId !== input.primaryEnvironmentId,
    );
    const remoteEnvironmentLabels = remoteMembers
      .flatMap((member) => (member.environmentLabel ? [member.environmentLabel] : []))
      .filter((label, index, labels) => labels.indexOf(label) === index);
    const isDesktopLocal = input.isDesktopLocalEnvironment ?? (() => false);
    const isWsl = input.isWslEnvironment ?? (() => false);
    const allRemoteMembersAreDesktopLocal =
      remoteMembers.length > 0 &&
      remoteMembers.every((member) => isDesktopLocal(member.environmentId));
    const allRemoteMembersAreWsl =
      remoteMembers.length > 0 && remoteMembers.every((member) => isWsl(member.environmentId));

    return {
      ...representative,
      faviconPath: group.icon.faviconPath,
      projectIcon: group.icon.projectIcon,
      pinnedAt: group.pinnedAt,
      projectKey: group.key,
      displayName: group.label,
      icon: group.icon,
      groupedProjectCount: members.length,
      environmentPresence:
        hasLocal && hasRemote ? "mixed" : hasRemote ? "remote-only" : "local-only",
      allRemoteMembersAreDesktopLocal,
      allRemoteMembersAreWsl,
      memberProjects: members,
      memberProjectRefs: group.memberProjectRefs,
      remoteEnvironmentLabels,
      pinned: group.pinned,
      archived: group.archived,
    };
  });
}

export function buildSidebarProjectPickerEntries(input: {
  groups: ReadonlyArray<SidebarProjectSnapshot>;
  preferredProjectRef: ScopedProjectRef | null;
  /** The copy a group targets when the project on screen is not in it. */
  preferredEnvironmentId?: EnvironmentId | null;
  /** Limits target selection to checkouts on these environments (e.g. connected or in-scope). */
  allowedEnvironmentIds?: ReadonlySet<EnvironmentId>;
  /** When true, only select an active checkout on `preferredEnvironmentId`. */
  requirePreferredEnvironment?: boolean;
}) {
  const preferredProjectRef = input.preferredProjectRef;
  const entries = input.groups.flatMap((group): SidebarProjectPickerEntry[] => {
    if (group.archived) return [];
    const activeMembers = group.memberProjects.filter(
      (project) =>
        project.archivedAt == null &&
        (input.allowedEnvironmentIds === undefined ||
          input.allowedEnvironmentIds.has(project.environmentId)),
    );
    if (activeMembers.length === 0) return [];
    if (input.requirePreferredEnvironment) {
      const scopedTarget = input.preferredEnvironmentId
        ? activeMembers.find((project) => project.environmentId === input.preferredEnvironmentId)
        : undefined;
      if (!scopedTarget) return [];
      const isPreferred = preferredProjectRef
        ? scopedTarget.environmentId === preferredProjectRef.environmentId &&
          scopedTarget.id === preferredProjectRef.projectId
        : false;
      return [{ group, targetProject: scopedTarget, activeMembers, isPreferred }];
    }
    const isPreferred = preferredProjectRef
      ? group.memberProjectRefs.some(
          (projectRef) =>
            projectRef.environmentId === preferredProjectRef.environmentId &&
            projectRef.projectId === preferredProjectRef.projectId,
        )
      : false;
    const preferredProject = preferredProjectRef
      ? (activeMembers.find(
          (project) =>
            project.environmentId === preferredProjectRef.environmentId &&
            project.id === preferredProjectRef.projectId,
        ) ??
        activeMembers.find(
          (project) => project.environmentId === preferredProjectRef.environmentId,
        ))
      : null;
    const targetProject =
      preferredProject ??
      activeMembers.find(
        (project) => project.environmentId === (input.preferredEnvironmentId ?? null),
      ) ??
      activeMembers.find(
        (project) => project.environmentId === group.environmentId && project.id === group.id,
      ) ??
      activeMembers[0];
    if (!targetProject) return [];

    return [{ group, targetProject, activeMembers, isPreferred }];
  });
  const visibleLabels = resolveVisibleProjectGroupLabels(
    entries.map((entry) => ({
      key: entry.group.projectKey,
      label: entry.group.displayName,
      representative: entry.targetProject,
      members: entry.group.memberProjects,
      archived: entry.group.archived,
    })),
  );
  const labeledEntries = entries.map((entry, index) => {
    const displayName = visibleLabels[index] ?? entry.group.displayName;
    if (displayName === entry.group.displayName) return entry;
    return {
      ...entry,
      group: {
        ...entry.group,
        displayName,
        icon: { ...entry.group.icon, title: displayName },
      },
    };
  });
  // The current project leads, even ahead of pinned projects.
  const preferred = labeledEntries.find((entry) => entry.isPreferred);
  if (!preferred) return labeledEntries;
  return [preferred, ...labeledEntries.filter((entry) => entry !== preferred)];
}

import { scopedProjectKey, scopeProjectRef } from "../environment/scoped.ts";
import {
  repositoryGroupingDisplayNameOf,
  repositoryGroupingKeyOf,
  type EnvironmentId,
  type ProjectIconOverride,
  type ScopedProjectRef,
  type SidebarProjectGroupingMode,
} from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";

import type { EnvironmentProject } from "./models.ts";
import { deriveHomeRelativeProjectPath, normalizeProjectPathForComparison } from "./projects.ts";

const SCRATCH_PROJECT_SCOPE_KEY = "\0no-project";
const HOME_PROJECT_SCOPE_PREFIX = "\0home:";

export interface ProjectGroupingSettings {
  readonly sidebarProjectGroupingMode: SidebarProjectGroupingMode;
  readonly sidebarProjectGroupingOverrides: Record<string, SidebarProjectGroupingMode>;
}

export type ProjectGroupingMode = SidebarProjectGroupingMode;

export type HomeDirectoryResolver = (environmentId: EnvironmentId) => string | null | undefined;

export function selectProjectGroupingSettings(settings: ClientSettings): ProjectGroupingSettings {
  return {
    sidebarProjectGroupingMode: settings.sidebarProjectGroupingMode,
    sidebarProjectGroupingOverrides: settings.sidebarProjectGroupingOverrides,
  };
}

function uniqueCaseInsensitiveValues(values: ReadonlyArray<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    const lowered = trimmed.toLowerCase();
    if (seen.has(lowered)) continue;
    seen.add(lowered);
    unique.push(trimmed);
  }
  return unique;
}

function deriveRepositoryRelativeProjectPath(
  project: Pick<EnvironmentProject, "workspaceRoot" | "repositoryIdentity">,
): string | null {
  const rootPath = project.repositoryIdentity?.rootPath?.trim();
  if (!rootPath) {
    return null;
  }

  const normalizedProjectPath = normalizeProjectPathForComparison(project.workspaceRoot);
  const normalizedRootPath = normalizeProjectPathForComparison(rootPath);
  if (normalizedProjectPath.length === 0 || normalizedRootPath.length === 0) {
    return null;
  }

  if (normalizedProjectPath === normalizedRootPath) {
    return "";
  }

  const separator = normalizedRootPath.includes("\\") ? "\\" : "/";
  const rootPrefix = `${normalizedRootPath}${separator}`;
  if (!normalizedProjectPath.startsWith(rootPrefix)) {
    return null;
  }

  return normalizedProjectPath.slice(rootPrefix.length).replaceAll("\\", "/");
}

export function derivePhysicalProjectKeyFromPath(environmentId: string, cwd: string): string {
  return `${environmentId}:${normalizeProjectPathForComparison(cwd)}`;
}

export function derivePhysicalProjectKey(
  project: Pick<EnvironmentProject, "environmentId" | "workspaceRoot">,
): string {
  return derivePhysicalProjectKeyFromPath(project.environmentId, project.workspaceRoot);
}

function deriveProjectGroupingOverrideKey(
  project: Pick<EnvironmentProject, "environmentId" | "workspaceRoot">,
): string {
  return derivePhysicalProjectKey(project);
}

export function getProjectOrderKey(
  project: Pick<EnvironmentProject, "environmentId" | "workspaceRoot">,
): string {
  return derivePhysicalProjectKey(project);
}

function resolveProjectGroupingMode(
  project: Pick<EnvironmentProject, "environmentId" | "workspaceRoot">,
  settings: ProjectGroupingSettings,
): SidebarProjectGroupingMode {
  return (
    settings.sidebarProjectGroupingOverrides?.[deriveProjectGroupingOverrideKey(project)] ??
    settings.sidebarProjectGroupingMode
  );
}

function deriveRepositoryScopedKey(
  project: Pick<EnvironmentProject, "workspaceRoot" | "repositoryIdentity">,
  groupingMode: SidebarProjectGroupingMode,
): string | null {
  const canonicalKey = project.repositoryIdentity
    ? repositoryGroupingKeyOf(project.repositoryIdentity)
    : null;
  // A NUL reserves the scratch and home-relative key namespaces outside valid repository identities.
  if (!canonicalKey || canonicalKey.includes("\0")) {
    return null;
  }

  if (groupingMode === "repository") {
    return canonicalKey;
  }

  const relativeProjectPath = deriveRepositoryRelativeProjectPath(project);
  if (relativeProjectPath === null) {
    return canonicalKey;
  }

  return relativeProjectPath.length === 0
    ? canonicalKey
    : `${canonicalKey}::${relativeProjectPath}`;
}

function deriveHomeRelativeScopedKey(
  project: Pick<EnvironmentProject, "workspaceRoot" | "repositoryIdentity" | "isScratch">,
  homeDirectory?: string | null,
): string | null {
  if (project.isScratch === true || project.repositoryIdentity != null) {
    return null;
  }
  const relativePath = deriveHomeRelativeProjectPath(project.workspaceRoot, homeDirectory);
  if (relativePath === null || relativePath.includes("\0")) {
    return null;
  }
  return `${HOME_PROJECT_SCOPE_PREFIX}${relativePath}`;
}

function deriveLogicalProjectKey(
  project: Pick<
    EnvironmentProject,
    "environmentId" | "id" | "workspaceRoot" | "repositoryIdentity" | "isScratch"
  >,
  options?: {
    readonly groupingMode?: SidebarProjectGroupingMode;
    readonly groupScratchProjects?: boolean;
    readonly homeDirectory?: string | null;
  },
): string {
  if (options?.groupScratchProjects && project.isScratch) return SCRATCH_PROJECT_SCOPE_KEY;
  const groupingMode = options?.groupingMode ?? "repository";
  if (groupingMode === "separate") {
    return derivePhysicalProjectKey(project);
  }

  return (
    deriveRepositoryScopedKey(project, groupingMode) ??
    deriveHomeRelativeScopedKey(project, options?.homeDirectory) ??
    derivePhysicalProjectKey(project) ??
    scopedProjectKey(scopeProjectRef(project.environmentId, project.id))
  );
}

export function deriveLogicalProjectKeyFromSettings(
  project: Pick<
    EnvironmentProject,
    "environmentId" | "id" | "workspaceRoot" | "repositoryIdentity" | "isScratch"
  >,
  settings: ProjectGroupingSettings,
  options?: {
    readonly groupScratchProjects?: boolean;
    readonly resolveHomeDirectory?: HomeDirectoryResolver;
  },
): string {
  return deriveLogicalProjectKey(project, {
    groupingMode: resolveProjectGroupingMode(project, settings),
    groupScratchProjects: options?.groupScratchProjects ?? false,
    homeDirectory: options?.resolveHomeDirectory?.(project.environmentId) ?? null,
  });
}

export function resolveScratchProjectScopeKey(
  key: string | null,
  projects: ReadonlyArray<
    Pick<
      EnvironmentProject,
      "environmentId" | "id" | "workspaceRoot" | "repositoryIdentity" | "isScratch"
    >
  >,
  settings: ProjectGroupingSettings = {
    sidebarProjectGroupingMode: "repository",
    sidebarProjectGroupingOverrides: {},
  },
  options?: { readonly resolveHomeDirectory?: HomeDirectoryResolver },
): string | null {
  if (key === null || key === SCRATCH_PROJECT_SCOPE_KEY) return key;
  if (
    projects.some(
      (project) =>
        deriveLogicalProjectKeyFromSettings(project, settings, {
          groupScratchProjects: true,
          ...(options?.resolveHomeDirectory
            ? { resolveHomeDirectory: options.resolveHomeDirectory }
            : {}),
        }) === key,
    )
  ) {
    return key;
  }
  return projects.some((project) => {
    if (!project.isScratch) return false;
    const mode = resolveProjectGroupingMode(project, settings);
    return (
      derivePhysicalProjectKey(project) === key ||
      (mode !== "separate" && deriveRepositoryScopedKey(project, mode) === key)
    );
  })
    ? SCRATCH_PROJECT_SCOPE_KEY
    : key;
}

type PresentationTimestampedProject = Pick<
  EnvironmentProject,
  "environmentId" | "id" | "createdAt" | "updatedAt"
>;

function projectFreshnessTime(
  project: Partial<Pick<EnvironmentProject, "createdAt" | "updatedAt">>,
): number {
  const updatedAtTime = project.updatedAt ? Date.parse(project.updatedAt) : Number.NaN;
  if (Number.isFinite(updatedAtTime)) {
    return updatedAtTime;
  }
  const createdAtTime = project.createdAt ? Date.parse(project.createdAt) : Number.NaN;
  return Number.isFinite(createdAtTime) ? createdAtTime : 0;
}

/** Deterministic, machine-independent ordering: newest updatedAt, then environmentId, then id. */
function comparePresentationPriority(
  left: Partial<PresentationTimestampedProject>,
  right: Partial<PresentationTimestampedProject>,
): number {
  const freshnessDelta = projectFreshnessTime(right) - projectFreshnessTime(left);
  if (freshnessDelta !== 0) return freshnessDelta;
  const envDelta = (left.environmentId ?? "").localeCompare(right.environmentId ?? "");
  if (envDelta !== 0) return envDelta;
  return (left.id ?? "").localeCompare(right.id ?? "");
}

function pickPresentationWinner<T extends Partial<PresentationTimestampedProject>>(
  candidates: ReadonlyArray<T>,
): T | null {
  let best: T | null = null;
  for (const candidate of candidates) {
    if (best === null || comparePresentationPriority(best, candidate) > 0) {
      best = candidate;
    }
  }
  return best;
}

function canonicalRepositoryPathFromKey(canonicalKey: string): string {
  const slash = canonicalKey.indexOf("/");
  return slash === -1 ? canonicalKey : canonicalKey.slice(slash + 1);
}

function lastPathSegment(value: string): string {
  const segments = value
    .replaceAll("\\", "/")
    .split("/")
    .filter((segment) => segment.length > 0);
  return segments.at(-1) ?? value;
}

function repositoryShortNameOf(
  identity: NonNullable<EnvironmentProject["repositoryIdentity"]>,
): string {
  if (identity.origin) {
    const qualified =
      identity.origin.displayName?.trim() ||
      canonicalRepositoryPathFromKey(identity.origin.canonicalKey);
    return lastPathSegment(qualified);
  }
  const name = identity.name?.trim();
  if (name) return name;
  const display =
    identity.displayName?.trim() || canonicalRepositoryPathFromKey(identity.canonicalKey);
  return lastPathSegment(display);
}

function repositoryQualifiedNameOf(
  identity: NonNullable<EnvironmentProject["repositoryIdentity"]>,
): string {
  const grouped = repositoryGroupingDisplayNameOf(identity)?.trim();
  if (grouped) return grouped;
  if (identity.owner?.trim() && identity.name?.trim()) {
    return `${identity.owner.trim()}/${identity.name.trim()}`;
  }
  return canonicalRepositoryPathFromKey(repositoryGroupingKeyOf(identity));
}

function isWholeRepositoryGroup(
  groupKey: string,
  members: ReadonlyArray<Pick<EnvironmentProject, "repositoryIdentity">>,
): boolean {
  return members.some(
    (member) =>
      member.repositoryIdentity != null &&
      groupKey === repositoryGroupingKeyOf(member.repositoryIdentity),
  );
}

function resolveCanonicalRepositoryShortName(
  members: ReadonlyArray<
    Pick<EnvironmentProject, "repositoryIdentity"> & Partial<PresentationTimestampedProject>
  >,
): string | null {
  const candidates = members.flatMap((member) =>
    member.repositoryIdentity
      ? [{ member, shortName: repositoryShortNameOf(member.repositoryIdentity) }]
      : [],
  );
  if (candidates.length === 0) return null;
  const exact = new Set(candidates.map((candidate) => candidate.shortName));
  if (exact.size === 1) return candidates[0]!.shortName;
  const winner = pickPresentationWinner(candidates.map((candidate) => candidate.member));
  return winner?.repositoryIdentity
    ? repositoryShortNameOf(winner.repositoryIdentity)
    : candidates[0]!.shortName;
}

function resolveCanonicalRepositoryQualifiedName(
  members: ReadonlyArray<
    Pick<EnvironmentProject, "repositoryIdentity"> & Partial<PresentationTimestampedProject>
  >,
): string | null {
  const candidates = members.flatMap((member) =>
    member.repositoryIdentity
      ? [
          {
            member,
            qualified: repositoryQualifiedNameOf(member.repositoryIdentity),
            canonicalPath: canonicalRepositoryPathFromKey(
              repositoryGroupingKeyOf(member.repositoryIdentity),
            ),
          },
        ]
      : [],
  );
  if (candidates.length === 0) return null;
  const exact = new Set(candidates.map((candidate) => candidate.qualified));
  if (exact.size === 1) return candidates[0]!.qualified;
  // When clones disagree only on owner/repo casing, use the lowercased canonical path so every
  // machine shows the same spelling whether or not the other machine is online.
  const caseFolded = uniqueCaseInsensitiveValues(
    candidates.map((candidate) => candidate.qualified),
  );
  if (caseFolded.length === 1) {
    return candidates[0]!.canonicalPath || caseFolded[0]!.toLowerCase();
  }
  const winner = pickPresentationWinner(candidates.map((candidate) => candidate.member));
  return winner?.repositoryIdentity
    ? repositoryQualifiedNameOf(winner.repositoryIdentity)
    : candidates[0]!.qualified;
}

export function deriveProjectGroupLabel(input: {
  readonly groupKey: string;
  readonly representative: Pick<EnvironmentProject, "title" | "repositoryIdentity">;
  readonly members: ReadonlyArray<
    Pick<EnvironmentProject, "title" | "hasCustomTitle" | "repositoryIdentity"> &
      Partial<PresentationTimestampedProject>
  >;
  /** Set when two distinct repositories in view share the same short name. */
  readonly includeOwner?: boolean;
}): string {
  const customTitled = input.members.filter(
    (member) => member.hasCustomTitle === true && member.title.trim().length > 0,
  );
  if (customTitled.length > 0) {
    return pickPresentationWinner(customTitled)!.title.trim();
  }

  if (isWholeRepositoryGroup(input.groupKey, input.members)) {
    if (input.includeOwner === true) {
      const qualified = resolveCanonicalRepositoryQualifiedName(input.members);
      if (qualified) return qualified;
    }
    const shortName = resolveCanonicalRepositoryShortName(input.members);
    if (shortName) return shortName;
  }

  const titledMembers = input.members.filter((member) => member.title.trim().length > 0);
  if (titledMembers.length > 0) {
    const exactTitles = new Set(titledMembers.map((member) => member.title.trim()));
    if (exactTitles.size === 1) return titledMembers[0]!.title.trim();
    return pickPresentationWinner(titledMembers)!.title.trim();
  }
  return input.representative.title;
}

export interface ProjectGroupMember<TProject extends EnvironmentProject = EnvironmentProject> {
  readonly physicalProjectKey: string;
  readonly project: TProject;
}

export interface ProjectGroupIcon {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly title: string;
  readonly faviconPath: string | null;
  readonly projectIcon: ProjectIconOverride | null;
}

export interface ProjectGroupPresentation {
  readonly groupKey: string;
  readonly label: string;
  readonly icon: ProjectGroupIcon;
  readonly pinned: boolean;
  readonly pinnedAt: string | null;
  readonly archived: boolean;
}

export interface ProjectGroup<TProject extends EnvironmentProject = EnvironmentProject> {
  readonly key: string;
  readonly label: string;
  /** Deterministic, machine-independent icon presentation for every member of this group. */
  readonly icon: ProjectGroupIcon;
  readonly representative: TProject;
  readonly members: ReadonlyArray<ProjectGroupMember<TProject>>;
  readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
  /** Clients write every member together. When members still disagree, the project stays visible. */
  readonly pinned: boolean;
  readonly pinnedAt: string | null;
  readonly archived: boolean;
}

function isDefaultScratchIcon(
  project: Pick<EnvironmentProject, "isScratch" | "projectIcon">,
): boolean {
  return (
    project.isScratch === true &&
    project.projectIcon?.kind === "lucide" &&
    project.projectIcon.name === "message-square-dashed" &&
    project.projectIcon.color === "gray"
  );
}

function hasExplicitIconCustomization(
  project: Pick<EnvironmentProject, "isScratch" | "faviconPath" | "projectIcon">,
): boolean {
  if (project.faviconPath != null) return true;
  if (project.projectIcon == null) return false;
  return !isDefaultScratchIcon(project);
}

/**
 * Picks one deterministic icon source for a project group independent of `preferredEnvironmentId`:
 * explicit icon customization beats default/automatic, then newest `updatedAt`, then stable id order.
 */
export function selectProjectGroupIcon<
  TProject extends Pick<
    EnvironmentProject,
    | "environmentId"
    | "id"
    | "workspaceRoot"
    | "title"
    | "faviconPath"
    | "projectIcon"
    | "isScratch"
    | "createdAt"
    | "updatedAt"
  >,
>(members: ReadonlyArray<TProject>, label: string): ProjectGroupIcon {
  const customized = members.filter(hasExplicitIconCustomization);
  const winner =
    pickPresentationWinner(customized.length > 0 ? customized : members) ?? members[0]!;
  return {
    environmentId: winner.environmentId,
    workspaceRoot: winner.workspaceRoot,
    title: label,
    faviconPath: winner.faviconPath ?? null,
    projectIcon: winner.projectIcon ?? null,
  };
}

function selectProjectGroupPinnedAt(
  members: ReadonlyArray<Pick<EnvironmentProject, "pinnedAt">>,
): string | null {
  let latest: string | null = null;
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const member of members) {
    if (member.pinnedAt == null) continue;
    const parsed = Date.parse(member.pinnedAt);
    const time = Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
    if (latest === null || time > latestTime || (time === latestTime && member.pinnedAt > latest)) {
      latest = member.pinnedAt;
      latestTime = time;
    }
  }
  return latest;
}

export function buildProjectPresentationByRef(
  groups: ReadonlyArray<
    Pick<
      ProjectGroup,
      "key" | "label" | "icon" | "pinned" | "pinnedAt" | "archived" | "memberProjectRefs"
    >
  >,
): Map<string, ProjectGroupPresentation> {
  const byRef = new Map<string, ProjectGroupPresentation>();
  for (const group of groups) {
    const presentation: ProjectGroupPresentation = {
      groupKey: group.key,
      label: group.label,
      icon: group.icon,
      pinned: group.pinned,
      pinnedAt: group.pinnedAt,
      archived: group.archived,
    };
    for (const ref of group.memberProjectRefs) {
      byRef.set(`${ref.environmentId}:${ref.projectId}`, presentation);
    }
  }
  return byRef;
}

/** The groups a project picker offers: archived groups left out, pinned ones first. */
export function pickableProjectGroups<
  TGroup extends { readonly pinned: boolean; readonly archived: boolean },
>(groups: ReadonlyArray<TGroup>): TGroup[] {
  const open = groups.filter((group) => !group.archived);
  return [...open.filter((group) => group.pinned), ...open.filter((group) => !group.pinned)];
}

function shouldReplacePhysicalProjectWinner<TProject extends EnvironmentProject>(
  existing: TProject,
  candidate: TProject,
): boolean {
  const freshnessDelta = projectFreshnessTime(candidate) - projectFreshnessTime(existing);
  return freshnessDelta > 0 || (freshnessDelta === 0 && candidate.id > existing.id);
}

function selectProjectIdentitySource<TProject extends EnvironmentProject>(
  projects: ReadonlyArray<TProject>,
  winner: TProject,
): TProject {
  if (winner.repositoryIdentity !== null) {
    return winner;
  }

  let freshestIdentifiedProject: TProject | null = null;
  for (const project of projects) {
    if (project.repositoryIdentity === null) {
      continue;
    }
    if (
      freshestIdentifiedProject === null ||
      shouldReplacePhysicalProjectWinner(freshestIdentifiedProject, project)
    ) {
      freshestIdentifiedProject = project;
    }
  }
  return freshestIdentifiedProject ?? winner;
}

/** The server's name for a default-folder project the user has not renamed. */
export const SCRATCH_PROJECT_DEFAULT_TITLE = "No project";

// Each machine's default folder has its own path, so a group spanning machines
// shows only what they share: the same label, then the same folder name.
function deriveScratchGroupLabel(folderLabels: ReadonlyArray<string>): string {
  const labels = new Set(folderLabels);
  if (labels.size === 1) return folderLabels[0]!;
  const names = new Set(
    folderLabels.map(
      (label) =>
        label
          .replace(/[\\/]+$/, "")
          .split(/[\\/]/)
          .pop() ?? label,
    ),
  );
  const [name] = names;
  return names.size === 1 && name ? name : SCRATCH_PROJECT_DEFAULT_TITLE;
}

export function buildProjectGroups<TProject extends EnvironmentProject>(input: {
  readonly projects: ReadonlyArray<TProject>;
  readonly settings: ProjectGroupingSettings;
  readonly preferredEnvironmentId?: EnvironmentId | null;
  readonly groupScratchProjects?: boolean;
  /** Names the grouped default-folder projects; "No project" when absent. */
  readonly scratchLabel?: (representative: TProject) => string | null;
  /** Resolves an environment's home directory so non-repository home folders match across machines. */
  readonly resolveHomeDirectory?: HomeDirectoryResolver;
}): ReadonlyArray<ProjectGroup<TProject>> {
  const projectsByPhysicalKey = new Map<string, TProject[]>();
  for (const project of input.projects) {
    const physicalProjectKey = derivePhysicalProjectKey(project);
    const existing = projectsByPhysicalKey.get(physicalProjectKey);
    if (existing) {
      existing.push(project);
    } else {
      projectsByPhysicalKey.set(physicalProjectKey, [project]);
    }
  }

  const logicalKeyByPhysicalKey = new Map<string, string>();
  const groupedMembers = new Map<string, ProjectGroupMember<TProject>[]>();
  for (const [physicalProjectKey, physicalProjects] of projectsByPhysicalKey) {
    const winner = physicalProjects.reduce((current, candidate) =>
      shouldReplacePhysicalProjectWinner(current, candidate) ? candidate : current,
    );
    const identitySource = selectProjectIdentitySource(physicalProjects, winner);
    const logicalKey = deriveLogicalProjectKey(identitySource, {
      groupingMode: resolveProjectGroupingMode(winner, input.settings),
      groupScratchProjects: input.groupScratchProjects ?? false,
      homeDirectory: input.resolveHomeDirectory?.(winner.environmentId) ?? null,
    });
    logicalKeyByPhysicalKey.set(physicalProjectKey, logicalKey);
    const member = { physicalProjectKey, project: winner };
    const existing = groupedMembers.get(logicalKey);
    if (existing) {
      existing.push(member);
    } else {
      groupedMembers.set(logicalKey, [member]);
    }
  }

  const projectRefsByLogicalKey = new Map<string, ScopedProjectRef[]>();
  const seenProjectRefs = new Set<string>();
  for (const project of input.projects) {
    const physicalProjectKey = derivePhysicalProjectKey(project);
    const logicalKey =
      logicalKeyByPhysicalKey.get(physicalProjectKey) ??
      deriveLogicalProjectKeyFromSettings(project, input.settings, {
        groupScratchProjects: input.groupScratchProjects ?? false,
        ...(input.resolveHomeDirectory ? { resolveHomeDirectory: input.resolveHomeDirectory } : {}),
      });
    const projectRefKey = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
    if (seenProjectRefs.has(projectRefKey)) continue;
    seenProjectRefs.add(projectRefKey);
    const projectRef = scopeProjectRef(project.environmentId, project.id);
    const existing = projectRefsByLogicalKey.get(logicalKey);
    if (existing) {
      existing.push(projectRef);
    } else {
      projectRefsByLogicalKey.set(logicalKey, [projectRef]);
    }
  }

  // Count distinct whole-repository groups per lowercased short name so owner prefixes appear
  // only when two different repositories in view share the same short name. Archived groups
  // are hidden from active views and must not force an owner prefix onto active repositories.
  const activeRepositoryShortNameCounts = new Map<string, number>();
  const allRepositoryShortNameCounts = new Map<string, number>();
  for (const [key, members] of groupedMembers) {
    const memberProjects = members.map((member) => member.project);
    if (memberProjects.some((member) => member.isScratch === true)) continue;
    if (memberProjects.some((member) => member.hasCustomTitle === true)) continue;
    if (!isWholeRepositoryGroup(key, memberProjects)) continue;
    const shortName = resolveCanonicalRepositoryShortName(memberProjects);
    if (!shortName) continue;
    const lower = shortName.toLowerCase();
    allRepositoryShortNameCounts.set(lower, (allRepositoryShortNameCounts.get(lower) ?? 0) + 1);
    const isArchived = memberProjects.every((member) => member.archivedAt != null);
    if (!isArchived) {
      activeRepositoryShortNameCounts.set(
        lower,
        (activeRepositoryShortNameCounts.get(lower) ?? 0) + 1,
      );
    }
  }

  const preferredEnvironmentId = input.preferredEnvironmentId ?? null;
  return Array.from(groupedMembers, ([key, members]) => {
    const memberProjects = members.map((member) => member.project);
    const isArchived = memberProjects.every((member) => member.archivedAt != null);
    const representative =
      (preferredEnvironmentId
        ? members.find((member) => member.project.environmentId === preferredEnvironmentId)?.project
        : null) ?? members[0]!.project;
    const isScratchGroup = memberProjects.every((member) => member.isScratch === true);
    let label: string;
    if (isScratchGroup) {
      const renamedScratch = memberProjects.filter(
        (member) =>
          (member.hasCustomTitle === true || member.title !== SCRATCH_PROJECT_DEFAULT_TITLE) &&
          member.title.trim().length > 0,
      );
      if (renamedScratch.length > 0) {
        label = pickPresentationWinner(renamedScratch)!.title.trim();
      } else if (input.scratchLabel) {
        label = deriveScratchGroupLabel(
          memberProjects.map(
            (project) => input.scratchLabel?.(project) ?? SCRATCH_PROJECT_DEFAULT_TITLE,
          ),
        );
      } else {
        label = SCRATCH_PROJECT_DEFAULT_TITLE;
      }
    } else {
      const shortName = isWholeRepositoryGroup(key, memberProjects)
        ? resolveCanonicalRepositoryShortName(memberProjects)
        : null;
      const counts = isArchived ? allRepositoryShortNameCounts : activeRepositoryShortNameCounts;
      const includeOwner = shortName !== null && (counts.get(shortName.toLowerCase()) ?? 0) > 1;
      label = deriveProjectGroupLabel({
        groupKey: key,
        representative,
        members: memberProjects,
        includeOwner,
      });
    }
    const pinnedAt = selectProjectGroupPinnedAt(memberProjects);
    return {
      key,
      label,
      icon: selectProjectGroupIcon(memberProjects, label),
      representative,
      members,
      memberProjectRefs: projectRefsByLogicalKey.get(key) ?? [],
      pinned: pinnedAt !== null,
      pinnedAt,
      archived: isArchived,
    };
  });
}

/**
 * Re-resolves repository owner-prefix disambiguation strictly across the groups visible in a
 * filtered view (such as a machine-scoped picker), preserving scratch, custom-titled, and
 * non-repository labels untouched.
 */
export function resolveVisibleProjectGroupLabels<TProject extends EnvironmentProject>(
  groups: ReadonlyArray<{
    readonly key: string;
    readonly label: string;
    readonly representative: TProject;
    readonly members: ReadonlyArray<TProject>;
    readonly archived?: boolean;
  }>,
): ReadonlyArray<string> {
  const activeCounts = new Map<string, number>();
  const allCounts = new Map<string, number>();
  for (const group of groups) {
    if (group.members.some((member) => member.isScratch === true)) continue;
    if (group.members.some((member) => member.hasCustomTitle === true)) continue;
    if (!isWholeRepositoryGroup(group.key, group.members)) continue;
    const shortName = resolveCanonicalRepositoryShortName(group.members);
    if (!shortName) continue;
    const lower = shortName.toLowerCase();
    allCounts.set(lower, (allCounts.get(lower) ?? 0) + 1);
    const isArchived = group.archived ?? group.members.every((member) => member.archivedAt != null);
    if (!isArchived) {
      activeCounts.set(lower, (activeCounts.get(lower) ?? 0) + 1);
    }
  }
  return groups.map((group) => {
    if (group.members.every((member) => member.isScratch === true)) return group.label;
    if (group.members.some((member) => member.hasCustomTitle === true)) return group.label;
    if (!isWholeRepositoryGroup(group.key, group.members)) return group.label;
    const shortName = resolveCanonicalRepositoryShortName(group.members);
    if (!shortName) return group.label;
    const isArchived = group.archived ?? group.members.every((member) => member.archivedAt != null);
    const counts = isArchived ? allCounts : activeCounts;
    return deriveProjectGroupLabel({
      groupKey: group.key,
      representative: group.representative,
      members: group.members,
      includeOwner: (counts.get(shortName.toLowerCase()) ?? 0) > 1,
    });
  });
}

export function sortProjectsByGroupOrder<
  TProject extends { readonly id: string; readonly environmentId: string },
>(
  projects: ReadonlyArray<TProject>,
  groups: ReadonlyArray<{
    readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
    readonly pinned: boolean;
    readonly archived: boolean;
  }>,
): TProject[] {
  const rankByProject = new Map<string, number>();
  pickableProjectGroups(groups).forEach((group, rank) => {
    for (const ref of group.memberProjectRefs) {
      const key = `${ref.environmentId}\0${ref.projectId}`;
      if (!rankByProject.has(key)) rankByProject.set(key, rank);
    }
  });
  const rankOf = (project: TProject) =>
    rankByProject.get(`${project.environmentId}\0${project.id}`) ?? groups.length;
  return [...projects].sort((left, right) => rankOf(left) - rankOf(right));
}

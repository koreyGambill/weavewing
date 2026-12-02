import type { EnvironmentId, ServerConfig } from "@t3tools/contracts";
import {
  isExplicitRelativePath,
  isUncPath,
  isWindowsAbsolutePath,
  isWindowsDrivePath,
  normalizeProjectPathForComparison,
  normalizeProjectPathForDispatch,
} from "@t3tools/shared/path";

export { normalizeProjectPathForComparison };

const SCRATCH_DEFAULT_TITLE = "No project";

export const isWindowsPlatform = (platform: string): boolean => {
  return /^win(dows)?/i.test(platform);
};

function getAbsolutePathKind(value: string): "unix" | "windows" | null {
  if (isWindowsDrivePath(value) || isUncPath(value)) {
    return "windows";
  }
  if (value.startsWith("/")) {
    return "unix";
  }
  return null;
}

function preferredPathSeparator(value: string): "/" | "\\" {
  const absolutePathKind = getAbsolutePathKind(value);
  if (absolutePathKind === "windows") return "\\";
  if (absolutePathKind === "unix") return "/";
  return value.includes("\\") ? "\\" : "/";
}

export function hasTrailingPathSeparator(value: string): boolean {
  return (getAbsolutePathKind(value) === "unix" ? /\/$/ : /[\\/]$/).test(value);
}

export { isExplicitRelativePath as isExplicitRelativeProjectPath };

function splitPathSegments(value: string, separator: "/" | "\\"): string[] {
  return value.split(separator === "/" ? /\/+/ : /[\\/]+/).filter(Boolean);
}

function getLastPathSeparatorIndex(value: string): number {
  if (getAbsolutePathKind(value) === "unix") {
    return value.lastIndexOf("/");
  }
  return Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
}

function splitAbsolutePath(value: string): {
  root: string;
  separator: "/" | "\\";
  segments: string[];
} | null {
  if (isWindowsDrivePath(value)) {
    const root = `${value.slice(0, 2)}\\`;
    const segments = splitPathSegments(value.slice(root.length), "\\");
    return { root, separator: "\\", segments };
  }
  if (isUncPath(value)) {
    const segments = splitPathSegments(value, "\\");
    const [server, share, ...rest] = segments;
    if (!server || !share) return null;
    return {
      root: `\\\\${server}\\${share}\\`,
      separator: "\\",
      segments: rest,
    };
  }
  if (value.startsWith("/")) {
    return {
      root: "/",
      separator: "/",
      segments: splitPathSegments(value.slice(1), "/"),
    };
  }
  return null;
}

export function isFilesystemBrowseQuery(value: string, platform = ""): boolean {
  const allowWindowsPaths = isWindowsPlatform(platform);
  return (
    value.startsWith("./") ||
    value.startsWith("../") ||
    value.startsWith(".\\") ||
    value.startsWith("..\\") ||
    value.startsWith("/") ||
    value.startsWith("~/") ||
    (allowWindowsPaths && isWindowsAbsolutePath(value))
  );
}

export function isUnsupportedWindowsProjectPath(value: string, platform: string): boolean {
  return isWindowsAbsolutePath(value) && !isWindowsPlatform(platform);
}

export function resolveProjectPathForDispatch(value: string, cwd?: string | null): string {
  const trimmedValue = value.trim();
  if (!isExplicitRelativePath(trimmedValue) || !cwd) {
    return normalizeProjectPathForDispatch(trimmedValue);
  }

  const absoluteBase = splitAbsolutePath(normalizeProjectPathForDispatch(cwd));
  if (!absoluteBase) {
    return normalizeProjectPathForDispatch(trimmedValue);
  }

  const nextSegments = [...absoluteBase.segments];
  for (const segment of trimmedValue.split(/[\\/]+/)) {
    if (segment.length === 0 || segment === ".") continue;
    if (segment === "..") {
      nextSegments.pop();
      continue;
    }
    nextSegments.push(segment);
  }

  const joinedPath = nextSegments.join(absoluteBase.separator);
  return normalizeProjectPathForDispatch(
    joinedPath.length === 0 ? absoluteBase.root : `${absoluteBase.root}${joinedPath}`,
  );
}

export function findProjectByPath<T extends { workspaceRoot?: string; cwd?: string }>(
  projects: ReadonlyArray<T>,
  candidatePath: string,
): T | undefined {
  const normalizedCandidate = normalizeProjectPathForComparison(candidatePath);
  if (normalizedCandidate.length === 0) {
    return undefined;
  }
  return projects.find((project) => {
    const cwd = project.workspaceRoot ?? project.cwd;
    return cwd ? normalizeProjectPathForComparison(cwd) === normalizedCandidate : false;
  });
}

export function scratchThreadFolder(
  project: { readonly workspaceRoot: string; readonly isScratch?: boolean } | null,
  worktreePath: string | null,
): string | null {
  return project?.isScratch === true &&
    worktreePath !== null &&
    normalizeProjectPathForComparison(worktreePath) !==
      normalizeProjectPathForComparison(project.workspaceRoot)
    ? worktreePath
    : null;
}

export type ScratchProjectServerConfig = Partial<
  Pick<ServerConfig, "scratchWorkspaceRoot" | "legacyScratchWorkspaceRoot">
>;

export type EnvironmentHomeServerConfig = Partial<
  Pick<
    ServerConfig,
    | "homeDirectory"
    | "scratchWorkspaceRoot"
    | "legacyScratchWorkspaceRoot"
    | "keybindingsConfigPath"
  >
> & {
  readonly settings?: { readonly scratchStartDirectory?: string | undefined } | undefined;
};

function isUnrenamedScratchTitleProject(project: {
  readonly title?: string | null | undefined;
  readonly hasCustomTitle?: boolean | undefined;
  readonly repositoryIdentity?: unknown | null | undefined;
}): boolean {
  return (
    project.title === SCRATCH_DEFAULT_TITLE &&
    project.hasCustomTitle !== true &&
    project.repositoryIdentity == null
  );
}

/**
 * Only the managed legacy scratch root (`~/.t3/scratch`) and unrenamed "No project" projects are
 * scratch. Named folders such as `~/code` stay normal projects even when configured as the
 * default start directory.
 */
export function isScratchProject(
  project: {
    readonly workspaceRoot: string;
    readonly title?: string | null | undefined;
    readonly hasCustomTitle?: boolean | undefined;
    readonly repositoryIdentity?: unknown | null | undefined;
    readonly isScratch?: boolean | undefined;
  },
  scratchConfigOrRoot?: ScratchProjectServerConfig | string | null,
): boolean {
  if (project.isScratch === true) return true;
  if (scratchConfigOrRoot == null) return false;
  if (typeof scratchConfigOrRoot === "string") {
    return (
      findProjectByPath([project], scratchConfigOrRoot) !== undefined &&
      (project.title === undefined || isUnrenamedScratchTitleProject(project))
    );
  }
  if (
    scratchConfigOrRoot.legacyScratchWorkspaceRoot !== undefined &&
    findProjectByPath([project], scratchConfigOrRoot.legacyScratchWorkspaceRoot) !== undefined
  ) {
    return true;
  }
  if (
    scratchConfigOrRoot.scratchWorkspaceRoot !== undefined &&
    findProjectByPath([project], scratchConfigOrRoot.scratchWorkspaceRoot) !== undefined
  ) {
    return (
      scratchConfigOrRoot.legacyScratchWorkspaceRoot === undefined ||
      isUnrenamedScratchTitleProject(project)
    );
  }
  return false;
}

function toPosixTrimmedPath(value: string): string {
  return normalizeProjectPathForComparison(value).replaceAll("\\", "/").replace(/\/+$/, "");
}

/**
 * Returns the environment's explicitly reported OS home directory, or null when absent (e.g. older
 * servers). Never infers home from `--base-dir`, scratch, or keybindings paths because a relocated
 * data directory would otherwise misclassify unrelated folders as home-relative.
 */
export function deriveEnvironmentHomeDirectory(
  config: EnvironmentHomeServerConfig | null | undefined,
): string | null {
  const homeDirectory = config?.homeDirectory?.trim();
  return homeDirectory && homeDirectory.length > 0 ? homeDirectory : null;
}

/**
 * Returns a case-folded, forward-slash relative path for folders inside the environment's known
 * home directory, or null when the home directory is unknown or the folder is outside home so
 * unmatched paths stay per machine.
 */
export function deriveHomeRelativeProjectPath(
  workspaceRoot: string,
  homeDirectory?: string | null,
): string | null {
  if (!homeDirectory || homeDirectory.trim().length === 0) return null;
  const normalizedWorkspace = toPosixTrimmedPath(workspaceRoot);
  const normalizedHome = toPosixTrimmedPath(homeDirectory);
  if (normalizedWorkspace.length === 0 || normalizedHome.length === 0) return null;
  const workspaceLower = normalizedWorkspace.toLowerCase();
  const homeLower = normalizedHome.toLowerCase();
  if (workspaceLower === homeLower) return "";
  if (!workspaceLower.startsWith(`${homeLower}/`)) return null;
  return workspaceLower.slice(homeLower.length + 1);
}

export function isAbsoluteProjectPath(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith("/") || trimmed.startsWith("\\") || isWindowsAbsolutePath(trimmed);
}

/**
 * Normalizes a favicon path inside `sourceWorkspaceRoot` to a portable POSIX relative path.
 * External absolute paths are kept only for `sourceEnvironmentId` and omitted for other machines.
 */
export function resolveFaviconPathForMember(input: {
  readonly faviconPath: string | null;
  readonly sourceEnvironmentId: EnvironmentId;
  readonly sourceWorkspaceRoot: string;
  readonly targetEnvironmentId: EnvironmentId;
}): { readonly include: true; readonly faviconPath: string | null } | { readonly include: false } {
  if (input.faviconPath === null) {
    return { include: true, faviconPath: null };
  }
  const trimmed = input.faviconPath.trim();
  if (!isAbsoluteProjectPath(trimmed)) {
    return { include: true, faviconPath: trimmed.replaceAll("\\", "/") };
  }
  const normalizedRoot = toPosixTrimmedPath(input.sourceWorkspaceRoot);
  const normalizedFavicon = toPosixTrimmedPath(trimmed);
  if (
    normalizedRoot.length > 0 &&
    normalizedFavicon.toLowerCase().startsWith(`${normalizedRoot.toLowerCase()}/`)
  ) {
    const relative = normalizedFavicon.slice(normalizedRoot.length + 1);
    if (relative.length > 0) {
      return { include: true, faviconPath: relative };
    }
  }
  if (input.targetEnvironmentId === input.sourceEnvironmentId) {
    return { include: true, faviconPath: trimmed };
  }
  return { include: false };
}

export function inferProjectTitleFromPath(value: string): string {
  const normalized = normalizeProjectPathForDispatch(value);
  const absolutePath = splitAbsolutePath(normalized);
  if (absolutePath) {
    return absolutePath.segments.findLast(Boolean) ?? normalized;
  }
  const segments = normalized.split(/[/\\]/);
  return segments.findLast(Boolean) ?? normalized;
}

export function appendBrowsePathSegment(currentPath: string, segment: string): string {
  const separator = preferredPathSeparator(currentPath);
  return `${getBrowseDirectoryPath(currentPath)}${segment}${separator}`;
}

export function getBrowseLeafPathSegment(currentPath: string): string {
  const lastSeparatorIndex = getLastPathSeparatorIndex(currentPath);
  return currentPath.slice(lastSeparatorIndex + 1);
}

export function getBrowseDirectoryPath(currentPath: string): string {
  if (hasTrailingPathSeparator(currentPath)) {
    return currentPath;
  }
  const lastSeparatorIndex = getLastPathSeparatorIndex(currentPath);
  return lastSeparatorIndex < 0 ? currentPath : currentPath.slice(0, lastSeparatorIndex + 1);
}

export function ensureBrowseDirectoryPath(currentPath: string): string {
  const trimmed = currentPath.trim();
  if (trimmed.length === 0 || hasTrailingPathSeparator(trimmed)) {
    return trimmed;
  }
  return `${trimmed}${preferredPathSeparator(trimmed)}`;
}

export function getBrowseParentPath(currentPath: string): string | null {
  const trimmed = normalizeProjectPathForDispatch(currentPath);
  const absolutePath = splitAbsolutePath(trimmed);
  if (absolutePath) {
    if (absolutePath.segments.length === 0) return null;
    if (absolutePath.segments.length === 1) return absolutePath.root;
    const parentSegments = absolutePath.segments.slice(0, -1).join(absolutePath.separator);
    return `${absolutePath.root}${parentSegments}${absolutePath.separator}`;
  }

  const separator = preferredPathSeparator(currentPath);
  const lastSeparatorIndex = getLastPathSeparatorIndex(trimmed);
  if (lastSeparatorIndex < 0) return null;
  if (lastSeparatorIndex === 2 && /^[a-zA-Z]:/.test(trimmed)) {
    return `${trimmed.slice(0, 2)}${separator}`;
  }
  return trimmed.slice(0, lastSeparatorIndex + 1);
}

export function canNavigateUp(currentPath: string): boolean {
  return hasTrailingPathSeparator(currentPath) && getBrowseParentPath(currentPath) !== null;
}

export * from "./projectCommands.ts";
export * from "./projectEntities.ts";
export * from "./projectRemoval.ts";

import {
  type DisabledSkills,
  type DisabledSkillsProjectOverride,
  type McpServerConfig,
  type McpServerProjectOverrides,
  type McpServers,
  type ThreadToolOverrides,
  type ModelSelection,
  type OrchestrationProjectShell,
  PROJECT_FILE_BACKED_SETTINGS,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  type ProjectFileBackedSettingKey,
  type ProjectId,
  type ProjectScopedServerSettingKey,
  type ProjectSettingsOverrides,
  resolveProjectProviderInstanceEnabled,
  resolveTextGenerationSelectionEnabled,
  type ResolvedServerSettings,
  type ServerSettings,
  type SharedServerSettings,
  type WeaveProjectFile,
  type ThreadEnvMode,
  type WorktreeCleanupRules,
  type WorktreeProvider,
} from "@weave/contracts";
import { readCustomModelEntries } from "./model.ts";
import { normalizeProjectPathForComparison } from "./path.ts";

export type ProjectSettingSource = "environment" | "project" | "weave.json";

export type ProjectSettingSources = Readonly<
  Record<ProjectScopedServerSettingKey, ProjectSettingSource>
>;

export interface ResolvedProjectSettings<Settings extends ServerSettings = ServerSettings> {
  readonly settings: Settings;
  readonly sources: ProjectSettingSources;
  readonly overrides: ProjectSettingsOverrides;
}

const EMPTY_OVERRIDES: ProjectSettingsOverrides = {};

const ENVIRONMENT_SOURCES: ProjectSettingSources = Object.fromEntries(
  PROJECT_SCOPED_SERVER_SETTING_KEYS.map((key) => [key, "environment"]),
) as Record<ProjectScopedServerSettingKey, ProjectSettingSource>;

export function hasProjectSettingsOverrides(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
): boolean {
  for (const entry of Object.values(settings.projectSettingsOverrides)) {
    // Forward-compatible decoding can leave a present undefined, which is not an override.
    if (Object.values(entry).some((value) => value !== undefined)) return true;
  }
  return false;
}

/** Legacy aggregate fields apply only until folded into overrides, so stale values cannot undo later resets. */
export interface LegacyProjectSettingsFields {
  readonly defaultModelSelection?: ModelSelection | null | undefined;
  readonly defaultThreadEnvMode?: ThreadEnvMode | null | undefined;
}

/** Whether a project's threads go on after a server update. Both choices are the computer's. */
export const continuesAfterServerUpdate = (
  settings: Pick<ServerSettings, "projectSettingsOverrides" | "continueThreadsAfterServerUpdate">,
  projectId: ProjectId,
) =>
  settings.projectSettingsOverrides[projectId]?.continueThreadsAfterServerUpdate ??
  settings.continueThreadsAfterServerUpdate;

/** Report folded defaults using the same settings resolution as thread launches and handoffs. */
export function resolveProjectDefaults(
  settings: ServerSettings,
  project: Pick<OrchestrationProjectShell, "id" | "defaultModelSelection" | "defaultThreadEnvMode">,
) {
  if (!settings.projectSettingsFolded) return {};
  const resolved = resolveProjectSettings(settings, project.id, project).settings;
  return {
    defaultModelSelection: resolved.defaultModelSelection,
    defaultThreadEnvMode: resolved.defaultThreadEnvMode,
    autoPull: resolved.defaultAutoPull,
    scripts: resolved.defaultProjectScripts,
  };
}

export function resolveProjectSettings(
  settings: ServerSettings,
  projectId: ProjectId | null,
  project?: LegacyProjectSettingsFields | null,
): ResolvedProjectSettings;
export function resolveProjectSettings(
  settings: ServerSettings,
  projectId: ProjectId | null,
  project: LegacyProjectSettingsFields | null | undefined,
  projectFile: WeaveProjectFile | null,
): ResolvedProjectSettings<ResolvedServerSettings>;
export function resolveProjectSettings(
  settings: ServerSettings,
  projectId: ProjectId | null,
  project?: LegacyProjectSettingsFields | null,
  projectFile?: WeaveProjectFile | null,
): ResolvedProjectSettings {
  const resolved = resolveProjectOverrides(settings, projectId, project);
  return projectFile === undefined ? resolved : applyProjectFile(resolved, projectFile);
}

function applyProjectFile(
  resolved: ResolvedProjectSettings,
  projectFile: WeaveProjectFile | null,
): ResolvedProjectSettings {
  let effective: Record<string, unknown> | null = null;
  let sources: Record<ProjectScopedServerSettingKey, ProjectSettingSource> | null = null;
  for (const key of Object.keys(PROJECT_FILE_BACKED_SETTINGS) as ProjectFileBackedSettingKey[]) {
    if (resolved.settings[key] !== null) continue;
    const { value, source } = resolveProjectFileBackedSetting(key, null, projectFile);
    effective ??= { ...resolved.settings };
    sources ??= { ...resolved.sources };
    effective[key] = value;
    sources[key] = source;
  }
  return effective === null || sources === null
    ? resolved
    : { ...resolved, settings: effective as ServerSettings, sources };
}

export function resolveProjectFileBackedSetting<K extends ProjectFileBackedSettingKey>(
  key: K,
  setting: ServerSettings[K],
  projectFile: WeaveProjectFile | null,
): { value: ResolvedServerSettings[K]; source: ProjectSettingSource } {
  if (setting !== null) {
    return { value: setting as ResolvedServerSettings[K], source: "environment" };
  }
  const { field, builtIn } = PROJECT_FILE_BACKED_SETTINGS[key];
  const fromFile = projectFile?.[field] as ResolvedServerSettings[K] | undefined;
  return fromFile === undefined
    ? { value: builtIn as ResolvedServerSettings[K], source: "environment" }
    : { value: fromFile, source: "weave.json" };
}

function resolveProjectOverrides(
  settings: ServerSettings,
  projectId: ProjectId | null,
  project?: LegacyProjectSettingsFields | null,
): ResolvedProjectSettings {
  const stored = projectId === null ? undefined : settings.projectSettingsOverrides[projectId];
  const overrides: ProjectSettingsOverrides =
    project == null || settings.projectSettingsFolded
      ? (stored ?? EMPTY_OVERRIDES)
      : {
          ...(project.defaultModelSelection != null
            ? { defaultModelSelection: project.defaultModelSelection }
            : {}),
          ...(project.defaultThreadEnvMode != null
            ? { defaultThreadEnvMode: project.defaultThreadEnvMode }
            : {}),
          ...stored,
        };
  if (Object.keys(overrides).length === 0) {
    return { settings, sources: ENVIRONMENT_SOURCES, overrides: EMPTY_OVERRIDES };
  }
  const sources: Record<ProjectScopedServerSettingKey, ProjectSettingSource> = {
    ...ENVIRONMENT_SOURCES,
  };
  const effective: Record<string, unknown> = { ...settings };
  for (const key of PROJECT_SCOPED_SERVER_SETTING_KEYS) {
    if (!Object.hasOwn(overrides, key)) continue;
    const value = overrides[key];
    // Forward-compatible decoding can leave a present undefined, which is not an override.
    if (value === undefined) continue;
    // Sparse per-name overrides: the project adds to and switches the
    // environment's entries instead of replacing the whole value, so a server
    // or skill added to the environment later still reaches the project.
    if (key === "mcpServers") {
      effective[key] = mergeProjectMcpServers(settings.mcpServers, overrides.mcpServers);
      sources[key] = "project";
      continue;
    }
    if (key === "disabledSkills") {
      effective[key] = mergeProjectDisabledSkills(
        settings.disabledSkills,
        overrides.disabledSkills,
      );
      sources[key] = "project";
      continue;
    }
    // A model on a disabled provider falls back to the environment, like the
    // environment-level guards do for these keys.
    if (
      (key === "textGenerationModelSelection" || key === "defaultModelSelection") &&
      value !== undefined &&
      value !== null &&
      !(
        key === "textGenerationModelSelection"
          ? resolveTextGenerationSelectionEnabled
          : resolveProjectProviderInstanceEnabled
      )(settings, projectId, (value as ModelSelection).instanceId)
    ) {
      continue;
    }
    // Clients resolve a hidden model to the catalog's first visible one, so a
    // hidden project default would silently pick a model nobody chose.
    // Custom models stay visible even when listed as hidden, as in the clients.
    if (key === "defaultModelSelection" && value !== null) {
      const { instanceId, model } = value as ModelSelection;
      const config = settings.providerInstances[instanceId]?.config as
        | { customModels?: unknown }
        | undefined;
      if (
        settings.providerModelPreferences?.[instanceId]?.hiddenModels.includes(model) &&
        !readCustomModelEntries(config?.customModels).some((entry) => entry.slug === model)
      ) {
        continue;
      }
    }
    effective[key] = value;
    sources[key] = "project";
  }
  return { settings: effective as ServerSettings, sources, overrides };
}

/** New name-only projects use their checkout until the first thread, even when the default is worktree. */
export function resolveNewThreadEnvMode(input: {
  readonly projectSettings: ResolvedProjectSettings<ResolvedServerSettings>;
  readonly workspaceRoot: string | null;
  readonly newProjectsRoot: string | null | undefined;
  readonly projectHasThreads: boolean;
}): ThreadEnvMode {
  const { defaultThreadEnvMode, worktreeProvider } = input.projectSettings.settings;
  const configured = worktreeProvider === "off" ? "local" : defaultThreadEnvMode;
  if (
    configured === "local" ||
    input.projectHasThreads ||
    input.projectSettings.sources.defaultThreadEnvMode !== "environment" ||
    input.workspaceRoot === null ||
    input.newProjectsRoot == null
  ) {
    return configured;
  }
  const root = normalizeProjectPathForComparison(input.newProjectsRoot);
  const folder = normalizeProjectPathForComparison(input.workspaceRoot);
  const separator = root.includes("\\") ? "\\" : "/";
  const prefix = root.endsWith(separator) ? root : `${root}${separator}`;
  const isNewProjectFolder =
    folder.startsWith(prefix) &&
    folder.length > prefix.length &&
    !folder.slice(prefix.length).includes(separator);
  return isNewProjectFolder ? "local" : configured;
}

/**
 * The environment's servers with a project's entries applied by name: an
 * entry with a transport adds or replaces a server, one without only switches
 * the inherited server. A switch for a server the environment no longer has
 * is dropped.
 */
function mergeProjectMcpServers(
  environment: McpServers,
  project: McpServerProjectOverrides | undefined,
): McpServers {
  if (project === undefined) return environment;
  const merged: Record<string, McpServerConfig> = { ...environment };
  for (const [name, entry] of Object.entries(project)) {
    if (entry.transport !== undefined) {
      merged[name] = { enabled: entry.enabled, transport: entry.transport };
      continue;
    }
    const inherited = Object.hasOwn(environment, name) ? environment[name] : undefined;
    if (inherited !== undefined) merged[name] = { ...inherited, enabled: entry.enabled };
  }
  return merged as McpServers;
}

/** The environment's disabled skills with a project's per-name switches applied. */
function mergeProjectDisabledSkills(
  environment: DisabledSkills,
  project: DisabledSkillsProjectOverride | undefined,
): DisabledSkills {
  if (project === undefined) return environment;
  const disabled = new Map(environment.map((name) => [name.toLowerCase(), name]));
  for (const [name, off] of Object.entries(project)) {
    if (off) disabled.set(name.toLowerCase(), name);
    else disabled.delete(name.toLowerCase());
  }
  return [...disabled.values()].sort();
}

/** Replace the project's entry, dropping it entirely when nothing is overridden. */
/** `off` sends an isolated request from the checkout; `xwing` sends it for the server to route. */
export function resolveSendEnvMode(input: {
  readonly requestedEnvMode: ThreadEnvMode;
  readonly isGitRepo: boolean;
  readonly worktreeProvider: WorktreeProvider;
}): ThreadEnvMode {
  return input.isGitRepo && input.worktreeProvider !== "off" ? input.requestedEnvMode : "local";
}

export function clearProjectSettingsOverrides(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectId: ProjectId,
  keys: readonly ProjectScopedServerSettingKey[],
): ProjectSettingsOverrides | null {
  const current = settings.projectSettingsOverrides[projectId];
  if (current === undefined) return null;
  const next = { ...current };
  for (const key of keys) {
    if (key === "mcpServers" || key === "disabledSkills") next[key] = {};
    else delete next[key];
  }
  return Object.keys(next).length === 0 ? null : next;
}

export function resolveWorktreeCleanup(
  settings: SharedServerSettings,
  projectId: ProjectId | null,
): WorktreeCleanupRules {
  const own =
    projectId === null ? undefined : settings.projectSettingsOverrides[projectId]?.worktreeCleanup;
  const policy = own === undefined ? settings.worktreeCleanup : own;
  if (policy?.mode === "custom") return policy.rules;
  if (policy?.mode === "off")
    return {
      worktreeKeepWhen: settings.storageCleanup.worktreeKeepWhen,
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
    };
  const {
    worktreeKeepWhen,
    worktreeAfterDays,
    worktreeSettledAfterDays,
    worktreeOnMerge,
    worktreeOnDelete,
    worktreeUnchanged,
  } = settings.storageCleanup;
  return {
    worktreeKeepWhen,
    worktreeAfterDays,
    worktreeSettledAfterDays,
    worktreeOnMerge,
    worktreeOnDelete,
    worktreeUnchanged,
  };
}

export const MINIMUM_SETTLED_WORKTREE_DAYS = 7;

/**
 * Days after its thread settles that a merged worktree may be deleted, or null when cleanup is off.
 * Saved rules from before may delete sooner or unmerged work, so any of them now means this one rule.
 * Deleting only with deleted threads never covered a settled thread, so alone it stays off.
 */
export function worktreeCleanupDays(rules: WorktreeCleanupRules): number | null {
  if (
    rules.worktreeAfterDays === null &&
    rules.worktreeSettledAfterDays === null &&
    !rules.worktreeOnMerge &&
    !rules.worktreeUnchanged
  )
    return null;
  // The longest saved wait stays, now counted from when the thread settled.
  return Math.max(
    MINIMUM_SETTLED_WORKTREE_DAYS,
    rules.worktreeSettledAfterDays ?? 0,
    rules.worktreeAfterDays ?? 0,
  );
}

/** The saved form of the one rule. The other fields stay at their safest for servers that read them. */
export const worktreeCleanupRules = (days: number | null): WorktreeCleanupRules => ({
  worktreeKeepWhen: "any-local-files",
  worktreeAfterDays: null,
  worktreeSettledAfterDays: days,
  worktreeOnMerge: false,
  worktreeOnDelete: false,
  worktreeUnchanged: false,
});

/** Apply thread switches after project settings. Only declared MCP servers can be switched. */
export function resolveThreadAgentTools(
  settings: ServerSettings,
  projectId: ProjectId | null,
  overrides?: ThreadToolOverrides,
): Pick<ServerSettings, "mcpServers" | "disabledSkills"> {
  const project = resolveProjectSettings(settings, projectId).settings;
  const mcpServers =
    overrides?.mcpServers === undefined
      ? project.mcpServers
      : Object.fromEntries(
          Object.entries(project.mcpServers).map(([name, server]) => [
            name,
            {
              ...server,
              enabled:
                overrides.mcpServers && Object.hasOwn(overrides.mcpServers, name)
                  ? overrides.mcpServers[name]!
                  : server.enabled,
            },
          ]),
        );
  return {
    mcpServers,
    disabledSkills: mergeProjectDisabledSkills(
      project.disabledSkills,
      overrides?.skills === undefined
        ? undefined
        : Object.fromEntries(Object.entries(overrides.skills).map(([name, on]) => [name, !on])),
    ),
  };
}

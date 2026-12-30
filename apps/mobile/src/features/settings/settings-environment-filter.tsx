import type { EnvironmentId } from "@weave/contracts";
import { buildProjectGroups } from "@weave/client-runtime/state/project-grouping";
import { deriveEnvironmentHomeDirectory } from "@weave/client-runtime/state/projects";
import { scratchProjectFolderLabel } from "@weave/client-runtime/operations/projects";
import { AsyncResult } from "effect/reactivity";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

import {
  projectEnvironmentPresentation,
  useEnvironments,
  type EnvironmentPresentation,
} from "../../state/environments";
import { useProjects } from "../../state/entities";
import {
  DEFAULT_MOBILE_PROJECT_GROUPING_SETTINGS,
  resolveMobileProjectGroupingSettings,
  useMobileProjectGroupingSettings,
} from "../../state/project-grouping";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { environmentLabelsAtom } from "../../state/environment-labels";
import { environmentPresentations } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";
import { toggleSettingsEnvironment } from "./settings-environment-filter.logic";

export type SettingsTarget = EnvironmentPresentation & {
  readonly serverConfig: NonNullable<EnvironmentPresentation["serverConfig"]>;
};

// Several mounted Settings components read the scope at once (the list, its header, a page and
// its editor), so share the derived lists across them for the same inputs.
const targetsCache = new WeakMap<readonly EnvironmentPresentation[], readonly SettingsTarget[]>();
const groupsCache = new WeakMap<object, Map<string, ReturnType<typeof buildProjectGroups>>>();

function connectedSettingsTargets(environments: readonly EnvironmentPresentation[]) {
  let targets = targetsCache.get(environments);
  if (!targets) {
    targets = environments.filter(
      (entry): entry is SettingsTarget =>
        entry.connection.phase === "connected" && entry.serverConfig !== null,
    );
    targetsCache.set(environments, targets);
  }
  return targets;
}

function settingsProjectGroups(
  projects: Parameters<typeof buildProjectGroups>[0]["projects"],
  groupingMode: Parameters<typeof buildProjectGroups>[0]["settings"]["sidebarProjectGroupingMode"],
  environments: readonly EnvironmentPresentation[],
) {
  const configsById = new Map(
    environments.flatMap((entry) =>
      entry.serverConfig ? [[entry.environmentId, entry.serverConfig] as const] : [],
    ),
  );
  const cacheKey = `${groupingMode}:${environments
    .map(
      (entry) =>
        `${entry.environmentId}=${deriveEnvironmentHomeDirectory(entry.serverConfig) ?? ""}`,
    )
    .join("|")}`;
  let byMode = groupsCache.get(projects);
  if (!byMode) groupsCache.set(projects, (byMode = new Map()));
  let groups = byMode.get(cacheKey);
  if (!groups) {
    groups = buildProjectGroups({
      projects,
      scratchLabel: (project) =>
        scratchProjectFolderLabel(project, configsById.get(project.environmentId)),
      resolveHomeDirectory: (environmentId) =>
        deriveEnvironmentHomeDirectory(configsById.get(environmentId)),
      settings: { sidebarProjectGroupingMode: groupingMode, sidebarProjectGroupingOverrides: {} },
    });
    byMode.set(cacheKey, groups);
  }
  return groups;
}

interface SettingsEnvironmentSelection {
  readonly selectedIds: ReadonlySet<EnvironmentId> | null;
  readonly selectedProjectKey: string | null;
  readonly setSelectedIds: Dispatch<SetStateAction<ReadonlySet<EnvironmentId> | null>>;
  readonly selectProject: (projectKey: string | null) => void;
  /** The selection as of now, for async work that outlives the render it started in. */
  readonly getSelectedProjectKey: () => string | null;
}

const SettingsEnvironmentSelectionContext = createContext<SettingsEnvironmentSelection | null>(
  null,
);

/**
 * Holds the Settings scope selection across Settings pages, which are separate root routes.
 * It stays mounted for the whole app, so it keeps only the selection; the environment and
 * project data is derived in the hook, by the Settings pages that are mounted. The selection
 * resets when Settings closes.
 */
export function SettingsEnvironmentFilterProvider(props: {
  readonly open: boolean;
  readonly children: ReactNode;
}) {
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<EnvironmentId> | null>(null);
  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(null);
  const currentProjectKey = useRef<string | null>(null);
  if (!props.open && (selectedIds !== null || selectedProjectKey !== null)) {
    setSelectedIds(null);
    setSelectedProjectKey(null);
  }
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- clears the selection read by native handlers when Settings closes
  useLayoutEffect(() => {
    if (!props.open) currentProjectKey.current = null;
  }, [props.open]);
  const selectProject = (projectKey: string | null) => {
    currentProjectKey.current = projectKey;
    setSelectedProjectKey(projectKey);
  };
  const getSelectedProjectKey = () => currentProjectKey.current;
  const value = {
    selectedIds,
    selectedProjectKey,
    setSelectedIds,
    selectProject,
    getSelectedProjectKey,
  };
  return (
    <SettingsEnvironmentSelectionContext value={value}>
      {props.children}
    </SettingsEnvironmentSelectionContext>
  );
}

export function useSettingsEnvironmentFilter() {
  const selection = useContext(SettingsEnvironmentSelectionContext);
  if (selection === null) throw new Error("Settings environment filter provider is missing.");
  const { selectedIds, selectedProjectKey, setSelectedIds, selectProject, getSelectedProjectKey } =
    selection;
  const { environments } = useEnvironments();
  const projects = useProjects();
  const groupingSettings = useMobileProjectGroupingSettings();
  const groupingMode = groupingSettings.sidebarProjectGroupingMode;
  const projectGroups = settingsProjectGroups(projects, groupingMode, environments);
  const availableTargets = connectedSettingsTargets(environments);
  const selectedTargets = useMemo(
    () =>
      availableTargets.filter(
        (entry) => selectedIds === null || selectedIds.has(entry.environmentId),
      ),
    [availableTargets, selectedIds],
  );
  const selectableProjectGroups = useMemo(
    () =>
      projectGroups.filter((group) =>
        group.members.some((member) =>
          selectedTargets.some((target) => target.environmentId === member.project.environmentId),
        ),
      ),
    [projectGroups, selectedTargets],
  );
  return useMemo(
    () => ({
      availableTargets,
      selectedTargets,
      selectedIds,
      projectGroups,
      selectableProjectGroups,
      selectedProjectKey,
      selectProject,
      getSelectedProjectKey,
      readCurrentFilter: () => {
        const labels = appAtomRegistry.get(environmentLabelsAtom);
        const currentEnvironments = [
          ...appAtomRegistry.get(environmentPresentations.presentationsAtom),
        ].map(([id, presentation]) => projectEnvironmentPresentation(id, presentation, labels));
        const preference = appAtomRegistry.get(mobilePreferencesAtom);
        const currentGrouping = AsyncResult.isSuccess(preference)
          ? resolveMobileProjectGroupingSettings(preference.value)
          : DEFAULT_MOBILE_PROJECT_GROUPING_SETTINGS;
        return {
          selectedTargets: connectedSettingsTargets(currentEnvironments).filter(
            (target) => selectedIds === null || selectedIds.has(target.environmentId),
          ),
          projectGroups: settingsProjectGroups(
            appAtomRegistry.get(environmentProjects.projectsAtom),
            currentGrouping.sidebarProjectGroupingMode,
            currentEnvironments,
          ),
          selectedProjectKey: getSelectedProjectKey(),
        };
      },
      selectAll: () => setSelectedIds(null),
      toggleEnvironment: (environmentId: EnvironmentId) =>
        setSelectedIds((current) =>
          toggleSettingsEnvironment(current, availableTargets, environmentId),
        ),
    }),
    [
      availableTargets,
      selectedTargets,
      selectedIds,
      projectGroups,
      selectableProjectGroups,
      selectedProjectKey,
      setSelectedIds,
      selectProject,
      getSelectedProjectKey,
    ],
  );
}

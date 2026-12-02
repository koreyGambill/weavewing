import type {
  EnvironmentId,
  ProjectId,
  SavedTileLayout,
  SavedTileViewNode,
} from "@t3tools/contracts";
import { deriveEnvironmentHomeDirectory } from "@t3tools/client-runtime/state/projects";
import { useAtomValue } from "@effect/atom-react";

import {
  getClientSettings,
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { resolveDefaultTileLayout, savedTileLayoutTrees } from "../../savedTileLayouts";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { readProjects } from "../../state/entities";
import { readEnvironments, readPrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { planScopedSettingsClear, planScopedSettingsPatch } from "../settings/scopedSettings";
import { resolveSettingsScope } from "../settings/settingsScope";
import { useRunScopedPlan } from "../settings/useScopedSettings";

/** The project group the Settings project scope edits, built only when the menu writes. */
function readProjectGroupScope(environmentId: EnvironmentId, projectId: ProjectId) {
  const environments = readEnvironments();
  const labels = new Map(environments.map((entry) => [entry.environmentId, entry.label]));
  const { sidebarProjectGroupingMode, sidebarProjectGroupingOverrides } = getClientSettings();
  const configs = new Map(environments.map((entry) => [entry.environmentId, entry.serverConfig]));
  const groups = buildSidebarProjectSnapshots({
    projects: readProjects(),
    settings: { sidebarProjectGroupingMode, sidebarProjectGroupingOverrides },
    resolveHomeDirectory: (envId) => deriveEnvironmentHomeDirectory(configs.get(envId)),
    primaryEnvironmentId: readPrimaryEnvironmentId(),
    resolveEnvironmentLabel: (id) => labels.get(id) ?? null,
  });
  const group = groups.find((candidate) =>
    candidate.memberProjects.some(
      (member) => member.environmentId === environmentId && member.id === projectId,
    ),
  );
  return {
    environments,
    scope: resolveSettingsScope({ project: group?.projectKey ?? "" }, groups, environments),
  };
}

/** Saved tile layouts live in server settings, so they follow the user across clients. */
export function useSavedTileLayouts(environmentId: EnvironmentId, projectId: ProjectId | null) {
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const projectOverridesSupported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.projectSettingsOverrides === true,
  );
  const runPlan = useRunScopedPlan();
  const layouts = settings.tileLayouts;
  const override = projectId ? settings.projectSettingsOverrides[projectId] : undefined;
  return {
    layouts,
    globalDefaultId: settings.defaultTileLayoutId,
    /** Null when this environment's server cannot store project overrides. */
    projectId: projectOverridesSupported ? projectId : null,
    /** undefined follows the global default; null opens new threads without a layout. */
    projectDefaultId:
      override && Object.hasOwn(override, "defaultTileLayoutId")
        ? override.defaultTileLayoutId
        : undefined,
    effectiveDefault: resolveDefaultTileLayout(settings, projectId),
    save: (name: string, tree: SavedTileViewNode, replaceId: string | null = null) => {
      const existing = layouts.find((layout) =>
        replaceId === null ? layout.name === name : layout.id === replaceId,
      );
      if (replaceId !== null && !existing) return;
      const layout: SavedTileLayout = {
        id: existing?.id ?? randomUUID(),
        name: existing?.name ?? name,
        ...savedTileLayoutTrees(tree),
      };
      updateSettings({
        tileLayouts: existing
          ? layouts.map((entry) => (entry.id === existing.id ? layout : entry))
          : [...layouts, layout],
      });
      return layout;
    },
    setGlobalDefault: (id: string | null) => updateSettings({ defaultTileLayoutId: id }),
    /** Writes every checkout in the project group, as the Settings project scope does. */
    setProjectDefault: (id: string | null | undefined) => {
      if (!projectId || !projectOverridesSupported) return;
      const { scope, environments } = readProjectGroupScope(environmentId, projectId);
      runPlan(environments, (current) =>
        id === undefined
          ? planScopedSettingsClear(scope, current, ["defaultTileLayoutId"])
          : planScopedSettingsPatch(scope, current, { defaultTileLayoutId: id }),
      );
    },
  };
}

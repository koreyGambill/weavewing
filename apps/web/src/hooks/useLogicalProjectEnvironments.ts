import { onlyProfileOn } from "../profiles/profiles.logic";
import { useProfiles } from "../profiles/profiles";
import { availableScratchWorkspaceRoot } from "@weave/client-runtime/operations/projects";
import {
  deriveEnvironmentHomeDirectory,
  isScratchProject,
} from "@weave/client-runtime/state/projects";
import type { EnvironmentProject } from "@weave/client-runtime/state/shell";
import {
  type EnvironmentId,
  type ProjectId,
  resolveEnvironmentMachineKind,
} from "@weave/contracts";

import { isEnvironmentOnThisComputer } from "../connection/desktopLocal";
import type { EnvironmentOption } from "../components/BranchToolbar.logic";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@weave/client-runtime/state/project-grouping";
import { useProjects } from "../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { useClientSettings } from "./useSettings";

export function useLogicalProjectEnvironments(
  activeProject: EnvironmentProject | null,
  scratchDraft: boolean,
): readonly EnvironmentOption[] {
  const { environments } = useEnvironments();
  const allProjects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const profileView = useProfiles();

  if (!activeProject) return [];
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const envs: EnvironmentOption[] = [];
  const pushEnvironment = (environmentId: EnvironmentId, projectId: ProjectId | null) => {
    const environment = environmentById.get(environmentId) ?? null;
    const onlyIn = onlyProfileOn(environmentId, primaryEnvironmentId, profileView);
    envs.push({
      environmentId,
      projectId,
      label: environment?.label ?? environmentId,
      isPrimary: environmentId === primaryEnvironmentId,
      onThisComputer:
        environment !== null &&
        isEnvironmentOnThisComputer(environment.entry.target, window.desktopBridge !== undefined),
      machine: resolveEnvironmentMachineKind(environment?.serverConfig ?? null),
      ...(onlyIn === null ? {} : { onlyIn }),
    });
  };
  if (scratchDraft) {
    for (const environment of environments) {
      const scratchRoot = availableScratchWorkspaceRoot(
        environment.connection.phase,
        environment.serverConfig,
      );
      if (scratchRoot === null && environment.environmentId !== activeProject.environmentId)
        continue;
      const scratchProject =
        environment.environmentId === activeProject.environmentId
          ? activeProject
          : allProjects.find(
              (p) =>
                p.environmentId === environment.environmentId &&
                isScratchProject(p, environment.serverConfig),
            );
      pushEnvironment(environment.environmentId, scratchProject?.id ?? null);
    }
  } else {
    const resolveHomeDirectory = (environmentId: EnvironmentId) =>
      deriveEnvironmentHomeDirectory(environmentById.get(environmentId)?.serverConfig);
    const logicalKey = deriveLogicalProjectKeyFromSettings(activeProject, projectGroupingSettings, {
      resolveHomeDirectory,
    });
    const seen = new Set<string>();
    for (const p of allProjects) {
      if (seen.has(p.environmentId)) continue;
      if (
        deriveLogicalProjectKeyFromSettings(p, projectGroupingSettings, {
          resolveHomeDirectory,
        }) !== logicalKey
      )
        continue;
      seen.add(p.environmentId);
      pushEnvironment(p.environmentId, p.id);
    }
  }
  envs.sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.label.localeCompare(b.label);
  });
  return envs;
}

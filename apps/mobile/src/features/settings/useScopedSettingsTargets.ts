import { AuthSettingsWriteScope } from "@t3tools/contracts";

import { useEnvironmentsWithScope } from "../../state/session";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { resolveMobileSettingsTargets } from "./settings-scoped-server";

/** The environments or project checkouts the Settings filter selects, and whether this connection may write them. */
export function useScopedSettingsTargets() {
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const projectSelected = selectedProjectKey !== null;
  const targets = resolveMobileSettingsTargets(
    selectedTargets,
    projectSelected ? (selectedProject?.members.map((member) => member.project) ?? []) : null,
  );
  const targetsKey = targets
    .map((target) => `${target.environment.environmentId}:${target.projectId}`)
    .join(",");
  const canWriteSettings =
    targets.length > 0 &&
    targets.every((target) => writableEnvironments.has(target.environment.environmentId));
  return {
    selectedTargets,
    selectedProject,
    projectSelected,
    writableEnvironments,
    targets,
    targetsKey,
    canWriteSettings,
  };
}

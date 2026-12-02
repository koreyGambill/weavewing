import { AuthSettingsWriteScope } from "@t3tools/contracts";

import { useEnvironmentsWithScope } from "../../state/session";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { resolveMobileSettingsTargets } from "./settings-scoped-server";

function scopedTargets({
  selectedTargets,
  projectGroups,
  selectedProjectKey,
}: Pick<
  ReturnType<typeof useSettingsEnvironmentFilter>,
  "selectedTargets" | "projectGroups" | "selectedProjectKey"
>) {
  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);
  const projectSelected = selectedProjectKey !== null;
  const targets = resolveMobileSettingsTargets(
    selectedTargets,
    projectSelected ? (selectedProject?.members.map((member) => member.project) ?? []) : null,
  );
  const targetsKey = targets
    .map((target) => `${target.environment.environmentId}:${target.projectId}`)
    .sort()
    .join(",");
  return { selectedProject, projectSelected, targets, targetsKey };
}

/** The environments or project checkouts the Settings filter selects. */
export function useScopedSettingsTargets() {
  const filter = useSettingsEnvironmentFilter();
  const { selectedTargets } = filter;
  const scope = scopedTargets(filter);
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const canWriteSettings =
    scope.targets.length > 0 &&
    scope.targets.every((target) => writableEnvironments.has(target.environment.environmentId));
  return {
    selectedTargets,
    ...scope,
    writableEnvironments,
    canWriteSettings,
    readCurrentScope: () => scopedTargets(filter.readCurrentFilter()),
  };
}

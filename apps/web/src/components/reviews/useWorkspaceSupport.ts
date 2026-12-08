import type { EnvironmentId } from "@weave/contracts";

import { useServerConfigs } from "../../state/entities";

export function useWorkspaceSupport(environmentId: EnvironmentId | null): boolean {
  const configs = useServerConfigs();
  return (
    environmentId !== null &&
    configs.get(environmentId)?.environment.capabilities.workspaceVersion === 2
  );
}

import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@weave/contracts";

import { useEnvironmentQuery } from "./query";
import { useEnvironmentScope } from "./session";
import { threadWorkspaceGet } from "./threadWorkspace";

/** Reads the saved workspace without repairing it or enriching its links. */
export function useBriefWorkspace({ environmentId, threadId }: ScopedThreadRef) {
  const readable = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    readable
      ? threadWorkspaceGet({
          environmentId,
          input: { threadId, includeBriefSource: true, briefOnly: true },
        })
      : null,
  );
  return { readable, query };
}

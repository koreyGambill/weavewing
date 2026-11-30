import {
  apiKeyThreadCost,
  threadApiCostQuery,
  type ThreadApiCost,
} from "@t3tools/client-runtime/state/thread-cost";
import type {
  EnvironmentId,
  ProviderInstanceId,
  ServerProvider,
  ThreadId,
} from "@t3tools/contracts";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

/**
 * The thread's API-key spend, or null when its provider is not billed by API key. `settledAt`
 * changes when a turn's usage settles and refetches; undefined (mid-turn) keeps the last answer.
 */
export function useThreadApiCost(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settledAt: string | null | undefined;
}): ThreadApiCost | null {
  const query = useEnvironmentQuery(
    threadApiCostQuery(serverEnvironment.threadCost, { ...input, revision: input.settledAt }),
  );
  return query.data === null ? null : apiKeyThreadCost(query.data, input.providers);
}

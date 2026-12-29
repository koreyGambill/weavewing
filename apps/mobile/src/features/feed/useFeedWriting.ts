import type { EnvironmentId } from "@weave/contracts";

import { useEnvironmentServerConfig } from "../../state/entities";

/**
 * Whether the server tells a repeated send by its id and wakes the listening thread for an answer
 * under its own post. Older ones know neither.
 */
export const useFeedWriting = (environmentId: EnvironmentId): boolean =>
  useEnvironmentServerConfig(environmentId)?.environment.capabilities.feedWriting === true;

import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  WS_METHODS,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentServerConfig } from "./entities";
import { useEnvironmentQuery } from "./query";
import { useEnvironmentScope } from "./session";

const followUpsList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:message-follow-ups:list",
  tag: WS_METHODS.messageFollowUpsList,
  staleTimeMs: 10_000,
  idleTtlMs: 60_000,
});

export const updateMessageFollowUp = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:message-follow-ups:update",
  tag: WS_METHODS.messageFollowUpsUpdate,
});

export function useThreadMessageFollowUps(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  role?: "user" | "assistant",
) {
  const modern =
    useEnvironmentServerConfig(environmentId)?.environment.capabilities.messageBookmarks === true;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canWrite = useAtomValue(updateMessageFollowUp.permissionAtom(environmentId));
  const supported = canRead && (role !== "assistant" || modern);
  const query = useEnvironmentQuery(
    supported
      ? followUpsList({
          environmentId,
          input: modern ? { threadId, bookmarks: true } : { threadId },
        })
      : null,
  );
  return { modern, supported, canWrite, query };
}

import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  WS_METHODS,
  type EnvironmentId,
  type ThreadId,
} from "@weave/contracts";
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
  const capabilities = useEnvironmentServerConfig(environmentId)?.environment.capabilities;
  const modern = capabilities?.messageBookmarks === true;
  const questions = capabilities?.questionBookmarks === true;
  const notes = capabilities?.messageBookmarkNotes === true;
  const reminders = capabilities?.messageBookmarkReminders === true;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canWrite = useAtomValue(updateMessageFollowUp.permissionAtom(environmentId));
  const supported = canRead && (role !== "assistant" || modern);
  const query = useEnvironmentQuery(
    supported
      ? followUpsList({
          environmentId,
          input: modern ? { threadId, bookmarks: true, sources: ["question"] } : { threadId },
        })
      : null,
  );
  return { modern, questions, notes, reminders, supported, canWrite, query };
}

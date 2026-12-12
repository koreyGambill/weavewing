import { EnvironmentId, GroupId, ThreadId } from "@weave/contracts";
import { createFileRoute } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { InitiativePage } from "../components/initiative/InitiativePage";

const isGroupId = Schema.is(GroupId);
const isEnvironmentId = Schema.is(EnvironmentId);
const isThreadId = Schema.is(ThreadId);

export const Route = createFileRoute("/_chat/initiatives/$groupId")({
  validateSearch: (search: Record<string, unknown>) => ({
    ...(isEnvironmentId(search.initiativeEnvironment)
      ? { initiativeEnvironment: search.initiativeEnvironment }
      : {}),
    ...(isEnvironmentId(search.returnEnvironment) && isThreadId(search.returnThread)
      ? { returnEnvironment: search.returnEnvironment, returnThread: search.returnThread }
      : {}),
  }),
  component: InitiativeRoute,
});

function InitiativeRoute() {
  const { groupId } = Route.useParams();
  const { initiativeEnvironment, returnEnvironment, returnThread } = Route.useSearch();
  return (
    <InitiativePage
      groupId={isGroupId(groupId) ? groupId : null}
      environmentId={initiativeEnvironment}
      returnTo={
        returnEnvironment && returnThread
          ? { environmentId: returnEnvironment, threadId: returnThread }
          : null
      }
    />
  );
}

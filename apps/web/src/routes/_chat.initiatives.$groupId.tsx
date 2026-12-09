import { EnvironmentId, GroupId } from "@weave/contracts";
import { createFileRoute } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { InitiativePage } from "../components/initiative/InitiativePage";

const isGroupId = Schema.is(GroupId);

export const Route = createFileRoute("/_chat/initiatives/$groupId")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { initiativeEnvironment?: EnvironmentId; addGoal?: boolean } => ({
    ...(typeof search.initiativeEnvironment === "string" && search.initiativeEnvironment.trim()
      ? { initiativeEnvironment: EnvironmentId.make(search.initiativeEnvironment) }
      : {}),
    ...(search.addGoal === true ? { addGoal: true } : {}),
  }),
  component: InitiativeRoute,
});

function InitiativeRoute() {
  const { groupId } = Route.useParams();
  const { initiativeEnvironment, addGoal } = Route.useSearch();
  const navigate = Route.useNavigate();
  if (!isGroupId(groupId)) return null;
  return (
    <InitiativePage
      groupId={groupId}
      environmentId={initiativeEnvironment}
      add={addGoal === true}
      onCloseAdd={() =>
        void navigate({
          search: initiativeEnvironment ? { initiativeEnvironment } : {},
          replace: true,
        })
      }
    />
  );
}

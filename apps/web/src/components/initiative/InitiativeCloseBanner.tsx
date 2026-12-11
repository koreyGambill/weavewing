import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, Group } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { CircleCheckIcon } from "lucide-react";
import { useEffect } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useEnvironmentQuery } from "../../state/query";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { closeOffer } from "./initiativePage.logic";
import { groupTicketStates, useGoalMutation } from "./state";

const DismissedSignature = Schema.NullOr(Schema.String);

/**
 * Offers to close an open initiative once every ticket linked to it or its goals is done and every
 * goal is done or dropped.
 */
export function InitiativeCloseBanner({
  environmentId,
  initiative,
  goals,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
  goals: readonly Pick<Group, "status">[];
}) {
  const mutation = useGoalMutation(environmentId);
  const canRead = useAtomValue(groupTicketStates.permissionAtom(environmentId));
  const open = initiative.status !== "done";
  const query = useEnvironmentQuery(
    canRead && open && mutation.allowed
      ? groupTicketStates({ environmentId, input: { initiativeId: initiative.id } })
      : null,
  );
  const [dismissed, setDismissed] = useLocalStorage<string | null, string | null>(
    `weave:initiative-close-dismissed:${environmentId}:${initiative.id}`,
    null,
    DismissedSignature,
  );
  const reopened = query.data?.some((state) => state.done === false) ?? false;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- clears the stored "Not yet" once the tracker reports a reopened ticket, so the offer returns when it is done again
  useEffect(() => {
    if (reopened && dismissed !== null) setDismissed(null);
  }, [reopened, dismissed, setDismissed]);
  const offer = open ? closeOffer(query.data, goals, dismissed) : null;
  if (!offer) return null;
  return (
    <Alert variant="success" role="status" className="mx-4 mt-3">
      <CircleCheckIcon />
      <AlertTitle>
        {offer.count === 1
          ? "The linked ticket is done. Close this initiative?"
          : `All ${offer.count} linked tickets are done. Close this initiative?`}
      </AlertTitle>
      <AlertDescription>
        Closing removes it from the sidebar and the list of open initiatives.
      </AlertDescription>
      <AlertAction>
        <Button
          size="xs"
          disabled={mutation.pending}
          onClick={() =>
            void mutation.change({
              type: "group.set-status",
              groupId: initiative.id,
              status: "done",
            })
          }
        >
          Close initiative
        </Button>
        <Button size="xs" variant="ghost" onClick={() => setDismissed(offer.signature)}>
          Not yet
        </Button>
      </AlertAction>
    </Alert>
  );
}

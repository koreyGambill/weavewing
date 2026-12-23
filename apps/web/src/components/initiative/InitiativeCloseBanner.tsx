import { useAtomValue } from "@effect/atom-react";
import { goalFinished } from "@weave/client-runtime/goals";
import type { EnvironmentId, Group } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { CircleCheckIcon } from "lucide-react";
import { useEffect } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useEnvironmentQuery } from "../../state/query";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { closeOffer } from "./arcPage.logic";
import { confirmCloseArc } from "./closeArc";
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
  goals: readonly Pick<Group, "status" | "trackerLinks">[];
}) {
  const mutation = useGoalMutation(environmentId);
  const canRead = useAtomValue(groupTicketStates.permissionAtom(environmentId));
  const open = initiative.status !== "done";
  // Asking the tracker takes a while, so it waits until the answer could bring the offer up.
  const offerable =
    open &&
    goals.every(({ status }) => goalFinished(status)) &&
    [initiative, ...goals].some(({ trackerLinks }) => trackerLinks.length > 0);
  const query = useEnvironmentQuery(
    canRead && offerable && mutation.allowed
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
    <Alert variant="success" role="status">
      <CircleCheckIcon />
      <AlertTitle>
        {offer.count === 1
          ? "The linked ticket is done. Close this arc?"
          : `All ${offer.count} linked tickets are done. Close this arc?`}
      </AlertTitle>
      <AlertDescription>
        Closing removes it from the sidebar and the list of open arcs.
        {mutation.error && (
          <span role="alert" className="block text-destructive-foreground">
            {mutation.error}
          </span>
        )}
      </AlertDescription>
      <AlertAction>
        <Button
          size="xs"
          disabled={mutation.pending}
          onClick={async () => {
            if (await confirmCloseArc(environmentId, initiative.id))
              void mutation.change({
                type: "group.set-status",
                groupId: initiative.id,
                status: "done",
              });
          }}
        >
          Close arc
        </Button>
        <Button size="xs" variant="ghost" onClick={() => setDismissed(offer.signature)}>
          Not yet
        </Button>
      </AlertAction>
    </Alert>
  );
}

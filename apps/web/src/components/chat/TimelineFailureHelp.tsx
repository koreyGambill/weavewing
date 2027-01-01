import { useAtomValue } from "@effect/atom-react";
import type { OrchestrationV2TurnItem } from "@weave/contracts";
import { unexplainedFailureHelp } from "@weave/shared/unexplainedFailure";
import { use } from "react";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { TimelineRowCtx } from "./timelineRowContext";

/** What went wrong and, when the agent gave no reason, what its last check found and its settings. */
export function TimelineFailureHelp({
  item,
}: {
  item: Extract<OrchestrationV2TurnItem, { readonly type: "error" }>;
}) {
  const { activeThreadEnvironmentId, onOpenProviderSetup } = use(TimelineRowCtx);
  const help = useAtomValue(
    serverEnvironment.providersValueAtom(activeThreadEnvironmentId),
    (providers) => unexplainedFailureHelp(item, providers ?? []),
  );
  const instanceId = item.failure.unexplained?.agentInstanceId;
  return (
    <>
      <p className="ms-7 whitespace-pre-wrap break-words py-1 text-sm leading-relaxed text-foreground/80">
        {help?.message ?? item.failure.message}
      </p>
      {help && instanceId && onOpenProviderSetup ? (
        <div className="ms-7 pb-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => onOpenProviderSetup(instanceId)}
          >
            {help.button}
          </Button>
        </div>
      ) : null}
    </>
  );
}

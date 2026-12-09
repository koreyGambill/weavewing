import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationReadScope } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";

import { environmentAtomList, environmentIdsKey } from "./environmentAtomList";
import { useEnvironments } from "./environments";
import { serverEnvironment } from "./server";
import { useEnvironmentsWithScope } from "./session";

const inboxesAtom = environmentAtomList("web-notification-inboxes", (environmentId) =>
  serverEnvironment.notificationsLive({ environmentId, input: {} }),
);

/** Each connected environment that keeps an inbox, with its folded notifications. */
export function useInboxEnvironments() {
  const { environments } = useEnvironments();
  const readable = useEnvironmentsWithScope(environments, AuthOrchestrationReadScope);
  const connected = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.environment.capabilities.notifications === true &&
      readable.has(environment.environmentId),
  );
  const results = useAtomValue(
    inboxesAtom(environmentIdsKey(connected.map((entry) => entry.environmentId))),
  );
  return connected.map((environment, index) => {
    const result = results[index]!;
    const inbox = AsyncResult.getOrElse(result, () => null);
    return {
      environment,
      inbox: inbox && {
        ...inbox,
        items: inbox.items.filter((item) => item.source.kind !== "report"),
      },
      failed: AsyncResult.isFailure(result),
    };
  });
}

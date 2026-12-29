import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationReadScope, type EnvironmentId } from "@weave/contracts";
import { Cause } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { feedChannels, feedDispatch } from "../../state/feed";
import { isMissingChannelSubscription } from "../feed/feed.logic";

// Keyed by the id list, so the same environments share one atom and every stream stays live.
const inboxResultsAtom = Atom.family((environmentIdsKey: string) =>
  Atom.make((get) =>
    (JSON.parse(environmentIdsKey) as ReadonlyArray<EnvironmentId>).map((environmentId) => {
      const channels = get(feedChannels({ environmentId, input: {} }));
      const legacy =
        AsyncResult.isFailure(channels) &&
        isMissingChannelSubscription(Cause.pretty(channels.cause));
      return {
        channels,
        legacy,
        canManage: get(feedDispatch.permissionAtom(environmentId)),
        result: legacy
          ? get(serverEnvironment.notificationsLive({ environmentId, input: {} }))
          : null,
        canUpdate:
          legacy && get(serverEnvironment.updateNotifications.permissionAtom(environmentId)),
      };
    }),
  ).pipe(Atom.withLabel(`mobile:inbox:${environmentIdsKey}`)),
);

/** Each connected environment that keeps an inbox and lets this connection read it. */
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
    inboxResultsAtom(JSON.stringify(connected.map((environment) => environment.environmentId))),
  );
  return connected.map((environment, index) => {
    const { channels, legacy, canManage, result, canUpdate } = results[index]!;
    return {
      environmentId: environment.environmentId,
      label: environment.label,
      channels,
      legacy,
      canManage,
      hasMuteTimes: environment.serverConfig?.environment.capabilities.channelMute === true,
      inbox: result ? AsyncResult.getOrElse(result, () => null) : null,
      failed: result ? AsyncResult.isFailure(result) : false,
      canUpdate,
    };
  });
}

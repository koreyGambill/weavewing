import {
  AuthOrchestrationReadScope,
  WS_METHODS,
  type Channel,
  type EnvironmentId,
} from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentGuardedRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@weave/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSummaries } from "./presentation";
import { environmentSession, sessionHasScope } from "./session";

const channelList = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "channels-list",
  tag: WS_METHODS.channelsSubscribe,
  idleTtlMs: 0,
});

/** The channel list for connected environments with read access. */
export const channelsAtom = Atom.make((get) =>
  get(environmentSummaries.connectedEnvironmentIdsAtom)
    .flatMap((environmentId) => {
      const session = get(environmentSession.sessionStateAtom(environmentId));
      if (!sessionHasScope(session, AuthOrchestrationReadScope)) return [];
      const result = get(channelList({ environmentId, input: {} }));
      return AsyncResult.getOrElse(result, () => []).map((channel) => ({
        channel,
        environmentId,
        key: `${environmentId}:${channel.id}`,
      }));
    })
    .sort(
      (left, right) =>
        Number(right.channel.kind === "alerts") - Number(left.channel.kind === "alerts"),
    ),
);

/** Folds alert attention across connected environments for the collapsed side-panel control. */
export const channelAlertSignalAtom = Atom.make((get) => {
  let urgent = 0;
  let important = 0;
  for (const { channel } of get(channelsAtom)) {
    urgent += channel.unacknowledgedAlerts?.urgent ?? 0;
    important += channel.unacknowledgedAlerts?.important ?? 0;
  }
  return {
    unread: urgent + important,
    severity: urgent ? ("critical" as const) : important ? ("warning" as const) : null,
  };
});

const postRevision = Atom.family((_environmentId: EnvironmentId) => Atom.make(0));

const channelRevision = Atom.family((key: `${EnvironmentId}:${Channel["id"]}`) =>
  Atom.make((get) => {
    const entry = get(channelsAtom).find((item) => item.key === key);
    if (!entry) return null;
    const revision = get(postRevision(entry.environmentId));
    return `${revision}:${entry.channel.postsRevision ?? entry.channel.latestPostAt}`;
  }),
);

/** Loads a page of posts for the selected readable channel. */
export const channelPosts = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "channels-posts",
  tag: WS_METHODS.channelsPosts,
  refreshTrigger: ({ environmentId, input }) =>
    channelRevision(`${environmentId}:${input.channelId}`),
  idleTtlMs: 0,
});

/** Runs a channel mutation against its owning environment. */
export const channelDispatch = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "channels-dispatch",
  tag: WS_METHODS.channelsDispatch,
  onSuccess: ({ environmentId, input }, registry) =>
    Effect.sync(() => {
      if (input.type === "channel.mark-read") return;
      const revision = postRevision(environmentId);
      registry.set(revision, registry.get(revision) + 1);
    }),
});

/** Publishes a report in a channel on its owning environment. */
export const channelPost = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "channels-post",
  tag: WS_METHODS.channelsPost,
});

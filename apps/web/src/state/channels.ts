import { channelBellAttention } from "../components/channels/channelAttention";
import {
  AuthOrchestrationReadScope,
  WS_METHODS,
  ThreadId,
  type Channel,
  type EnvironmentId,
} from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentGuardedRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { isThreadWorking } from "@weave/client-runtime/state/thread-inbox";
import { AsyncResult, Atom } from "effect/reactivity";

import type { IncidentWorkers, WorkerThread } from "../components/channels/incidentView";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSummaries } from "./presentation";
import { environmentShell } from "./shell";
import { environmentSession, sessionHasScope } from "./session";
import { environmentThreadShells } from "./threads";

const channelList = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "channels-list",
  tag: WS_METHODS.channelsSubscribe,
  idleTtlMs: 0,
});

/** The channel list for connected environments with read access. */
export const channelsAtom = Atom.make((get) => {
  const connected = get(environmentSummaries.connectedEnvironmentIdsAtom);
  const machines = new Map(
    get(environmentSummaries.environmentsAtom).map((entry) => [
      entry.environmentId,
      entry.environmentLabel,
    ]),
  );
  return connected
    .flatMap((environmentId) => {
      const session = get(environmentSession.sessionStateAtom(environmentId));
      if (!sessionHasScope(session, AuthOrchestrationReadScope)) return [];
      const result = get(channelList({ environmentId, input: {} }));
      return AsyncResult.getOrElse(result, () => []).map((channel) => ({
        channel,
        environmentId,
        machineLabel: machines.get(environmentId) ?? environmentId,
        label:
          connected.length > 1
            ? `${channel.name} · ${machines.get(environmentId) ?? environmentId}`
            : channel.name,
        key: `${environmentId}:${channel.id}`,
      }));
    })
    .sort(
      (left, right) =>
        Number(right.channel.kind === "alerts") - Number(left.channel.kind === "alerts"),
    );
});

export type ChannelEntry = Atom.Type<typeof channelsAtom>[number];

/** Folds eligible channel attention for every host of the bell. */
export const channelBellAttentionAtom = Atom.make((get) =>
  channelBellAttention(get(channelsAtom).map(({ channel }) => channel)),
);

/** Folds alert attention across connected environments for the collapsed side-panel control. */
export const channelAlertSignalAtom = Atom.make((get) => {
  const { alerts, pendingPosts, unreadPosts } = get(channelBellAttentionAtom);
  return {
    unread: alerts + pendingPosts || unreadPosts,
    severity: alerts
      ? ("critical" as const)
      : pendingPosts
        ? ("warning" as const)
        : unreadPosts
          ? ("info" as const)
          : null,
  };
});

/** The threads that agents took incidents on with or wrote from, as the threads themselves stand. */
export const incidentWorkersAtom = Atom.make((get): IncidentWorkers => {
  const workers = new Map<string, WorkerThread>();
  for (const { channel, environmentId } of get(channelsAtom))
    for (const { workerThreadId, saidBy, needBy, endedBy } of channel.incidents ?? [])
      for (const threadId of new Set([
        workerThreadId,
        ...[saidBy, needBy, endedBy].map((by) => (by?.kind === "agent" ? by.threadId : null)),
      ])) {
        if (threadId === null) continue;
        const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
        const shell = get(environmentThreadShells.threadShellAtom(ref));
        const loaded = get(environmentShell.statusAtom(environmentId)) === "live";
        if (shell === null && loaded) continue;
        // What was kept from an earlier visit can be older than the agent's present turn.
        workers.set(scopedThreadKey(ref), {
          title: shell?.title ?? null,
          working: loaded && shell !== null ? isThreadWorking(shell) : null,
          stoppedAt: shell?.latestRun?.completedAt ?? null,
        });
      }
  return workers;
});

/** The incident of one post, open or lately ended; the key is environment, channel and post. */
export const postIncidentAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    for (const entry of get(channelsAtom))
      for (const incident of entry.channel.incidents ?? [])
        if (`${entry.key}:${incident.postId}` === key) return { entry, incident };
    return null;
  }),
);

const channelRevision = Atom.family((key: `${EnvironmentId}:${Channel["id"]}`) =>
  Atom.make((get) => {
    const entry = get(channelsAtom).find((item) => item.key === key);
    if (!entry) return null;
    return entry.channel.postsRevision ?? entry.channel.latestPostAt;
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

/** Pages of several channels at once; the key is a list of `channelPosts` targets as JSON. */
export const channelHeads = Atom.family((key: string) =>
  Atom.make((get) =>
    (JSON.parse(key) as Parameters<typeof channelPosts>[0][]).map((target) =>
      get(channelPosts(target)),
    ),
  ),
);

/** Runs a channel mutation against its owning environment. */
export const channelDispatch = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "channels-dispatch",
  tag: WS_METHODS.channelsDispatch,
});

/** Publishes a report in a channel on its owning environment. */
export const channelPost = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "channels-post",
  tag: WS_METHODS.channelsPost,
});

/** The connected environments whose channels this device may change. */
export const changeableChannelEnvironmentsAtom = Atom.make(
  (get): ReadonlySet<EnvironmentId> =>
    new Set(
      get(environmentSummaries.connectedEnvironmentIdsAtom).filter((environmentId) =>
        get(channelDispatch.permissionAtom(environmentId)),
      ),
    ),
);

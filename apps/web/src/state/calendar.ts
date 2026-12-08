import { WS_METHODS } from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@weave/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

/** Subscriptions with their refresh status; the server publishes each change. */
export const calendarSubscriptions = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  { label: "calendar:subscribe", tag: WS_METHODS.calendarSubscribe, idleTtlMs: 0 },
);

/**
 * Events for a range. A fetch the server finishes changes the subscription list, which asks
 * again; the interval matches the server's cache so a long-open view keeps current.
 */
export const calendarAgenda = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "calendar:agenda",
  tag: WS_METHODS.calendarAgenda,
  staleTimeMs: 60_000,
  refreshIntervalMs: 10 * 60_000,
  refreshTrigger: ({ environmentId }) => calendarSubscriptions({ environmentId, input: {} }),
});

export const calendarUpsert = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "calendar:upsert",
  tag: WS_METHODS.calendarUpsert,
});

export const calendarDelete = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "calendar:delete",
  tag: WS_METHODS.calendarDelete,
});

export const calendarRefresh = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "calendar:refresh",
  tag: WS_METHODS.calendarRefresh,
});

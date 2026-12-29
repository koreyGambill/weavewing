import {
  createEnvironmentGuardedRpcQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { sessionDeniesScope } from "@weave/client-runtime/state/session";
import { AuthOrchestrationReadScope, WS_METHODS } from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSession } from "./session";

export const feedChannels = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "mobile:feed:channels",
  tag: WS_METHODS.channelsSubscribe,
  idleTtlMs: 0,
});

const feedPostsQuery = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:feed:posts",
  tag: WS_METHODS.channelsPosts,
  idleTtlMs: 0,
});

type FeedPostsTarget = Parameters<typeof feedPostsQuery>[0];
type FeedPostsAtom = ReturnType<typeof feedPostsQuery>;

const feedPostsByQuery = new WeakMap<FeedPostsAtom, FeedPostsAtom>();

/**
 * Posts, read once the computer has said what this phone may do. Asked before that, for example
 * while the connection comes back, the query is refused and does not run again by itself.
 */
export function feedPosts(target: FeedPostsTarget): FeedPostsAtom {
  const query = feedPostsQuery(target);
  const known = feedPostsByQuery.get(query);
  if (known) return known;
  const { environmentId } = target;
  const posts: FeedPostsAtom = Atom.readable(
    (get): Atom.Type<FeedPostsAtom> => {
      if (get(feedPostsQuery.permissionAtom(environmentId))) return get(query);
      const session = get(environmentSession.sessionStateAtom(environmentId));
      return sessionDeniesScope(session, AuthOrchestrationReadScope)
        ? AsyncResult.failure(Cause.fail(new Error("This phone may not read posts there.")))
        : AsyncResult.initial(true);
    },
    (refresh) => refresh(query),
  );
  feedPostsByQuery.set(query, posts);
  return posts;
}

export const feedDispatch = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:feed:dispatch",
  tag: WS_METHODS.channelsDispatch,
});

export const feedPublish = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:feed:publish",
  tag: WS_METHODS.channelsPost,
});

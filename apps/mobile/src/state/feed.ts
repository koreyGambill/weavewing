import {
  createEnvironmentGuardedRpcQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { WS_METHODS } from "@weave/contracts";

import { connectionAtomRuntime } from "../connection/runtime";

export const feedChannels = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "mobile:feed:channels",
  tag: WS_METHODS.channelsSubscribe,
  idleTtlMs: 0,
});

export const feedPosts = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:feed:posts",
  tag: WS_METHODS.channelsPosts,
  idleTtlMs: 0,
});

export const feedDispatch = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:feed:dispatch",
  tag: WS_METHODS.channelsDispatch,
});

export const feedPublish = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:feed:publish",
  tag: WS_METHODS.channelsPost,
});

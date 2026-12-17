import {
  DesktopTailcatForwardInputSchema,
  DesktopTailcatForwardResultSchema,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as DesktopTailcatForwards from "../../tailcat/DesktopTailcatForwards.ts";

export const openTailcatForward = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPEN_TAILCAT_FORWARD_CHANNEL,
  payload: DesktopTailcatForwardInputSchema,
  result: DesktopTailcatForwardResultSchema,
  handler: Effect.fn("desktop.ipc.tailcatForward.open")(function* ({ address }, event) {
    const forwards = yield* DesktopTailcatForwards.DesktopTailcatForwards;
    // Trusted senders are the app window, so its web contents own the forward.
    return yield* forwards.open(address, event?.sender.id ?? -1);
  }),
});

export const closeTailcatForward = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CLOSE_TAILCAT_FORWARD_CHANNEL,
  payload: Schema.String,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.tailcatForward.close")(function* (id) {
    const forwards = yield* DesktopTailcatForwards.DesktopTailcatForwards;
    yield* forwards.close(id);
  }),
});

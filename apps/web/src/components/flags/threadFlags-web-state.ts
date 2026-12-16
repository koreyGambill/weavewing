import { useAtomValue } from "@effect/atom-react";
import {
  WS_METHODS,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadFlagSourceFound,
  type ThreadUpdateFlagInput,
} from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import {
  assistantCitationNavigation,
  messageRevealNavigation,
} from "../../lib/assistantCitationNavigation";
import { environmentThreadShells } from "../../state/threads";
import { resolveThreadRouteRef } from "../../threadRoutes";
import { keepWaitingOpenOn } from "../questions/openThreadQuestions";
import { useOpenThread } from "../ThreadOpenLink";
import { flagSourceOpening } from "./flagSource.logic";
import { useAtomCommand } from "../../state/use-atom-command";
import { goalFlagIndex } from "@weave/client-runtime/state/thread-flags";

const threadUpdateFlag = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "flag:update",
  tag: WS_METHODS.threadUpdateFlag,
});

/**
 * Where a flag points now: its passage card, the quoted passage found again in its message, or a
 * written passage's copy when its card is not in the thread.
 */
export const threadFlagSource = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "flag:source",
  tag: WS_METHODS.threadFlagSource,
  staleTimeMs: 10_000,
  idleTtlMs: 60_000,
});

/** Got it, undo, dismiss and restore: they change only the flag, so no turn starts. */
export function useUpdateThreadFlag(threadRef: ScopedThreadRef) {
  const update = useAtomCommand(threadUpdateFlag, { label: "Flag" });
  const canUpdate = useAtomValue(threadUpdateFlag.permissionAtom(threadRef.environmentId));
  const submit = async (action: ThreadUpdateFlagInput["action"], id: string) =>
    (
      await update({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, id, action },
      })
    )._tag === "Success";
  return { canUpdate, submit };
}

/** Reveals the flagged passage in its thread, as a citation does. */
function threadFlagSourceNavigation(
  environmentId: EnvironmentId,
  source: Pick<ThreadFlagSourceFound, "messageId" | "anchor"> & {
    readonly threadId: ScopedThreadRef["threadId"];
  },
) {
  return source.anchor === undefined
    ? messageRevealNavigation(environmentId, source.threadId, source.messageId)
    : assistantCitationNavigation(
        { version: 1, environmentId, threadId: source.threadId, ...source.anchor },
        null,
      );
}

/**
 * Opens a flag's passage as {@link flagSourceOpening} says. The reveal rides on the location's
 * hash, which names its thread, so only that thread's chat, the tile's, scrolls to it.
 */
export function useRevealFlagSource() {
  const router = useRouter();
  const navigate = useNavigate();
  const openThread = useOpenThread();
  return (thread: ScopedThreadRef, source: Pick<ThreadFlagSourceFound, "messageId" | "anchor">) => {
    const reveal = threadFlagSourceNavigation(thread.environmentId, {
      threadId: thread.threadId,
      messageId: source.messageId,
      anchor: source.anchor,
    });
    const opening = flagSourceOpening(
      resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {}),
      thread,
    );
    if (opening === "route") {
      void navigate(reveal);
      keepWaitingOpenOn(thread);
      return;
    }
    if (opening === "tile") openThread(thread);
    void navigate({ to: ".", hash: reveal.hash, state: reveal.state, resetScroll: false });
  };
}

/** Flags by goal, built once per shell change rather than once per goal row. */
export const goalFlagIndexAtom = Atom.make((get) =>
  goalFlagIndex(get(environmentThreadShells.quietThreadShellsAtom)),
).pipe(Atom.withLabel("web-goal-flags"));

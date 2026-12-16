import { useAtomValue } from "@effect/atom-react";
import {
  WS_METHODS,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadFlagSourceResult,
  type ThreadUpdateFlagInput,
} from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import {
  assistantCitationNavigation,
  messageRevealNavigation,
} from "../../lib/assistantCitationNavigation";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { goalFlagIndex } from "@weave/client-runtime/state/thread-flags";

const threadUpdateFlag = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "flag:update",
  tag: WS_METHODS.threadUpdateFlag,
});

/** Where a flag points now: its passage card, or the quoted passage found again in its message. */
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
export function threadFlagSourceNavigation(
  environmentId: EnvironmentId,
  source: Pick<ThreadFlagSourceResult, "messageId" | "anchor"> & {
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

/** Flags by goal, built once per shell change rather than once per goal row. */
export const goalFlagIndexAtom = Atom.make((get) =>
  goalFlagIndex(get(environmentThreadShells.quietThreadShellsAtom)),
).pipe(Atom.withLabel("web-goal-flags"));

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
import { waitingCardsEnvironmentIdsAtom } from "../../state/threadQuestions";
import { environmentThreadShells } from "../../state/threads";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../../threadRoutes";
import { keepWaitingOpenOn } from "../questions/openThreadQuestions";
import { opensBeside } from "../../lib/openRelatedThread";
import { resolveThreadOpenRoute } from "../../lib/sideChatPane";
import { readThreadShell } from "../../state/entities";
import { makeRoomBesideSideArea, useToolSidebarStore } from "../../toolSidebarStore";
import { routeDelegator, useOpenThread } from "../ThreadOpenLink";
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
    const host = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
    const beside = host !== null && opensBeside(host, thread, routeDelegator(host));
    const opening = flagSourceOpening(host, thread, beside);
    if (opening === "route") {
      if (host !== null) makeRoomBesideSideArea();
      const sideArea = useToolSidebarStore.getState();
      const route = resolveThreadOpenRoute(thread, readThreadShell(thread));
      void navigate({ ...reveal, params: buildThreadRouteParams(route) });
      // Collaboration stays open where it was showing; opening from elsewhere leaves the side area alone.
      if (sideArea.open && sideArea.view === "questions") keepWaitingOpenOn(route);
      return;
    }
    const revealed = navigate({
      to: ".",
      hash: reveal.hash,
      state: reveal.state,
      resetScroll: false,
    });
    // The tile opens from the revealed location, so a shell it waits for does not see it as stale.
    if (opening === "tile") void revealed.then(() => openThread(thread));
  };
}

/**
 * Flags by goal or initiative, built once per shell change rather than once per goal row, from
 * the environments that show waiting cards.
 */
export const goalFlagIndexAtom = Atom.make((get) => {
  const enabled = new Set(get(waitingCardsEnvironmentIdsAtom));
  return goalFlagIndex(
    get(environmentThreadShells.quietThreadShellsAtom).filter((shell) =>
      enabled.has(shell.environmentId),
    ),
  );
}).pipe(Atom.withLabel("web-goal-flags"));

import { useEffect, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";

import { useComposerDraftStore } from "../composerDraftStore";
import { runAfterPaint } from "../lib/runAfterPaint";
import { threadHandoffStore } from "../threadHandoff";
import { threadRouteTargetKey, type ThreadRouteTarget } from "../threadRoutes";

/**
 * The target whose conversation is mounted. A newly chosen thread stays `opening` until the frame
 * that marks it chosen has painted, because rendering a conversation blocks the page. Choosing
 * another thread first replaces it, so only the last choice is ever mounted.
 */
export function useOpenedThreadTarget(target: ThreadRouteTarget | null) {
  const [opened, setOpened] = useState(target);
  const openedDraftId = opened?.kind === "draft" ? opened.draftId : null;
  const targetRef = target?.kind === "server" ? target.threadRef : null;
  const targetKey = threadRouteTargetKey(target);
  // A draft that became this thread is already on screen.
  const promotedKey = useComposerDraftStore((store) => {
    if (openedDraftId === null || targetRef === null) return null;
    if (store.getDraftIdByRef(targetRef) === openedDraftId) return targetKey;
    const threadRef = store.getPromotedDraftRedirect(openedDraftId);
    return threadRef && threadRouteTargetKey({ kind: "server", threadRef });
  });
  const changed = threadRouteTargetKey(opened) !== targetKey;
  const opening = changed && targetRef !== null && promotedKey !== targetKey;
  if (changed && !opening) setOpened(target);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- waits for the browser to paint the chosen thread before mounting its conversation
  useEffect(() => {
    if (!opening) return;
    // Flushed here, or updates queued since the click would render first.
    return runAfterPaint(() => flushSync(() => setOpened(target)));
  }, [opening, target]);

  const presentedKey = opening ? threadRouteTargetKey(opened) : targetKey;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- publishes which conversation is committed to window listeners and notifications before any input arrives
  useLayoutEffect(() => {
    threadHandoffStore.setState({ presentedKey, opening });
  }, [presentedKey, opening]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- leaving the chat routes leaves no conversation on screen
  useLayoutEffect(
    () => () => threadHandoffStore.setState({ presentedKey: null, opening: false }),
    [],
  );

  return { openedTarget: opening ? opened : target, openingRef: opening ? targetRef : null };
}

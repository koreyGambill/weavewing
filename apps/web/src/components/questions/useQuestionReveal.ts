import { useEffect, useEffectEvent } from "react";

import { servePendingQuestionReveal, subscribeQuestionReveal } from "./questionReveal";

/**
 * Lets the questions panel scroll this thread's timeline to a question's card. A request made
 * before the timeline mounted or loaded its rows is served once `rowCount` changes.
 */
export function useQuestionReveal(
  threadKey: string,
  rowCount: number | null,
  reveal: (target: string, notFound: () => void, search: boolean) => boolean,
) {
  const onReveal = useEffectEvent(reveal);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- subscribes the open timeline to reveal requests from the questions panel
  useEffect(
    () =>
      subscribeQuestionReveal(threadKey, (target, notFound, search) =>
        onReveal(target, notFound, search),
      ),
    [threadKey],
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- serves a reveal requested while this timeline was not mounted or its rows not loaded
  useEffect(() => {
    if (rowCount !== null)
      servePendingQuestionReveal(threadKey, (target, notFound, search) =>
        onReveal(target, notFound, search),
      );
  }, [threadKey, rowCount]);
}

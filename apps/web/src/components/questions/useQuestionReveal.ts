import { useEffect, useEffectEvent } from "react";

import { servePendingQuestionReveal, subscribeQuestionReveal } from "./questionReveal";

/**
 * Lets the questions panel scroll this thread's timeline to a question's card. A request made
 * before the timeline mounted or loaded its rows is served once `rowCount` changes. Until
 * `listReady` the list is still being laid out and would lose the scroll, so requests wait.
 */
export function useQuestionReveal(
  threadKey: string,
  rowCount: number | null,
  listReady: boolean,
  reveal: (target: string, notFound: () => void, search: boolean) => boolean,
) {
  const onReveal = useEffectEvent(reveal);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- subscribes the open timeline to reveal requests from the questions panel
  useEffect(
    () =>
      listReady
        ? subscribeQuestionReveal(threadKey, (target, notFound, search) =>
            onReveal(target, notFound, search),
          )
        : undefined,
    [threadKey, listReady],
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- serves a reveal requested while this timeline was not mounted or its rows not loaded
  useEffect(() => {
    if (rowCount !== null && listReady)
      servePendingQuestionReveal(threadKey, (target, notFound, search) =>
        onReveal(target, notFound, search),
      );
  }, [threadKey, rowCount, listReady]);
}

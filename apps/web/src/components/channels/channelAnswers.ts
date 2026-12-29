import type { ChannelReply } from "@weave/contracts";
import { useEffect, useRef, type RefObject } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { subscribeDocumentReturn } from "../../lib/documentActivity";

/** The answers under a post that the user has not seen, from its `newAnswersFrom` on. */
export const newAnswers = (replies: readonly ChannelReply[] = [], from = Infinity) =>
  replies.filter(({ id, author }) => id >= from && author.kind !== "user");

export const newAnswersText = (count: number) => `${count} new answer${count === 1 ? "" : "s"}`;

/**
 * Calls `report` with the last of the new answers in `list` whose end was on screen in a visible
 * window, once all before it were too. `report` says whether that was saved.
 */
export function useAnswersSeen(
  list: RefObject<HTMLElement | null>,
  ids: readonly number[],
  report: (answerId: number) => Promise<boolean>,
) {
  const seen = useRef(new Set<number>());
  const reported = useRef(0);
  const settle = useStableCallback((onScreen: ReadonlySet<number>) => {
    if (document.visibilityState !== "visible") return;
    for (const id of onScreen) seen.current.add(id);
    const unseen = ids.findIndex((id) => !seen.current.has(id));
    const last = ids.at(unseen === -1 ? -1 : unseen - 1);
    if (unseen === 0 || last === undefined || last <= reported.current) return;
    reported.current = last;
    void report(last).then((saved) => {
      if (!saved) reported.current = 0;
    });
  });
  const key = ids.join();
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- watches the new answers' elements and the window's visibility while the list is mounted
  useEffect(() => {
    if (!list.current || key === "") return;
    const onScreen = new Set<number>();
    const observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const id = Number((target as HTMLElement).dataset.answerEnd);
        if (isIntersecting) onScreen.add(id);
        else onScreen.delete(id);
      }
      settle(onScreen);
    });
    const wanted = new Set(key.split(","));
    for (const end of list.current.querySelectorAll<HTMLElement>("[data-answer-end]"))
      if (wanted.has(end.dataset.answerEnd!)) observer.observe(end);
    const stop = subscribeDocumentReturn(() => settle(onScreen));
    return () => {
      observer.disconnect();
      stop();
    };
  }, [key, list, settle]);
}

import type { ChannelReply } from "@weave/contracts";
import { useEffect, useRef, type RefObject } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { subscribeDocumentReturn } from "../../lib/documentActivity";

/** The answers under a post that the user has not seen, from its `newAnswersFrom` on. */
export const newAnswers = (replies: readonly ChannelReply[] = [], from = Infinity) =>
  replies.filter(({ id, author }) => id >= from && author.kind !== "user");

export const newAnswersText = (count: number) => `${count} new answer${count === 1 ? "" : "s"}`;

/** How long an answer stays on screen before it counts as seen, so scrolling past does not count. */
const SEEN_AFTER_MS = 300;
/** Often enough to tell when an answer far longer than the list fills half of it. */
const THRESHOLDS = Array.from({ length: 101 }, (_, percent) => percent / 100);

/**
 * Calls `report` with the last of the new answers in `list` that the user has seen, once they have
 * seen all before it too: whole, or over half of the scrolled list, in a visible window. `report`
 * says whether that was saved.
 */
export function useAnswersSeen(
  list: RefObject<HTMLElement | null>,
  ids: readonly number[],
  report: (answerId: number) => Promise<boolean>,
) {
  const seen = useRef(new Set<number>());
  const reported = useRef(0);
  const see = useStableCallback((onScreen: readonly number[]) => {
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
    const scroller = list.current?.closest("[data-feed-scroller]");
    if (!scroller || key === "") return;
    // Each answer on screen, with the look that found it there.
    const onScreen = new Map<number, symbol>();
    const look = (found: readonly number[]) => {
      const now = Symbol();
      for (const id of found) onScreen.set(id, now);
      setTimeout(() => {
        const stayed = found.filter((id) => onScreen.get(id) === now);
        if (stayed.length > 0) see(stayed);
      }, SEEN_AFTER_MS);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        const found: number[] = [];
        for (const { target, intersectionRatio, intersectionRect } of entries) {
          const id = Number((target as HTMLElement).dataset.answer);
          if (intersectionRatio < 0.99 && intersectionRect.height < scroller.clientHeight / 2)
            onScreen.delete(id);
          else if (!onScreen.has(id)) found.push(id);
        }
        if (found.length > 0) look(found);
      },
      { threshold: THRESHOLDS },
    );
    const wanted = new Set(key.split(","));
    for (const answer of scroller.querySelectorAll<HTMLElement>("[data-answer]"))
      if (wanted.has(answer.dataset.answer!)) observer.observe(answer);
    const stop = subscribeDocumentReturn(() => look([...onScreen.keys()]));
    return () => {
      observer.disconnect();
      stop();
      onScreen.clear();
    };
  }, [key, list, see]);
}

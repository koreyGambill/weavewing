import type { LegendListRef } from "@legendapp/list/react";
import { MessageId, type ThreadUserTurn } from "@weave/contracts";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import {
  resolveTimelineIsAtEnd,
  TIMELINE_MINIMAP_TARGET_OFFSET,
  type MessagesTimelineRow,
} from "./MessagesTimeline.logic";
import { deriveTimelineMinimapItems, mergeUnloadedUserTurns } from "./timelineMinimapItems";
import type { TimelineViewport } from "./timelineViewport";

const NO_PROMPTS = { previous: false, next: false };

function createPromptNavigation() {
  let viewport: TimelineViewport | null = null;
  let lastJump: { threadKey: string; id: string } | null = null;
  let cachedRows: ReadonlyArray<MessagesTimelineRow> | null = null;
  let cachedTurns: ReadonlyArray<ThreadUserTurn> | undefined;
  let prompts: ReturnType<typeof mergeUnloadedUserTurns> = [];

  return {
    attach(next: TimelineViewport) {
      viewport = next;
      lastJump = null;
    },
    detach(current: TimelineViewport) {
      if (viewport === current) viewport = null;
    },
    reset() {
      lastJump = null;
    },
    noteJump(threadKey: string, id: string) {
      lastJump = { threadKey, id };
      viewport?.navigate({ releasesFollow: true });
    },
    targets(
      list: LegendListRef | null,
      threadKey: string,
      turns: ReadonlyArray<ThreadUserTurn> | undefined,
      composerInset: number,
    ) {
      const state = list?.getState();
      if (!list || !viewport || !state) return null;
      const rows = state.data as ReadonlyArray<MessagesTimelineRow>;
      if (rows !== cachedRows || turns !== cachedTurns) {
        prompts = mergeUnloadedUserTurns(deriveTimelineMinimapItems(rows), turns);
        cachedRows = rows;
        cachedTurns = turns;
      }
      const jumpedId = lastJump?.threadKey === threadKey ? lastJump.id : null;
      const current =
        jumpedId === null ? -1 : prompts.findIndex((prompt) => prompt.id === jumpedId);
      if (current >= 0) {
        return { previous: prompts[current - 1], next: prompts[current + 1] };
      }
      const anchor = list.anchorVisibleContent({ hold: false });
      const anchorPosition = anchor && state.positionByKey(anchor.key);
      if (anchorPosition === undefined || anchor === undefined) {
        return {
          previous: prompts.findLast((prompt) => prompt.rowIndex < 0),
          next: undefined,
        };
      }
      const top = anchorPosition + anchor.offset;
      const bottom = Math.max(top, top + state.scrollLength - composerInset);
      return {
        previous: prompts.findLast(
          (prompt) =>
            prompt.rowIndex < 0 || (state.positionAtIndex(prompt.rowIndex) ?? Infinity) < top - 1,
        ),
        next: resolveTimelineIsAtEnd(state)
          ? undefined
          : prompts.find(
              (prompt) =>
                prompt.rowIndex >= 0 &&
                (state.positionAtIndex(prompt.rowIndex) ?? -Infinity) >= bottom - 1,
            ),
      };
    },
  };
}

/** Steps from the last prompt jump or from the visible timeline after a scroll gesture. */
export function useTimelinePromptNavigation(input: {
  readonly listRef: RefObject<LegendListRef | null>;
  readonly threadKey: string;
  readonly userTurns: ReadonlyArray<ThreadUserTurn> | undefined;
  readonly composerInset: number;
  readonly enabled: boolean;
  readonly revealUserTurn: (id: MessageId) => void;
}) {
  const [navigation] = useState(createPromptNavigation);
  const [availability, setAvailability] = useState<{
    readonly threadKey: string;
    readonly previous: boolean;
    readonly next: boolean;
  } | null>(null);
  const frame = useRef<number | null>(null);
  const readTargets = () =>
    input.enabled
      ? navigation.targets(
          input.listRef.current,
          input.threadKey,
          input.userTurns,
          input.composerInset,
        )
      : null;
  const refresh = () => {
    const targets = readTargets();
    const next = {
      threadKey: input.threadKey,
      previous: targets?.previous !== undefined,
      next: targets?.next !== undefined,
    };
    setAvailability((current) =>
      current?.threadKey === next.threadKey &&
      current.previous === next.previous &&
      current.next === next.next
        ? current
        : next,
    );
  };
  const refreshStable = useStableCallback(refresh);
  const scheduleRefresh = useStableCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      refreshStable();
    });
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reads the committed virtual list when turn data or its visible bounds change
  useLayoutEffect(scheduleRefresh, [
    scheduleRefresh,
    input.threadKey,
    input.userTurns,
    input.enabled,
    input.composerInset,
  ]);

  const attach = useStableCallback((viewport: TimelineViewport) => {
    navigation.attach(viewport);
    const state = input.listRef.current?.getState();
    const stopLayout = state?.listen("lastPositionUpdate", scheduleRefresh);
    const stopNavigation = viewport.subscribe((event) => {
      if (event.source !== "command" || !event.releasesFollow) navigation.reset();
      scheduleRefresh();
    });
    viewport.scrollNode.addEventListener("scroll", scheduleRefresh, { passive: true });
    scheduleRefresh();
    return () => {
      stopLayout?.();
      stopNavigation();
      viewport.scrollNode.removeEventListener("scroll", scheduleRefresh);
      navigation.detach(viewport);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  });

  const go = useStableCallback((direction: "previous" | "next") => {
    const target = readTargets()?.[direction];
    if (!target) return;
    navigation.noteJump(input.threadKey, target.id);
    if (target.rowIndex < 0) {
      input.revealUserTurn(MessageId.make(target.revealMessageId ?? target.id));
    } else {
      const list = input.listRef.current;
      list?.cancelScroll();
      void list?.scrollToKey({
        key: target.id,
        animated: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        viewOffset: TIMELINE_MINIMAP_TARGET_OFFSET,
        viewPosition: 0,
      });
    }
    refresh();
  });

  return {
    ...(input.enabled && availability?.threadKey === input.threadKey ? availability : NO_PROMPTS),
    attach,
    go,
    reset: () => navigation.reset(),
  };
}

import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";

import { isAppActive, useAppActive } from "../../lib/appState";

/** The same rule as for posts: all of it was there, or it filled half of the list, for a moment. */
export const SEEN_AFTER_MS = 300;

interface Place {
  readonly y: number;
  readonly height: number;
}

/** Whether something in a list is seen while the list shows what lies from `top` to `bottom`. */
export const fillsView = ({ y, height }: Place, top: number, bottom: number) => {
  const shown = Math.min(y + height, bottom) - Math.max(y, top);
  return shown > 0 && (shown >= height || shown >= (bottom - top) / 2);
};

/** How far new answers are read: to the last one seen before any that was not. */
export const answersReadThrough = (fresh: readonly number[], seen: ReadonlySet<number>) => {
  const unseen = fresh.findIndex((id) => !seen.has(id));
  return unseen === -1 ? fresh.at(-1) : fresh[unseen - 1];
};

/**
 * Which answers were on screen, from the events of the scroll view they stand in. `barOverlap` is
 * how much of its top the header covers. It starts at `startAt` when that would be out of sight.
 */
export function useAnswersSeen(input: {
  readonly barOverlap: number;
  readonly startAt: number | undefined;
  readonly scrollTo: (y: number) => void;
}) {
  const [seen, setSeen] = useState<ReadonlySet<number>>(() => new Set());
  const places = useRef(new Map<number, Place>());
  const waiting = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const view = useRef({ offset: 0, height: 0 });
  const [startAt] = useState(input.startAt);
  const started = useRef(startAt === undefined);
  const active = useAppActive();
  const moved = () => {
    const { offset, height } = view.current;
    if (height === 0 || !active) return;
    const top = offset + input.barOverlap;
    const start = startAt === undefined ? undefined : places.current.get(startAt);
    if (!started.current && start !== undefined) {
      started.current = true;
      if (start.y + start.height > offset + height) input.scrollTo(start.y - input.barOverlap - 12);
    }
    for (const [id, place] of places.current) {
      const timer = waiting.current.get(id);
      if (fillsView(place, top, offset + height)) {
        if (timer === undefined)
          waiting.current.set(
            id,
            setTimeout(() => {
              if (isAppActive()) setSeen((previous) => new Set([...previous, id]));
            }, SEEN_AFTER_MS),
          );
      } else if (timer !== undefined) {
        clearTimeout(timer);
        waiting.current.delete(id);
      }
    }
  };
  const look = useEffectEvent(moved);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- stops looking while the app is covered or in the background, and looks anew when it is back
  useEffect(() => {
    if (!active) return;
    look();
    const timers = waiting.current;
    return () => {
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, [active]);
  return {
    seen,
    onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
      view.current.offset = nativeEvent.contentOffset.y;
      moved();
    },
    onListLayout: ({ nativeEvent }: LayoutChangeEvent) => {
      view.current.height = nativeEvent.layout.height;
      moved();
    },
    onAnswerLayout: (id: number, { nativeEvent }: LayoutChangeEvent) => {
      places.current.set(id, nativeEvent.layout);
      moved();
    },
  };
}

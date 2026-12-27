import { useEffect, useEffectEvent } from "react";

/**
 * Puts the saved search back into the native search bar a frame after the bar comes into use, or
 * `shown`, which names what it shows, changes. It never runs because the user typed: the bar
 * already holds newer text then.
 */
export function useNativeSearchRestore(input: {
  readonly shown: string;
  readonly inUse: boolean;
  readonly restore: () => void;
}) {
  const { shown, inUse } = input;
  const restore = useEffectEvent(input.restore);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- schedules a frame to restore the native search bar's text and focus
  useEffect(() => {
    if (!inUse) return;
    const frame = requestAnimationFrame(() => restore());
    return () => cancelAnimationFrame(frame);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each change of what the bar shows restores its text.
  }, [shown, inUse]);
}

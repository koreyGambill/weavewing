import { useEffect, useEffectEvent, useRef } from "react";
import { AccessibilityInfo, Platform } from "react-native";

/**
 * Speaks how many threads are left after the user changed a filter, and not when threads come and
 * go. Android reads the line itself, as a live region.
 */
export function useFilterCountAnnouncement(input: {
  readonly changes: number;
  readonly text: () => string;
  readonly enabled: boolean;
}) {
  const { changes } = input;
  const spoken = useRef(changes);
  const announce = useEffectEvent(() => {
    // Queued, or the sheet that closes over the list would cut it off.
    if (Platform.OS === "ios" && input.enabled)
      AccessibilityInfo.announceForAccessibilityWithOptions(input.text(), { queue: true });
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- speaks through the native screen reader once the list shows the new count
  useEffect(() => {
    if (spoken.current === changes) return;
    spoken.current = changes;
    announce();
  }, [changes]);
}

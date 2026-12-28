import { View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";

import { useSteadyCallback } from "../../../lib/steady";
import { useDeviceType } from "../../../native/native-layout-metrics";
import type { ChatEdgeSwipeProps } from "./ChatEdgeSwipe";
import { ChatEdgeSwipeGesture } from "./chat-edge-swipe-gesture";

const EDGE_WIDTH = 24;
const ACTIVATION_DISTANCE = 14;
const COMMIT_DISTANCE = 56;

export function ChatEdgeSwipe({ edge, onSwipe, children }: ChatEdgeSwipeProps) {
  const enabled = useDeviceType() === "phone" && onSwipe !== undefined;
  const direction = edge === "left" ? 1 : -1;
  // Each list row reads this gesture, so a new one per render would redraw them all.
  const onDeactivate = useSteadyCallback(
    ({
      translationX,
      translationY,
      canceled,
    }: {
      readonly translationX: number;
      readonly translationY: number;
      readonly canceled: boolean;
    }) => {
      const distance = direction * translationX;
      if (!canceled && distance >= COMMIT_DISTANCE && distance > Math.abs(translationY)) {
        onSwipe?.();
      }
    },
  );
  const gesture = usePanGesture({
    enabled,
    hitSlop: edge === "left" ? { left: 0, width: EDGE_WIDTH } : { right: 0, width: EDGE_WIDTH },
    maxPointers: 1,
    activeOffsetX: direction * ACTIVATION_DISTANCE,
    failOffsetY: [-18, 18],
    runOnJS: true,
    onDeactivate,
  });

  return (
    <GestureDetector gesture={gesture}>
      <View className="flex-1" collapsable={false}>
        <ChatEdgeSwipeGesture value={enabled ? gesture : undefined}>
          {children}
        </ChatEdgeSwipeGesture>
      </View>
    </GestureDetector>
  );
}

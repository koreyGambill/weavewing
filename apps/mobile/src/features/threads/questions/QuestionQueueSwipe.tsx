import { useEffectEvent, type ReactNode } from "react";
import { View } from "react-native";
import {
  GestureDetector,
  GestureHandlerRootView,
  usePanGesture,
} from "react-native-gesture-handler";
import { useKeyboardState } from "react-native-keyboard-controller";

import { queueSwipeDirection } from "./questionQueue.logic";

// The sheet's edges keep their own swipes, such as the system's back.
const EDGE_INSET = 24;
const ACTIVATION_DISTANCE = 16;
const VERTICAL_FAIL_DISTANCE = 12;

/**
 * Turns a sideways swipe over `children` into a move to the previous or next question. It only
 * navigates: it never answers, sends or sets a question aside. It stays off while the keyboard is
 * up, so dragging in a note selects text instead, and gives way to vertical scrolling.
 */
export function QuestionQueueSwipe(props: {
  readonly enabled: boolean;
  readonly onSwipe: (direction: "previous" | "next") => void;
  readonly children: ReactNode;
}) {
  const keyboardVisible = useKeyboardState((keyboard) => keyboard.isVisible);
  const swipe = useEffectEvent((direction: "previous" | "next") => props.onSwipe(direction));
  const gesture = usePanGesture({
    enabled: props.enabled && !keyboardVisible,
    hitSlop: { left: -EDGE_INSET, right: -EDGE_INSET },
    maxPointers: 1,
    activeOffsetX: [-ACTIVATION_DISTANCE, ACTIVATION_DISTANCE],
    failOffsetY: [-VERTICAL_FAIL_DISTANCE, VERTICAL_FAIL_DISTANCE],
    runOnJS: true,
    onDeactivate: (event) => {
      if (event.canceled) return;
      const direction = queueSwipeDirection(event);
      if (direction !== null) swipe(direction);
    },
  });
  // The queue shows in a native sheet, outside the app's gesture root, so it brings its own.
  return (
    <GestureHandlerRootView className="flex-1">
      <GestureDetector gesture={gesture}>
        <View className="flex-1" collapsable={false}>
          {props.children}
        </View>
      </GestureDetector>
    </GestureHandlerRootView>
  );
}

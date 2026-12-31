import { useRef, type ComponentProps, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";

import { cn } from "../../lib/cn";
import { useHoverGesture } from "../../lib/useHoverGesture";

const HOLD_MS = 500;

export function RowPressable({
  children,
  className,
  onLongPress,
  onPress,
  onPressIn,
  interactionClassName = "bg-row-hover",
  interactionOpacity = 1,
  ...props
}: Omit<ComponentProps<typeof Pressable>, "children"> & {
  readonly children: ReactNode;
  readonly interactionClassName?: string;
  readonly interactionOpacity?: number;
}) {
  const touchStartedAt = useRef(Number.NaN);
  const { hovered, hoverGesture } = useHoverGesture(props.disabled ?? false);
  return (
    <GestureDetector gesture={hoverGesture}>
      <Pressable
        {...props}
        className={cn("relative overflow-hidden", className)}
        onLongPress={onLongPress}
        onPressIn={(event) => {
          touchStartedAt.current = event.nativeEvent.timestamp;
          onPressIn?.(event);
        }}
        // Pressable times a hold with a JavaScript timer, so a hold during a busy moment arrives as
        // a press. The touch's own timestamps still tell them apart; accessibility taps have none.
        onPress={
          onPress &&
          ((event) => {
            const held = event.nativeEvent.timestamp - touchStartedAt.current;
            if (onLongPress && held >= HOLD_MS) onLongPress(event);
            else onPress(event);
          })
        }
      >
        {() => (
          <>
            <View
              pointerEvents="none"
              className={cn("absolute inset-0", interactionClassName)}
              style={{ opacity: props.disabled || !hovered ? 0 : interactionOpacity }}
            />
            {children}
          </>
        )}
      </Pressable>
    </GestureDetector>
  );
}

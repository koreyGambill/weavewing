import {
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
} from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";

import { Button } from "../../components/ui/Button";
import { useLargeText } from "../../components/ui/useLargeText";

export interface ApprovalCardScrollHandle {
  readonly showAnswers: () => void;
}

/**
 * Scrolls an approval card taller than the room above the composer. Its answers are at its end,
 * which large text pushes out of view, so there a button over the card leads to them.
 */
export function ApprovalCardScroll({
  ref,
  children,
  onSizeChange,
  style,
}: Pick<ComponentProps<typeof Animated.ScrollView>, "style"> & {
  readonly ref: Ref<ApprovalCardScrollHandle>;
  /** The card, which reports where its answers end, measured from its top. */
  readonly children: (onAnswersLayout: (end: number) => void) => ReactNode;
  /** The card or its room changed height. */
  readonly onSizeChange: () => void;
}) {
  const largeText = useLargeText();
  const scroll = useRef<Animated.ScrollView>(null);
  const [view, setView] = useState({ answersEnd: 0, room: 0, offset: 0 });
  // Layout rounds to pixels, so less than a point does not count as out of view.
  const answersBelow = view.room > 0 && view.answersEnd - view.room - view.offset >= 1;
  useImperativeHandle(ref, () => ({
    showAnswers: () => scroll.current?.scrollToEnd({ animated: false }),
  }));
  const measure = (change: Partial<typeof view>) =>
    setView((current) => ({ ...current, ...change }));
  return (
    <View>
      <Animated.ScrollView
        ref={scroll}
        style={style}
        onLayout={(event) => {
          measure({ room: event.nativeEvent.layout.height });
          onSizeChange();
        }}
        onContentSizeChange={onSizeChange}
        // Only the button needs the position, so ordinary text sizes scroll without drawing again.
        onScroll={
          largeText ? (event) => measure({ offset: event.nativeEvent.contentOffset.y }) : undefined
        }
        scrollEventThrottle={64}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
      >
        {children((answersEnd) => measure({ answersEnd }))}
      </Animated.ScrollView>
      {largeText && answersBelow ? (
        <View className="absolute inset-x-0 bottom-0 bg-card-alt pt-2">
          <Button
            fullWidth
            tone="primary"
            size="row"
            label="Show answers"
            onPress={() => scroll.current?.scrollToEnd({ animated: true })}
          />
        </View>
      ) : null}
    </View>
  );
}

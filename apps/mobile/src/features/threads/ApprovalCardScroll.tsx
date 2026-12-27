import { useImperativeHandle, useRef, useState, type ComponentProps, type Ref } from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";

import { Button } from "../../components/ui/Button";
import { useLargeText } from "../../components/ui/useLargeText";

/** How much of the card's end may be out of view before its first answer is. */
const ANSWERS_HEIGHT = 160;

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
}: Pick<ComponentProps<typeof Animated.ScrollView>, "children" | "style"> & {
  readonly ref: Ref<ApprovalCardScrollHandle>;
  /** The card or its room changed height. */
  readonly onSizeChange: () => void;
}) {
  const largeText = useLargeText();
  const scroll = useRef<Animated.ScrollView>(null);
  const size = useRef({ content: 0, room: 0, offset: 0 });
  const [answersBelow, setAnswersBelow] = useState(false);
  useImperativeHandle(ref, () => ({
    showAnswers: () => scroll.current?.scrollToEnd({ animated: false }),
  }));
  const measure = (change: Partial<typeof size.current>) => {
    Object.assign(size.current, change);
    const { content, room, offset } = size.current;
    setAnswersBelow(room > 0 && content - room - offset > ANSWERS_HEIGHT);
  };
  return (
    <View>
      <Animated.ScrollView
        ref={scroll}
        style={style}
        onLayout={(event) => {
          measure({ room: event.nativeEvent.layout.height });
          onSizeChange();
        }}
        onContentSizeChange={(_, content) => {
          measure({ content });
          onSizeChange();
        }}
        onScroll={(event) => measure({ offset: event.nativeEvent.contentOffset.y })}
        scrollEventThrottle={64}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
      >
        {children}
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

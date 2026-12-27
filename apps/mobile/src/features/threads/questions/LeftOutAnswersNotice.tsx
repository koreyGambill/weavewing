import { useState } from "react";
import { View } from "react-native";
import { AppText } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";

export function LeftOutAnswersNotice({
  count,
  onAdd,
}: {
  readonly count: number;
  readonly onAdd: () => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const message =
    count === 1
      ? "Your last message left out an answer."
      : `Your last message left out ${count} answers.`;
  return (
    <View className="w-full flex-row items-center gap-3 px-4 pb-2">
      <AppText
        accessibilityLiveRegion="polite"
        textRole="footnote"
        className="min-w-0 flex-1 text-foreground-muted"
      >
        {message}
      </AppText>
      <Button
        size="compact"
        tone="secondary"
        label="Add to message"
        accessibilityLabel={
          count === 1 ? "Add the answer to your message" : `Add ${count} answers to your message`
        }
        disabled={adding}
        loading={adding}
        onPress={() => {
          setAdding(true);
          void onAdd().finally(() => setAdding(false));
        }}
      />
    </View>
  );
}

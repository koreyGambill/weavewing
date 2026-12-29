import { Alert, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { deleteUnsentFeedText, type UnsentFeedText } from "./feedUnsent";

/** Leads from a channel to a text that waits in it. */
export function FeedUnsentLine(props: {
  readonly unsent: UnsentFeedText;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      className="min-h-11 flex-row items-center gap-2 active:opacity-70"
    >
      <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground">
        <Text className="font-weave-bold">Not sent: </Text>
        {props.unsent.text}
      </Text>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}

/** A waiting text whose channel cannot be shown, because its computer is away or it was deleted. */
export function FeedUnsentText(props: {
  readonly unsent: UnsentFeedText;
  readonly channelDeleted: boolean;
  readonly onDeleted: () => void;
}) {
  const { unsent } = props;
  return (
    <FitSheet header={null} contentContainerClassName="gap-4 px-4 pt-2">
      <Text selectable className="text-base text-foreground">
        {unsent.text}
      </Text>
      <Text className="text-sm text-foreground-secondary">
        {props.channelDeleted
          ? "Its channel was deleted, so this can’t be sent. You can copy it."
          : "Its computer is not connected. Once it is, you can send this from its channel."}
      </Text>
      <View className="flex-row gap-2">
        <Button label="Copy" onPress={() => copyTextWithHaptic(unsent.text)} />
        <Button
          label="Delete"
          onPress={() =>
            Alert.alert("Delete this text?", "It was not sent, and it is only on this phone.", [
              { text: "Cancel", style: "cancel" },
              {
                text: "Delete",
                style: "destructive",
                onPress: () => {
                  deleteUnsentFeedText(unsent);
                  props.onDeleted();
                },
              },
            ])
          }
        />
      </View>
    </FitSheet>
  );
}

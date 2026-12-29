import { Alert, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { deleteUnsentFeedText, useMayHaveArrived, type UnsentFeedText } from "./feedUnsent";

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

function waitingText(channelDeleted: boolean, mayHaveArrived: { readonly safe: boolean } | null) {
  if (channelDeleted)
    return mayHaveArrived
      ? "Its channel was deleted, so this can’t be sent. An earlier try may have arrived before that. You can copy it."
      : "Its channel was deleted, so this can’t be sent. You can copy it.";
  if (mayHaveArrived === null)
    return "Its computer is not connected. Once it is, you can send this from its channel.";
  return mayHaveArrived.safe
    ? "The connection was lost while sending, so this may have arrived. Once its computer is connected, send it again from its channel: if it arrived the first time, it will not appear twice."
    : "An earlier try to send this may have arrived. Once its computer is connected, look in its channel before you send it again.";
}

/** A waiting text whose channel cannot be shown, because its computer is away or it was deleted. */
export function FeedUnsentText(props: {
  readonly unsent: UnsentFeedText;
  readonly channelDeleted: boolean;
  readonly onDeleted: () => void;
}) {
  const { unsent } = props;
  const mayHaveArrived = useMayHaveArrived(unsent);
  return (
    <FitSheet header={null} contentContainerClassName="gap-4 px-4 pt-2">
      <Text selectable className="text-base text-foreground">
        {unsent.text}
      </Text>
      <Text className="text-sm text-foreground-secondary">
        {waitingText(props.channelDeleted, mayHaveArrived)}
      </Text>
      <View className="flex-row gap-2">
        <Button label="Copy" onPress={() => copyTextWithHaptic(unsent.text)} />
        <Button
          label="Delete"
          onPress={() =>
            Alert.alert(
              "Delete this text?",
              mayHaveArrived
                ? "It may have arrived. This deletes only the text on this phone."
                : "It was not sent, and it is only on this phone.",
              [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Delete",
                  style: "destructive",
                  onPress: () => {
                    deleteUnsentFeedText(unsent);
                    props.onDeleted();
                  },
                },
              ],
            )
          }
        />
      </View>
    </FitSheet>
  );
}

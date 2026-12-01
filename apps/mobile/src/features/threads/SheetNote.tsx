import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

/** A sheet's read status line, with Try again when the read can be retried. */
export function SheetNote(props: {
  readonly text: string;
  readonly onRetry?: () => void;
  readonly retrying?: boolean;
  readonly danger?: boolean;
}) {
  return (
    <View className="items-start gap-2 px-1 py-2">
      <Text
        selectable
        className={
          props.danger
            ? "font-sans text-sm text-danger-foreground"
            : "font-sans text-sm text-foreground-secondary"
        }
      >
        {props.text}
      </Text>
      {props.onRetry ? (
        <Button label="Try again" size="compact" onPress={props.onRetry} loading={props.retrying} />
      ) : null}
    </View>
  );
}

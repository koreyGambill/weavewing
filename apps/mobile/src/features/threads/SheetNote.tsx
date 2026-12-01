import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button, type ButtonProps } from "../../components/ui/Button";

/** A sheet's read status line, with Try again when the read can be retried. */
export function SheetNote(props: {
  readonly text: string;
  readonly onRetry?: () => void;
  readonly retrying?: boolean;
  readonly retrySize?: ButtonProps["size"];
  readonly danger?: boolean;
  readonly selectable?: boolean;
}) {
  return (
    <View className="items-start gap-2 px-1 py-2">
      <Text
        selectable={props.selectable ?? true}
        className={
          props.danger
            ? "font-sans text-sm text-danger-foreground"
            : "font-sans text-sm text-foreground-secondary"
        }
      >
        {props.text}
      </Text>
      {props.onRetry ? (
        <Button
          label="Try again"
          size={props.retrySize ?? "compact"}
          onPress={props.onRetry}
          loading={props.retrying}
        />
      ) : null}
    </View>
  );
}

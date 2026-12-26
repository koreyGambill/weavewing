import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import type { ThreadHistoryPrefetchStatus } from "./threadHistoryPrefetch";

/**
 * The row above a feed's oldest loaded message. It never shows the transport error,
 * which names endpoints, cursors and timeouts. Idle keeps the same height, so status
 * changes never move the messages below.
 */
export function ThreadHistoryStatusRow(props: {
  readonly status: ThreadHistoryPrefetchStatus;
  readonly onLoad: () => void;
  readonly onCancelJump?: () => void;
  /** Names the conversation in accessibility labels when several share a screen. */
  readonly subject?: string;
  readonly align?: "center" | "start";
}) {
  const suffix = props.subject ? ` in ${props.subject}` : "";
  const alignClass = props.align === "start" ? "justify-start" : "justify-center";
  return (
    <View className={`min-h-11 flex-row items-center gap-2 px-2 ${alignClass}`}>
      {props.status === "loading" ? (
        <View
          className="flex-row items-center gap-2"
          accessible
          accessibilityLabel={`Loading earlier messages${suffix}`}
          accessibilityLiveRegion="polite"
        >
          <AppActivityIndicator size="small" />
          <Text className="font-sans text-xs text-foreground-muted">Loading earlier messages…</Text>
        </View>
      ) : props.status === "failed" ? (
        <>
          <Text
            accessibilityRole="alert"
            className="shrink font-sans text-xs text-foreground-muted"
          >
            Couldn't load earlier messages.
          </Text>
          <Button
            label="Retry"
            tone="secondary"
            size="compact"
            accessibilityLabel={`Retry loading earlier messages${suffix}`}
            onPress={props.onLoad}
          />
        </>
      ) : props.status === "offline" ? (
        <Text className="shrink font-sans text-xs text-foreground-muted">
          Earlier messages load once you're reconnected.
        </Text>
      ) : props.status === "paused" ? (
        <Button
          label="Load earlier messages"
          tone="secondary"
          size="compact"
          icon="chevron.up"
          accessibilityLabel={`Load earlier messages${suffix}`}
          onPress={props.onLoad}
        />
      ) : null}
      {props.onCancelJump && (props.status === "loading" || props.status === "failed") ? (
        <Button label="Cancel jump" size="compact" onPress={props.onCancelJump} />
      ) : null}
    </View>
  );
}

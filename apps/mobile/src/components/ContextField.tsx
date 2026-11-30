import { View } from "react-native";

import { SourceFileSurface } from "../features/files/SourceFileSurface";
import { REVIEW_MONO_FONT_FAMILY } from "../features/review/reviewDiffRendering";
import { AppText as Text } from "./ui/AppText";

/** One labelled value of a context reference; renders nothing without a value. */
export function ContextField(props: {
  label: string;
  value: string | null | undefined;
  code?: boolean;
}) {
  if (!props.value) return null;
  return (
    <View className="gap-1">
      <Text className="text-xs text-foreground-muted">{props.label}</Text>
      {props.code && (props.label === "HTML" || props.label === "Styles") ? (
        <View
          className="overflow-hidden rounded-xl border border-border"
          style={{ height: Math.min(260, Math.max(100, props.value.split("\n").length * 22 + 36)) }}
        >
          <SourceFileSurface
            embedded
            contents={props.value}
            path={props.label === "HTML" ? "element.html" : "styles.css"}
          />
        </View>
      ) : (
        <Text
          selectable
          className={props.code ? "text-sm text-foreground" : "text-base text-foreground"}
          style={props.code ? { fontFamily: REVIEW_MONO_FONT_FAMILY } : undefined}
        >
          {props.value}
        </Text>
      )}
    </View>
  );
}

import { boundedMarkdownPreview } from "../../lib/markdownDocument";
import { View } from "react-native";
import {
  SelectableMarkdownText,
  useReportMarkdownStyle,
} from "../../native/SelectableMarkdownText";
import { openFeedLink } from "./openFeedLink";

export function FeedPostBody({ body, collapsed }: { body: string; collapsed?: boolean }) {
  const textStyle = useReportMarkdownStyle();
  const markdown = (
    <SelectableMarkdownText
      untrusted
      markdown={collapsed ? boundedMarkdownPreview(body) : body}
      selectable={!collapsed}
      {...(collapsed ? {} : { onLinkPress: openFeedLink })}
      textStyle={textStyle}
    />
  );
  return collapsed ? (
    <View
      className="max-h-52 overflow-hidden"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {markdown}
    </View>
  ) : (
    markdown
  );
}

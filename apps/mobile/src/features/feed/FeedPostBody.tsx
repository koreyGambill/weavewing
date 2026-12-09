import {
  SelectableMarkdownText,
  useReportMarkdownStyle,
} from "../../native/SelectableMarkdownText";
import { openFeedLink } from "./openFeedLink";

export function FeedPostBody({ body }: { body: string }) {
  const textStyle = useReportMarkdownStyle();
  return (
    <SelectableMarkdownText
      untrusted
      markdown={body}
      onLinkPress={openFeedLink}
      textStyle={textStyle}
    />
  );
}

import {
  SelectableMarkdownText,
  useReportMarkdownStyle,
} from "../../native/SelectableMarkdownText";
import { feedMarkdown } from "./feed.logic";
import { openFeedLink } from "./openFeedLink";

export function FeedPostBody({ body }: { body: string }) {
  const textStyle = useReportMarkdownStyle();
  return (
    <SelectableMarkdownText
      untrusted
      markdown={feedMarkdown(body)}
      onLinkPress={openFeedLink}
      textStyle={textStyle}
    />
  );
}

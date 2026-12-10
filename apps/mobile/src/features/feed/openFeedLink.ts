import { Alert, Linking } from "react-native";
import {
  FEED_LINK_SHORTENED_NOTE,
  feedLinkPrompt,
  parseFeedDestination,
  type FeedDestination,
} from "@weave/shared/feedLinkDestination";

/** Opens an http or https link from a post body after the user confirms its host and URL. */
export function openFeedLink(value: string) {
  const destination = parseFeedDestination(value);
  if (destination) confirmFeedDestination(destination);
}

/** Opens a post's destination after the user confirms its host and URL. */
export function confirmFeedDestination(destination: FeedDestination) {
  const { title, warning, shown, shortened } = feedLinkPrompt(destination);
  Alert.alert(
    title,
    [warning, shown, shortened ? FEED_LINK_SHORTENED_NOTE : null].filter(Boolean).join("\n\n"),
    [
      { text: "Cancel", style: "cancel" },
      { text: "Open", onPress: () => open(destination.url) },
    ],
  );
}

/** Shows a link label's invisible format characters as code points so it cannot disguise itself. */
export function revealFeedLinkControls(value: string) {
  return value.replace(
    /\p{Cf}/gu,
    (char) => `[U+${char.codePointAt(0)!.toString(16).toUpperCase()}]`,
  );
}

function open(url: string) {
  void Linking.openURL(url).catch(() => Alert.alert("Could not open link"));
}

import { Alert, Linking } from "react-native";
import { parseFeedDestination, type FeedDestination } from "../../lib/feedLinkDestination";

const SHOWN_URL_LIMIT = 300;
const TITLE_HOST_LIMIT = 48;

/** Opens an http or https link from a post body after the user confirms its host and URL. */
export function openFeedLink(value: string) {
  const destination = parseFeedDestination(value);
  if (destination) confirmFeedDestination(destination);
}

/** Opens a post's own link directly, or after confirmation when its destination is suspicious. */
export function openFeedDestination(destination: FeedDestination) {
  if (destination.warning) confirmFeedDestination(destination);
  else open(destination.url);
}

function open(url: string) {
  void Linking.openURL(url).catch(() => Alert.alert("Could not open link"));
}

function confirmFeedDestination({ url, host, warning }: FeedDestination) {
  // The site that owns a host is named by its last labels, so neither cut may hide them:
  // the message keeps the whole authority, and a long title keeps the host's end.
  const head = Math.max(180, url.indexOf("/", url.indexOf("//") + 2) + 1);
  const shortened = url.length > Math.max(SHOWN_URL_LIMIT, head + 100);
  const shown = shortened ? `${url.slice(0, head)}…${url.slice(-100)}` : url;
  Alert.alert(
    host.length > TITLE_HOST_LIMIT ? `…${host.slice(1 - TITLE_HOST_LIMIT)}` : host,
    [warning, shown, shortened ? "The address is shortened here; Open uses all of it." : null]
      .filter(Boolean)
      .join("\n\n"),
    [
      { text: "Cancel", style: "cancel" },
      { text: "Open", onPress: () => open(url) },
    ],
  );
}

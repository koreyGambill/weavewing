import { Alert, Linking } from "react-native";
import {
  confirmFeedDestination,
  parseFeedDestination,
  revealFeedLinkControls,
  type FeedDestination,
} from "../../lib/feedLinkDestination";

/** Opens a link tapped in a post body, confirming unless every label is the URL itself. */
export function openFeedLink(value: string, labels: readonly string[] = []) {
  const destination = parseFeedDestination(value);
  if (destination) openFeedDestination(destination, confirmFeedDestination(destination, labels));
}

/** Opens a parsed destination, showing its host and URL first when `confirm` is set. */
export function openFeedDestination(
  destination: FeedDestination,
  confirm = destination.needsConfirmation,
) {
  const open = () =>
    void Linking.openURL(destination.url).catch(() => Alert.alert("Could not open link"));
  if (!confirm) return open();
  Alert.alert(`Open ${destination.host}?`, revealFeedLinkControls(destination.url), [
    { text: "Cancel", style: "cancel" },
    { text: "Open", onPress: open },
  ]);
}

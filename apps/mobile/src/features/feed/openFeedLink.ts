import { Alert, Linking } from "react-native";
import {
  confirmFeedDestination,
  parseFeedDestination,
  revealFeedLinkControls,
  type FeedDestination,
} from "../../lib/feedLinkDestination";

export function openFeedLink(value: string | FeedDestination, labels: readonly string[] = []) {
  const destination = typeof value === "string" ? parseFeedDestination(value) : value;
  if (!destination) return;
  const open = () =>
    void Linking.openURL(destination.url).catch(() => Alert.alert("Could not open link"));
  if (confirmFeedDestination(destination, labels)) {
    Alert.alert(`Open ${destination.host}?`, revealFeedLinkControls(destination.url), [
      { text: "Cancel", style: "cancel" },
      { text: "Open", onPress: open },
    ]);
  } else {
    open();
  }
}

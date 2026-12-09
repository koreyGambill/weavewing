import { Alert, Linking } from "react-native";
import { feedWebUrl } from "./feed.logic";

export function openFeedLink(value: string) {
  const url = feedWebUrl(value);
  if (url) void Linking.openURL(url).catch(() => Alert.alert("Could not open link"));
}

import { Alert } from "react-native";

import { ErrorBanner } from "../../components/ui/ErrorBanner";
import type { FeedSending } from "./feedSending";

/** What became of the last try to send, while it has not arrived. */
export function FeedSendingNotice({
  sending,
  connected,
  noun,
}: {
  readonly sending: FeedSending | null;
  readonly connected: boolean;
  readonly noun: "answer" | "post";
}) {
  if (sending === null || sending.status === "sending") return null;
  // Once the computer is back, there is nothing left to say but Send.
  if (sending.status === "offline" && connected) return null;
  return (
    <ErrorBanner
      message={
        sending.status === "offline"
          ? "Not sent, because the computer is not connected. Your text is kept here."
          : sending.status === "refused"
            ? sending.message
            : `The connection was lost while sending, so your ${noun} may have arrived. Your text is kept here.`
      }
    />
  );
}

/** Sends at once, or asks first when the last try may already have arrived. */
export function sendUnlessUnsure(
  sending: FeedSending | null,
  noun: "answer" | "post",
  send: () => void,
) {
  if (sending?.status !== "unknown") return send();
  Alert.alert(
    `Send this ${noun} again?`,
    `The first try may have arrived. Look for it above before you send it a second time.`,
    [
      { text: "Cancel", style: "cancel" },
      { text: "Send again", onPress: send },
    ],
  );
}

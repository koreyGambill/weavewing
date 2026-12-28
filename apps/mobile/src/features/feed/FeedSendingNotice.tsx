import { Alert } from "react-native";

import { ErrorBanner } from "../../components/ui/ErrorBanner";
import type { FeedSending } from "./feedSending";

const noticeText = (sending: Exclude<FeedSending, { status: "sending" }>, noun: string) => {
  switch (sending.status) {
    case "offline":
      return "Not sent, because the computer is not connected. Your text is kept here.";
    case "refused":
      return sending.message;
    case "unknown":
      return sending.safe
        ? `The connection was lost while sending, and your text is kept here. Send it again: if your ${noun} arrived the first time, it will not appear twice.`
        : `The connection was lost while sending, so your ${noun} may have arrived. Your text is kept here.`;
  }
};

/** What became of the last try to send, while it has not arrived. */
export function FeedSendingNotice({
  sending,
  noun,
}: {
  readonly sending: FeedSending | null;
  readonly noun: "answer" | "post";
}) {
  if (sending === null || sending.status === "sending") return null;
  return <ErrorBanner message={noticeText(sending, noun)} />;
}

/** Sends at once, or asks first when it could arrive a second time. */
export function sendUnlessUnsure(
  sending: FeedSending | null,
  noun: "answer" | "post",
  send: () => void,
) {
  if (sending?.status !== "unknown" || sending.safe) return send();
  Alert.alert(
    `Send this ${noun}?`,
    `An earlier try may have arrived. Look in the channel first, so that it does not stand there twice.`,
    [
      { text: "Cancel", style: "cancel" },
      { text: "Send", onPress: send },
    ],
  );
}

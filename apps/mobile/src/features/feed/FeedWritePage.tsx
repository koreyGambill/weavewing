import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import { MAX_CHANNEL_BODY_BYTES, type Channel, type EnvironmentId } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useRef } from "react";
import { AccessibilityInfo, ScrollView, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { useSoftKeyboardShowing } from "../keyboard/useSoftKeyboardShowing";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { appAtomRegistry } from "../../state/atom-registry";
import { feedPublish } from "../../state/feed";
import { FeedReachLine } from "./FeedReachLine";
import { FeedSendingNotice, sendUnlessUnsure } from "./FeedSendingNotice";
import {
  feedPostDeleted,
  feedPostDraftKeys,
  sendFeedDrafts,
  typeFeedDraft,
  useFeedDraft,
} from "./feedSending";
import { useFeedWriting } from "./useFeedWriting";

const MAX_TITLE_LENGTH = 120;
const bodyEncoder = new TextEncoder();

/** Writes a new post in a channel. Its text is kept until the server has it. */
export function FeedWritePage({
  channel,
  environmentId,
  connected,
  gone,
  onSent,
}: {
  readonly channel: Channel;
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  /** The channel was deleted while its post was being written. */
  readonly gone: boolean;
  readonly onSent: () => void;
}) {
  const barOverlap = useBarOverlap();
  const insets = useSafeAreaInsets();
  const typing = useSoftKeyboardShowing();
  const draftKeys = feedPostDraftKeys(environmentId, channel.id);
  const [titleKey, bodyKey] = draftKeys;
  const knowsRepeats = useFeedWriting(environmentId);
  const {
    texts: [title = "", body = ""],
    sending,
  } = useFeedDraft(draftKeys, { connected, knowsRepeats });
  const busy = sending?.status === "sending";
  const tooLong = bodyEncoder.encode(body).byteLength > MAX_CHANNEL_BODY_BYTES;
  const open = useRef(false);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a send can end after this page closed, and must not close the one opened since
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const send = () =>
    void sendFeedDrafts({
      draftKeys,
      connected,
      knowsRepeats,
      send: async ([sentTitle = "", sentBody = ""], requestId) => {
        const result = await runAtomCommand(
          appAtomRegistry,
          feedPublish,
          {
            environmentId,
            input: {
              // Servers that do not know the id yet go by the name.
              name: channel.name,
              channelId: channel.id,
              title: sentTitle.trim(),
              body: sentBody,
              requestId,
            },
          },
          { reportFailure: false },
        );
        // Only a repeat can be told so: it had arrived, and was deleted since.
        return feedPostDeleted(result) ? AsyncResult.success(undefined) : result;
      },
    }).then((sent) => {
      if (!sent) return;
      AccessibilityInfo.announceForAccessibility("Post sent");
      if (open.current) onSent();
    });
  return (
    <KeyboardAvoidingView automaticOffset behavior="padding" className="flex-1 bg-sheet">
      <ScrollView
        nestedScrollEnabled
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        contentInsetAdjustmentBehavior="never"
        className="flex-1"
        contentContainerClassName="gap-3 px-4 pb-4"
        contentContainerStyle={{ paddingTop: barOverlap + 12 }}
      >
        <AppTextInput
          autoFocus={title === ""}
          maxLength={MAX_TITLE_LENGTH}
          editable={!busy}
          accessibilityLabel="Title"
          placeholder="Title"
          value={title}
          onChangeText={(value) => typeFeedDraft(draftKeys, titleKey, value)}
        />
        <AppTextInput
          multiline
          scrollEnabled={false}
          textAlignVertical="top"
          editable={!busy}
          accessibilityLabel="Text"
          placeholder="Text, if the title does not say it all"
          value={body}
          onChangeText={(value) => typeFeedDraft(draftKeys, bodyKey, value)}
          className="min-h-32"
        />
        {gone ? null : (
          <FeedReachLine
            environmentId={environmentId}
            channel={channel}
            text={`${title}\n\n${body}`}
          />
        )}
        {tooLong ? (
          <Text className="text-danger-foreground" accessibilityLiveRegion="polite">
            The text is too long. It can hold 16 KB.
          </Text>
        ) : null}
        {gone ? (
          <Text className="text-sm text-foreground" accessibilityLiveRegion="polite">
            This channel was deleted, so your post can’t be sent. You can copy it.
          </Text>
        ) : (
          <FeedSendingNotice sending={sending} noun="post" />
        )}
      </ScrollView>
      <View
        className="border-t border-border bg-sheet px-4 pt-3"
        style={{ paddingBottom: typing ? 12 : Math.max(insets.bottom, 12) }}
      >
        {gone ? (
          <Button
            label="Copy post"
            tone="primary"
            fullWidth
            disabled={title === "" && body === ""}
            onPress={() => copyTextWithHaptic([title, body].filter(Boolean).join("\n\n"))}
          />
        ) : (
          <Button
            label="Send post"
            tone="primary"
            fullWidth
            loading={busy}
            disabled={title.trim() === "" || tooLong}
            onPress={() => sendUnlessUnsure(sending, "post", send)}
          />
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

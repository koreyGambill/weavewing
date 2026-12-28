import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import {
  MAX_CHANNEL_BODY_BYTES,
  type Channel,
  type ChannelPost,
  type EnvironmentId,
} from "@weave/contracts";
import { useEffect } from "react";
import { AccessibilityInfo, ScrollView, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { useSoftKeyboardShowing } from "../keyboard/useSoftKeyboardShowing";
import { appAtomRegistry } from "../../state/atom-registry";
import { feedPublish } from "../../state/feed";
import { setComposerDraftText, useComposerDraft } from "../../state/use-composer-drafts";
import { FeedReachLine } from "./FeedReachLine";
import { FeedSendingNotice, sendUnlessUnsure } from "./FeedSendingNotice";
import {
  feedPostDraftKeys,
  feedSendingAtom,
  sendFeedDrafts,
  settleFeedSending,
} from "./feedSending";

const MAX_TITLE_LENGTH = 120;
const bodyEncoder = new TextEncoder();

/** Writes a new post in a channel. Its text is kept until the server has it. */
export function FeedWritePage({
  channel,
  environmentId,
  connected,
  posts,
  onSent,
}: {
  readonly channel: Channel;
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  /** The channel's newest posts, newest first. */
  readonly posts: readonly ChannelPost[];
  readonly onSent: () => void;
}) {
  const barOverlap = useBarOverlap();
  const insets = useSafeAreaInsets();
  const typing = useSoftKeyboardShowing();
  const draftKeys = feedPostDraftKeys(environmentId, channel.id);
  const [titleKey, bodyKey] = draftKeys;
  const title = useComposerDraft(titleKey).text;
  const body = useComposerDraft(bodyKey).text;
  const sending = useAtomValue(feedSendingAtom(titleKey));
  const busy = sending?.status === "sending";
  const tooLong = bodyEncoder.encode(body).byteLength > MAX_CHANNEL_BODY_BYTES;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a post whose connection was lost may show up among the server's posts later; its stored draft is cleared then
  useEffect(() => {
    if (sending?.status !== "unknown") return;
    const [sentTitle = "", sentBody = ""] = sending.texts;
    const arrived = posts.some(
      (post) =>
        post.id > sending.after &&
        post.author.kind === "user" &&
        post.title === sentTitle.trim() &&
        post.body === sentBody,
    );
    if (!arrived) return;
    settleFeedSending([titleKey, bodyKey], sending.texts);
    onSent();
  }, [bodyKey, onSent, posts, sending, titleKey]);
  const send = () =>
    void sendFeedDrafts({
      draftKeys,
      connected,
      after: posts[0]?.id ?? 0,
      send: ([sentTitle = "", sentBody = ""]) =>
        runAtomCommand(
          appAtomRegistry,
          feedPublish,
          {
            environmentId,
            input: { name: channel.name, title: sentTitle.trim(), body: sentBody },
          },
          { reportFailure: false },
        ),
    }).then((sent) => {
      if (!sent) return;
      AccessibilityInfo.announceForAccessibility("Post sent");
      onSent();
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
          onChangeText={(value) => setComposerDraftText(titleKey, value)}
        />
        <AppTextInput
          multiline
          scrollEnabled={false}
          textAlignVertical="top"
          editable={!busy}
          accessibilityLabel="Text"
          placeholder="Text, if the title does not say it all"
          value={body}
          onChangeText={(value) => setComposerDraftText(bodyKey, value)}
          className="min-h-32"
        />
        <FeedReachLine
          environmentId={environmentId}
          channel={channel}
          text={`${title}\n\n${body}`}
        />
        {tooLong ? (
          <Text className="text-danger-foreground" accessibilityLiveRegion="polite">
            The text is too long. It can hold 16 KB.
          </Text>
        ) : null}
        <FeedSendingNotice sending={sending} connected={connected} noun="post" />
      </ScrollView>
      <View
        className="border-t border-border bg-sheet px-4 pt-3"
        style={{ paddingBottom: typing ? 12 : Math.max(insets.bottom, 12) }}
      >
        <Button
          label="Send post"
          tone="primary"
          fullWidth
          loading={busy}
          disabled={title.trim() === "" || tooLong}
          onPress={() => sendUnlessUnsure(sending, "post", send)}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

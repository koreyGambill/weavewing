import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import {
  MAX_CHANNEL_REPLIES,
  type Channel,
  type ChannelPost,
  type ChannelReply,
  type EnvironmentId,
} from "@weave/contracts";
import { useEffect, useRef, type ReactNode } from "react";
import { AccessibilityInfo, ScrollView, View, type ScrollViewInstance } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { useLargeText } from "../../components/ui/useLargeText";
import { useSoftKeyboardShowing } from "../keyboard/useSoftKeyboardShowing";
import { cn } from "../../lib/cn";
import { appAtomRegistry } from "../../state/atom-registry";
import { feedDispatch } from "../../state/feed";
import { setComposerDraftText, useComposerDraft } from "../../state/use-composer-drafts";
import { FeedAuthorName } from "./FeedAuthorName";
import { FeedPostBody } from "./FeedPostBody";
import { FeedWoke } from "./FeedWoke";
import { FeedReachLine } from "./FeedReachLine";
import { FeedSendingNotice, sendUnlessUnsure } from "./FeedSendingNotice";
import { feedAnswerTime } from "./feedLabels";
import {
  feedAnswerDraftKey,
  feedSendingAtom,
  sendFeedDrafts,
  settleFeedSending,
} from "./feedSending";

const MAX_ANSWER_LENGTH = 4_000;
const NO_REPLIES: readonly ChannelReply[] = [];

/** One post with the answers under it, and a field for the next one that rides the keyboard. */
export function FeedPostPage({
  post,
  channel,
  environmentId,
  canManage,
  connected,
  now,
  onSent,
  children,
}: {
  readonly post: ChannelPost;
  readonly channel: Channel;
  readonly environmentId: EnvironmentId;
  readonly canManage: boolean;
  readonly connected: boolean;
  readonly now: number;
  readonly onSent: () => void;
  /** The post itself, as the channel shows it. */
  readonly children: ReactNode;
}) {
  const replies = post.replies ?? NO_REPLIES;
  const barOverlap = useBarOverlap();
  const insets = useSafeAreaInsets();
  const typing = useSoftKeyboardShowing();
  const largeText = useLargeText();
  const scroll = useRef<ScrollViewInstance>(null);
  const followsEnd = useRef(false);
  const draftKey = feedAnswerDraftKey(environmentId, channel.id, post.id);
  const text = useComposerDraft(draftKey).text;
  const sending = useAtomValue(feedSendingAtom(draftKey));
  const lastId = replies.at(-1)?.id ?? 0;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- an answer whose connection was lost may show up among the server's answers later; its stored draft is cleared then
  useEffect(() => {
    if (sending?.status !== "unknown") return;
    const body = sending.texts[0]?.trim();
    const arrived = replies.some(
      (reply) => reply.id > sending.after && reply.author.kind === "user" && reply.body === body,
    );
    if (arrived) settleFeedSending([draftKey], sending.texts);
  }, [draftKey, replies, sending]);
  const full = replies.length >= MAX_CHANNEL_REPLIES;
  const canAnswer = canManage && !full && channel.kind === "feed";
  const send = () => {
    followsEnd.current = true;
    void sendFeedDrafts({
      draftKeys: [draftKey],
      connected,
      after: lastId,
      send: ([body = ""]) =>
        runAtomCommand(
          appAtomRegistry,
          feedDispatch,
          {
            environmentId,
            input: {
              type: "channel.post-action",
              channelId: channel.id,
              postId: post.id,
              action: { type: "reply", body: body.trim() },
            },
          },
          { reportFailure: false },
        ),
    }).then((sent) => {
      if (!sent) return;
      AccessibilityInfo.announceForAccessibility("Answer sent");
      onSent();
    });
  };
  const showEnd = () => {
    if (followsEnd.current) scroll.current?.scrollToEnd({ animated: true });
  };
  const reach = canAnswer ? (
    <FeedReachLine environmentId={environmentId} channel={channel} text={text} answerTo={post} />
  ) : null;
  const notice = <FeedSendingNotice sending={sending} connected={connected} noun="answer" />;
  return (
    <KeyboardAvoidingView automaticOffset behavior="padding" className="flex-1 bg-sheet">
      <ScrollView
        ref={scroll}
        nestedScrollEnabled
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        contentInsetAdjustmentBehavior="never"
        className="flex-1"
        contentContainerClassName="gap-4 px-4 pb-4"
        contentContainerStyle={{ paddingTop: barOverlap + 12 }}
        onContentSizeChange={showEnd}
        onLayout={showEnd}
        onScrollBeginDrag={() => {
          followsEnd.current = false;
        }}
      >
        {children}
        {replies.length === 0 ? (
          <Text className="px-1 text-foreground-secondary">No answers yet.</Text>
        ) : (
          replies.map((reply) => (
            <View key={reply.id} className="gap-1 px-1">
              <Text className="text-sm text-foreground-secondary">
                <FeedAuthorName environmentId={environmentId} message={reply} />
                {` · ${feedAnswerTime(reply.createdAt, new Date(now))}`}
              </Text>
              <FeedPostBody body={reply.body} />
              <FeedWoke environmentId={environmentId} message={reply} />
            </View>
          ))
        )}
        {full ? (
          <Text className="px-1 text-foreground-secondary">
            This post has all the answers it can hold.
          </Text>
        ) : null}
        {largeText ? reach : null}
        {largeText ? notice : null}
      </ScrollView>
      {canAnswer ? (
        <View
          className="gap-2 border-t border-border bg-sheet px-4 pt-3"
          style={{ paddingBottom: typing ? 12 : Math.max(insets.bottom, 12) }}
        >
          {largeText ? null : notice}
          {largeText ? null : reach}
          <View className="flex-row items-end gap-2">
            <AppTextInput
              multiline
              maxLength={MAX_ANSWER_LENGTH}
              accessibilityLabel={`Answer ${post.title}`}
              placeholder="Answer"
              value={text}
              onChangeText={(value) => setComposerDraftText(draftKey, value)}
              onFocus={() => {
                // The last answer is what the next one follows, so the keyboard does not cover it.
                followsEnd.current = replies.length > 0;
              }}
              className={cn("max-h-36 flex-1", largeText ? "min-h-24" : "min-h-12")}
            />
            <IconButton
              variant="primary"
              icon="arrow.up"
              accessibilityLabel={sending?.status === "sending" ? "Sending answer" : "Send answer"}
              disabled={text.trim() === "" || sending?.status === "sending"}
              onPress={() => sendUnlessUnsure(sending, "answer", send)}
            />
          </View>
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}

import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import {
  MAX_CHANNEL_REPLIES,
  type Channel,
  type ChannelPost,
  type ChannelReply,
  type EnvironmentId,
} from "@weave/contracts";
import { newAnswers } from "@weave/shared/feedPostState";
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
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { appAtomRegistry } from "../../state/atom-registry";
import { feedDispatch } from "../../state/feed";
import { FeedAuthorName } from "./FeedAuthorName";
import { FeedPostBody } from "./FeedPostBody";
import { FeedWoke } from "./FeedWoke";
import { FeedReachLine } from "./FeedReachLine";
import { FeedSendingNotice, sendUnlessUnsure } from "./FeedSendingNotice";
import { feedAnswerTime } from "./feedLabels";
import { feedAnswerDraftKey, sendFeedDrafts, typeFeedDraft, useFeedDraft } from "./feedSending";
import { updateFeed } from "./updateFeed";
import { useAnswersSeen } from "./useAnswersSeen";
import { answersReadThrough } from "@weave/shared/feedPostState";
import { useFeedWriting } from "./useFeedWriting";

const MAX_ANSWER_LENGTH = 4_000;
const NO_REPLIES: readonly ChannelReply[] = [];

/** One post with the answers under it, and a field for the next one that rides the keyboard. */
export function FeedPostPage({
  post,
  channel,
  environmentId,
  canManage,
  connected,
  gone,
  now,
  newFrom,
  onSent,
  children,
}: {
  readonly post: ChannelPost;
  readonly channel: Channel;
  readonly environmentId: EnvironmentId;
  readonly canManage: boolean;
  readonly connected: boolean;
  /** The post or its channel was deleted; what is shown is how it was last seen. */
  readonly gone: boolean;
  readonly now: number;
  /** The first answer that was new since the channel was opened, seen by now or not. */
  readonly newFrom: number | undefined;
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
  const fresh = newAnswers(replies, newFrom);
  const unseen = newAnswers(replies, post.newAnswersFrom).map(({ id }) => id);
  const answers = useAnswersSeen({
    barOverlap,
    startAt: unseen[0],
    scrollTo: (y) => scroll.current?.scrollTo({ y, animated: false }),
  });
  const readThrough =
    canManage && connected && !gone ? answersReadThrough(unseen, answers.seen) : undefined;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- tells the server which answers were on screen
  useEffect(() => {
    if (readThrough !== undefined)
      void updateFeed(environmentId, {
        type: "channel.mark-answers-read",
        channelId: channel.id,
        postId: post.id,
        answerId: readThrough,
      });
  }, [environmentId, channel.id, post.id, readThrough]);
  const draftKey = feedAnswerDraftKey(environmentId, channel.id, post.id);
  const knowsRepeats = useFeedWriting(environmentId);
  const {
    texts: [text = ""],
    sending,
  } = useFeedDraft([draftKey], { connected, knowsRepeats });
  const full = replies.length >= MAX_CHANNEL_REPLIES;
  const canAnswer = canManage && !full && !gone && channel.kind === "feed";
  // What was typed must not vanish with the post, so its field stays, to read and copy it.
  const stranded = (gone || full) && text !== "";
  const send = () => {
    followsEnd.current = true;
    void sendFeedDrafts({
      draftKeys: [draftKey],
      connected,
      knowsRepeats,
      send: ([body = ""], requestId) =>
        runAtomCommand(
          appAtomRegistry,
          feedDispatch,
          {
            environmentId,
            input: {
              type: "channel.post-action",
              channelId: channel.id,
              postId: post.id,
              action: { type: "reply", body: body.trim(), requestId },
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
  const notice = stranded ? (
    <Text className="text-sm text-foreground" accessibilityLiveRegion="polite">
      {gone
        ? "This post was deleted, so your answer can’t be sent. You can copy it."
        : "This post has all the answers it can hold, so yours can’t be sent. You can copy it."}
    </Text>
  ) : (
    <FeedSendingNotice sending={sending} noun="answer" />
  );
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
        onLayout={(event) => {
          showEnd();
          answers.onListLayout(event);
        }}
        onScroll={answers.onScroll}
        scrollEventThrottle={100}
        onScrollBeginDrag={() => {
          followsEnd.current = false;
        }}
      >
        {children}
        {replies.length === 0 ? (
          <Text className="px-1 text-foreground-secondary">No answers yet.</Text>
        ) : (
          replies.map((reply) => (
            <View
              key={reply.id}
              className="gap-1 px-1"
              onLayout={(event) => answers.onAnswerLayout(reply.id, event)}
            >
              <Text className="text-sm text-foreground-secondary">
                <FeedAuthorName environmentId={environmentId} message={reply} />
                {` · ${feedAnswerTime(reply.createdAt, new Date(now))}`}
                {fresh.includes(reply) ? (
                  <Text className="font-weave-medium text-sm text-primary-text">{" · New"}</Text>
                ) : null}
              </Text>
              <FeedPostBody body={reply.body} />
              <FeedWoke environmentId={environmentId} message={reply} />
            </View>
          ))
        )}
        {(gone || full) && !stranded ? (
          <Text className="px-1 text-foreground-secondary">
            {gone ? "This post was deleted." : "This post has all the answers it can hold."}
          </Text>
        ) : null}
        {largeText ? reach : null}
        {largeText ? notice : null}
      </ScrollView>
      {canAnswer || stranded ? (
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
              onChangeText={(value) => typeFeedDraft([draftKey], draftKey, value)}
              onFocus={() => {
                // The last answer is what the next one follows, so the keyboard does not cover it.
                followsEnd.current = replies.length > 0;
              }}
              className={cn("max-h-36 flex-1", largeText ? "min-h-24" : "min-h-12")}
            />
            {stranded ? (
              <IconButton
                variant="primary"
                icon="doc.on.doc"
                accessibilityLabel="Copy your answer"
                onPress={() => copyTextWithHaptic(text)}
              />
            ) : (
              <IconButton
                variant="primary"
                icon="arrow.up"
                accessibilityLabel={
                  sending?.status === "sending" ? "Sending answer" : "Send answer"
                }
                disabled={text.trim() === "" || sending?.status === "sending"}
                onPress={() => sendUnlessUnsure(sending, "answer", send)}
              />
            )}
          </View>
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}

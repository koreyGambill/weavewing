import type { ThreadQuestionSentNote } from "@weave/contracts";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { scopedThreadKey } from "../../../lib/scopedEntities";
import { relativeTime } from "../../../lib/time";
import type { QuestionThreadRef } from "../../../state/thread-questions";
import { requestThreadMessageJump } from "../threadMessageJump";

const DELIVERY: Record<ThreadQuestionSentNote["delivery"], string> = {
  sent: "Sent",
  received: "Received by the agent",
  unsent: "Not sent",
};

/** The notes the user sent about a question with their messages, oldest first. */
export function QuestionSentNotes(props: {
  readonly threadRef: QuestionThreadRef;
  readonly notes: ReadonlyArray<ThreadQuestionSentNote>;
}) {
  if (props.notes.length === 0) return null;
  const threadKey = scopedThreadKey(props.threadRef.environmentId, props.threadRef.threadId);
  return (
    <View className="gap-2">
      <Text className="font-weave-bold text-2xs text-foreground-muted">Sent</Text>
      {props.notes.map((entry) => (
        <SentNote
          key={entry.messageId}
          entry={entry}
          // A message that never went out is not in the feed, so there is nothing to show.
          onShow={
            entry.delivery === "unsent"
              ? null
              : () => requestThreadMessageJump(threadKey, entry.messageId)
          }
        />
      ))}
    </View>
  );
}

function SentNote(props: {
  readonly entry: ThreadQuestionSentNote;
  readonly onShow: (() => void) | null;
}) {
  const { entry } = props;
  // Tapping shows the whole note and the exact time, which have no hover on a phone.
  const [expanded, setExpanded] = useState(false);
  return (
    <View className="gap-1 rounded-2xl border border-border px-3 py-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityHint={expanded ? "Shows less" : "Shows the whole note and when you sent it"}
        onPress={() => setExpanded((current) => !current)}
        className="gap-1 active:opacity-70"
      >
        <Text
          numberOfLines={expanded ? undefined : 2}
          className="font-sans text-sm text-foreground-secondary"
        >
          {entry.note}
        </Text>
        <Text className="font-sans text-xs text-foreground-muted">
          {DELIVERY[entry.delivery]} ·{" "}
          {expanded ? new Date(entry.sentAt).toLocaleString() : `${relativeTime(entry.sentAt)} ago`}
        </Text>
      </Pressable>
      {props.onShow === null ? null : (
        <View className="flex-row">
          <Button label="Show message" size="compact" onPress={props.onShow} />
        </View>
      )}
    </View>
  );
}

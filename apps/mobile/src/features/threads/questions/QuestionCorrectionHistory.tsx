import { questionAnswerLine } from "@weave/client-runtime/state/thread-question-card";
import type { QuestionCorrectionChain } from "@weave/client-runtime/state/thread-questions";
import type { MessageId } from "@weave/contracts";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { scopedThreadKey } from "../../../lib/scopedEntities";
import type { QuestionThreadRef } from "../../../state/thread-questions";
import { requestThreadMessageJump } from "../threadMessageJump";

export function QuestionCorrectionHistory({
  correction,
  threadRef,
  onRevealSource,
}: {
  readonly correction: QuestionCorrectionChain;
  readonly threadRef: QuestionThreadRef;
  readonly onRevealSource: (() => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const source = (
    label: string,
    messageId: MessageId | undefined,
    hasAttachments: boolean | undefined,
  ) =>
    messageId === undefined ? null : (
      <>
        <Button
          label={label}
          size="compact"
          onPress={() => {
            onRevealSource?.();
            requestThreadMessageJump(
              scopedThreadKey(threadRef.environmentId, threadRef.threadId),
              messageId,
            );
          }}
        />
        {hasAttachments === true ? (
          <Text className="text-xs text-foreground-muted">
            Source includes attachments or context
          </Text>
        ) : null}
      </>
    );
  const { latest, prior } = correction;
  const latestLabel = latest.answeredBy === "user" ? "Show your answer" : "Show source message";
  const latestSource = latest.settledFromMessageId ?? latest.sentInMessageId;
  return (
    <View className="items-start gap-2">
      {latest.state === "answered" && latestSource !== undefined
        ? source(latestLabel, latestSource, latest.correctionSourceHasAttachments)
        : null}
      <Button
        label={expanded ? "Hide answer history" : "Show answer history"}
        size="compact"
        onPress={() => setExpanded((current) => !current)}
      />
      {expanded
        ? prior.map((question, index) => (
            <View key={question.id} className="items-start gap-1">
              <Text className="font-weave-medium text-xs text-foreground-muted">
                {index === 0 ? "Original answer" : "Previous answer"} ·{" "}
                {question.answeredBy === "agent" ? "Recorded by the agent" : "Answered by you"}
              </Text>
              <Text selectable className="text-sm text-foreground">
                {questionAnswerLine(question)}
              </Text>
              {source(
                "Show source message",
                question.settledFromMessageId ?? question.sentInMessageId,
                question.correctionSourceHasAttachments,
              )}
            </View>
          ))
        : null}
    </View>
  );
}

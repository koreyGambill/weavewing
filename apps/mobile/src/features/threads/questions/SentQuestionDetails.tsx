import {
  sentAnswerChosenOptionIds,
  threadQuestionStatus,
} from "@weave/client-runtime/state/thread-questions";
import type { ArtifactAnswerContextRecord, WaitingItemContextRecord } from "@weave/contracts";
import type { ReactNode } from "react";
import { View } from "react-native";

import { ContextField } from "../../../components/ContextField";
import { AppText as Text } from "../../../components/ui/AppText";
import { useSentQuestionsWorkspace, type QuestionThreadRef } from "../../../state/thread-questions";
import { QuestionText } from "../PendingUserInputCard";
import { OptionRow, StatusBadge } from "./ThreadQuestionCard";

/**
 * The question a sent answer or Discuss reference is about, read-only, as its card showed it:
 * kind and current status, prompt, details and every option, with the options the message chose
 * marked, then the note it carried. Shows `fallback`, what the record itself holds, while the
 * question is loading or once it is gone.
 */
export function SentQuestionDetails(props: {
  readonly threadRef: QuestionThreadRef;
  /** The message that sent the reference, so its own answer is told from a later one. */
  readonly messageId: string | undefined;
  readonly questionId: string;
  readonly record: ArtifactAnswerContextRecord | WaitingItemContextRecord;
  readonly fallback: ReactNode;
}) {
  const { workspace } = useSentQuestionsWorkspace(props.threadRef);
  const question = workspace?.questions.find((entry) => entry.id === props.questionId);
  if (question === undefined) return props.fallback;
  const record = props.record;
  const chosen =
    record.kind === "artifact-answer"
      ? sentAnswerChosenOptionIds(question, {
          ...(props.messageId === undefined ? {} : { messageId: props.messageId }),
          answerRevision: record.answerRevision,
          choice: record.choice,
        })
      : [];
  // A choice that marks no option, such as labels that read two ways, still says what was sent.
  const unmatchedChoice =
    record.kind === "artifact-answer" && chosen.length === 0 ? record.choice.trim() : "";
  const note = record.note?.trim() ?? "";
  return (
    <View className="gap-3">
      <View className="flex-row flex-wrap items-center gap-2">
        <Text className="font-weave-bold text-sm text-foreground-muted">
          {question.id} · {question.kind === "task" ? "Task" : "Question"}
        </Text>
        {question.state === "replaced" && question.replacedBy !== null ? (
          <Text className="text-sm text-foreground-muted">Replaced by {question.replacedBy}</Text>
        ) : (
          <StatusBadge status={threadQuestionStatus(question, undefined)} />
        )}
      </View>
      <Text selectable className="font-weave-bold text-base text-foreground">
        {question.prompt}
      </Text>
      {question.details ? (
        <QuestionText
          markdown={question.details}
          environmentId={props.threadRef.environmentId}
          threadId={props.threadRef.threadId}
          workspaceRoot={null}
          setDirection={undefined}
          preserveSoftBreaks
        />
      ) : null}
      {question.options.length > 0 ? (
        <View className="gap-2">
          {question.options.map((option) => (
            <OptionRow
              key={option.id}
              label={option.label}
              description={option.description}
              recommended={question.recommendedOptionIds.includes(option.id)}
              selected={chosen.includes(option.id)}
              multiSelect={question.multiSelect}
              disabled
            />
          ))}
        </View>
      ) : null}
      <ContextField label="Answer" value={unmatchedChoice} />
      <ContextField label="Note" value={note} />
    </View>
  );
}

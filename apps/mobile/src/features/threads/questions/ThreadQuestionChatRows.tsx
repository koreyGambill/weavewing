import { threadQuestionStatus } from "@weave/client-runtime/state/thread-questions";
import {
  threadQuestionAnswerable,
  threadQuestionRefLabel,
  threadQuestionTitle,
  type ThreadQuestion,
} from "@weave/contracts";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import {
  useThreadQuestionsWorkspace,
  useWaitingCardsEnabled,
  type QuestionThreadRef,
} from "../../../state/thread-questions";
import { QuestionFollowUpButton } from "../ThreadFollowUps";
import { questionIndex } from "./questionIndex";
import { useQuestionsInComposer } from "./questionComposer";
import { QuestionOptions, StatusBadge, ThreadQuestionCard } from "./ThreadQuestionCard";

/**
 * The questions one `question_ask` or `design_ask` call created, where the agent asked them: one
 * line each with its state, which expands to the options and the saved answer, read-only, with
 * its bookmark and to-do, and offers Answer to open the answer queue at it. Shows the call's own tool row while waiting
 * cards are off or the questions are not loaded.
 */
export function ThreadQuestionChatRows(props: {
  readonly threadRef: QuestionThreadRef;
  readonly questionIds: ReadonlyArray<string>;
  readonly workspaceRoot?: string | null;
  readonly renderToolRow: () => ReactNode;
  readonly onOpenQuestion: ((questionId: string) => void) | undefined;
}) {
  const cardsOn = useWaitingCardsEnabled(props.threadRef.environmentId) === true;
  const { workspace } = useThreadQuestionsWorkspace(props.threadRef);
  const inComposer = useQuestionsInComposer(props.threadRef);
  if (!cardsOn || workspace == null) return props.renderToolRow();
  const { byId, corrections } = questionIndex(workspace.questions);
  const questions = props.questionIds.flatMap((id) => byId.get(id) ?? []);
  if (questions.length === 0) return props.renderToolRow();
  const visible = questions.filter((question) => {
    const correction = corrections.get(question.id);
    return correction === undefined || correction.prior[0]?.id === question.id;
  });
  if (visible.length === 0) return null;
  return (
    <View className="gap-1.5 py-1">
      {visible.map((question) =>
        corrections.has(question.id) ? (
          <ThreadQuestionCard
            key={question.id}
            questionId={question.id}
            threadRef={props.threadRef}
            workspaceRoot={props.workspaceRoot ?? null}
          />
        ) : (
          <QuestionChatRow
            key={question.id}
            threadRef={props.threadRef}
            question={question}
            inComposer={inComposer.get(question.id)}
            onOpen={props.onOpenQuestion}
          />
        ),
      )}
    </View>
  );
}

function QuestionChatRow(props: {
  readonly threadRef: QuestionThreadRef;
  readonly question: ThreadQuestion;
  readonly inComposer: "answer" | "discuss" | undefined;
  readonly onOpen: ((questionId: string) => void) | undefined;
}) {
  const { question } = props;
  const [expanded, setExpanded] = useState(false);
  const status = threadQuestionStatus(question, props.inComposer);
  const chosen = question.answer?.chosenOptionIds ?? [];
  const note = question.answer?.notes.trim() ?? "";
  const answerable = threadQuestionAnswerable(question) && question.sentInMessageId === undefined;
  return (
    <View className="rounded-2xl border border-border bg-card-alt">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${question.id}: ${question.prompt}`}
        accessibilityHint={expanded ? "Hides the options" : "Shows the options and your answer"}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((current) => !current)}
        className="min-h-11 flex-row items-center gap-2 px-3.5 py-2 active:opacity-70"
      >
        <SymbolView
          name="questionmark.bubble"
          size={13}
          tintColorClassName="accent-foreground-muted"
        />
        <Text
          numberOfLines={expanded ? undefined : 2}
          className="min-w-0 flex-1 font-weave-medium text-sm text-foreground"
        >
          <Text className="font-weave-bold text-foreground-muted">
            {threadQuestionRefLabel(question)}{" "}
          </Text>
          {expanded ? question.prompt : threadQuestionTitle(question.prompt)}
        </Text>
        <StatusBadge status={status} />
        <SymbolView
          name={expanded ? "chevron.up" : "chevron.down"}
          size={11}
          tintColorClassName="accent-foreground-muted"
        />
      </Pressable>
      {expanded ? (
        <View className="gap-2 px-3.5 pb-3">
          <QuestionOptions
            environmentId={props.threadRef.environmentId}
            question={question}
            chosenOptionIds={chosen}
            disabled
            onToggle={() => {}}
          />
          {note ? (
            <Text selectable className="font-sans text-sm text-foreground-secondary">
              <Text className="text-foreground-muted">Note: </Text>
              {note}
            </Text>
          ) : null}
          <View className="flex-row flex-wrap items-center gap-3">
            {answerable && props.onOpen !== undefined ? (
              <Button
                label="Answer"
                accessibilityLabel={`Answer ${question.id}`}
                accessibilityHint="Opens the open questions, starting at this one"
                onPress={() => props.onOpen?.(question.id)}
              />
            ) : null}
            <QuestionFollowUpButton {...props.threadRef} questionId={question.id} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

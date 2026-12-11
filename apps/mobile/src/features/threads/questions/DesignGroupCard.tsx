import { useAtomValue } from "@effect/atom-react";
import { designStartIndex, designStep } from "@weave/client-runtime/design-groups";
import { threadQuestionHasDraft } from "@weave/client-runtime/state/thread-questions";
import {
  threadQuestionAnswerable,
  type ThreadDesignGroup,
  type ThreadQuestion,
  type ThreadWorkspace,
} from "@weave/contracts";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { scopedThreadKey } from "../../../lib/scopedEntities";
import { threadQuestionDraft, type QuestionThreadRef } from "../../../state/thread-questions";
import { composerDraftsLoadedAtom } from "../../../state/use-composer-drafts";
import { QuestionText } from "../PendingUserInputCard";
import { useWaitingItemKeysInComposer } from "../waiting/waitingItemDiscuss";
import { designGroupAnswerRecords } from "./questionCard.logic";
import { addQuestionRecordsToComposer, useQuestionsInComposer } from "./questionComposer";
import { questionDraft } from "./questionDrafts";
import { ThreadQuestionCard } from "./ThreadQuestionCard";

/**
 * A design group's choices, one at a time with Previous and Next. Each choice is its own question
 * card, so a pick saves as that question's draft; Answer all puts every picked choice's answer in
 * the composer, and nothing goes to the agent until the user sends that message.
 */
export function DesignGroupCard(props: {
  readonly threadRef: QuestionThreadRef;
  readonly workspace: ThreadWorkspace;
  readonly group: ThreadDesignGroup;
  /** The group's current choices, in the order the agent asked them. */
  readonly questions: ReadonlyArray<ThreadQuestion>;
  readonly workspaceRoot: string | null;
  readonly composerActionsDisabled: boolean;
  /** Runs once answers or a discussion are in the composer, such as to close a sheet. */
  readonly onAddedToComposer?: () => void;
}) {
  const { threadRef, group, questions } = props;
  const [stepIndex, setStepIndex] = useState(() => designStartIndex(questions));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canAct = useAtomValue(threadQuestionDraft.permissionAtom(threadRef.environmentId));
  const draftsLoaded = useAtomValue(composerDraftsLoadedAtom);
  const inComposer = useQuestionsInComposer(threadRef);
  const discussing = useWaitingItemKeysInComposer(
    scopedThreadKey(threadRef.environmentId, threadRef.threadId),
    "question",
  );
  const step = designStep(questions.length, stepIndex);
  const current = questions[step.index];
  const waiting = questions.some(threadQuestionAnswerable);
  const toAdd = questions.some(
    (question) =>
      inComposer.get(question.id) !== "answer" &&
      (threadQuestionHasDraft(question) ||
        questionDraft(threadRef, question.id).pending() !== null),
  );

  const answerAll = async () => {
    setBusy(true);
    setError(null);
    // Picks and notes still waiting or in flight are part of what the user means to queue.
    const flushed = await Promise.all(
      questions.map((question) => questionDraft(threadRef, question.id).flush()),
    );
    setBusy(false);
    const records = designGroupAnswerRecords({
      threadId: threadRef.threadId,
      workspace: props.workspace,
      questionIds: questions.map((question) => question.id),
      flushed,
      discussing,
    });
    if (records === null) {
      setError(
        "An answer did not save, so nothing was added. Try again once the connection is back.",
      );
      return;
    }
    if (records.length === 0) return;
    addQuestionRecordsToComposer(threadRef, records);
    props.onAddedToComposer?.();
  };

  return (
    <View className="gap-3">
      <View className="gap-1 px-1">
        <Text selectable className="font-weave-bold text-base text-foreground">
          <Text className="text-foreground-muted">{group.id} </Text>
          {group.title}
        </Text>
        {group.summary.trim() ? (
          <QuestionText
            markdown={group.summary}
            environmentId={threadRef.environmentId}
            threadId={threadRef.threadId}
            workspaceRoot={props.workspaceRoot}
            setDirection={undefined}
            preserveSoftBreaks
          />
        ) : null}
      </View>
      {questions.length > 1 ? (
        <View className="flex-row items-center gap-2">
          <Button
            label="Previous"
            size="compact"
            accessibilityLabel="Previous choice"
            disabled={step.previous === null}
            onPress={() => step.previous !== null && setStepIndex(step.previous)}
          />
          <Text
            accessibilityLiveRegion="polite"
            className="flex-1 text-center font-sans text-sm tabular-nums text-foreground-muted"
          >
            Choice {step.label}
          </Text>
          <Button
            label="Next"
            size="compact"
            accessibilityLabel="Next choice"
            disabled={step.next === null}
            onPress={() => step.next !== null && setStepIndex(step.next)}
          />
        </View>
      ) : null}
      {current === undefined ? null : (
        <ThreadQuestionCard
          key={current.id}
          threadRef={threadRef}
          questionId={current.id}
          workspaceRoot={props.workspaceRoot}
          composerActionsDisabled={props.composerActionsDisabled}
          {...(props.onAddedToComposer === undefined
            ? {}
            : { onAddedToComposer: props.onAddedToComposer })}
        />
      )}
      {waiting ? (
        <Button
          label="Answer all"
          accessibilityLabel={`Answer ${group.id}`}
          accessibilityHint="Adds your picks for every choice to your next message"
          tone={toAdd && !busy ? "primary" : "secondary"}
          fullWidth
          loading={busy}
          disabled={!canAct || !draftsLoaded || props.composerActionsDisabled || busy || !toAdd}
          onPress={() => void answerAll()}
        />
      ) : null}
      {error === null ? null : (
        <Notice
          tone="danger"
          message={error}
          dismissLabel="Dismiss error"
          onDismiss={() => setError(null)}
        />
      )}
    </View>
  );
}

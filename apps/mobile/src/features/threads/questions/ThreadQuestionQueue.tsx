import {
  threadQuestionRefLabel,
  type ThreadQuestion,
  type ThreadWorkspace,
} from "@weave/contracts";
import { useState, type ReactNode } from "react";
import { Keyboard, Pressable, ScrollView, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { useBarOverlap } from "../../../components/ui/useBarInset";
import { cn } from "../../../lib/cn";
import {
  useThreadQuestionsWorkspace,
  type QuestionThreadRef,
} from "../../../state/thread-questions";
import { closedQuestionOutcome } from "./questionCard.logic";
import {
  questionAnswersInComposer,
  removeQuestionRecordFromComposer,
  syncQuestionRecordsInComposer,
  useQuestionsInComposer,
} from "./questionComposer";
import { questionDraft } from "./questionDrafts";
import {
  adjacentQueueStep,
  nextQueuedQuestion,
  questionQueueOrder,
  questionQueueProgress,
  questionQueueSteps,
  questionReviewAnswers,
  questionWaitsInQueue,
  type QueueStep,
} from "./questionQueue.logic";
import { QuestionQueueSwipe } from "./QuestionQueueSwipe";
import { ThreadQuestionCard } from "./ThreadQuestionCard";

// Past this many, dots stop telling positions apart; the "2 of 5" count still does.
const MAX_DOTS = 12;

const DOT_TONES: Record<NonNullable<QueueStep["kind"]> | "set-aside", string> = {
  open: "bg-border",
  "in-message": "bg-adaptive-sky-600-400",
  sent: "bg-adaptive-amber-700-400",
  "set-aside": "bg-border",
};

/**
 * The thread's open questions one at a time: Add · next puts the answer in the message draft and
 * moves on, Skip leaves it open, and a review after the last sends the draft once. Previous, Next
 * and a sideways swipe only move between neighbouring questions. Dismissed and deferred questions
 * stay out; the count row at the top opens them. The review also lists answers the message holds
 * for deferred or agent-withdrawn questions added from there.
 */
export function ThreadQuestionQueue(props: {
  readonly threadRef: QuestionThreadRef;
  readonly workspaceRoot: string | null;
  readonly composerActionsDisabled: boolean;
  /** The question to open on, such as a row the user tapped; the first open one otherwise. */
  readonly startQuestionId?: string;
  /** Sends the message draft as the composer would; resolves why it did not, or null once sent. */
  readonly onSend: () => Promise<string | null>;
  readonly onSent: () => void;
  /** Opens the questions the queue leaves out, such as a list of every question. */
  readonly onShowOthers: () => void;
  /** A way back to where the queue was opened from, shown at its top. */
  readonly back?: { readonly label: string; readonly onPress: () => void };
}) {
  const insets = useSafeAreaInsets();
  // The sheet's glass bar floats over the fixed header, which no scroll view insets for.
  const barOverlap = useBarOverlap();
  const { workspace, error } = useThreadQuestionsWorkspace(props.threadRef);
  const questions = workspace?.questions ?? [];
  const inComposer = useQuestionsInComposer(props.threadRef);
  const waiting = new Set(
    questions.flatMap((question) => (questionWaitsInQueue(question) ? [question.id] : [])),
  );
  // Every question that waited while the queue was open keeps its place once another device
  // answers, defers or dismisses it, so positions and counts hold still.
  const [seen, setSeen] = useState<ReadonlySet<string>>(
    () => new Set(props.startQuestionId === undefined ? [] : [props.startQuestionId]),
  );
  const unseen = [...waiting].filter((id) => !seen.has(id));
  if (unseen.length > 0) setSeen(new Set([...seen, ...unseen]));
  // Null picks the first open question without an answer in the message, which then stays shown.
  const [at, setAt] = useState<string | "review" | null>(props.startQuestionId ?? null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const order = questionQueueOrder(questions, seen);
  const answered = new Set(
    [...inComposer].flatMap(([id, kind]) => (kind === "answer" ? [id] : [])),
  );
  // A question that left the workspace, such as after a refresh, falls back to the next open one.
  const atQuestion = at !== null && at !== "review" && questions.some((entry) => entry.id === at);
  const currentId =
    at === "review" ? null : atQuestion ? at : nextQueuedQuestion(order, waiting, answered, null);
  if (at === null && currentId !== null) setAt(currentId);
  const current = questions.find((question) => question.id === currentId);
  const others = questions.length - waiting.size;
  const steps = questionQueueSteps(questions, order, answered, current?.id ?? null);
  const stepIds = steps.map((step) => step.id);
  const progress = questionQueueProgress(steps);
  const here = current?.id ?? "review";
  const previousStep = adjacentQueueStep(stepIds, here, "previous");
  const nextStep = adjacentQueueStep(stepIds, here, "next");

  const next = (fromId: string) =>
    setAt(nextQueuedQuestion(order, waiting, answered, fromId) ?? "review");
  // Only moves: whatever the question held, chosen, typed or in the message, stays as it was.
  const goTo = (target: string | "review" | null) => {
    if (target === null || sending) return;
    Keyboard.dismiss();
    setAt(target);
  };
  const swipe = (direction: "previous" | "next") =>
    goTo(direction === "previous" ? previousStep : nextStep);

  const backLink =
    props.back === undefined ? null : (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Back to ${props.back.label}`}
        onPress={props.back.onPress}
        className="min-h-11 max-w-full flex-row items-center gap-1.5 rounded-xl px-2 active:bg-subtle"
      >
        <SymbolView name="chevron.left" size={13} tintColorClassName="accent-primary-text" />
        <Text className="shrink font-weave-medium text-sm text-primary-text">
          {props.back.label}
        </Text>
      </Pressable>
    );
  const othersRow =
    others === 0 ? null : (
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Lists every question of the thread"
        onPress={props.onShowOthers}
        className="min-h-11 max-w-full flex-row items-center gap-1 rounded-xl px-2 active:bg-subtle"
      >
        <Text className="shrink font-weave-medium text-sm text-primary-text">
          Answered and deferred ({others})
        </Text>
        <SymbolView name="chevron.right" size={11} tintColorClassName="accent-primary-text" />
      </Pressable>
    );
  const progressParts = [
    progress.inMessage === 0 ? null : `${progress.inMessage} in message`,
    progress.open === 0 ? null : `${progress.open} open`,
    progress.sent === 0 ? null : `${progress.sent} sent`,
  ].filter((part) => part !== null);
  const position = current === undefined ? -1 : stepIds.indexOf(current.id);
  const title =
    current === undefined
      ? "Review"
      : position === -1
        ? null
        : `${position + 1} of ${stepIds.length}`;
  const header = (
    <View
      className="gap-1 border-b border-border bg-sheet px-2 pb-2"
      style={{ paddingTop: barOverlap + 4 }}
    >
      {backLink === null && othersRow === null ? null : (
        <View className="flex-row flex-wrap items-center justify-between gap-x-2">
          {backLink ?? <View />}
          {othersRow}
        </View>
      )}
      <View className="flex-row items-center gap-1">
        <StepButton
          symbol="chevron.left"
          label="Previous question"
          disabled={previousStep === null || sending}
          onPress={() => goTo(previousStep)}
        />
        <View
          accessible
          accessibilityRole="header"
          accessibilityLabel={[title, progressParts.join(", ")].filter(Boolean).join(". ")}
          className="min-w-0 flex-1 items-center gap-1"
        >
          {title === null ? null : (
            <Text className="font-weave-bold text-sm tabular-nums text-foreground">{title}</Text>
          )}
          {progressParts.length === 0 ? null : (
            <Text className="text-center font-sans text-xs tabular-nums text-foreground-muted">
              {progressParts.join(" · ")}
            </Text>
          )}
          {steps.length > 1 && steps.length <= MAX_DOTS ? (
            <View className="flex-row justify-center gap-1.5">
              {steps.map((step) => (
                <View
                  key={step.id}
                  className={cn(
                    "h-1.5 rounded-full",
                    step.id === current?.id ? "w-3 bg-primary" : "w-1.5",
                    step.id === current?.id ? null : DOT_TONES[step.kind ?? "set-aside"],
                  )}
                />
              ))}
            </View>
          ) : null}
        </View>
        <StepButton
          symbol="chevron.right"
          label={nextStep === "review" ? "Review answers" : "Next question"}
          disabled={nextStep === null || sending}
          onPress={() => goTo(nextStep)}
        />
      </View>
    </View>
  );

  if (current !== undefined) {
    const frame = (body: ReactNode, footer: ReactNode) => (
      <View className="flex-1">
        {header}
        {/* The footer rides above the keyboard with the body. The scroll view adds no keyboard
            inset of its own, or the two offsets would stack. */}
        <KeyboardAvoidingView automaticOffset behavior="padding" className="flex-1">
          <QuestionQueueSwipe enabled onSwipe={swipe}>
            <ScrollView
              className="flex-1"
              contentInsetAdjustmentBehavior="never"
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ gap: 12, paddingHorizontal: 16, paddingVertical: 12 }}
            >
              {body}
            </ScrollView>
          </QuestionQueueSwipe>
          <View
            className="flex-row gap-2 border-t border-border px-4 pt-3"
            style={{ paddingBottom: Math.max(12, insets.bottom) }}
          >
            {footer}
          </View>
        </KeyboardAvoidingView>
      </View>
    );
    // A question sent or answered elsewhere shows its outcome; the queue only moves on from it.
    if (closedQuestionOutcome(current) !== null)
      return frame(
        <ThreadQuestionCard
          key={current.id}
          threadRef={props.threadRef}
          questionId={current.id}
          workspaceRoot={props.workspaceRoot}
          composerActionsDisabled={props.composerActionsDisabled}
        />,
        <View className="flex-1">
          <Button
            fullWidth
            tone="primary"
            label={nextStep === "review" ? "Review" : "Next"}
            disabled={nextStep === null}
            onPress={() => goTo(nextStep)}
          />
        </View>,
      );
    const skip = (
      <View className="flex-1">
        <Button
          fullWidth
          label="Skip"
          accessibilityHint="Leaves this question open and shows the next one"
          onPress={() => next(current.id)}
        />
      </View>
    );
    return (
      <ThreadQuestionCard
        // A fresh card per question; its draft lives in the shared saver, so leaving it loses nothing.
        key={current.id}
        threadRef={props.threadRef}
        questionId={current.id}
        workspaceRoot={props.workspaceRoot}
        composerActionsDisabled={props.composerActionsDisabled}
        onAddedToComposer={() => next(current.id)}
        onSetAside={() => {
          // Set aside means it is not answered now, so its answer leaves the message too.
          removeQuestionRecordFromComposer(props.threadRef, current.id);
          next(current.id);
        }}
        renderFrame={(body, actions) =>
          frame(
            <View className="gap-3">{body}</View>,
            <>
              <View className="flex-1">
                <Button
                  fullWidth
                  label="Defer"
                  accessibilityLabel={`Defer ${current.id}`}
                  accessibilityHint="Sets it aside; the agent may raise it again"
                  disabled={!actions.canDefer}
                  onPress={() => void actions.defer()}
                />
              </View>
              {skip}
              <View className="flex-1">
                <Button
                  fullWidth
                  tone="primary"
                  label={actions.inComposer ? "Update · next" : "Add · next"}
                  accessibilityLabel={`Answer ${current.id} and show the next question`}
                  accessibilityHint="Adds the answer to your next message"
                  disabled={!actions.canAnswer}
                  onPress={() => void actions.answer()}
                />
              </View>
            </>,
          )
        }
      />
    );
  }

  if (workspace == null)
    return (
      <Text className="px-5 pt-3 font-sans text-sm text-foreground-secondary">
        {error === null ? "Loading…" : `Could not load questions: ${error}`}
      </Text>
    );

  const answers = questionReviewAnswers(questions, seen, answered);
  const listed = answers.map((question) => question.id);
  const skipped = order.filter((id) => waiting.has(id) && !answered.has(id)).length;
  // The message carries what the review lists: edits still saving land first, a failed save
  // stops the send, answers the review leaves out leave the message, and a message that no
  // longer matches the review once saved stops the send so the user reviews it again.
  const settleAnswers = async (): Promise<string | null> => {
    for (const id of answered) {
      if (!listed.includes(id)) removeQuestionRecordFromComposer(props.threadRef, id);
    }
    const flushed = await Promise.all(
      answers.map((question) => questionDraft(props.threadRef, question.id).flush()),
    );
    const failed = answers.find((_, index) => flushed[index] === null);
    if (failed !== undefined)
      return `${failed.id}'s answer did not save. Try again once the connection is back.`;
    const newest = flushed.reduce<Pick<ThreadWorkspace, "revision" | "questions">>(
      (latest, flush) =>
        flush?.saved != null && flush.saved.revision > latest.revision ? flush.saved : latest,
      workspace,
    );
    syncQuestionRecordsInComposer(props.threadRef, newest);
    const held = questionAnswersInComposer(props.threadRef);
    const now = questionReviewAnswers(newest.questions, seen, held).map((question) => question.id);
    return held.size === listed.length && now.join("\n") === listed.join("\n")
      ? null
      : "Your questions changed while the answers saved. Check them and send again.";
  };
  const send = async () => {
    setSending(true);
    setSendError(null);
    const refusal = (await settleAnswers()) ?? (await props.onSend());
    setSending(false);
    if (refusal === null) props.onSent();
    else setSendError(refusal);
  };
  return (
    <View className="flex-1">
      {header}
      <QuestionQueueSwipe enabled={!sending} onSwipe={swipe}>
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="never"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            gap: 12,
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: Math.max(20, insets.bottom),
          }}
        >
          <Text
            accessibilityRole="header"
            className="px-1 font-weave-bold text-base text-foreground"
          >
            {answers.length === 0 ? "Nothing to send yet" : "Ready to send"}
          </Text>
          {answers.map((question) => (
            <AnswerSummary key={question.id} threadRef={props.threadRef} question={question} />
          ))}
          {answers.length === 0 ? (
            <Text className="px-1 font-sans text-sm text-foreground-secondary">
              {waiting.size === 0
                ? "No questions are waiting on you."
                : "Answer a question to add it to your message."}
            </Text>
          ) : null}
          {skipped > 0 ? (
            <View className="flex-row items-center gap-2 px-1">
              <Text className="flex-1 font-sans text-sm text-foreground-secondary">
                {skipped === 1 ? "1 question is" : `${skipped} questions are`} still open.
              </Text>
              <Button label="Answer" disabled={sending} onPress={() => setAt(null)} />
            </View>
          ) : null}
          {sendError === null ? null : (
            <Notice
              tone="danger"
              message={`${sendError} Your answers stay in the message.`}
              dismissLabel="Dismiss error"
              onDismiss={() => setSendError(null)}
            />
          )}
          {answers.length === 0 ? null : (
            <Button
              fullWidth
              tone="primary"
              label={answers.length === 1 ? "Send 1 answer" : `Send ${answers.length} answers`}
              accessibilityHint="Sends your message with these answers and returns to the thread"
              loading={sending}
              disabled={sending}
              onPress={() => void send()}
            />
          )}
        </ScrollView>
      </QuestionQueueSwipe>
    </View>
  );
}

/** A previous or next control in the fixed header, kept in place when it cannot move. */
function StepButton(props: {
  readonly symbol: "chevron.left" | "chevron.right";
  readonly label: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(
        "min-h-11 min-w-11 items-center justify-center rounded-xl active:bg-subtle",
        props.disabled && "opacity-40",
      )}
    >
      <SymbolView name={props.symbol} size={15} tintColorClassName="accent-primary-text" />
    </Pressable>
  );
}

function AnswerSummary(props: {
  readonly threadRef: QuestionThreadRef;
  readonly question: ThreadQuestion;
}) {
  const { question } = props;
  // An edit still saving is what the user means to send, so it shows over the stored answer.
  const answer = questionDraft(props.threadRef, question.id).pending() ?? question.answer;
  const chosen = question.options
    .filter((option) => answer?.chosenOptionIds.includes(option.id) === true)
    .map((option) => option.label)
    .join(", ");
  const note = answer?.notes.trim() ?? "";
  return (
    <View className="gap-1 rounded-2xl border border-border bg-card-alt px-3.5 py-3">
      <Text className="font-weave-medium text-sm text-foreground">
        <Text className="font-weave-bold text-foreground-muted">
          {threadQuestionRefLabel(question)}{" "}
        </Text>
        {question.prompt}
      </Text>
      {chosen ? (
        <Text className="font-sans text-sm text-foreground-secondary">{chosen}</Text>
      ) : null}
      {note ? <Text className="font-sans text-sm text-foreground-muted">{note}</Text> : null}
    </View>
  );
}

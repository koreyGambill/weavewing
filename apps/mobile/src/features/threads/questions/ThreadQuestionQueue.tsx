import {
  currentThreadQuestions,
  questionCorrectionChains,
} from "@weave/client-runtime/state/thread-questions";
import {
  threadQuestionRefLabel,
  type ThreadQuestion,
  type ThreadWorkspace,
} from "@weave/contracts";
import { useState, type ReactNode } from "react";
import { Keyboard, Pressable, ScrollView, View } from "react-native";
import { KeyboardAvoidingView, KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { useBarOverlap } from "../../../components/ui/useBarInset";
import { useLargeText } from "../../../components/ui/useLargeText";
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
} from "./questionQueue.logic";
import { QuestionQueueSwipe } from "./QuestionQueueSwipe";
import { ThreadQuestionCard } from "./ThreadQuestionCard";

/**
 * One question at a time, with its note and Snooze, Dismiss and Add to message pinned below it.
 * Once its answer is in the message, Cancel and Send stand there instead. Only swipes and the
 * arrows move between questions; adding, editing, snoozing or dismissing keeps the question shown.
 * Review also includes answers added from All questions.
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
  readonly onRevealCorrectionSource?: () => void;
  /** The chat the questions are from, for a place that does not already show it. */
  readonly threadTitle?: string;
  /** Opens the questions the queue leaves out, such as a list of every question. */
  readonly onShowOthers?: () => void;
}) {
  const insets = useSafeAreaInsets();
  // The sheet's glass bar floats over the fixed header, which no scroll view insets for.
  const barOverlap = useBarOverlap();
  const largeText = useLargeText();
  const { workspace, error } = useThreadQuestionsWorkspace(props.threadRef);
  const records = workspace?.questions ?? [];
  const questions = currentThreadQuestions(records);
  const corrections = questionCorrectionChains(records);
  const inComposer = useQuestionsInComposer(props.threadRef);
  const waiting = new Set(
    questions.flatMap((question) => (questionWaitsInQueue(question) ? [question.id] : [])),
  );
  // Every question that waited while the queue was open keeps its place once another device
  // answers, defers or dismisses it, so positions and counts hold still.
  const [seenVersions, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const seen = new Set([...seenVersions].map((id) => corrections.get(id)?.latest.id ?? id));
  const unseen = [...waiting].filter((id) => !seen.has(id));
  if (unseen.length > 0) setSeen(new Set([...seen, ...unseen]));
  // Null picks the first open question without an answer in the message, which then stays shown.
  const [at, setAt] = useState<string | "review" | null>(props.startQuestionId ?? null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const answered = new Set(
    [...inComposer].flatMap(([id, kind]) => (kind === "answer" ? [id] : [])),
  );
  // A question that left the workspace, such as after a refresh, falls back to the next open one.
  const selectedId = at === null ? null : (corrections.get(at)?.latest.id ?? at);
  const atQuestion = selectedId !== null && questions.some((entry) => entry.id === selectedId);
  const order = questionQueueOrder(questions, atQuestion ? new Set([...seen, selectedId]) : seen);
  const currentId =
    at === "review"
      ? null
      : atQuestion
        ? selectedId
        : nextQueuedQuestion(order, waiting, answered, null);
  if (at === null && workspace != null) setAt(currentId ?? "review");
  const current = questions.find((question) => question.id === currentId);
  const others = questions.length - waiting.size;
  const steps = questionQueueSteps(questions, order, answered, current?.id ?? null);
  const stepIds = steps.map((step) => step.id);
  const progress = questionQueueProgress(steps);
  const here = current?.id ?? "review";
  const previousStep = adjacentQueueStep(stepIds, here, "previous");
  const nextStep = adjacentQueueStep(stepIds, here, "next");

  // Only moves: whatever the question held, chosen, typed or in the message, stays as it was.
  const goTo = (target: string | "review" | null) => {
    if (target === null || sending) return;
    Keyboard.dismiss();
    setSendError(null);
    setAt(target);
  };
  const swipe = (direction: "previous" | "next") =>
    goTo(direction === "previous" ? previousStep : nextStep);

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
  const chatName =
    props.threadTitle === undefined ? null : (
      <Text className="font-sans text-sm text-foreground-secondary" numberOfLines={2}>
        {props.threadTitle}
      </Text>
    );
  const header = (
    <View className="border-b border-border bg-sheet" style={{ paddingTop: barOverlap }}>
      {largeText || chatName === null ? null : <View className="px-4 pt-1">{chatName}</View>}
      <View className="flex-row items-center px-2">
        {props.onShowOthers !== undefined && others > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Answered and deferred (${others})`}
            accessibilityHint="Shows the list of questions"
            onPress={props.onShowOthers}
            disabled={sending}
            className="min-h-11 min-w-11 items-center justify-center rounded-xl active:bg-subtle"
          >
            <SymbolView name="list.number" size={18} tintColorClassName="accent-primary-text" />
          </Pressable>
        ) : null}
        <View
          accessible
          accessibilityRole="header"
          accessibilityLabel={[title, progressParts.join(", ")].filter(Boolean).join(". ")}
          className="min-w-0 flex-1 flex-row flex-wrap items-center gap-x-2 px-1 py-1"
        >
          {title === null ? null : (
            <Text className="font-weave-bold text-sm tabular-nums text-foreground">{title}</Text>
          )}
          {progressParts.length > 0 ? (
            <Text className="font-sans text-xs tabular-nums text-foreground-muted">
              {progressParts.join(" · ")}
            </Text>
          ) : null}
        </View>
        <StepButton
          symbol="chevron.left"
          label="Previous question"
          disabled={previousStep === null || sending}
          onPress={() => goTo(previousStep)}
        />
        <StepButton
          symbol="chevron.right"
          label={nextStep === "review" ? "Review answers" : "Next question"}
          disabled={nextStep === null || sending}
          onPress={() => goTo(nextStep)}
        />
      </View>
    </View>
  );

  if (workspace == null)
    return (
      <Text
        className="px-5 font-sans text-sm text-foreground-secondary"
        style={{ paddingTop: barOverlap + 12 }}
      >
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
      return `${threadQuestionRefLabel(corrections.get(failed.id)?.prior[0] ?? failed)}'s answer did not save. Try again once the connection is back.`;
    const newest = flushed.reduce<Pick<ThreadWorkspace, "revision" | "questions">>(
      (latest, flush) =>
        flush?.saved != null && flush.saved.revision > latest.revision ? flush.saved : latest,
      workspace,
    );
    syncQuestionRecordsInComposer(props.threadRef, newest);
    const held = questionAnswersInComposer(props.threadRef);
    const now = questionReviewAnswers(currentThreadQuestions(newest.questions), seen, held).map(
      (question) => question.id,
    );
    return held.size === listed.length && now.join("\n") === listed.join("\n")
      ? null
      : "Your questions changed while the answers saved. Check them and send again.";
  };
  const send = async () => {
    Keyboard.dismiss();
    setSending(true);
    setSendError(null);
    const refusal = (await settleAnswers()) ?? (await props.onSend());
    setSending(false);
    if (refusal === null) props.onSent();
    else setSendError(refusal);
  };
  const sendLabel = answers.length === 1 ? "Send 1 answer" : `Send ${answers.length} answers`;
  const sendErrorNotice =
    sendError === null ? null : (
      <Notice
        tone="danger"
        message={`${sendError} Your answers stay in the message.`}
        dismissLabel="Dismiss error"
        onDismiss={() => setSendError(null)}
      />
    );

  if (current !== undefined) {
    // Large text would leave the chat name and a pinned footer most of the screen, so there both
    // scroll with the body.
    // There the note can also sit where the keyboard opens, so the scroll view brings it up.
    const QuestionScrollView = largeText ? KeyboardAwareScrollView : ScrollView;
    const frame = (body: ReactNode, footer: ReactNode | null) => (
      <View className="flex-1">
        {header}
        {/* The footer rides above the keyboard with the body. The scroll view adds no keyboard
            inset of its own, or the two offsets would stack. */}
        <KeyboardAvoidingView
          enabled={!largeText}
          automaticOffset
          behavior="padding"
          className="flex-1"
        >
          <QuestionQueueSwipe enabled onSwipe={swipe}>
            <QuestionScrollView
              className="flex-1"
              contentInsetAdjustmentBehavior="never"
              keyboardShouldPersistTaps="always"
              keyboardDismissMode="interactive"
              contentContainerStyle={{
                gap: 12,
                paddingHorizontal: 16,
                paddingTop: 12,
                paddingBottom: footer === null || largeText ? Math.max(12, insets.bottom) : 12,
              }}
            >
              {largeText ? chatName : null}
              {body}
              {largeText ? footer : null}
            </QuestionScrollView>
          </QuestionQueueSwipe>
          {footer === null || largeText ? null : (
            <View
              className="border-t border-border px-4 pt-3"
              style={{ paddingBottom: Math.max(12, insets.bottom) }}
            >
              {footer}
            </View>
          )}
        </KeyboardAvoidingView>
      </View>
    );
    // A closed question shows its outcome and Reopen; the arrows and swipes move on from it.
    if (closedQuestionOutcome(current) !== null)
      return frame(
        <ThreadQuestionCard
          key={current.id}
          threadRef={props.threadRef}
          questionId={current.id}
          onRevealCorrectionSource={props.onRevealCorrectionSource}
          workspaceRoot={props.workspaceRoot}
          composerActionsDisabled={props.composerActionsDisabled}
        />,
        null,
      );
    return (
      <ThreadQuestionCard
        // A fresh card per question; its draft lives in the shared saver, so leaving it loses nothing.
        key={current.id}
        threadRef={props.threadRef}
        questionId={current.id}
        onRevealCorrectionSource={props.onRevealCorrectionSource}
        workspaceRoot={props.workspaceRoot}
        composerActionsDisabled={props.composerActionsDisabled}
        // Review leaves out a question set aside while the queue was open, so it is reopened first.
        addRequiresReopen={seen.has(current.id)}
        // Only what the review would list can go, so an answer it leaves out offers no Send.
        {...(listed.includes(current.id)
          ? { send: { label: sendLabel, sending, onSend: () => void send() } }
          : {})}
        renderFrame={(body, footer) =>
          frame(
            <View className="gap-3">{body}</View>,
            <View className="gap-2">
              {sendErrorNotice}
              {footer}
            </View>,
          )
        }
      />
    );
  }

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
            <AnswerSummary
              key={question.id}
              threadRef={props.threadRef}
              question={question}
              label={threadQuestionRefLabel(corrections.get(question.id)?.prior[0] ?? question)}
            />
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
          {sendErrorNotice}
          {answers.length === 0 ? null : (
            <Button
              fullWidth
              tone="primary"
              label={sendLabel}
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
  readonly label: string;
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
        <Text className="font-weave-bold text-foreground-muted">{props.label} </Text>
        {question.prompt}
      </Text>
      {chosen ? (
        <Text className="font-sans text-sm text-foreground-secondary">{chosen}</Text>
      ) : null}
      {note ? <Text className="font-sans text-sm text-foreground-muted">{note}</Text> : null}
    </View>
  );
}

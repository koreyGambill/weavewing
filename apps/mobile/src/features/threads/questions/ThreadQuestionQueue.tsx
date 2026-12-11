import { threadQuestionRefLabel, type ThreadQuestion } from "@weave/contracts";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { cn } from "../../../lib/cn";
import {
  useThreadQuestionsWorkspace,
  type QuestionThreadRef,
} from "../../../state/thread-questions";
import { useQuestionsInComposer } from "./questionComposer";
import {
  nextQueuedQuestion,
  questionQueueOrder,
  questionWaitsInQueue,
} from "./questionQueue.logic";
import { ThreadQuestionCard } from "./ThreadQuestionCard";

// Past this many, dots stop telling positions apart; the "2 of 5" count still does.
const MAX_DOTS = 12;

/**
 * The thread's open questions one at a time, for answering in a row: Add · next puts the answer in
 * the message draft and moves on, Skip leaves the question open, and after the last one a review
 * sends the draft once. Answered, dismissed and deferred questions stay out of the queue; the
 * count row at the top opens them.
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
  const { workspace, error } = useThreadQuestionsWorkspace(props.threadRef);
  const questions = workspace?.questions ?? [];
  const inComposer = useQuestionsInComposer(props.threadRef);
  const [visited, setVisited] = useState<ReadonlySet<string>>(
    () => new Set(props.startQuestionId === undefined ? [] : [props.startQuestionId]),
  );
  // Null follows the first open question without an answer in the message.
  const [at, setAt] = useState<string | "review" | null>(props.startQuestionId ?? null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const order = questionQueueOrder(questions, visited);
  const waiting = new Set(
    questions.flatMap((question) => (questionWaitsInQueue(question) ? [question.id] : [])),
  );
  const answered = new Set(
    [...inComposer].flatMap(([id, kind]) => (kind === "answer" ? [id] : [])),
  );
  const currentId =
    at === "review" ? null : (at ?? nextQueuedQuestion(order, waiting, answered, null));
  const current = questions.find((question) => question.id === currentId);
  const others = questions.length - waiting.size;

  const next = (fromId: string) => {
    setVisited((seen) => new Set(seen).add(fromId));
    setAt(nextQueuedQuestion(order, waiting, answered, fromId) ?? "review");
  };
  const backLink =
    props.back === undefined ? null : (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Back to ${props.back.label}`}
        onPress={props.back.onPress}
        className="min-h-11 flex-row items-center gap-1.5 self-start rounded-xl px-2 active:bg-subtle"
      >
        <SymbolView name="chevron.left" size={13} tintColorClassName="accent-primary-text" />
        <Text className="font-weave-medium text-sm text-primary-text">{props.back.label}</Text>
      </Pressable>
    );
  const othersRow =
    others === 0 ? null : (
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Lists every question of the thread"
        onPress={props.onShowOthers}
        className="min-h-11 flex-row items-center gap-1 self-end rounded-xl px-2 active:bg-subtle"
      >
        <Text className="font-weave-medium text-sm text-primary-text">
          Answered and deferred ({others})
        </Text>
        <SymbolView name="chevron.right" size={11} tintColorClassName="accent-primary-text" />
      </Pressable>
    );

  if (current !== undefined) {
    const position = order.indexOf(current.id);
    const frame = (body: ReactNode, footer: ReactNode) => (
      <View className="flex-1">
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ gap: 12, paddingHorizontal: 16, paddingVertical: 12 }}
        >
          {backLink}
          <View className="flex-row items-center gap-2">
            <Text className="flex-1 px-1 font-weave-medium text-sm tabular-nums text-foreground-muted">
              {position + 1} of {order.length}
            </Text>
            {othersRow}
          </View>
          {body}
        </ScrollView>
        <View
          className="gap-3 border-t border-border px-4 pt-3"
          style={{ paddingBottom: Math.max(12, insets.bottom) }}
        >
          {order.length > 1 && order.length <= MAX_DOTS ? (
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              className="flex-row justify-center gap-1.5"
            >
              {order.map((id) => (
                <View
                  key={id}
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    id === current.id
                      ? "bg-primary"
                      : answered.has(id)
                        ? "bg-primary/40"
                        : "bg-border",
                  )}
                />
              ))}
            </View>
          ) : null}
          <View className="flex-row gap-2">{footer}</View>
        </View>
      </View>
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
        // A fresh card per question, so one question's unsaved state never shows on the next.
        key={current.id}
        threadRef={props.threadRef}
        questionId={current.id}
        workspaceRoot={props.workspaceRoot}
        composerActionsDisabled={props.composerActionsDisabled}
        onAddedToComposer={() => next(current.id)}
        onSetAside={() => next(current.id)}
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

  const answers = order.flatMap((id) => {
    const question = questions.find((entry) => entry.id === id);
    return question !== undefined && answered.has(id) ? [question] : [];
  });
  const skipped = order.filter((id) => waiting.has(id) && !answered.has(id)).length;
  const send = async () => {
    setSending(true);
    setSendError(null);
    const refusal = await props.onSend();
    setSending(false);
    if (refusal === null) props.onSent();
    else setSendError(refusal);
  };
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{
        gap: 12,
        paddingHorizontal: 16,
        paddingTop: 12,
        paddingBottom: Math.max(20, insets.bottom),
      }}
    >
      {backLink}
      <View className="flex-row items-center gap-2">
        <Text
          accessibilityRole="header"
          className="flex-1 px-1 font-weave-bold text-base text-foreground"
        >
          {answers.length === 0 ? "Nothing to send yet" : "Ready to send"}
        </Text>
        {othersRow}
      </View>
      {answers.map((question) => (
        <AnswerSummary key={question.id} question={question} />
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
          <Button label="Answer" onPress={() => setAt(null)} />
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
  );
}

function AnswerSummary({ question }: { readonly question: ThreadQuestion }) {
  const chosen = question.options
    .filter((option) => question.answer?.chosenOptionIds.includes(option.id) === true)
    .map((option) => option.label)
    .join(", ");
  const note = question.answer?.notes.trim() ?? "";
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

import { useAtomValue } from "@effect/atom-react";
import { designOptions, type DesignOptionView } from "@weave/client-runtime/design-groups";
import {
  closedQuestionShownAnswer,
  replacedQuestionNote,
  THREAD_QUESTION_NOTE_MAX_CHARS,
  threadQuestionSnoozeLabel,
  withCarriedNote,
} from "@weave/client-runtime/state/thread-question-card";
import {
  threadQuestionStatus,
  type QuestionCorrectionChain,
  type ThreadQuestionStatus,
} from "@weave/client-runtime/state/thread-questions";
import {
  threadQuestionAgentWithdrew,
  threadQuestionAnswerable,
  threadQuestionRefLabel,
  type ThreadQuestion,
  type ThreadQuestionSentNote,
  type ThreadQuestionSnoozeWake,
} from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useState, type ReactNode } from "react";
import { Keyboard, Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Menu } from "../../../components/ui/Menu";
import { Notice } from "../../../components/ui/Notice";
import { useLargeText } from "../../../components/ui/useLargeText";
import { cn } from "../../../lib/cn";
import { scopedThreadKey } from "../../../lib/scopedEntities";
import {
  threadQuestionDraft,
  threadQuestionUpdate,
  useThreadQuestionsWorkspace,
  type QuestionThreadRef,
} from "../../../state/thread-questions";
import { useAtomCommand } from "../../../state/use-atom-command";
import { composerDraftsLoadedAtom } from "../../../state/use-composer-drafts";
import { useChatFormField } from "../chatFormField";
import { CustomSnoozeSheet } from "../CustomSnoozeSheet";
import { QuestionText } from "../PendingUserInputCard";
import {
  QUESTION_STATUS_LABELS,
  closedQuestionOutcome,
  QUESTION_SNOOZE_CHOICES,
  questionAfterSave,
  snoozeChoiceWake,
  toggleQuestionOption,
  type QuestionDraft,
} from "./questionCard.logic";
import {
  addQuestionResponseToComposer,
  removeQuestionResponseFromComposer,
  useQuestionsInComposer,
} from "./questionComposer";
import { holdQuestionDraft, questionDraft, questionDraftRefusal } from "./questionDrafts";
import { QuestionSentNotes } from "./QuestionSentNotes";
import {
  VisualGridOptions,
  VisualQuestionOptions,
  type VisualOptionsProps,
} from "./VisualQuestionOptions";
import { useWaitingItemKeysInComposer } from "../waiting/waitingItemDiscuss";

import { QuestionFollowUpButton } from "../ThreadFollowUps";
import { questionIndex } from "./questionIndex";
import { QuestionCorrectionHistory } from "./QuestionCorrectionHistory";

const NOTE_SAVE_DELAY_MS = 600;
/** Send appears where Add to message stood, so the second tap of a double tap must not send. */
const SEND_IGNORES_TAPS_MS = 700;

export interface ThreadQuestionCardProps {
  readonly threadRef: QuestionThreadRef;
  readonly questionId: string;
  /** Resolves relative file links in the question's details. */
  readonly workspaceRoot?: string | null;
  readonly composerActionsDisabled?: boolean;
  readonly onRevealCorrectionSource?: (() => void) | undefined;
  /**
   * Lays out an open question in place of the card, such as a queue screen: `body` scrolls, and
   * `footer` holds the note and the actions, to pin within reach. Closed questions keep their
   * one-line row.
   */
  readonly renderFrame?: (body: ReactNode, footer: ReactNode) => ReactNode;
  /** In a frame, a deferred question must be reopened before Add to message takes it. */
  readonly addRequiresReopen?: boolean;
  /**
   * Sends the message with every answer in it. While this question's answer is one of them, Cancel
   * and Send take the place of the other actions.
   */
  readonly send?: QuestionSend;
}

interface QuestionSend {
  readonly label: string;
  readonly sending: boolean;
  readonly onSend: () => void;
}

/**
 * One agent question from the thread's workspace: options, a note, Snooze or Reopen, Dismiss, and
 * Add to message or Take out, which stage or unstage its one chip. A snooze or dismissal the server
 * took unstages it and keeps the draft. A closed question shows its outcome in one line. Renders
 * nothing until the question loads.
 */
export function ThreadQuestionCard(props: ThreadQuestionCardProps) {
  const { workspace, sentNotes } = useThreadQuestionsWorkspace(props.threadRef);
  if (workspace == null) return null;
  const { corrections, byId, replacedBy } = questionIndex(workspace.questions);
  const correction = corrections.get(props.questionId);
  const question = correction?.latest ?? byId.get(props.questionId);
  if (question === undefined) return null;
  return (
    <QuestionCard
      key={question.id}
      threadRef={props.threadRef}
      workspaceRoot={props.workspaceRoot ?? null}
      composerActionsDisabled={props.composerActionsDisabled ?? false}
      renderFrame={props.renderFrame}
      addRequiresReopen={props.addRequiresReopen ?? false}
      send={props.send}
      question={question}
      correction={correction}
      onRevealCorrectionSource={props.onRevealCorrectionSource}
      replaces={correction === undefined ? (replacedBy.get(question.id) ?? null) : null}
      sentNotes={sentNotes.filter((entry) => entry.questionId === question.id)}
      revision={workspace.revision}
    />
  );
}

const STATUS_TONES: Record<ThreadQuestionStatus, { pill: string; text: string }> = {
  open: { pill: "bg-subtle", text: "text-foreground-secondary" },
  deferred: { pill: "bg-subtle", text: "text-foreground-muted" },
  drafted: { pill: "bg-subtle", text: "text-foreground-secondary" },
  "in-composer": {
    pill: "bg-adaptive-sky-500-a12-a16",
    text: "text-adaptive-sky-700-300",
  },
  "comment-in-composer": {
    pill: "bg-adaptive-sky-500-a12-a16",
    text: "text-adaptive-sky-700-300",
  },
  sent: { pill: "bg-adaptive-amber-500-a12-a16", text: "text-adaptive-amber-700-300" },
  discussing: { pill: "bg-adaptive-sky-500-a12-a16", text: "text-adaptive-sky-700-300" },
  received: {
    pill: "bg-adaptive-emerald-500-a12-a16",
    text: "text-adaptive-emerald-700-300",
  },
  recorded: {
    pill: "bg-adaptive-emerald-500-a12-a16",
    text: "text-adaptive-emerald-700-300",
  },
  dismissed: { pill: "bg-subtle", text: "text-foreground-muted" },
  withdrawn: { pill: "bg-adaptive-amber-500-a12-a16", text: "text-adaptive-amber-700-300" },
  replaced: { pill: "bg-subtle", text: "text-foreground-muted" },
};

/** A question's status, in the same hue wherever it shows. */
export function StatusBadge({ status }: { readonly status: ThreadQuestionStatus }) {
  const tone = STATUS_TONES[status];
  return (
    <View className={cn("shrink-0 rounded-full px-2.5 py-1", tone.pill)}>
      <Text className={cn("font-weave-bold text-2xs", tone.text)}>
        {QUESTION_STATUS_LABELS[status]}
      </Text>
    </View>
  );
}

/**
 * One option of a question, with its description and recommendation; `onPress` chooses it.
 * `children` show below the description, such as a design option's cost.
 */
export function OptionRow(props: {
  readonly label: string;
  readonly description: string;
  readonly recommended: boolean;
  readonly selected: boolean;
  readonly multiSelect: boolean;
  readonly disabled: boolean;
  readonly onPress?: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole={props.multiSelect ? "checkbox" : "radio"}
      accessibilityLabel={[
        props.label,
        props.recommended ? "recommended" : null,
        props.description || null,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityState={{ checked: props.selected, disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(
        "min-h-12 w-full flex-row items-start gap-3 rounded-2xl border px-3.5 py-3 active:opacity-70",
        props.selected ? "border-primary bg-primary/10" : "border-border bg-input",
      )}
    >
      <View
        className={cn(
          "mt-0.5 h-5 w-5 items-center justify-center border",
          props.multiSelect ? "rounded-md" : "rounded-full",
          props.selected ? "border-primary bg-primary" : "border-border",
        )}
      >
        {props.selected ? (
          <SymbolView name="checkmark" size={12} tintColorClassName="accent-primary-foreground" />
        ) : null}
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
          <Text
            className={cn(
              "font-weave-bold text-sm",
              props.selected ? "text-foreground" : "text-foreground-secondary",
            )}
          >
            {props.label}
          </Text>
          {props.recommended ? (
            <View className="rounded-full bg-adaptive-sky-500-a12-a16 px-2 py-0.5">
              <Text className="font-weave-bold text-2xs text-adaptive-sky-700-300">
                Recommended
              </Text>
            </View>
          ) : null}
        </View>
        {props.description ? (
          <Text className="font-sans text-sm leading-5 text-foreground-muted">
            {props.description}
          </Text>
        ) : null}
        {props.children}
      </View>
    </Pressable>
  );
}

/** Snooze, which opens its wake choices and snoozes the question with the one picked. */
function SnoozeButton(props: {
  readonly questionId: string;
  readonly disabled: boolean;
  readonly onPickTime: () => void;
  readonly onSnooze: (wake: ThreadQuestionSnoozeWake) => void;
}) {
  if (props.disabled)
    return <Button fullWidth size="row" label="Snooze" disabled onPress={() => {}} />;
  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={`Snooze ${props.questionId}`}
      actions={[...QUESTION_SNOOZE_CHOICES, { id: "custom", title: "Until this time…" }]}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "custom") {
          props.onPickTime();
          return;
        }
        const wake = snoozeChoiceWake(nativeEvent.event, new Date());
        if (wake !== null) props.onSnooze(wake);
      }}
    >
      {/* The menu takes the press and speaks for the button, which only draws it. */}
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Button fullWidth size="row" label="Snooze" onPress={() => {}} />
      </View>
    </Menu>
  );
}

/** What a design option without a mock adds to its row: marks, cost and why. */
function DesignOptionDetails({ option }: { readonly option: DesignOptionView }) {
  return (
    <View className="gap-0.5 pt-1">
      {option.marks.length > 0 ? (
        <View className="flex-row flex-wrap gap-1">
          {option.marks.map((mark) => (
            <View key={mark} className="rounded-full bg-subtle px-2 py-0.5">
              <Text className="font-weave-bold text-2xs text-foreground-secondary">{mark}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {option.cost ? (
        <Text className="font-sans text-sm leading-5 text-foreground-secondary">
          <Text className="font-weave-medium text-foreground-muted">Cost: </Text>
          {option.cost}
        </Text>
      ) : null}
      {option.why ? (
        <Text className="font-sans text-sm leading-5 text-foreground-secondary">
          <Text className="font-weave-medium text-foreground-muted">Why: </Text>
          {option.why}
        </Text>
      ) : null}
    </View>
  );
}

/** A question's options as it asks them: grid pages, picture tiles or plain rows. */
export function QuestionOptions(props: VisualOptionsProps) {
  const { question } = props;
  if (question.options.length === 0) return null;
  if (question.visual?.grid === true) return <VisualGridOptions {...props} />;
  const designs = question.design === undefined ? null : designOptions(question);
  // A design choice asked before visual questions existed shows as tiles when it has mocks.
  if (
    question.visual !== undefined ||
    designs?.some((option) => option.mockAttachmentId !== null) === true
  )
    return <VisualQuestionOptions {...props} />;
  return (
    <View accessibilityRole={question.multiSelect ? undefined : "radiogroup"} className="gap-2">
      {question.multiSelect ? (
        <Text className="font-sans text-xs text-foreground-muted">Choose any that apply</Text>
      ) : null}
      {question.options.map((option) => {
        const design = designs?.find((entry) => entry.id === option.id);
        return (
          <OptionRow
            key={option.id}
            label={option.label}
            description={option.description}
            recommended={question.recommendedOptionIds.includes(option.id)}
            selected={props.chosenOptionIds.includes(option.id)}
            multiSelect={question.multiSelect}
            disabled={props.disabled}
            onPress={() => props.onToggle(option.id)}
          >
            {design === undefined ? null : <DesignOptionDetails option={design} />}
          </OptionRow>
        );
      })}
    </View>
  );
}

function QuestionCard(props: {
  readonly threadRef: QuestionThreadRef;
  readonly workspaceRoot: string | null;
  readonly question: ThreadQuestion;
  readonly correction: QuestionCorrectionChain | undefined;
  readonly onRevealCorrectionSource: (() => void) | undefined;
  /** The question this one replaced, whose unsent note it can take over. */
  readonly replaces: ThreadQuestion | null;
  readonly sentNotes: ReadonlyArray<ThreadQuestionSentNote>;
  readonly composerActionsDisabled: boolean;
  readonly revision: number;
  readonly renderFrame: ThreadQuestionCardProps["renderFrame"];
  readonly addRequiresReopen: boolean;
  readonly send: QuestionSend | undefined;
}) {
  const { threadRef, question, correction } = props;
  const original = correction?.prior[0] ?? question;
  const canAct = useAtomValue(threadQuestionDraft.permissionAtom(threadRef.environmentId));
  const draftsLoaded = useAtomValue(composerDraftsLoadedAtom);
  const canUseComposer = draftsLoaded && !props.composerActionsDisabled;
  const update = useAtomCommand(threadQuestionUpdate, { reportFailure: false });
  const { environmentId, threadId } = threadRef;
  const draftKey = scopedThreadKey(environmentId, threadId);
  // An answer chip, or a comment chip an older draft may still hold in place of a reference.
  const inComposer = useQuestionsInComposer(threadRef).get(question.id);
  const referenced = useWaitingItemKeysInComposer(draftKey, "question").has(question.id);
  const discussing = referenced || inComposer === "discuss";
  const draft = questionDraft(threadRef, question.id);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- counts this card in the draft saver registry until unmount, so the registry drops the question's saver once unheld and idle
  useEffect(
    () => holdQuestionDraft({ environmentId, threadId }, question.id),
    [environmentId, threadId, question.id],
  );
  // Local until the server returns them, so typing and choosing never wait on a round trip.
  const [pendingChoice, setPendingChoice] = useState<ReadonlyArray<string> | null>(null);
  const [pendingNotes, setPendingNotes] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [addedAt, setAddedAt] = useState(0);
  const [pickingTimeFor, setPickingTimeFor] = useState<string | null>(null);

  // The shared saver still holds edits an earlier mount made, or a failed write keeps for retry.
  const unsaved = draft.pending();
  const chosenOptionIds =
    pendingChoice ?? unsaved?.chosenOptionIds ?? question.answer?.chosenOptionIds ?? [];
  const notes = pendingNotes ?? unsaved?.notes ?? question.answer?.notes ?? "";
  const status = threadQuestionStatus(
    question,
    inComposer === "answer" ? "answer" : discussing ? "discuss" : undefined,
  );
  const agentWithdrew = threadQuestionAgentWithdrew(question);
  const waiting = threadQuestionAnswerable(question);
  // What is on its way to the agent holds still.
  const editable = waiting && status !== "sent" && props.send?.sending !== true;
  const usable = canAct && !busy && editable;
  const form = useChatFormField(editable);
  const hasDraft = chosenOptionIds.length > 0 || notes.trim() !== "";
  const outcome = closedQuestionOutcome(question);
  // What was typed and refused stays readable once the question closed under it.
  const { unsentNote } = closedQuestionShownAnswer(
    question,
    pendingNotes ?? unsaved?.notes ?? null,
  );
  const carriedNote = replacedQuestionNote(question, notes, props.replaces);
  const draftError = `${original.id}'s draft did not save. Try again once the connection is back.`;
  const staged = inComposer === "answer";

  const toggle = (optionId: string) => {
    const next = toggleQuestionOption(question, chosenOptionIds, optionId);
    setPendingChoice(next);
    edit({ chosenOptionIds: next });
  };
  const edit = (change: Partial<QuestionDraft>, delayMs?: number) =>
    void draft
      .edit(
        {
          chosenOptionIds: question.answer?.chosenOptionIds ?? [],
          notes: question.answer?.notes ?? "",
        },
        change,
        delayMs,
      )
      .then((saved) => {
        if (!saved) setError(refusedError());
        // A later edit keeps its own pending value; this write only clears what it carried, and
        // a failed one stays readable from the saver.
        setPendingChoice((current) => (current === change.chosenOptionIds ? null : current));
        setPendingNotes((current) => (current === change.notes ? null : current));
      });
  // The saver keeps what was typed after a refused write, so only the reason needs showing.
  const refusedError = () => {
    const reason = questionDraftRefusal(threadRef, question.id);
    return reason === null ? draftError : `${original.id}'s draft did not save: ${reason}`;
  };
  const flush = async () => {
    const flushed = await draft.flush();
    if (flushed === null) setError(refusedError());
    return flushed;
  };
  const largeText = useLargeText();
  const changeState = async (
    state: "open" | "deferred" | "withdrawn",
    snooze?: { readonly wake: ThreadQuestionSnoozeWake },
  ) => {
    setBusy(true);
    setError(null);
    await flush();
    const result = await update({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        id: question.id,
        state,
        ...(snooze === undefined ? {} : { snooze }),
      },
    });
    setBusy(false);
    if (!AsyncResult.isSuccess(result)) {
      setError(`${original.id} did not change. Try again once the connection is back.`);
      return false;
    }
    // Set aside means not answered now, so its chip leaves the message; a refused change keeps it.
    if (state !== "open") removeQuestionResponseFromComposer(threadRef, question.id);
    return true;
  };
  // Stages the saved draft as the question's one chip; its later edits then update that chip.
  const addToMessage = async () => {
    setBusy(true);
    setError(null);
    const latest = questionAfterSave(question, props.revision, await flush());
    setBusy(false);
    // The message box waits below the keyboard, and shows the chip once the keyboard closes.
    if (latest !== null && addQuestionResponseToComposer(threadRef, latest, original.id)) {
      setAddedAt(Date.now());
      Keyboard.dismiss();
    }
  };

  const keep = (
    <QuestionFollowUpButton
      environmentId={environmentId}
      threadId={threadId}
      questionId={original.id}
    />
  );
  const reopenable = question.state === "answered" || question.state === "withdrawn";
  const errorNotice =
    error === null ? null : (
      <Notice
        tone="danger"
        message={error}
        dismissLabel="Dismiss error"
        onDismiss={() => setError(null)}
      />
    );

  if (outcome !== null) {
    // A pill beside Reopen would leave a phone no room for the question, so its words go below it.
    const inlineStatus =
      question.state === "answered" && correction === undefined
        ? [QUESTION_STATUS_LABELS[status], outcome].filter(Boolean).join(" · ")
        : outcome;
    return (
      <View className="gap-2 rounded-2xl border border-border bg-card-alt px-3.5 py-2.5">
        <View className={correction ? "gap-2" : "flex-row items-center gap-2"}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${original.id}: ${question.prompt}. ${inlineStatus}${unsentNote ? `. Unsent note: ${unsentNote}` : ""}`}
            accessibilityHint={expanded ? "Shows one line" : "Shows the whole question"}
            accessibilityState={{ expanded }}
            onPress={() => setExpanded((current) => !current)}
            className={cn(
              "min-h-11 min-w-0 justify-center gap-0.5 active:opacity-70",
              !correction && "flex-1",
            )}
          >
            <Text
              numberOfLines={expanded || correction ? undefined : 1}
              className="font-weave-medium text-sm text-foreground-secondary"
            >
              <Text className="font-weave-bold text-foreground-muted">
                {threadQuestionRefLabel(original)}{" "}
              </Text>
              {question.prompt}
            </Text>
            {inlineStatus ? (
              <Text
                numberOfLines={expanded || correction !== undefined ? undefined : 1}
                className="font-sans text-xs text-foreground-muted"
              >
                {inlineStatus}
              </Text>
            ) : null}
            {unsentNote ? (
              <Text
                numberOfLines={expanded || correction ? undefined : 1}
                className="font-sans text-xs text-foreground-secondary"
              >
                <Text className="text-foreground-muted">Unsent note: </Text>
                {unsentNote}
              </Text>
            ) : null}
          </Pressable>
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            {question.state === "answered" && correction !== undefined ? (
              <StatusBadge status={status} />
            ) : null}
            {/* In one line they would leave the question no room. */}
            {expanded || correction !== undefined ? keep : null}
            {reopenable ? (
              <Button
                label="Reopen"
                accessibilityLabel={`Reopen ${original.id}`}
                disabled={!canAct || busy}
                onPress={() => {
                  setExpanded(false);
                  void changeState("open");
                }}
              />
            ) : null}
          </View>
        </View>
        {correction === undefined ? null : (
          <QuestionCorrectionHistory
            correction={correction}
            threadRef={threadRef}
            onRevealSource={props.onRevealCorrectionSource}
          />
        )}
        {expanded ? (
          <>
            <QuestionOptions
              environmentId={environmentId}
              question={question}
              chosenOptionIds={question.answer?.chosenOptionIds ?? []}
              disabled
              onToggle={() => {}}
            />
            <QuestionSentNotes threadRef={threadRef} notes={props.sentNotes} />
          </>
        ) : null}
        {errorNotice}
      </View>
    );
  }

  const heading = (
    <View className={largeText ? "items-start gap-2" : "flex-row items-start gap-2"}>
      <Text
        selectable
        className={cn("min-w-0 font-weave-bold text-base text-foreground", !largeText && "flex-1")}
      >
        <Text className="text-foreground-muted">{threadQuestionRefLabel(original)} </Text>
        {question.prompt}
      </Text>
      <View className={cn("gap-1.5", largeText ? "items-start" : "items-end")}>
        <StatusBadge status={status} />
        {keep}
      </View>
    </View>
  );
  const details = (
    <>
      {question.details ? (
        <QuestionText
          markdown={question.details}
          environmentId={threadRef.environmentId}
          threadId={threadRef.threadId}
          workspaceRoot={props.workspaceRoot}
          setDirection={undefined}
          preserveSoftBreaks
        />
      ) : null}
      <QuestionOptions
        environmentId={threadRef.environmentId}
        question={question}
        chosenOptionIds={chosenOptionIds}
        disabled={!usable}
        onToggle={toggle}
        error={error}
        onDismissError={() => setError(null)}
      />
      {agentWithdrew ? (
        <Text className="font-sans text-xs text-foreground-muted">
          The agent withdrew this. You can still answer it.
        </Text>
      ) : null}
    </>
  );
  const noteField = (className?: string) => (
    <TextInput
      accessibilityLabel={`Note for ${original.id}`}
      maxLength={THREAD_QUESTION_NOTE_MAX_CHARS}
      placeholder={question.options.length > 0 ? "Add a note…" : "Your answer…"}
      value={notes}
      editable={canAct && editable}
      multiline
      className={cn(
        "min-h-12 rounded-2xl border border-border bg-input px-3.5 py-3 font-sans text-sm text-foreground",
        className,
      )}
      onChangeText={(next) => {
        setPendingNotes(next);
        edit({ notes: next }, NOTE_SAVE_DELAY_MS);
      }}
      onFocus={form.field.onFocus}
      onBlur={() => {
        form.field.onBlur();
        void flush();
      }}
    />
  );
  const carryNote =
    carriedNote !== null && props.replaces !== null ? (
      <View className="flex-row">
        <Button
          label={`Use note from ${props.replaces.id}`}
          accessibilityHint={`Adds the note you left on ${props.replaces.id} to this one`}
          disabled={!usable}
          onPress={() => {
            const next = withCarriedNote(notes, carriedNote);
            setPendingNotes(next);
            edit({ notes: next });
          }}
        />
      </View>
    ) : null;
  const footnotes = (
    <>
      {!canAct ? (
        <Text className="font-sans text-xs text-foreground-tertiary">
          This connection cannot answer questions.
        </Text>
      ) : null}
      {correction === undefined ? null : (
        <QuestionCorrectionHistory
          correction={correction}
          threadRef={threadRef}
          onRevealSource={props.onRevealCorrectionSource}
        />
      )}
      <QuestionSentNotes threadRef={threadRef} notes={props.sentNotes} />
      {errorNotice}
    </>
  );
  const deferred = question.state === "deferred";
  const reopenFirst = props.addRequiresReopen && deferred;
  const canAdd = usable && canUseComposer && (staged || (hasDraft && !reopenFirst));
  const snoozeLabel = deferred ? (
    <Text className="font-sans text-xs text-foreground-muted">
      {threadQuestionSnoozeLabel(question.snooze?.wake)}
    </Text>
  ) : null;
  const addAction = (
    <View className={largeText ? undefined : "flex-[1.6]"}>
      <Button
        fullWidth
        size="row"
        tone={staged || !canAdd ? "secondary" : "primary"}
        label={staged ? "Take out" : "Add to message"}
        accessibilityLabel={
          staged
            ? `Take out ${original.id} from your message`
            : `Add ${original.id} to your message`
        }
        accessibilityHint={
          staged
            ? "Your choices and note stay on the question"
            : reopenFirst
              ? "Reopen it to add it to your message"
              : "Stays on this question. Later edits update the message."
        }
        disabled={!canAdd}
        onPress={() =>
          staged ? removeQuestionResponseFromComposer(threadRef, question.id) : void addToMessage()
        }
      />
    </View>
  );
  const cancelAction = (
    <View className={largeText ? undefined : "flex-1"}>
      <Button
        fullWidth
        size="row"
        label="Cancel"
        accessibilityLabel={`Cancel, take ${original.id} out of your message`}
        accessibilityHint="Your choices and note stay on the question"
        disabled={!canAdd}
        onPress={() => removeQuestionResponseFromComposer(threadRef, question.id)}
      />
    </View>
  );
  const sendActions =
    props.send !== undefined && staged ? (
      <View className={largeText ? "gap-2" : "flex-row gap-2"} {...form.actions}>
        {largeText ? null : cancelAction}
        <View className={largeText ? undefined : "flex-[1.6]"}>
          <Button
            fullWidth
            size="row"
            tone="primary"
            label={props.send.label}
            accessibilityHint="Sends your message with these answers and returns to the thread"
            loading={props.send.sending}
            disabled={!canAdd}
            onPress={() => {
              if (Date.now() - addedAt >= SEND_IGNORES_TAPS_MS) props.send?.onSend();
            }}
          />
        </View>
        {largeText ? cancelAction : null}
      </View>
    ) : null;
  const actions = sendActions ?? (
    <View className={largeText ? "gap-2" : "flex-row gap-2"} {...form.actions}>
      {largeText ? addAction : null}
      <View className={largeText ? undefined : "flex-1"}>
        {deferred ? (
          <Button
            fullWidth
            size="row"
            label="Reopen"
            accessibilityLabel={`Reopen ${original.id}`}
            disabled={!usable || agentWithdrew}
            onPress={() => void changeState("open")}
          />
        ) : (
          <SnoozeButton
            questionId={original.id}
            onPickTime={() => setPickingTimeFor(original.id)}
            disabled={!usable || agentWithdrew}
            onSnooze={(wake) => void changeState("deferred", { wake })}
          />
        )}
      </View>
      <View className={largeText ? undefined : "flex-1"}>
        <Button
          fullWidth
          size="row"
          label="Dismiss"
          accessibilityLabel={`Dismiss ${original.id}`}
          accessibilityHint="Closes it without answering. The agent will see that you dismissed it when you next send a message."
          disabled={!usable || agentWithdrew}
          onPress={() => void changeState("withdrawn")}
        />
      </View>
      {largeText ? null : addAction}
      {pickingTimeFor === original.id && usable && !agentWithdrew && !deferred ? (
        <CustomSnoozeSheet
          title="Snooze until"
          confirmLabel="Until this time"
          dateOnly
          onClose={() => setPickingTimeFor(null)}
          onSnooze={(at) => void changeState("deferred", { wake: { until: "time", at } })}
        />
      ) : null}
    </View>
  );

  if (props.renderFrame !== undefined)
    return props.renderFrame(
      <>
        {heading}
        {snoozeLabel}
        {details}
        {carryNote}
        {footnotes}
      </>,
      <View className="gap-2">
        {noteField("max-h-28")}
        {actions}
      </View>,
    );

  return (
    <View className="gap-3 rounded-[20px] border border-border bg-card-alt p-4">
      {heading}
      {snoozeLabel}
      {details}
      {noteField()}
      {carryNote}
      {actions}
      {footnotes}
    </View>
  );
}

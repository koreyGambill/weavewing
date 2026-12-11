import { useAtomValue } from "@effect/atom-react";
import {
  designOptions,
  designStep,
  type DesignOptionView,
} from "@weave/client-runtime/design-groups";
import {
  closedQuestionShownAnswer,
  questionNoteDiscussBlock,
  replacedQuestionNote,
  THREAD_QUESTION_NOTE_MAX_CHARS,
  withCarriedNote,
} from "@weave/client-runtime/state/thread-question-card";
import {
  threadQuestionAnswerRecord,
  threadQuestionReplaced,
  threadQuestionStatus,
  type ThreadQuestionStatus,
} from "@weave/client-runtime/state/thread-questions";
import { waitingItemDiscussRecord } from "@weave/client-runtime/state/waiting-item-references";
import {
  threadQuestionAgentWithdrew,
  threadQuestionAnswerable,
  threadQuestionRefLabel,
  threadQuestionTitle,
  type ThreadQuestion,
  type ThreadQuestionSentNote,
} from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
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
import { QuestionText } from "../PendingUserInputCard";
import {
  QUESTION_STATUS_LABELS,
  closedQuestionOutcome,
  questionAfterSave,
  toggleQuestionOption,
  type QuestionDraft,
} from "./questionCard.logic";
import {
  addQuestionRecordToComposer,
  removeQuestionRecordFromComposer,
  useQuestionsInComposer,
} from "./questionComposer";
import { holdQuestionDraft, questionDraft, questionDraftRefusal } from "./questionDrafts";
import { QuestionSentNotes } from "./QuestionSentNotes";
import {
  addWaitingItemDiscuss,
  removeWaitingItemDiscuss,
  useWaitingItemKeysInComposer,
} from "../waiting/waitingItemDiscuss";

const NOTE_SAVE_DELAY_MS = 600;
const GRID_PAGE_SIZE = 8;

export interface ThreadQuestionCardProps {
  readonly threadRef: QuestionThreadRef;
  readonly questionId: string;
  /** Resolves relative file links in the question's details. */
  readonly workspaceRoot?: string | null;
  readonly composerActionsDisabled?: boolean;
  /** Runs once Answer or Discuss put a chip or reference in the composer, such as to close a sheet. */
  readonly onAddedToComposer?: () => void;
  /** Runs once the server took a Defer or Dismiss of the question. */
  readonly onSetAside?: () => void;
  /**
   * Lays out an open question's body, which keeps Dismiss and Discuss, and its other actions in
   * place of the card, such as a queue screen that pins its own buttons. Closed questions keep
   * their one-line row.
   */
  readonly renderFrame?: (body: ReactNode, actions: QuestionCardActions) => ReactNode;
}

/** What a framed question card lets its frame do and show. */
export interface QuestionCardActions {
  /** Puts the answer in the composer, replacing one it held; false when it could not. */
  readonly answer: () => Promise<boolean>;
  readonly canAnswer: boolean;
  readonly defer: () => Promise<boolean>;
  readonly canDefer: boolean;
  readonly inComposer: boolean;
}

/**
 * One agent question, read from the thread's workspace. Open and deferred questions show their
 * options, a note and their actions; a closed one shows its outcome in one line, which expands
 * to the full prompt. Renders nothing while the question is not loaded or agent questions are off.
 */
export function ThreadQuestionCard(props: ThreadQuestionCardProps) {
  const { workspace, sentNotes } = useThreadQuestionsWorkspace(props.threadRef);
  const question = workspace?.questions.find((entry) => entry.id === props.questionId);
  if (workspace == null || question === undefined) return null;
  return (
    <QuestionCard
      threadRef={props.threadRef}
      workspaceRoot={props.workspaceRoot ?? null}
      composerActionsDisabled={props.composerActionsDisabled ?? false}
      onAddedToComposer={props.onAddedToComposer}
      onSetAside={props.onSetAside}
      renderFrame={props.renderFrame}
      question={question}
      replaces={threadQuestionReplaced(workspace.questions, question.id)}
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

/** What a design option adds to its row: marks, cost and why, and whether it has a mock. */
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
      {option.mockAttachmentId === null ? null : (
        <Text className="font-sans text-xs text-foreground-muted">
          Mock available on desktop and web
        </Text>
      )}
    </View>
  );
}

function QuestionCard(props: {
  readonly threadRef: QuestionThreadRef;
  readonly workspaceRoot: string | null;
  readonly question: ThreadQuestion;
  /** The question this one replaced, whose unsent note it can take over. */
  readonly replaces: ThreadQuestion | null;
  readonly sentNotes: ReadonlyArray<ThreadQuestionSentNote>;
  readonly composerActionsDisabled: boolean;
  readonly revision: number;
  readonly onAddedToComposer: (() => void) | undefined;
  readonly onSetAside: (() => void) | undefined;
  readonly renderFrame: ThreadQuestionCardProps["renderFrame"];
}) {
  const { threadRef, question } = props;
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
  const discussBlock = questionNoteDiscussBlock(notes);
  const waiting = threadQuestionAnswerable(question);
  const editable = waiting && status !== "sent";
  const usable = canAct && !busy && editable;
  const hasDraft = chosenOptionIds.length > 0 || notes.trim() !== "";
  const outcome = closedQuestionOutcome(question);
  // What was typed and refused stays readable once the question closed under it.
  const { unsentNote } = closedQuestionShownAnswer(
    question,
    pendingNotes ?? unsaved?.notes ?? null,
  );
  const carriedNote = replacedQuestionNote(question, notes, props.replaces);
  const designs = question.design === undefined ? null : designOptions(question);
  // Phones show a grid question's options as rows of titles, a page at a time.
  const grid = question.visual?.grid === true;
  const [gridPage, setGridPage] = useState(0);
  const gridStep = designStep(Math.ceil(question.options.length / GRID_PAGE_SIZE), gridPage);
  const listedOptions = grid
    ? question.options.slice(gridStep.index * GRID_PAGE_SIZE, (gridStep.index + 1) * GRID_PAGE_SIZE)
    : question.options;
  const draftError = `${question.id}'s draft did not save. Try again once the connection is back.`;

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
    return reason === null ? draftError : `${question.id}'s draft did not save: ${reason}`;
  };
  const flush = async () => {
    const flushed = await draft.flush();
    if (flushed === null) setError(refusedError());
    return flushed;
  };
  const changeState = async (state: "open" | "deferred" | "withdrawn") => {
    setBusy(true);
    setError(null);
    await flush();
    const result = await update({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, id: question.id, state },
    });
    setBusy(false);
    if (!AsyncResult.isSuccess(result)) {
      setError(`${question.id} did not change. Try again once the connection is back.`);
      return false;
    }
    // Only once the server took it: a refused dismissal leaves the question and its reference alone.
    if (state === "withdrawn") stopDiscussing();
    if (state !== "open") props.onSetAside?.();
    return true;
  };
  const toComposer = async () => {
    setBusy(true);
    setError(null);
    // Notes still waiting or in flight are part of what the user means to queue.
    const latest = questionAfterSave(question, props.revision, await flush());
    setBusy(false);
    if (latest === null) return false;
    const record = threadQuestionAnswerRecord(threadRef.threadId, latest);
    if (record === null) return false;
    addQuestionRecordToComposer(threadRef, record);
    props.onAddedToComposer?.();
    return true;
  };
  const stopDiscussing = () => {
    removeWaitingItemDiscuss(draftKey, "question", question.id);
    if (inComposer === "discuss") removeQuestionRecordFromComposer(threadRef, question.id);
  };
  const discuss = () => {
    setError(null);
    const record = waitingItemDiscussRecord({
      itemKind: "question",
      key: question.id,
      ref: question.id,
      title: threadQuestionTitle(question.prompt),
    });
    if (addWaitingItemDiscuss(draftKey, record)) props.onAddedToComposer?.();
    else setError("The message has too many references to add this one.");
  };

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
    return (
      <View className="gap-2 rounded-2xl border border-border bg-card-alt px-3.5 py-2.5">
        <View className="flex-row items-center gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${question.id}: ${question.prompt}. ${outcome}${unsentNote ? `. Unsent note: ${unsentNote}` : ""}`}
            accessibilityHint={expanded ? "Shows one line" : "Shows the whole question"}
            accessibilityState={{ expanded }}
            onPress={() => setExpanded((current) => !current)}
            className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 active:opacity-70"
          >
            <Text
              numberOfLines={expanded ? undefined : 1}
              className="font-weave-medium text-sm text-foreground-secondary"
            >
              <Text className="font-weave-bold text-foreground-muted">
                {threadQuestionRefLabel(question)}{" "}
              </Text>
              {question.prompt}
            </Text>
            {outcome ? (
              <Text
                numberOfLines={expanded ? undefined : 1}
                className="font-sans text-xs text-foreground-muted"
              >
                {outcome}
              </Text>
            ) : null}
            {unsentNote ? (
              <Text
                numberOfLines={expanded ? undefined : 1}
                className="font-sans text-xs text-foreground-secondary"
              >
                <Text className="text-foreground-muted">Unsent note: </Text>
                {unsentNote}
              </Text>
            ) : null}
          </Pressable>
          {question.state === "answered" ? <StatusBadge status={status} /> : null}
          {reopenable ? (
            <Button
              label="Reopen"
              accessibilityLabel={`Reopen ${question.id}`}
              disabled={!canAct || busy}
              onPress={() => {
                setExpanded(false);
                void changeState("open");
              }}
            />
          ) : null}
        </View>
        {expanded ? <QuestionSentNotes threadRef={threadRef} notes={props.sentNotes} /> : null}
        {errorNotice}
      </View>
    );
  }

  const body = (
    <>
      <View className="flex-row items-start gap-2">
        <Text selectable className="min-w-0 flex-1 font-weave-bold text-base text-foreground">
          <Text className="text-foreground-muted">{threadQuestionRefLabel(question)} </Text>
          {question.prompt}
        </Text>
        <StatusBadge status={status} />
      </View>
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
      {question.options.length > 0 ? (
        <View accessibilityRole={question.multiSelect ? undefined : "radiogroup"} className="gap-2">
          {question.multiSelect ? (
            <Text className="font-sans text-xs text-foreground-muted">Choose any that apply</Text>
          ) : null}
          {listedOptions.map((option) => {
            const design = designs?.find((entry) => entry.id === option.id);
            return (
              <OptionRow
                key={option.id}
                label={option.label}
                description={option.description}
                recommended={question.recommendedOptionIds.includes(option.id)}
                selected={chosenOptionIds.includes(option.id)}
                multiSelect={question.multiSelect}
                disabled={!usable}
                onPress={() => {
                  const next = toggleQuestionOption(question, chosenOptionIds, option.id);
                  setPendingChoice(next);
                  edit({ chosenOptionIds: next });
                }}
              >
                {design === undefined ? null : <DesignOptionDetails option={design} />}
              </OptionRow>
            );
          })}
          {grid && question.options.length > GRID_PAGE_SIZE ? (
            <View className="flex-row items-center gap-2">
              <Button
                label="Previous"
                size="compact"
                accessibilityLabel="Previous page"
                disabled={gridStep.previous === null}
                onPress={() => gridStep.previous !== null && setGridPage(gridStep.previous)}
              />
              <Text
                accessibilityLiveRegion="polite"
                className="flex-1 text-center font-sans text-sm tabular-nums text-foreground-muted"
              >
                Page {gridStep.label} · {chosenOptionIds.length} picked
              </Text>
              <Button
                label="Next"
                size="compact"
                accessibilityLabel="Next page"
                disabled={gridStep.next === null}
                onPress={() => gridStep.next !== null && setGridPage(gridStep.next)}
              />
            </View>
          ) : null}
          {grid ? (
            <Text className="font-sans text-xs text-foreground-muted">
              Pictures show on desktop and web
            </Text>
          ) : null}
        </View>
      ) : null}
      {agentWithdrew ? (
        <Text className="font-sans text-xs text-foreground-muted">
          The agent withdrew this. You can still answer it.
        </Text>
      ) : null}
      <TextInput
        accessibilityLabel={`Note for ${question.id}`}
        maxLength={THREAD_QUESTION_NOTE_MAX_CHARS}
        placeholder={question.options.length > 0 ? "Add a note…" : "Your answer…"}
        value={notes}
        editable={canAct && editable}
        multiline
        className="min-h-12 rounded-2xl border border-border bg-input px-3.5 py-3 font-sans text-sm text-foreground"
        onChangeText={(next) => {
          setPendingNotes(next);
          edit({ notes: next }, NOTE_SAVE_DELAY_MS);
        }}
        onBlur={() => void flush()}
      />
      {discussBlock !== null && !agentWithdrew ? (
        <Text className="font-sans text-xs text-foreground-muted">{discussBlock}</Text>
      ) : null}
      {carriedNote !== null && props.replaces !== null ? (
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
      ) : null}
    </>
  );
  const dismissButton = (
    <Button
      label="Dismiss"
      accessibilityLabel={`Dismiss ${question.id}`}
      accessibilityHint="Closes it without answering; the agent is told with your next message"
      disabled={!usable}
      onPress={() => void changeState("withdrawn")}
    />
  );
  const discussButton = (
    <Button
      label={discussing ? "Stop discussing" : "Discuss"}
      accessibilityLabel={
        discussing
          ? `Take the reference to ${question.id} out of the composer`
          : `Discuss ${question.id}`
      }
      accessibilityHint={
        discussing
          ? undefined
          : "Puts a reference to this question in the composer to write about. It stays open."
      }
      disabled={!usable || !canUseComposer || (!discussing && discussBlock !== null)}
      onPress={discussing ? stopDiscussing : discuss}
    />
  );
  const footnotes = (
    <>
      {!canAct ? (
        <Text className="font-sans text-xs text-foreground-tertiary">
          This connection cannot answer questions.
        </Text>
      ) : null}
      <QuestionSentNotes threadRef={threadRef} notes={props.sentNotes} />
      {errorNotice}
    </>
  );
  const canAnswer = usable && canUseComposer && hasDraft;

  if (props.renderFrame !== undefined) {
    return props.renderFrame(
      <>
        {body}
        {agentWithdrew ? null : (
          <View className="flex-row flex-wrap items-center gap-2">
            {dismissButton}
            {discussButton}
          </View>
        )}
        {footnotes}
      </>,
      {
        answer: toComposer,
        canAnswer,
        defer: () => changeState("deferred"),
        canDefer: usable && !agentWithdrew && question.state === "open",
        inComposer: inComposer === "answer",
      },
    );
  }

  return (
    <View className="gap-3 rounded-[20px] border border-border bg-card-alt p-4">
      {body}
      <View className="flex-row flex-wrap items-center gap-2">
        {agentWithdrew ? null : (
          <>
            {question.state === "deferred" ? (
              <Button
                label="Reopen"
                accessibilityLabel={`Reopen ${question.id}`}
                disabled={!usable}
                onPress={() => void changeState("open")}
              />
            ) : (
              <Button
                label="Defer"
                accessibilityLabel={`Defer ${question.id}`}
                accessibilityHint="Sets it aside; the agent may raise it again"
                disabled={!usable}
                onPress={() => void changeState("deferred")}
              />
            )}
            {dismissButton}
            {discussButton}
          </>
        )}
        <View className="flex-1" />
        <Button
          label={inComposer === "answer" ? "Cancel answer" : "Answer"}
          accessibilityLabel={
            inComposer === "answer"
              ? `Take the answer to ${question.id} out of the composer`
              : `Answer ${question.id}`
          }
          accessibilityHint={
            inComposer === "answer" ? undefined : "Adds the answer to your next message"
          }
          tone={inComposer !== "answer" && canAnswer ? "primary" : "secondary"}
          disabled={!usable || !canUseComposer || (inComposer !== "answer" && !hasDraft)}
          onPress={() =>
            inComposer === "answer"
              ? removeQuestionRecordFromComposer(threadRef, question.id)
              : void toComposer()
          }
        />
      </View>
      {footnotes}
    </View>
  );
}

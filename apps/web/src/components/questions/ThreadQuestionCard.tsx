import type { QuestionCorrectionChain } from "@weave/client-runtime/state/thread-questions";
import { QuestionCorrectionHistory } from "./QuestionCorrectionHistory";
import { useAtomValue } from "@effect/atom-react";
import {
  threadQuestionImageMarker,
  threadQuestionImageMarkerNumbers,
  threadQuestionImageNumber,
  threadQuestionStatus,
  withoutThreadQuestionImageMarkers,
} from "@weave/client-runtime/state/thread-questions";
import { questionPointers } from "@weave/client-runtime/state/waiting-item-references";
import {
  ThreadQuestion,
  ThreadQuestionSentNote,
  threadQuestionAgentWithdrew,
  threadQuestionAnswerable,
  threadQuestionCitationSource,
  threadQuestionRefLabel,
  type GroupId,
  type ScopedThreadRef,
  type ThreadQuestionUpdateInput,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { ChevronsDownUpIcon, ChevronsUpDownIcon, XIcon } from "lucide-react";
import type { ChangeEvent, ClipboardEvent, DragEvent, ReactNode } from "react";
import { memo, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import {
  threadQuestionDraft,
  threadQuestionUpdate,
  useThreadQuestionsRefresh,
} from "../../state/threadQuestions";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { ComposerImageThumbnail } from "../chat/ComposerImageThumbnail";
import { QuestionBookmarkButton } from "../reviews/FollowUps";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { toastManager } from "../ui/toast";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { QuestionDraftNotSaved } from "./QuestionDraftNotSaved";
import { QuestionNoteBox } from "./QuestionNoteBox";
import { useThreadQuestionSnoozeTurnsLeft } from "../../state/entities";
import { QuestionNoteField } from "./QuestionNoteField";
import { QuestionOptions } from "./QuestionOptions";
import { QuestionSentNotes } from "./QuestionSentNotes";
import { QuestionSnoozeLabel } from "./QuestionSnoozeLabel";
import { QuestionSnoozeMenu } from "./QuestionSnoozeMenu";
import { QuestionStatusBadge, questionStatusLabel } from "./QuestionStatusBadge";
import { QuestionTargetMenu } from "./QuestionTargetMenu";
import { useQuestionAnswerShortcut } from "./questionAnswerShortcut";
import { VisualGridOptions } from "./VisualGridOptions";
import { VisualQuestionOptions } from "./VisualQuestionOptions";
import {
  CardAge,
  HelpButton,
  NextReferenceButton,
  ThreadCard,
  ThreadCardClosedLine,
  ThreadCardHeading,
} from "./ThreadCardShell";
import {
  closedQuestionOutcome,
  closedQuestionShownAnswer,
  questionNoteDiscussBlock,
  replacedQuestionNote,
  THREAD_QUESTION_NOTE_MAX_CHARS,
  withCarriedNote,
} from "@weave/client-runtime/state/thread-question-card";
import { questionResponseKind } from "@weave/client-runtime/state/thread-question-composer";
import {
  addQuestionResponseToComposer,
  removeQuestionAnswerFromComposer,
  useQuestionsInComposer,
} from "./questionComposer";
import {
  dropQuestionNoteImages,
  holdQuestionNoteImages,
  transferHasImage,
} from "./questionNoteImages";
import {
  clearQuestionEditedFromComposer,
  NOTE_SAVE_DELAY_MS,
  useQuestionDraftEdits,
  useQuestionEditedFromComposer,
} from "./useQuestionDraftEdits";
import { threadQuestionElementId } from "./questionReveal";
import {
  removeWaitingItemDiscuss,
  useWaitingItemsInComposer,
} from "../waiting/waitingItemComposer";
import { useStableCallback } from "../../hooks/useStableCallback";
import { openQuestionCard } from "./openThreadQuestions";

const HELP = {
  reopen: "Open this again so you can answer it.",
  dismiss: "The agent will see that you dismissed this question when you next send a message.",
  addAnswer: "Put this answer in your message. It closes the question when you send.",
  addDiscussion: "Put this note in your message. The question stays open to discuss.",
  addDisabled: "Choose an option or add a note first.",
  remove: "Take this out of your message. Your choice and note stay on the card.",
  keepOpen: "Send this note as a discussion and leave the question open, instead of answering it.",
  sent: "Sent. Edit or cancel the queued message to change it.",
};

const withShortcut = (help: string, shortcut: string | null) =>
  shortcut ? `${help} (${shortcut})` : help;

interface ThreadQuestionCardProps {
  readonly question: ThreadQuestion;
  readonly correction?: QuestionCorrectionChain | undefined;
  readonly openCorrectionSourceInThread?: (reveal: () => void) => void;
  readonly threadRef: ScopedThreadRef;
  /** Extra header controls, such as the panel's Show in chat. */
  readonly actions?: ReactNode;
  readonly inTimeline?: boolean;
  /** The question this one replaced, linked from its header. */
  readonly replaces?: ThreadQuestion | null;
  /** The notes sent about this question with messages, from the thread's workspace read. */
  readonly sentNotes?: ReadonlyArray<ThreadQuestionSentNote>;
  /** Shows another question's card; the chat's by default. */
  readonly onReveal?: (questionId: string) => void;
  /** Runs once the answer is in the thread's composer. */
  readonly onQueued?: () => void;
  /** As the user dismisses the question here; what it returns runs once the server took that. */
  readonly onDismiss?: (questionId: string) => () => void;
  /** Shows the options in place of the radio or checkbox list, as a design choice does. */
  readonly renderOptions?: (input: QuestionOptionsSlot) => ReactNode;
}

/** What a card hands its `renderOptions`: the pick it shows and how to change it. */
export interface QuestionOptionsSlot {
  readonly chosenOptionIds: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onChoose: (chosenOptionIds: ReadonlyArray<string>) => void;
}

const sameQuestion = Schema.toEquivalence(Schema.NullOr(ThreadQuestion));
const sameSentNotes = Schema.toEquivalence(Schema.Array(ThreadQuestionSentNote));

// Every save or refetch decodes the thread's questions afresh, so a card compares them by value
// and only the card whose question changed renders again.
function sameCardProps(previous: ThreadQuestionCardProps, next: ThreadQuestionCardProps) {
  return (
    previous.threadRef.environmentId === next.threadRef.environmentId &&
    previous.threadRef.threadId === next.threadRef.threadId &&
    previous.actions === next.actions &&
    previous.correction === next.correction &&
    previous.openCorrectionSourceInThread === next.openCorrectionSourceInThread &&
    previous.inTimeline === next.inTimeline &&
    previous.onReveal === next.onReveal &&
    previous.onQueued === next.onQueued &&
    previous.onDismiss === next.onDismiss &&
    previous.renderOptions === next.renderOptions &&
    sameQuestion(previous.question, next.question) &&
    sameQuestion(previous.replaces ?? null, next.replaces ?? null) &&
    sameSentNotes(previous.sentNotes ?? [], next.sentNotes ?? [])
  );
}

/**
 * One agent question: its options as rows, or picture tiles for a visual question, and one box
 * for the note and buttons, so nothing moves as the user chooses. Answered: the same card,
 * read-only. Withdrawn or replaced: one line, which expands to the card.
 */
export const ThreadQuestionCard = memo(function ThreadQuestionCard({
  question,
  correction,
  openCorrectionSourceInThread,
  threadRef,
  actions,
  inTimeline = false,
  replaces = null,
  sentNotes = [],
  onReveal,
  onQueued,
  onDismiss,
  renderOptions,
}: ThreadQuestionCardProps) {
  const canAct = useAtomValue(threadQuestionDraft.permissionAtom(threadRef.environmentId));
  const original = correction?.prior[0] ?? question;
  const {
    chosenOptionIds,
    notes,
    pendingNotes,
    heldImages,
    saveDraft,
    writer,
    choose: chooseDraft,
    changeNotes: changeDraftNotes,
    flushNote,
    failed,
    retry,
  } = useQuestionDraftEdits(threadRef, question, (_id, reason) =>
    toastManager.add({
      type: "error",
      title: `${original.id}'s draft did not save`,
      description: `${reason} What you typed stays on the card.`,
    }),
  );
  const update = useAtomCommand(threadQuestionUpdate);
  const canRetag = useAtomValue(threadQuestionUpdate.permissionAtom(threadRef.environmentId));
  const refreshQuestions = useThreadQuestionsRefresh(threadRef);
  const [retagging, setRetagging] = useState(false);
  // The composer holds this question's answer or a discussion of it, never both.
  const answerInComposer = useQuestionsInComposer(threadRef).get(question.id) === "answer";
  const discussing = useWaitingItemsInComposer(threadRef, "question").has(question.id);
  const editedFromComposer = useQuestionEditedFromComposer(threadRef, question.id);
  const snooze = question.state === "deferred" ? question.snooze : undefined;
  const snoozeTurnsLeft = useThreadQuestionSnoozeTurnsLeft(threadRef, snooze);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [descriptionsCollapsed, setDescriptionsCollapsed] = useState(false);
  const [keepOpenChoice, setKeepOpenChoice] = useState(false);
  const inComposer = answerInComposer || discussing;
  // In the composer the chip says which it is; until then, the card's own toggle does.
  const keepOpen = inComposer ? discussing : keepOpenChoice;
  const status = threadQuestionStatus(
    question,
    answerInComposer ? "answer" : discussing ? "discuss" : undefined,
  );
  const agentWithdrew = threadQuestionAgentWithdrew(question);
  const discussBlock = questionNoteDiscussBlock(notes);
  const waiting = threadQuestionAnswerable(question);
  const editable = waiting && status !== "sent";
  const usable = canAct && !busy && editable;
  const responseKind = questionResponseKind(
    { ...question, answer: { chosenOptionIds, notes, submittedAt: null } },
    keepOpen,
  );
  const blocked = responseKind === "discussion" ? discussBlock : null;
  const outcome = closedQuestionOutcome(question);
  // An image whose marker left the note, such as a comment the agent took, no longer shows.
  const markedNumbers = threadQuestionImageMarkerNumbers(question.id, notes);
  const noteImages = heldImages.flatMap((image) => {
    const number = threadQuestionImageNumber(question.id, image.name);
    return number !== null && markedNumbers.has(number)
      ? [{ image, number, marker: threadQuestionImageMarker(question.id, number) }]
      : [];
  });

  // An edit here supersedes the composer's, so the card stops saying the composer changed it.
  const changeNotes = (next: string, delayMs?: number) => {
    clearQuestionEditedFromComposer(threadRef, question.id);
    changeDraftNotes(next, delayMs);
  };
  const attachImages = async (field: HTMLTextAreaElement, files: ReadonlyArray<File>) => {
    const before = field.value;
    const start = field.selectionStart;
    const end = field.selectionEnd;
    const { error } = await holdQuestionNoteImages({
      threadRef,
      questionId: question.id,
      files,
      note: () => field.value,
      // In the same step that holds the images, so nothing sees an image without its marker.
      onHeld: (markers) => {
        const current = field.value;
        // At the caret when the note did not change meanwhile; otherwise after it.
        const [head, tail] =
          current === before ? [current.slice(0, start), current.slice(end)] : [current, ""];
        const lead = head === "" || /\s$/.test(head) ? "" : " ";
        changeNotes(`${head}${lead}${markers.join(" ")}${tail}`);
      },
    });
    if (error !== null) toastManager.add({ type: "error", title: error });
  };
  // Named, so the compiler keeps them stable and a keystroke does not render the note field.
  const typeNote = (event: ChangeEvent<HTMLTextAreaElement>) =>
    changeNotes(event.target.value, NOTE_SAVE_DELAY_MS);
  const pasteIntoNote = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files];
    if (!transferHasImage(files)) return;
    event.preventDefault();
    void attachImages(event.currentTarget, files);
  };
  const dragOverNote = (event: DragEvent<HTMLTextAreaElement>) => {
    if (event.dataTransfer.types.includes("Files")) event.preventDefault();
  };
  const dropOnNote = (event: DragEvent<HTMLTextAreaElement>) => {
    const files = [...event.dataTransfer.files];
    if (!transferHasImage(files)) return;
    // The chat's own drop target would put the image straight in the composer.
    event.preventDefault();
    event.stopPropagation();
    void attachImages(event.currentTarget, files);
  };
  const removeImage = (imageId: string, number: number) => {
    dropQuestionNoteImages(threadRef, question.id, [imageId]);
    changeNotes(withoutThreadQuestionImageMarkers(question.id, notes, new Set([number])));
  };
  const changeState = async (
    state: "open" | "deferred" | "withdrawn",
    snooze?: ThreadQuestionUpdateInput["snooze"],
  ) => {
    setBusy(true);
    const onTaken = state === "withdrawn" ? onDismiss?.(question.id) : undefined;
    await writer().flush(question.id, saveDraft);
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
    // Only once the server took it, so a refused dismissal keeps the question's chip, and a
    // dismissed question's response is never sent with the next message.
    if (state === "withdrawn" && result._tag === "Success") {
      removeFromComposer();
      onTaken?.();
    }
  };
  // Only the tag changes, so the snooze and composer stay as they are and nothing waits on it. Typed
  // notes save first, so the workspace the retag returns cannot replace them with an older draft.
  const retag = async (targetGroupId: GroupId | null) => {
    if (retagging) return;
    setRetagging(true);
    await writer().flush(question.id, saveDraft);
    const result = await update({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, id: question.id, targetGroupId },
    });
    setRetagging(false);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    refreshQuestions();
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: `${original.id}'s goal did not change`,
      description: error instanceof Error ? error.message : "The server refused it.",
    });
  };
  const toComposer = async (keep = keepOpen) => {
    setBusy(true);
    // Notes still waiting or in flight are part of what the user means to queue.
    let flushed = await writer().flush(question.id, saveDraft);
    // So is an edit made meanwhile, such as the second click of a double click taking back the pick.
    while (flushed !== null && writer().pending(question.id) !== null)
      flushed = await writer().flush(question.id, saveDraft);
    setBusy(false);
    return addQuestionResponseToComposer(threadRef, question, flushed, {
      keepOpen: keep,
      ref: original.id,
    });
  };
  // Only this moves the user on to the message box. A changed pick updates the message there and
  // leaves the keyboard on the card, where the next Ctrl+Enter must send nothing.
  const addToMessage = async () => {
    if (await toComposer()) onQueued?.();
  };
  const removeFromComposer = () => {
    removeQuestionAnswerFromComposer(threadRef, question.id);
    removeWaitingItemDiscuss(threadRef, "question", question.id);
  };
  const toggleKeepOpen = (next: boolean) => {
    setKeepOpenChoice(next);
    if (inComposer) void toComposer(next);
  };
  // Like a note edit, a pick supersedes the composer's. A chip in the composer turns into an
  // answer once something is picked and into a discussion once nothing is. Stable, so a
  // keystroke in the note does not render the options.
  const choose = useStableCallback((next: ReadonlyArray<string>) => {
    clearQuestionEditedFromComposer(threadRef, question.id);
    chooseDraft(next);
    if (!inComposer) return;
    const nextKind = questionResponseKind(
      { ...question, answer: { chosenOptionIds: next, notes, submittedAt: null } },
      keepOpen,
    );
    if (nextKind !== null && nextKind !== (discussing ? "discussion" : "answer")) void toComposer();
  });

  const closed = outcome !== null;
  const cardRef = useRef<HTMLElement>(null);
  const answerShortcut = useQuestionAnswerShortcut(cardRef, !closed, () => {
    if (usable && !inComposer && responseKind !== null && blocked === null) void addToMessage();
  });
  const reopenable = question.state === "answered" || question.state === "withdrawn";
  const reopen = () => {
    setExpanded(false);
    void changeState("open");
  };
  const reopenButton = reopenable ? (
    <HelpButton help={HELP.reopen} disabled={!canAct || busy} onClick={reopen}>
      Reopen
    </HelpButton>
  ) : null;
  // On a closed card the toggles end at the right edge, so the note button goes to their left.
  const keep = (
    <QuestionBookmarkButton
      threadRef={threadRef}
      questionId={original.id}
      noteSpace={closed ? "start" : "end"}
    />
  );
  const reveal = onReveal ?? ((id: string) => openQuestionCard(threadRef, id));
  const nextReference = (
    <NextReferenceButton
      item={{ kind: "question", questionId: question.id }}
      refLabel={original.id}
      pointers={questionPointers(question)}
    />
  );
  const questionLink = (id: string, label: string, help: string) => (
    <HelpButton help={help} onClick={() => reveal(id)}>
      {label}
    </HelpButton>
  );
  const replacesLink =
    replaces === null
      ? null
      : questionLink(
          replaces.id,
          `Replaces ${replaces.id}`,
          `This replaces ${replaces.id}. Show it.`,
        );
  const carriedNote = replacedQuestionNote(question, notes, replaces);
  const carryNoteButton =
    carriedNote === null || replaces === null ? null : (
      <HelpButton
        help={`Add the note you left on ${replaces.id} to this one.`}
        disabled={!usable}
        onClick={() => changeNotes(withCarriedNote(notes, carriedNote))}
      >
        Use note from {replaces.id}
      </HelpButton>
    );
  // A replaced question links to its replacement where its badge would be, so it says it once.
  const statusControl = (reserveWidth: boolean) =>
    question.state === "replaced" && question.replacedBy !== null ? (
      questionLink(
        question.replacedBy,
        `Replaced by ${question.replacedBy}`,
        `The agent asked this again as ${question.replacedBy}. Show it.`,
      )
    ) : (
      <QuestionStatusBadge status={status} reserveWidth={reserveWidth} />
    );

  const idFacts = {
    kind: "question",
    askedAt: original.createdAt,
    state: questionStatusLabel(status),
  } as const;
  // An answered question keeps its whole card, so scrolling back reads as it did when asked.
  const answered = question.state === "answered";
  if (closed && !answered && !expanded && correction === undefined) {
    return (
      <ThreadCardClosedLine
        id={inTimeline ? threadQuestionElementId(original.id) : undefined}
        label={`${original.id}: ${question.prompt}`}
        refLabel={threadQuestionRefLabel(original)}
        idFacts={idFacts}
        title={question.prompt}
        outcome={outcome}
        onExpand={() => setExpanded(true)}
        stackOnNarrow
      >
        {replacesLink}
        {statusControl(false)}
        {nextReference}
        {keep}
        {actions}
        {reopenButton}
      </ThreadCardClosedLine>
    );
  }

  // An expanded closed card keeps the open card's layout, read-only, so it can be inspected whole.
  const shown = closed
    ? closedQuestionShownAnswer(question, pendingNotes)
    : { chosenOptionIds, notes, unsentNote: "" };
  return (
    <ThreadCard
      id={inTimeline ? threadQuestionElementId(original.id) : undefined}
      quotedAs={{ source: threadQuestionCitationSource(original.id), threadRef }}
      attentionCard={question.state === "open" ? `question:${original.id}` : undefined}
      label={`${original.id}: ${question.prompt}`}
      waiting={editable && question.state === "open"}
      heading={
        <ThreadCardHeading
          refLabel={threadQuestionRefLabel(original)}
          idFacts={idFacts}
          title={question.prompt}
          editable={editable}
        />
      }
      onCollapse={
        closed && !answered && correction === undefined ? () => setExpanded(false) : undefined
      }
      ref={cardRef}
      // The title row holds only the ref, the title and the status, so the title keeps its width.
      controls={statusControl(true)}
      meta={
        <>
          {closed ? null : failed ? (
            <QuestionDraftNotSaved questionId={original.id} onRetry={retry} />
          ) : editedFromComposer ? (
            <span role="status" className="text-xs text-muted-foreground">
              Updated from the composer
            </span>
          ) : (
            <CardAge since={question.createdAt} verb="Asked" />
          )}
          {replacesLink}
          {carryNoteButton}
          {nextReference}
          <QuestionTargetMenu
            environmentId={threadRef.environmentId}
            questionId={original.id}
            targetGroupId={question.targetGroupId}
            // The server retags only a question still waiting on the user. A pending retag
            // leaves the control enabled, so focus stays on it once the menu closes.
            disabled={!canRetag || (question.state !== "open" && question.state !== "deferred")}
            onChange={(targetGroupId) => void retag(targetGroupId)}
          />
          {/* A closed card has no age here, so its marks sit beside Reopen, not on a line alone. */}
          {closed ? null : keep}
          {actions}
          {/* The chat shows descriptions in full; the Waiting view can cut them to one line. */}
          {!inTimeline &&
          renderOptions === undefined &&
          question.visual === undefined &&
          question.options.some((option) => option.description) ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-micro"
                    variant="contrast-outline"
                    aria-label={
                      descriptionsCollapsed
                        ? "Expand option descriptions"
                        : "Collapse option descriptions"
                    }
                    onClick={() => setDescriptionsCollapsed((current) => !current)}
                  />
                }
              >
                {descriptionsCollapsed ? <ChevronsUpDownIcon /> : <ChevronsDownUpIcon />}
              </TooltipTrigger>
              <TooltipPopup side="top">
                {descriptionsCollapsed
                  ? "Expand option descriptions"
                  : "Collapse option descriptions"}
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </>
      }
    >
      {question.details ? (
        <div className="text-sm text-muted-foreground">
          <ChatMarkdown text={question.details} cwd={undefined} threadRef={threadRef} />
        </div>
      ) : null}
      {question.options.length > 0 && renderOptions !== undefined ? (
        renderOptions({
          chosenOptionIds: shown.chosenOptionIds,
          disabled: closed || !canAct || !editable,
          onChoose: choose,
        })
      ) : question.options.length > 0 && question.visual?.grid === true ? (
        <VisualGridOptions
          question={question}
          chosenOptionIds={shown.chosenOptionIds}
          disabled={closed || !canAct || !editable}
          onChoose={choose}
        />
      ) : question.options.length > 0 && question.visual !== undefined ? (
        <VisualQuestionOptions
          question={question}
          threadRef={threadRef}
          chosenOptionIds={shown.chosenOptionIds}
          disabled={closed || !canAct || !editable}
          onChoose={choose}
        />
      ) : question.options.length > 0 ? (
        <QuestionOptions
          question={question}
          chosenOptionIds={shown.chosenOptionIds}
          disabled={closed || !canAct || !editable}
          collapsed={descriptionsCollapsed}
          onChoose={choose}
        />
      ) : null}
      {agentWithdrew ? (
        <p className="text-xs text-muted-foreground">
          The agent withdrew this. You can still answer it.
        </p>
      ) : null}
      {closed ? (
        // The box measures its note in its own text size, and a sent note is smaller than the field.
        <div className="text-sm">
          <QuestionNoteBox
            text={
              [shown.notes, shown.unsentNote && `Unsent note: ${shown.unsentNote}`]
                .filter(Boolean)
                .join("\n") || "No note"
            }
            note={
              <p
                className={cn(
                  "w-full px-2.5 py-1 text-sm whitespace-pre-wrap wrap-anywhere",
                  !shown.notes && !shown.unsentNote && "text-muted-foreground",
                )}
              >
                {shown.notes || (shown.unsentNote ? null : "No note")}
                {shown.unsentNote ? (
                  <span className={cn(shown.notes && "block")}>
                    <span className="text-muted-foreground">Unsent note: </span>
                    {shown.unsentNote}
                  </span>
                ) : null}
              </p>
            }
            actions={
              <>
                {keep}
                {reopenButton}
              </>
            }
          />
        </div>
      ) : (
        <QuestionNoteBox
          text={notes || (question.options.length > 0 ? "Add a note…" : "Your answer…")}
          note={
            <QuestionNoteField
              unstyled
              size="sm"
              rows={1}
              aria-label={`Note for ${original.id}`}
              maxLength={THREAD_QUESTION_NOTE_MAX_CHARS}
              placeholder={question.options.length > 0 ? "Add a note…" : "Your answer…"}
              value={notes}
              disabled={!canAct || !editable}
              className="w-full"
              onBlur={flushNote}
              onChange={typeNote}
              onPaste={pasteIntoNote}
              onDragOver={dragOverNote}
              onDrop={dropOnNote}
            />
          }
          actions={
            <>
              {agentWithdrew ? null : question.state === "deferred" ? (
                <>
                  <span className="text-xs text-muted-foreground">
                    <QuestionSnoozeLabel wake={snooze?.wake} turnsLeft={snoozeTurnsLeft} />
                  </span>
                  <HelpButton
                    help={editable ? HELP.reopen : HELP.sent}
                    disabled={!usable}
                    onClick={() => void changeState("open")}
                  >
                    Reopen
                  </HelpButton>
                </>
              ) : (
                <QuestionSnoozeMenu
                  disabled={!usable}
                  onSnooze={(snooze) => void changeState("deferred", snooze)}
                />
              )}
              {agentWithdrew ? null : (
                <HelpButton
                  help={editable ? HELP.dismiss : HELP.sent}
                  aria-label={`Dismiss ${original.id}`}
                  aria-description={editable ? HELP.dismiss : HELP.sent}
                  disabled={!usable}
                  onClick={() => void changeState("withdrawn")}
                >
                  Dismiss
                </HelpButton>
              )}
              {question.options.length === 0 && !agentWithdrew ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <label className="flex cursor-pointer items-center gap-1.5 px-1 text-xs text-muted-foreground" />
                    }
                  >
                    <Checkbox
                      variant="contrast"
                      checked={keepOpen}
                      disabled={!usable}
                      onCheckedChange={(checked) => toggleKeepOpen(checked === true)}
                    />
                    Keep open
                  </TooltipTrigger>
                  <TooltipPopup side="top" className="max-w-72">
                    {editable ? HELP.keepOpen : HELP.sent}
                  </TooltipPopup>
                </Tooltip>
              ) : null}
              <HelpButton
                help={
                  !editable
                    ? HELP.sent
                    : inComposer
                      ? HELP.remove
                      : responseKind === null
                        ? HELP.addDisabled
                        : (blocked ??
                          withShortcut(
                            responseKind === "discussion" ? HELP.addDiscussion : HELP.addAnswer,
                            answerShortcut,
                          ))
                }
                // A disabled primary button still reads as live, so Add is primary only when usable.
                variant={
                  !inComposer && usable && responseKind !== null && blocked === null
                    ? "default"
                    : "contrast-outline"
                }
                disabled={!usable || (!inComposer && (responseKind === null || blocked !== null))}
                onClick={() => (inComposer ? removeFromComposer() : void addToMessage())}
              >
                {inComposer ? "Remove from message" : "Add to message"}
              </HelpButton>
            </>
          }
        />
      )}
      {snooze?.note ? (
        <p className="text-xs whitespace-pre-wrap text-muted-foreground">{snooze.note}</p>
      ) : null}
      {!closed && noteImages.length > 0 ? (
        <ul aria-label={`Images for ${original.id}`} className="flex flex-wrap gap-1.5">
          {noteImages.map(({ image, number, marker }) => (
            <li
              key={image.id}
              className="flex items-start gap-1 rounded-md border border-foreground/30 p-0.5"
            >
              <Tooltip>
                <TooltipTrigger render={<span className="inline-flex" />}>
                  <ComposerImageThumbnail
                    file={image.file}
                    alt={marker}
                    className="h-10 w-auto max-w-24 rounded-sm object-contain"
                    fallback={<span className="block size-10 rounded-sm bg-muted" />}
                  />
                </TooltipTrigger>
                <TooltipPopup side="top">{marker}</TooltipPopup>
              </Tooltip>
              {editable ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-micro"
                        variant="contrast-outline"
                        aria-label={`Remove ${marker}`}
                        disabled={!usable}
                        onClick={() => removeImage(image.id, number)}
                      />
                    }
                  >
                    <XIcon />
                  </TooltipTrigger>
                  <TooltipPopup side="top">
                    Remove {marker} from this note and your message
                  </TooltipPopup>
                </Tooltip>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {correction === undefined ? null : (
        <QuestionCorrectionHistory
          correction={correction}
          sentNotes={sentNotes}
          threadRef={threadRef}
          openInThread={openCorrectionSourceInThread}
        />
      )}
      <QuestionSentNotes
        threadRef={threadRef}
        questionId={question.id}
        notes={sentNotes.filter((entry) => entry.questionId === question.id)}
      />
    </ThreadCard>
  );
}, sameCardProps);

import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  threadQuestionImageMarker,
  threadQuestionImageMarkerNumbers,
  threadQuestionImageNumber,
  threadQuestionImagesWithoutMarkers,
  threadQuestionStatus,
  withoutThreadQuestionImageMarkers,
} from "@weave/client-runtime/state/thread-questions";
import {
  questionPointers,
  waitingItemDiscussRecord,
} from "@weave/client-runtime/state/waiting-item-references";
import {
  ThreadQuestion,
  ThreadQuestionSentNote,
  threadQuestionAgentWithdrew,
  threadQuestionAnswerable,
  threadQuestionRefLabel,
  threadQuestionTitle,
  type ScopedThreadRef,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { ChevronsDownUpIcon, ChevronsUpDownIcon, XIcon } from "lucide-react";
import type { ChangeEvent, ClipboardEvent, DragEvent, ReactNode } from "react";
import { memo, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import {
  threadQuestionDraft,
  threadQuestionUpdate,
  useSaveQuestionDraft,
} from "../../state/threadQuestions";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { ComposerImageThumbnail } from "../chat/ComposerImageThumbnail";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { QuestionNoteBox } from "./QuestionNoteBox";
import { QuestionNoteField } from "./QuestionNoteField";
import { QuestionOptions } from "./QuestionOptions";
import { QuestionSentNotes } from "./QuestionSentNotes";
import { QuestionStatusBadge } from "./QuestionStatusBadge";
import { useQuestionAnswerShortcut } from "./questionAnswerShortcut";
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
import { questionAnswerForComposer } from "@weave/client-runtime/state/thread-question-composer";
import {
  addQuestionAnswersToComposer,
  removeQuestionAnswerFromComposer,
  useQuestionsInComposer,
} from "./questionComposer";
import { questionDraftWriter, type QuestionDraft } from "./questionDraftWriter";
import {
  dropQuestionNoteImages,
  holdQuestionNoteImages,
  transferHasImage,
  useQuestionNoteImages,
} from "./questionNoteImages";
import { useRightPanelStore } from "../../rightPanelStore";
import { revealQuestionInChat, threadQuestionElementId } from "./questionReveal";
import {
  removeWaitingItemDiscuss,
  toggleWaitingItemDiscuss,
  useWaitingItemsInComposer,
} from "../waiting/waitingItemComposer";

const NOTE_SAVE_DELAY_MS = 600;
const NO_CHOICE: ReadonlyArray<string> = [];

const HELP = {
  defer:
    "Set this aside. It leaves your count, and the agent may raise it again when the work needs it.",
  reopen: "Open this again so you can answer it.",
  dismiss: "Close this without answering. The agent is told with your next message.",
  discuss:
    "Put a reference to this question in the composer and write about it there. It stays open.",
  discussOff: "Take the reference to this question out of the composer.",
  answer: "Queue this answer to go with your next message.",
  answerDisabled: "Choose an option or add a note first.",
  cancel: "Take this answer out of your message. Your choice stays on the card.",
  sent: "Sent. Edit or cancel the queued message to change it.",
};

interface ThreadQuestionCardProps {
  readonly question: ThreadQuestion;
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
    previous.inTimeline === next.inTimeline &&
    previous.onReveal === next.onReveal &&
    previous.onQueued === next.onQueued &&
    previous.renderOptions === next.renderOptions &&
    sameQuestion(previous.question, next.question) &&
    sameQuestion(previous.replaces ?? null, next.replaces ?? null) &&
    sameSentNotes(previous.sentNotes ?? [], next.sentNotes ?? [])
  );
}

/**
 * One agent question. While open or deferred: its options, one row each, and one box holding the
 * note and the four buttons, so nothing appears or moves as the user chooses. Once closed: one
 * line with the outcome, which expands to the same card, read-only.
 */
export const ThreadQuestionCard = memo(function ThreadQuestionCard({
  question,
  threadRef,
  actions,
  inTimeline = false,
  replaces = null,
  sentNotes = [],
  onReveal,
  onQueued,
  renderOptions,
}: ThreadQuestionCardProps) {
  const canAct = useAtomValue(threadQuestionDraft.permissionAtom(threadRef.environmentId));
  const saveDraft = useSaveQuestionDraft(threadRef, (id, reason) =>
    toastManager.add({
      type: "error",
      title: `${id}'s draft did not save`,
      description: `${reason} What you typed stays on the card.`,
    }),
  );
  // Looked up where it is used: a writer held through the render reads as mutable to the
  // compiler, which then rebuilds every handler on each keystroke.
  const writer = () => questionDraftWriter(scopedThreadKey(threadRef));
  const update = useAtomCommand(threadQuestionUpdate);
  // The composer holds this question's answer, or a Discuss reference to it, or both.
  const answerInComposer = useQuestionsInComposer(threadRef).get(question.id) === "answer";
  const discussing = useWaitingItemsInComposer(threadRef, "question").has(question.id);
  // Local until the server returns them, so typing and choosing never wait on a round trip.
  const [pendingChoice, setPendingChoice] = useState<ReadonlyArray<string> | null>(null);
  const [pendingNotes, setPendingNotes] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [descriptionsCollapsed, setDescriptionsCollapsed] = useState(false);
  const chosenOptionIds = pendingChoice ?? question.answer?.chosenOptionIds ?? NO_CHOICE;
  const notes = pendingNotes ?? question.answer?.notes ?? "";
  const status = threadQuestionStatus(
    question,
    answerInComposer ? "answer" : discussing ? "discuss" : undefined,
  );
  const agentWithdrew = threadQuestionAgentWithdrew(question);
  const discussBlock = questionNoteDiscussBlock(notes);
  const waiting = threadQuestionAnswerable(question);
  const editable = waiting && status !== "sent";
  const usable = canAct && !busy && editable;
  const hasDraft = chosenOptionIds.length > 0 || notes.trim() !== "";
  const outcome = closedQuestionOutcome(question);
  const heldImages = useQuestionNoteImages(threadRef, question.id);
  // An image whose marker left the note, such as a comment the agent took, no longer shows.
  const markedNumbers = threadQuestionImageMarkerNumbers(question.id, notes);
  const noteImages = heldImages.flatMap((image) => {
    const number = threadQuestionImageNumber(question.id, image.name);
    return number !== null && markedNumbers.has(number)
      ? [{ image, number, marker: threadQuestionImageMarker(question.id, number) }]
      : [];
  });

  const edit = (change: Partial<QuestionDraft>, delayMs?: number) =>
    void writer()
      .edit(
        question.id,
        {
          chosenOptionIds: question.answer?.chosenOptionIds ?? [],
          notes: question.answer?.notes ?? "",
        },
        change,
        saveDraft,
        delayMs,
      )
      .then((saved) => {
        // A refused write keeps what was typed on the card, so nothing the user wrote is lost.
        if (!saved) return;
        // A later edit keeps its own pending value; this write only clears what it carried.
        setPendingChoice((current) => (current === change.chosenOptionIds ? null : current));
        setPendingNotes((current) => (current === change.notes ? null : current));
      });
  const choose = (next: ReadonlyArray<string>) => {
    setPendingChoice(next);
    edit({ chosenOptionIds: next });
  };
  const changeNotes = (next: string, delayMs?: number) => {
    setPendingNotes(next);
    edit({ notes: next }, delayMs);
    dropQuestionNoteImages(
      threadRef,
      question.id,
      threadQuestionImagesWithoutMarkers(question.id, heldImages, next),
    );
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
  const flushNote = () => void writer().flush(question.id, saveDraft);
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
  const changeState = async (state: "open" | "deferred" | "withdrawn") => {
    setBusy(true);
    await writer().flush(question.id, saveDraft);
    const result = await update({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, id: question.id, state },
    });
    setBusy(false);
    // Only once the server took it: a refused dismissal leaves the question and its chip alone.
    if (state === "withdrawn" && result._tag === "Success")
      removeWaitingItemDiscuss(threadRef, "question", question.id);
  };
  const toComposer = async () => {
    setBusy(true);
    // Notes still waiting or in flight are part of what the user means to queue.
    const flushed = await writer().flush(question.id, saveDraft);
    setBusy(false);
    const record = questionAnswerForComposer(threadRef.threadId, question, flushed);
    if (record !== null) {
      if (addQuestionAnswersToComposer(threadRef, [record])) onQueued?.();
    } else if (flushed === null)
      toastManager.add({
        type: "error",
        title: `${question.id}'s draft did not save`,
        description: "Try again once the connection is back.",
      });
  };

  const closed = outcome !== null;
  const cardRef = useRef<HTMLElement>(null);
  const answerShortcut = useQuestionAnswerShortcut(cardRef, !closed, () => {
    if (usable && !answerInComposer && hasDraft) void toComposer();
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
  const reveal =
    onReveal ??
    ((id: string) =>
      revealQuestionInChat(scopedThreadKey(threadRef), id, () =>
        useRightPanelStore.getState().open(threadRef, "questions", "tile-2"),
      ));
  const nextReference = (
    <NextReferenceButton
      item={{ kind: "question", questionId: question.id }}
      refLabel={question.id}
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
  const statusControl =
    question.state === "replaced" && question.replacedBy !== null ? (
      questionLink(
        question.replacedBy,
        `Replaced by ${question.replacedBy}`,
        `The agent asked this again as ${question.replacedBy}. Show it.`,
      )
    ) : (
      <QuestionStatusBadge status={status} />
    );

  if (closed && !expanded) {
    return (
      <ThreadCardClosedLine
        id={inTimeline ? threadQuestionElementId(question.id) : undefined}
        label={`${question.id}: ${question.prompt}`}
        refLabel={threadQuestionRefLabel(question)}
        title={question.prompt}
        outcome={outcome}
        onExpand={() => setExpanded(true)}
        stackOnNarrow
      >
        {replacesLink}
        {statusControl}
        {nextReference}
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
      id={inTimeline ? threadQuestionElementId(question.id) : undefined}
      label={`${question.id}: ${question.prompt}`}
      waiting={editable && question.state === "open"}
      heading={
        <ThreadCardHeading
          refLabel={threadQuestionRefLabel(question)}
          title={question.prompt}
          editable={editable}
        />
      }
      onCollapse={closed ? () => setExpanded(false) : undefined}
      ref={cardRef}
      controls={
        <>
          {actions}
          {replacesLink}
          {carryNoteButton}
          {closed ? null : <CardAge since={question.createdAt} verb="Asked" />}
          {statusControl}
          {nextReference}
          {renderOptions === undefined && question.options.some((option) => option.description) ? (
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
          actions={reopenButton}
        />
      ) : (
        <QuestionNoteBox
          text={notes || (question.options.length > 0 ? "Add a note…" : "Your answer…")}
          note={
            <QuestionNoteField
              unstyled
              size="sm"
              rows={1}
              aria-label={`Note for ${question.id}`}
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
                <HelpButton
                  help={editable ? HELP.reopen : HELP.sent}
                  disabled={!usable}
                  onClick={() => void changeState("open")}
                >
                  Reopen
                </HelpButton>
              ) : (
                <HelpButton
                  help={editable ? HELP.defer : HELP.sent}
                  disabled={!usable}
                  onClick={() => void changeState("deferred")}
                >
                  Not yet
                </HelpButton>
              )}
              {agentWithdrew ? null : (
                <HelpButton
                  help={editable ? HELP.dismiss : HELP.sent}
                  disabled={!usable}
                  onClick={() => void changeState("withdrawn")}
                >
                  Dismiss
                </HelpButton>
              )}
              {agentWithdrew ? null : (
                <HelpButton
                  help={
                    !editable
                      ? HELP.sent
                      : discussing
                        ? HELP.discussOff
                        : (discussBlock ?? HELP.discuss)
                  }
                  aria-label={`Discuss ${question.id}`}
                  aria-pressed={discussing}
                  disabled={!canAct || !editable || (!discussing && discussBlock !== null)}
                  onClick={(event) =>
                    toggleWaitingItemDiscuss(
                      threadRef,
                      waitingItemDiscussRecord({
                        itemKind: "question",
                        key: question.id,
                        ref: question.id,
                        title: threadQuestionTitle(question.prompt),
                      }),
                      event.currentTarget,
                    )
                  }
                >
                  Discuss
                </HelpButton>
              )}
              <HelpButton
                help={
                  !editable
                    ? HELP.sent
                    : answerInComposer
                      ? HELP.cancel
                      : hasDraft
                        ? answerShortcut
                          ? `${HELP.answer} (${answerShortcut})`
                          : HELP.answer
                        : HELP.answerDisabled
                }
                // A disabled primary button still reads as live, so Answer is primary only when usable.
                variant={!answerInComposer && usable && hasDraft ? "default" : "contrast-outline"}
                disabled={!usable || (!answerInComposer && !hasDraft)}
                onClick={() =>
                  answerInComposer
                    ? removeQuestionAnswerFromComposer(threadRef, question.id)
                    : void toComposer()
                }
              >
                {answerInComposer ? "Cancel" : "Answer"}
              </HelpButton>
            </>
          }
        />
      )}
      {!closed && noteImages.length > 0 ? (
        <ul aria-label={`Images for ${question.id}`} className="flex flex-wrap gap-1.5">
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
      <QuestionSentNotes threadRef={threadRef} questionId={question.id} notes={sentNotes} />
    </ThreadCard>
  );
}, sameCardProps);

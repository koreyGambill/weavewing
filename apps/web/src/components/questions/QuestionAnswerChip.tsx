import { useAtomValue } from "@effect/atom-react";
import { THREAD_QUESTION_NOTE_MAX_CHARS } from "@weave/client-runtime/state/thread-question-card";
import {
  composerQuestionAnswer,
  isThreadQuestionRecord,
  questionComposerDisplayRef,
  sentAnswerChosenOptionIds,
  threadQuestionChipLabel,
  threadQuestionImageMarkerNumbers,
  threadQuestionImageNumber,
  threadQuestionNoteWithoutImageMarkers,
  withoutThreadQuestionImageMarkers,
  type ComposerQuestionAnswer,
} from "@weave/client-runtime/state/thread-questions";
import { waitingItemDiscussRecord } from "@weave/client-runtime/state/waiting-item-references";
import {
  THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
  threadQuestionAnswerable,
  type ArtifactAnswerContextRecord,
  type ScopedThreadRef,
  type ThreadQuestion,
  type WaitingItemContextRecord,
} from "@weave/contracts";
import { CircleHelpIcon, MessageCircleIcon, NotebookTextIcon } from "lucide-react";
import { type ChangeEvent, type ReactNode, use } from "react";

import { useComposerDraftStore, useComposerQuestionNoteImages } from "../../composerDraftStore";
import {
  threadQuestionDraft,
  useThreadQuestionsWorkspace,
  waitingCardsEnvironmentIdsAtom,
} from "../../state/threadQuestions";
import { ComposerContextActionsContext } from "../composerContextActions";
import { ContextChip, ContextChipLabel } from "../ContextChip";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { ContextChipGoTo, ContextChipShell, type ContextChipGoToTarget } from "../contextChipParts";
import { openWaitingTile } from "./openThreadQuestions";
import { revealQuestionInChat } from "./questionReveal";
import { NoteImageGlyphs, type NoteImage } from "./NoteImageGlyphs";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { removeWaitingItemDiscuss } from "../waiting/waitingItemComposer";
import { WaitingItemChip } from "../waiting/WaitingItemChip";
import { removeQuestionAnswerFromComposer } from "./questionComposer";
import { QuestionDraftNotSaved } from "./QuestionDraftNotSaved";
import { QuestionNoteField } from "./QuestionNoteField";
import { QuestionOptions } from "./QuestionOptions";
import {
  markQuestionEditedFromComposer,
  NOTE_SAVE_DELAY_MS,
  useQuestionDraftEdits,
} from "./useQuestionDraftEdits";
import { CARD_ID_HELP } from "./CardIdLabel";

/** A sent chip keeps the recorded answer and can display its correction chain’s question reference. */
export interface SentChip {
  readonly copyMarkdown: string;
  readonly displayRef?: string | undefined;
  /** The message's images this chip's note marks. */
  readonly noteImages?: ReadonlyArray<NoteImage> | undefined;
  readonly onOpenImage?: ((imageId: string) => void) | undefined;
}

/**
 * A question's answer or discussion in the composer. An answer to this thread's question shows
 * the question's saved draft, not the record's copy, and opens to edit that draft as its card
 * does; anything else shows the record as staged. With `sent` it opens to the record as the
 * message sent it, read-only.
 */
export function QuestionAnswerChip({
  record,
  sent,
}: {
  readonly record: ArtifactAnswerContextRecord;
  readonly sent?: SentChip | undefined;
}) {
  const { threadRef } = use(ComposerContextActionsContext);
  if (sent !== undefined) return <SentQuestionAnswerChip record={record} sent={sent} />;
  if (!isThreadQuestionRecord(record) || record.artifactId === THREAD_QUESTION_COMMENTS_ARTIFACT_ID)
    return <StagedQuestionChip record={record} answer={null} />;
  if (threadRef === undefined) return <StagedQuestionChip record={record} answer={null} />;
  return <LiveQuestionAnswerChip record={record} threadRef={threadRef} />;
}

function StagedQuestionChip(props: {
  readonly record: ArtifactAnswerContextRecord;
  readonly answer: ComposerQuestionAnswer | null;
  readonly displayRef?: string;
}) {
  const { record } = props;
  const label = threadQuestionChipLabel(record, props.answer, props.displayRef);
  if (label === null)
    return (
      <ContextChipShell
        icon={<CircleHelpIcon />}
        label={record.label}
        tooltip={[record.question, record.choice, record.note].filter(Boolean).join("\n")}
      />
    );
  const discuss = record.artifactId === THREAD_QUESTION_COMMENTS_ARTIFACT_ID;
  const chip = (
    <ContextChipShell
      kind={discuss ? "neutral" : "question"}
      {...(props.answer?.status === "closed" ? { state: "unresolved" as const } : {})}
      icon={discuss ? <MessageCircleIcon /> : <CircleHelpIcon />}
      label={label.text}
      trailing={label.note ? <NotebookTextIcon aria-hidden="true" /> : undefined}
      aria-label={`${label.text}${label.note ? ", with a note" : ""}`}
      tooltip={[
        `${record.questionId}: ${record.question}`,
        record.choice,
        threadQuestionNoteWithoutImageMarkers(record.questionId, record.note),
        CARD_ID_HELP.question.answering,
      ]
        .filter(Boolean)
        .join("\n")}
    />
  );
  return isThreadQuestionRecord(record) ? (
    <>
      {chip}
      <StagedChipNoteImages questionId={record.questionId} />
    </>
  ) : (
    chip
  );
}

/** A staged chip's note images, which open but change only with the question's draft. */
function StagedChipNoteImages(props: { readonly questionId: string }) {
  const actions = use(ComposerContextActionsContext);
  const images = useComposerQuestionNoteImages(
    actions.composerTarget ?? actions.threadRef ?? null,
    props.questionId,
  );
  return (
    <NoteImageGlyphs
      images={images}
      owner={props.questionId}
      kind="question"
      composerLayer
      onOpen={actions.expandImage}
    />
  );
}

function LiveQuestionAnswerChip(props: {
  readonly record: ArtifactAnswerContextRecord;
  readonly threadRef: ScopedThreadRef;
}) {
  const { record, threadRef } = props;
  const { workspace } = useThreadQuestionsWorkspace(threadRef, true);
  const answer = composerQuestionAnswer(threadRef.threadId, record, workspace?.questions ?? null);
  const displayRef = questionComposerDisplayRef(record.questionId, workspace?.questions ?? []);
  if (answer === null || answer.status === "unknown" || answer.question === null)
    return <StagedQuestionChip record={record} answer={answer} displayRef={displayRef} />;
  return (
    <EditableQuestionAnswerChip
      record={record}
      threadRef={threadRef}
      answer={answer}
      displayRef={displayRef}
      question={answer.question}
    />
  );
}

function SentQuestionAnswerChip(props: {
  readonly record: ArtifactAnswerContextRecord;
  readonly sent: SentChip;
}) {
  const { record, sent } = props;
  const displayRef = sent.displayRef ?? record.questionId;
  const goTo = useQuestionGoTo(use(TimelineRowCtx).threadRef, record.questionId, displayRef);
  const label = threadQuestionChipLabel(record, null, displayRef);
  if (label === null || !isThreadQuestionRecord(record))
    return (
      <ContextChipShell
        icon={<CircleHelpIcon />}
        label={record.label}
        data-markdown-copy={sent.copyMarkdown}
        tooltip={[record.question, record.choice, record.note].filter(Boolean).join("\n")}
      />
    );
  const discuss = record.artifactId === THREAD_QUESTION_COMMENTS_ARTIFACT_ID;
  const kind = discuss ? "neutral" : "question";
  return (
    <>
      <QuestionChipPopover
        kind={kind}
        chipState={{}}
        icon={discuss ? <MessageCircleIcon /> : <CircleHelpIcon />}
        label={label.text}
        note={label.note}
        aria-label={`${label.text}${label.note ? ", with a note" : ""}. Show what was sent`}
        copyMarkdown={sent.copyMarkdown}
        question={{ id: record.questionId, prompt: record.question }}
        subtitle={`${displayRef} · ${discuss ? "discuss" : "sent answer"}`}
        goTo={goTo}
      >
        <SentAnswerBody
          choice={discuss ? "" : record.choice}
          note={threadQuestionNoteWithoutImageMarkers(record.questionId, record.note)}
          empty={discuss ? "Sent without a note." : "Sent without a choice or note."}
        />
      </QuestionChipPopover>
      <NoteImageGlyphs
        images={sent.noteImages ?? []}
        owner={record.questionId}
        kind={kind}
        onOpen={(imageId) => sent.onOpenImage?.(imageId)}
      />
    </>
  );
}

/** Go to a question's card, where the thread shows question cards. */
function useQuestionGoTo(
  threadRef: ScopedThreadRef | null | undefined,
  questionId: string,
  displayRef = questionId,
): ReadonlyArray<ContextChipGoToTarget> | undefined {
  const enabledIds = useAtomValue(waitingCardsEnvironmentIdsAtom);
  if (!threadRef || !enabledIds.includes(threadRef.environmentId)) return undefined;
  return [
    {
      label: `Go to ${displayRef}`,
      onSelect: () =>
        revealQuestionInChat(scopedThreadKey(threadRef), questionId, () =>
          openWaitingTile(threadRef),
        ),
    },
  ];
}

function SentAnswerBody(props: {
  readonly choice: string;
  readonly note: string;
  readonly empty: string;
}) {
  const note = props.note.trim();
  return (
    <div className="flex flex-col gap-1 text-sm">
      {props.choice ? <p className="font-medium wrap-break-word">{props.choice}</p> : null}
      {note ? <p className="whitespace-pre-wrap wrap-break-word">{note}</p> : null}
      {!props.choice && !note ? (
        <p className="text-xs text-muted-foreground">{props.empty}</p>
      ) : null}
    </div>
  );
}

const statusLine = {
  draft: null,
  empty: "Nothing is chosen or written, so this answer will not send. Choose or add a note.",
  sent: "This answer already went with a message. Edit that message to change it.",
  closed: "This question no longer waits, so this answer will not send.",
} as const;

function EditableQuestionAnswerChip(props: {
  readonly record: ArtifactAnswerContextRecord;
  readonly threadRef: ScopedThreadRef;
  readonly displayRef: string;
  readonly answer: Exclude<ComposerQuestionAnswer, { status: "unknown" }>;
  readonly question: ThreadQuestion;
}) {
  const { record, threadRef, question, displayRef } = props;
  const actions = use(ComposerContextActionsContext);
  const composerTarget = actions.composerTarget ?? threadRef;
  const noteImages = useComposerQuestionNoteImages(composerTarget, question.id);
  const goTo = useQuestionGoTo(threadRef, question.id, displayRef);
  const canAct = useAtomValue(threadQuestionDraft.permissionAtom(threadRef.environmentId));
  const draft = useQuestionDraftEdits(threadRef, question, (id, reason) =>
    toastManager.add({
      type: "error",
      title: `${id}'s draft did not save`,
      description: `${reason} What you typed stays in the composer.`,
    }),
  );
  const status = props.answer.status;
  const editable = canAct && (status === "draft" || status === "empty");
  // The label follows this chip's own edits before they save, as the card's fields do.
  const shown =
    status === "draft" || status === "empty"
      ? {
          ...props.answer,
          question: {
            ...question,
            answer: {
              submittedAt: null,
              ...question.answer,
              chosenOptionIds: draft.chosenOptionIds,
              notes: draft.notes,
            },
          },
        }
      : props.answer;
  const label = threadQuestionChipLabel(record, shown, displayRef);
  // The card says the composer changed it only once the change saved.
  const markOnSave = (saved: Promise<boolean>) =>
    void saved.then((ok) => ok && markQuestionEditedFromComposer(threadRef, question.id));
  const choose = (next: ReadonlyArray<string>) => markOnSave(draft.choose(next));
  const typeNote = (event: ChangeEvent<HTMLTextAreaElement>) =>
    markOnSave(draft.changeNotes(event.target.value, NOTE_SAVE_DELAY_MS));
  // Out of the message first, which also takes the marker off this chip's note, then out of the
  // question's draft, so the card follows.
  const removeImage = (imageId: string) => {
    const image = noteImages.find((entry) => entry.id === imageId);
    const number = image ? threadQuestionImageNumber(question.id, image.name) : null;
    if (number === null) return;
    useComposerDraftStore.getState().removeImage(composerTarget, imageId);
    markOnSave(
      draft.changeNotes(
        withoutThreadQuestionImageMarkers(question.id, draft.notes, new Set([number])),
      ),
    );
  };
  if (label === null) return null;
  const shownEmpty =
    status !== "sent" && draft.chosenOptionIds.length === 0 && draft.notes.trim() === "";
  const chipState = draft.failed
    ? { state: "invalid" as const }
    : status === "closed" || shownEmpty
      ? { state: "unresolved" as const }
      : {};
  const accessible = `${label.text}${label.note ? ", with a note" : ""}`;
  const message =
    status === "sent" || status === "closed"
      ? statusLine[status]
      : shownEmpty
        ? statusLine.empty
        : null;
  return (
    <>
      <QuestionChipPopover
        kind="question"
        chipState={chipState}
        icon={<CircleHelpIcon />}
        label={label.text}
        note={label.note}
        aria-label={`${accessible}${draft.failed ? ", not saved" : ""}. Show and edit the answer`}
        question={{ id: displayRef, prompt: question.prompt }}
        subtitle={`${displayRef} · ${question.multiSelect ? "pick any" : "pick one"}`}
        failed={draft.failed}
        onRetry={draft.retry}
        message={message}
        onRemove={() => removeQuestionAnswerFromComposer(composerTarget, question.id)}
        goTo={goTo}
      >
        {question.options.length > 0 ? (
          <QuestionOptions
            question={question}
            chosenOptionIds={
              status === "sent"
                ? sentAnswerChosenOptionIds(question, record)
                : draft.chosenOptionIds
            }
            disabled={!editable}
            collapsed
            onChoose={choose}
          />
        ) : null}
        <QuestionNoteField
          size="sm"
          rows={2}
          aria-label={`Note for ${displayRef}`}
          maxLength={THREAD_QUESTION_NOTE_MAX_CHARS}
          placeholder={question.options.length > 0 ? "Add a note…" : "Your answer…"}
          value={status === "sent" ? record.note : draft.notes}
          disabled={!editable}
          onBlur={draft.flushNote}
          onChange={typeNote}
        />
      </QuestionChipPopover>
      <NoteImageGlyphs
        images={noteImages}
        owner={question.id}
        kind="question"
        composerLayer
        onOpen={actions.expandImage}
        onRemove={editable ? removeImage : undefined}
      />
    </>
  );
}

/**
 * A question's chip that opens to the question and fields editing its draft, with the draft's
 * save state and a way to take the chip out of the message. The answer and Discuss chips share it.
 * Without `onRemove` it is a sent message's chip and shows only what was sent.
 */
function QuestionChipPopover(props: {
  readonly kind: "question" | "neutral";
  readonly chipState: { readonly state?: "invalid" | "unresolved" };
  readonly icon: ReactNode;
  readonly label: string;
  readonly note: boolean;
  readonly "aria-label": string;
  readonly copyMarkdown?: string | undefined;
  readonly question: Pick<ThreadQuestion, "id" | "prompt">;
  readonly subtitle: string;
  readonly failed?: boolean | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly message?: string | null | undefined;
  readonly onRemove?: (() => void) | undefined;
  readonly goTo?: ReadonlyArray<ContextChipGoToTarget> | undefined;
  readonly children: ReactNode;
}) {
  const { question } = props;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <ContextChip
            kind={props.kind}
            {...props.chipState}
            render={<button type="button" />}
            aria-label={props["aria-label"]}
            data-markdown-copy={props.copyMarkdown}
          />
        }
      >
        {props.icon}
        <ContextChipLabel>{props.label}</ContextChipLabel>
        {props.note ? <NotebookTextIcon aria-hidden="true" /> : null}
      </PopoverTrigger>
      <PopoverPopup side="top" width="lg" padding="compact">
        <div className="flex flex-col gap-2">
          <div>
            <PopoverTitle>{question.prompt}</PopoverTitle>
            <p className="text-xs text-muted-foreground">{props.subtitle}</p>
          </div>
          {props.children}
          {props.onRemove ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              {props.failed && props.onRetry ? (
                <QuestionDraftNotSaved questionId={question.id} onRetry={props.onRetry} />
              ) : (
                <p className="text-xs text-muted-foreground">
                  {props.message ?? `Edits here change the ${question.id} card too.`}
                </p>
              )}
              <Button size="xs" variant="outline" onClick={props.onRemove}>
                Remove from message
              </Button>
            </div>
          ) : null}
        </div>
        <ContextChipGoTo targets={props.goTo} />
      </PopoverPopup>
    </Popover>
  );
}

/**
 * A Discuss reference to one of this thread's questions in the composer. It opens to the
 * question and its note, the same draft note the card edits and the message sends with the
 * reference; anything else shows the reference as staged. With `sent` it opens to the note the
 * message sent, read-only.
 */
export function QuestionDiscussChip({
  record,
  sent,
}: {
  readonly record: WaitingItemContextRecord;
  readonly sent?: SentChip | undefined;
}) {
  const { threadRef } = use(ComposerContextActionsContext);
  if (sent !== undefined && record.itemKind === "question")
    return <SentQuestionDiscussChip record={record} sent={sent} />;
  if (sent !== undefined)
    return <WaitingItemChip record={record} copyMarkdown={sent.copyMarkdown} />;
  if (record.itemKind !== "question" || threadRef === undefined)
    return <WaitingItemChip record={record} />;
  return <LiveQuestionDiscussChip record={record} threadRef={threadRef} />;
}

function SentQuestionDiscussChip(props: {
  readonly record: WaitingItemContextRecord;
  readonly sent: SentChip;
}) {
  const { record } = props;
  const goTo = useQuestionGoTo(use(TimelineRowCtx).threadRef, record.key, record.ref);
  const hasNote = (record.note ?? "").trim() !== "";
  return (
    <QuestionChipPopover
      kind="neutral"
      chipState={{}}
      icon={<MessageCircleIcon />}
      label={record.label}
      note={hasNote}
      aria-label={`${record.label}${hasNote ? ", with a note" : ""}. Show what was sent`}
      copyMarkdown={props.sent.copyMarkdown}
      question={{ id: record.ref, prompt: record.title }}
      subtitle={`${record.ref} · discuss`}
      goTo={goTo}
    >
      <SentAnswerBody
        choice=""
        note={threadQuestionNoteWithoutImageMarkers(record.key, record.note ?? "")}
        empty="Sent without a note."
      />
    </QuestionChipPopover>
  );
}

function LiveQuestionDiscussChip(props: {
  readonly record: WaitingItemContextRecord;
  readonly threadRef: ScopedThreadRef;
}) {
  const { workspace } = useThreadQuestionsWorkspace(props.threadRef, true);
  const question = workspace?.questions.find((entry) => entry.id === props.record.key);
  if (question === undefined) return <WaitingItemChip record={props.record} />;
  const displayRef = questionComposerDisplayRef(
    question.id,
    workspace?.questions ?? [],
    props.record.ref,
  );
  return <EditableQuestionDiscussChip {...props} question={question} displayRef={displayRef} />;
}

function EditableQuestionDiscussChip(props: {
  readonly record: WaitingItemContextRecord;
  readonly threadRef: ScopedThreadRef;
  readonly question: ThreadQuestion;
  readonly displayRef: string;
}) {
  const { record, threadRef, question, displayRef } = props;
  const label =
    displayRef === record.ref
      ? record.label
      : waitingItemDiscussRecord({ ...record, ref: displayRef }).label;
  const composerTarget = use(ComposerContextActionsContext).composerTarget ?? threadRef;
  const canAct = useAtomValue(threadQuestionDraft.permissionAtom(threadRef.environmentId));
  const goTo = useQuestionGoTo(threadRef, question.id, displayRef);
  const draft = useQuestionDraftEdits(threadRef, question, (id, reason) =>
    toastManager.add({
      type: "error",
      title: `${id}'s draft did not save`,
      description: `${reason} What you typed stays in the composer.`,
    }),
  );
  const waiting = threadQuestionAnswerable(question) && question.sentInMessageId === undefined;
  const hasNote = draft.notes.trim() !== "";
  // A Discuss sends the note without its image markers and no images, which stay on the card.
  const keepsImages = threadQuestionImageMarkerNumbers(question.id, draft.notes).size > 0;
  const typeNote = (event: ChangeEvent<HTMLTextAreaElement>) =>
    void draft
      .changeNotes(event.target.value, NOTE_SAVE_DELAY_MS)
      .then((ok) => ok && markQuestionEditedFromComposer(threadRef, question.id));
  return (
    <QuestionChipPopover
      kind="neutral"
      chipState={draft.failed ? { state: "invalid" } : waiting ? {} : { state: "unresolved" }}
      icon={<MessageCircleIcon />}
      label={label}
      note={hasNote}
      aria-label={`${label}${hasNote ? ", with a note" : ""}${draft.failed ? ", not saved" : ""}. Show and edit the discussion`}
      question={{ id: displayRef, prompt: question.prompt }}
      subtitle={`${displayRef} · discuss`}
      failed={draft.failed}
      onRetry={draft.retry}
      message={
        !waiting
          ? statusLine.closed
          : keepsImages
            ? `Edits here change the ${displayRef} card too. Its images stay on the card.`
            : null
      }
      onRemove={() => removeWaitingItemDiscuss(composerTarget, "question", question.id)}
      goTo={goTo}
    >
      <QuestionNoteField
        size="sm"
        rows={3}
        aria-label={`Note for ${displayRef}`}
        maxLength={THREAD_QUESTION_NOTE_MAX_CHARS}
        placeholder="What to discuss…"
        value={draft.notes}
        disabled={!canAct || !waiting}
        onBlur={draft.flushNote}
        onChange={typeNote}
      />
    </QuestionChipPopover>
  );
}

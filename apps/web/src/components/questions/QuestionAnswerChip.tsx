import { useAtomValue } from "@effect/atom-react";
import { THREAD_QUESTION_NOTE_MAX_CHARS } from "@weave/client-runtime/state/thread-question-card";
import {
  composerQuestionAnswer,
  isThreadQuestionRecord,
  sentAnswerChosenOptionIds,
  threadQuestionChipLabel,
  type ComposerQuestionAnswer,
} from "@weave/client-runtime/state/thread-questions";
import {
  THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
  type ArtifactAnswerContextRecord,
  type ScopedThreadRef,
  type ThreadQuestion,
} from "@weave/contracts";
import { CircleHelpIcon, MessageCircleIcon, NotebookTextIcon } from "lucide-react";
import { type ChangeEvent, use } from "react";

import { threadQuestionDraft, useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import { ComposerContextActionsContext } from "../composerContextActions";
import { ContextChip, ContextChipLabel } from "../ContextChip";
import { ContextChipShell } from "../contextChipParts";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { removeQuestionAnswerFromComposer } from "./questionComposer";
import { QuestionDraftNotSaved } from "./QuestionDraftNotSaved";
import { QuestionNoteField } from "./QuestionNoteField";
import { QuestionOptions } from "./QuestionOptions";
import {
  markQuestionEditedFromComposer,
  NOTE_SAVE_DELAY_MS,
  useQuestionDraftEdits,
} from "./useQuestionDraftEdits";

/**
 * A question's answer or discussion in the composer. An answer to this thread's question shows
 * the question's saved draft, not the record's copy, and opens to edit that draft as its card
 * does; anything else shows the record as staged.
 */
export function QuestionAnswerChip({ record }: { readonly record: ArtifactAnswerContextRecord }) {
  const { threadRef } = use(ComposerContextActionsContext);
  if (!isThreadQuestionRecord(record) || record.artifactId === THREAD_QUESTION_COMMENTS_ARTIFACT_ID)
    return <StagedQuestionChip record={record} answer={null} />;
  if (threadRef === undefined) return <StagedQuestionChip record={record} answer={null} />;
  return <LiveQuestionAnswerChip record={record} threadRef={threadRef} />;
}

function StagedQuestionChip(props: {
  readonly record: ArtifactAnswerContextRecord;
  readonly answer: ComposerQuestionAnswer | null;
}) {
  const { record } = props;
  const label = threadQuestionChipLabel(record, props.answer);
  if (label === null)
    return (
      <ContextChipShell
        icon={<CircleHelpIcon />}
        label={record.label}
        tooltip={[record.question, record.choice, record.note].filter(Boolean).join("\n")}
      />
    );
  const discuss = record.artifactId === THREAD_QUESTION_COMMENTS_ARTIFACT_ID;
  return (
    <ContextChipShell
      kind={discuss ? "neutral" : "question"}
      {...(props.answer?.status === "closed" ? { state: "unresolved" as const } : {})}
      icon={discuss ? <MessageCircleIcon /> : <CircleHelpIcon />}
      label={label.text}
      trailing={label.note ? <NotebookTextIcon aria-hidden="true" /> : undefined}
      aria-label={`${label.text}${label.note ? ", with a note" : ""}`}
      tooltip={[`${record.questionId}: ${record.question}`, record.choice, record.note]
        .filter(Boolean)
        .join("\n")}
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
  if (answer === null || answer.status === "unknown" || answer.question === null)
    return <StagedQuestionChip record={record} answer={answer} />;
  return (
    <EditableQuestionAnswerChip
      record={record}
      threadRef={threadRef}
      answer={answer}
      question={answer.question}
    />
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
  readonly answer: Exclude<ComposerQuestionAnswer, { status: "unknown" }>;
  readonly question: ThreadQuestion;
}) {
  const { record, threadRef, question } = props;
  const composerTarget = use(ComposerContextActionsContext).composerTarget ?? threadRef;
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
  const label = threadQuestionChipLabel(record, shown);
  // The card says the composer changed it only once the change saved.
  const markOnSave = (saved: Promise<boolean>) =>
    void saved.then((ok) => ok && markQuestionEditedFromComposer(threadRef, question.id));
  const choose = (next: ReadonlyArray<string>) => markOnSave(draft.choose(next));
  const typeNote = (event: ChangeEvent<HTMLTextAreaElement>) =>
    markOnSave(draft.changeNotes(event.target.value, NOTE_SAVE_DELAY_MS));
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
    <Popover>
      <PopoverTrigger
        render={
          <ContextChip
            kind="question"
            {...chipState}
            render={<button type="button" />}
            aria-label={`${accessible}${draft.failed ? ", not saved" : ""}. Show and edit the answer`}
          />
        }
      >
        <CircleHelpIcon />
        <ContextChipLabel>{label.text}</ContextChipLabel>
        {label.note ? <NotebookTextIcon aria-hidden="true" /> : null}
      </PopoverTrigger>
      <PopoverPopup side="top" width="lg" padding="compact">
        <div className="flex flex-col gap-2">
          <div>
            <PopoverTitle>{question.prompt}</PopoverTitle>
            <p className="text-xs text-muted-foreground">
              {question.id} · {question.multiSelect ? "pick any" : "pick one"}
            </p>
          </div>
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
            aria-label={`Note for ${question.id}`}
            maxLength={THREAD_QUESTION_NOTE_MAX_CHARS}
            placeholder={question.options.length > 0 ? "Add a note…" : "Your answer…"}
            value={status === "sent" ? record.note : draft.notes}
            disabled={!editable}
            onBlur={draft.flushNote}
            onChange={typeNote}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            {draft.failed ? (
              <QuestionDraftNotSaved questionId={question.id} onRetry={draft.retry} />
            ) : (
              <p className="text-xs text-muted-foreground">
                {message ?? `Edits here change the ${question.id} card too.`}
              </p>
            )}
            <Button
              size="xs"
              variant="outline"
              onClick={() => removeQuestionAnswerFromComposer(composerTarget, question.id)}
            >
              Remove from message
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

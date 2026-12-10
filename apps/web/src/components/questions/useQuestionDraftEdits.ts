import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { threadQuestionImagesWithoutMarkers } from "@weave/client-runtime/state/thread-questions";
import type { ScopedThreadRef, ThreadQuestion } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { useState } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useSaveQuestionDraft } from "../../state/threadQuestions";
import { dropQuestionNoteImages, useQuestionNoteImages } from "./questionNoteImages";
import { questionDraftWriter, type QuestionDraft } from "./questionDraftWriter";

export const NOTE_SAVE_DELAY_MS = 600;
const NO_CHOICE: ReadonlyArray<string> = [];

/**
 * One question's draft as an editor shows it, the card's or its answer chip's: the saved choice
 * and note, overlaid with this editor's edits until they save, and the calls that change them.
 * Every editor of a thread writes through its one shared writer, so the edits merge in order.
 */
export function useQuestionDraftEdits(
  threadRef: ScopedThreadRef,
  question: Pick<ThreadQuestion, "id" | "answer">,
  onRefused?: (questionId: string, reason: string) => void,
) {
  const saveDraft = useSaveQuestionDraft(threadRef, onRefused);
  // Local until the server returns them, so typing and choosing never wait on a round trip.
  const [pendingChoice, setPendingChoice] = useState<ReadonlyArray<string> | null>(null);
  const [pendingNotes, setPendingNotes] = useState<string | null>(null);
  const heldImages = useQuestionNoteImages(threadRef, question.id);
  const chosenOptionIds = pendingChoice ?? question.answer?.chosenOptionIds ?? NO_CHOICE;
  const notes = pendingNotes ?? question.answer?.notes ?? "";
  // Looked up where it is used: a writer held through the render reads as mutable to the
  // compiler, which then rebuilds every handler on each keystroke.
  const writer = () => questionDraftWriter(scopedThreadKey(threadRef));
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
        // A refused write keeps what was typed, so nothing the user wrote is lost.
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
  const flushNote = () => void writer().flush(question.id, saveDraft);
  return {
    chosenOptionIds,
    notes,
    pendingNotes,
    heldImages,
    saveDraft,
    writer,
    choose,
    changeNotes,
    flushNote,
  };
}

const SHOWN_FROM_COMPOSER_MS = 4000;
const editedFromComposerAtom = Atom.family((_key: string) => Atom.make(false));
const editedFromComposerTimers = new Map<string, ReturnType<typeof setTimeout>>();
const editedKey = (threadRef: ScopedThreadRef, questionId: string) =>
  `${scopedThreadKey(threadRef)}:${questionId}`;

/**
 * Notes that a question's draft just changed from its answer chip in the composer, so its card
 * says so for a few seconds; a card edit clears it sooner.
 */
export function markQuestionEditedFromComposer(threadRef: ScopedThreadRef, questionId: string) {
  const key = editedKey(threadRef, questionId);
  appAtomRegistry.set(editedFromComposerAtom(key), true);
  const previous = editedFromComposerTimers.get(key);
  if (previous !== undefined) clearTimeout(previous);
  editedFromComposerTimers.set(
    key,
    setTimeout(
      () => clearQuestionEditedFromComposer(threadRef, questionId),
      SHOWN_FROM_COMPOSER_MS,
    ),
  );
}

export function clearQuestionEditedFromComposer(threadRef: ScopedThreadRef, questionId: string) {
  const key = editedKey(threadRef, questionId);
  const timer = editedFromComposerTimers.get(key);
  if (timer !== undefined) clearTimeout(timer);
  editedFromComposerTimers.delete(key);
  appAtomRegistry.set(editedFromComposerAtom(key), false);
}

export function useQuestionEditedFromComposer(threadRef: ScopedThreadRef, questionId: string) {
  return useAtomValue(editedFromComposerAtom(editedKey(threadRef, questionId)));
}

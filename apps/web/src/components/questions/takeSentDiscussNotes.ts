import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { discussNotesToTakeOff } from "@t3tools/client-runtime/state/waiting-item-references";
import type { ComposerContextRecord, ScopedThreadRef } from "@t3tools/contracts";

import { readThreadQuestionsWorkspace, saveQuestionDraftNow } from "../../state/threadQuestions";
import { questionDraftWriter } from "./questionDraftWriter";

/**
 * Takes the notes a message's Discuss references carried off their cards once the server accepted
 * the message, through each card's own draft save, so they live in the card's Sent list instead.
 * A card whose note changed since the send keeps what it holds.
 */
export function takeSentDiscussNotes(
  threadRef: ScopedThreadRef,
  records: ReadonlyArray<ComposerContextRecord>,
) {
  const writer = questionDraftWriter(scopedThreadKey(threadRef));
  const takeOff = discussNotesToTakeOff(records, {
    questions: readThreadQuestionsWorkspace(threadRef)?.questions ?? [],
    pendingNote: (questionId) => writer.pending(questionId)?.notes,
  });
  for (const { questionId, saved } of takeOff)
    void writer.edit(questionId, saved, { notes: "" }, saveQuestionDraftNow(threadRef));
}

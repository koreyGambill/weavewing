import { resolveQueuedEditExit } from "@weave/client-runtime/queued-run-edit";
import type {
  ChatAttachment,
  EnvironmentContextRecord,
  OrchestrationMessageContext,
  PageAnswerContextRecord,
  GoalContextRecord,
  ThreadContextRecord,
  WaitingItemContextRecord,
} from "@weave/contracts";
import { stripAttachmentOnlyBootstrapPrompt } from "@weave/shared/composerContextReferences";
import * as Equal from "effect/Equal";
import {
  composerDraftContent,
  composerDraftHasUserContent,
  flushComposerDrafts,
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { releaseDraftAttachments } from "../../lib/attachmentUploadQueue";
import { isResponseContextRecord } from "../../lib/composerContextRecords";
import {
  collectInlineContextIds,
  removeInlineContextReference,
} from "../../lib/composerContextReferences";
import { restoreTrackedAnswerDraft } from "../answers/trackedAnswerDraft";

function messageDraftContent(input: {
  readonly text: string;
  readonly context: OrchestrationMessageContext | undefined;
}) {
  const sentText = stripAttachmentOnlyBootstrapPrompt(input.text);
  const referenced = new Set(collectInlineContextIds(sentText));
  const records = (input.context?.records ?? []).filter((record) =>
    referenced.has(record.contextId),
  );
  // A reply shows above the composer while its message is edited, not as a chip in the text.
  // Only the reply the text still points at: a removed or replaced one stays behind as a record.
  const reply = records.find(isResponseContextRecord);
  const text = reply ? removeInlineContextReference(sentText, reply.contextId).prompt : sentText;
  return { text, records, reply };
}

/** The text `restoreMessageDraft` puts in the draft, without touching the draft. */
export function messageDraftText(input: Parameters<typeof messageDraftContent>[0]): string {
  return messageDraftContent(input).text;
}

/**
 * Replaces a draft with a message's text and the context chips a composer can hold again, and
 * returns the text it restored.
 */
export function restoreMessageDraft(input: {
  readonly target: ComposerThreadTarget;
  readonly text: string;
  readonly context: OrchestrationMessageContext | undefined;
  readonly trackedAsks: Parameters<typeof restoreTrackedAnswerDraft>[2];
}): string {
  const { target, context } = input;
  const { text, records, reply } = messageDraftContent(input);
  const store = useComposerDraftStore.getState();
  store.clearComposerContent(target);
  store.setPrompt(target, text);
  store.setThreadContexts(
    target,
    records.filter((record): record is ThreadContextRecord => record.kind === "thread"),
  );
  store.setEnvironmentContexts(
    target,
    records.filter((record): record is EnvironmentContextRecord => record.kind === "environment"),
  );
  store.setWaitingItems(
    target,
    records.filter((record): record is WaitingItemContextRecord => record.kind === "waiting-item"),
  );
  store.setPageAnswers(
    target,
    records.filter((record): record is PageAnswerContextRecord => record.kind === "page-answer"),
  );
  store.setGoals(
    target,
    records.filter((record): record is GoalContextRecord => record.kind === "goal"),
  );
  if (reply) store.setReplyTo(target, reply);
  restoreTrackedAnswerDraft(target, context, input.trackedAsks);
  return text;
}

/**
 * Puts a waiting message into the empty composer it goes back to, and stores that at once, so
 * closing the app before the server removes the message cannot lose it. Returns how to undo it, or
 * null when it could not be stored. Undoing leaves a composer alone that holds anything else by then.
 */
export function takeBackIntoDraft(
  message: Parameters<typeof restoreMessageDraft>[0],
): (() => void) | null {
  const content = () => {
    const draft = useComposerDraftStore.getState().getComposerDraft(message.target);
    return draft === null ? null : composerDraftContent(draft);
  };
  restoreMessageDraft(message);
  const placed = content();
  const undo = () => {
    if (Equal.equals(content(), placed))
      useComposerDraftStore.getState().clearComposerContent(message.target);
  };
  if (flushComposerDrafts()) return undo;
  undo();
  return null;
}

/** Staged attachments upload as soon as they are added, so a dropped edit must release them. */
export function discardQueuedEditDraft(target: ComposerThreadTarget): void {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(target);
  if (draft) {
    releaseDraftAttachments([...draft.images, ...draft.files]);
    for (const image of draft.images) {
      if (image.previewUrl.startsWith("blob:")) URL.revokeObjectURL(image.previewUrl);
    }
  }
  store.clearComposerContent(target);
}

export function recoverQueuedMessageEdit(input: {
  readonly editTarget: ComposerThreadTarget;
  readonly threadTarget: ComposerThreadTarget;
  readonly originalText: string;
  readonly removedExistingAttachment?: boolean;
}): "kept" | "discarded" | "clean" {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(input.editTarget);
  const recovery = resolveQueuedEditExit({
    editChanged:
      input.removedExistingAttachment === true ||
      (draft !== null &&
        (draft.prompt !== input.originalText || draft.images.length > 0 || draft.files.length > 0)),
    // A cleared edit has nothing to put back, so it can only be discarded.
    threadDraftEmpty:
      composerDraftHasUserContent(draft) &&
      !composerDraftHasUserContent(store.getComposerDraft(input.threadTarget)),
  });
  if (recovery === "kept") {
    store.moveComposerContent(input.editTarget, input.threadTarget);
    store.clearComposerContent(input.editTarget);
  } else {
    discardQueuedEditDraft(input.editTarget);
  }
  return recovery;
}

export async function prepareQueuedEditAttachments(input: {
  readonly existingAttachments: ReadonlyArray<ChatAttachment>;
  readonly images: ReadonlyArray<ComposerImageAttachment>;
  readonly files: ReadonlyArray<ComposerFileAttachment>;
  readonly uploadFiles: (
    files: ReadonlyArray<ComposerFileAttachment>,
  ) => Promise<ReadonlyArray<ChatAttachment>>;
  readonly readImage: (file: File) => Promise<string>;
}) {
  const files = input.files.length === 0 ? [] : await input.uploadFiles(input.files);
  if (files.length !== input.files.length)
    throw new Error("Retry or remove failed uploads before saving.");
  const images = await Promise.all(
    input.images.map(async (image) => ({
      type: "image" as const,
      id: image.id,
      name: image.name,
      mimeType: image.mimeType,
      sizeBytes: image.sizeBytes,
      dataUrl: await input.readImage(image.file),
      ...(image.source ? { source: image.source } : {}),
    })),
  );
  return [...input.existingAttachments, ...images, ...files];
}

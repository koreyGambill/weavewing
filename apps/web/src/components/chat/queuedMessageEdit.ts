import { resolveQueuedEditExit } from "@weave/client-runtime/queued-run-edit";
import type {
  ArtifactAnswerContextRecord,
  ChatAttachment,
  ComposerContextRecord,
  EnvironmentContextRecord,
  OrchestrationMessageContext,
  PageAnswerContextRecord,
  GoalContextRecord,
  RunId,
  ScopedThreadRef,
  ThreadContextRecord,
  WaitingItemContextRecord,
} from "@weave/contracts";
import {
  replaceComposerContextReferences,
  stripAttachmentOnlyBootstrapPrompt,
} from "@weave/shared/composerContextReferences";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import * as Equal from "effect/Equal";
import {
  composerDraftContent,
  composerDraftHasUserContent,
  composerQuestionNoteImageIds,
  flushComposerDrafts,
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerThreadDraftState,
  type ComposerThreadTarget,
  type PersistedComposerFileAttachment,
  type TrackedAnswerDraft,
} from "../../composerDraftStore";
import { readAttachmentUpload, releaseDraftAttachments } from "../../lib/attachmentUploadQueue";
import { fileContextReference, isResponseContextRecord } from "../../lib/composerContextRecords";
import { packStashImages, stashPrompt, stashRecords, type PackedStashImages } from "./stashPrompt";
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
    revokeImagePreviews(draft);
  }
  store.clearComposerContent(target);
}

function revokeImagePreviews(draft: ComposerThreadDraftState): void {
  for (const image of draft.images) {
    if (image.previewUrl.startsWith("blob:")) URL.revokeObjectURL(image.previewUrl);
  }
}

/** A message as it was when it left the queue. */
export interface LeftQueuedMessage {
  readonly text: string;
  readonly context: OrchestrationMessageContext | undefined;
  readonly attachments: ReadonlyArray<{ readonly id: string }>;
  /** The agent surely has it. Otherwise its answers stay in the edit; the server takes each once. */
  readonly delivered: boolean;
}

/** What an edit holds beyond its message. A second copy of an answer that went out is not kept. */
function addedByEdit(draft: ComposerThreadDraftState, message: LeftQueuedMessage) {
  const attachmentIds = new Set(message.attachments.map(({ id }) => id));
  const records = message.context?.records ?? [];
  const recordById = new Map<string, ComposerContextRecord>(
    records.map((record) => [record.contextId, record]),
  );
  const discussed = new Set<string>(message.context?.discussAnswers ?? []);
  const tracked = draft.trackedAnswer;
  return {
    images: draft.images.filter(({ id }) => !attachmentIds.has(id)),
    files: draft.files.filter(
      ({ id, uploadedAttachmentId }) =>
        !attachmentIds.has(readUploadedId(id) ?? uploadedAttachmentId ?? id),
    ),
    pageAnswers: draft.pageAnswers.filter(({ contextId }) => !recordById.has(contextId)),
    artifactAnswers: draft.artifactAnswers.filter(
      (answer) => !Equal.equals(recordById.get(answer.contextId), answer),
    ),
    trackedAnswer: {
      track: tracked?.track === true && message.context?.trackedAsk === undefined,
      discuss: tracked?.discuss.filter(({ id }) => !discussed.has(id)) ?? [],
    } satisfies TrackedAnswerDraft,
    replyTo:
      draft.replyTo !== null && !recordById.has(draft.replyTo.contextId) ? draft.replyTo : null,
  };
}

const readUploadedId = (id: string) => {
  const upload = readAttachmentUpload(id);
  return upload?.status === "ready" ? upload.attachmentId : undefined;
};

/** Takes out of an edit what its message already carried, and names the chips that stay behind. */
function detachFromMessage(
  target: ComposerThreadTarget,
  message: LeftQueuedMessage,
  added: ReturnType<typeof addedByEdit>,
): void {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(target);
  if (draft === null) return;
  const messageAnswers = (message.context?.records ?? []).filter(
    (record): record is ArtifactAnswerContextRecord =>
      record.kind === "artifact-answer" && "questionId" in record,
  );
  const referenced = new Set(collectInlineContextIds(draft.prompt));
  if (message.delivered) {
    store.setPageAnswers(target, added.pageAnswers);
    store.setArtifactAnswers(target, added.artifactAnswers);
    const staying = new Set(added.artifactAnswers.map(({ contextId }) => contextId));
    for (const { contextId } of messageAnswers) {
      if (staying.has(contextId)) continue;
      const { prompt } = store.getComposerDraft(target) ?? { prompt: "" };
      store.setPrompt(target, removeInlineContextReference(prompt, contextId).prompt);
    }
    store.setTrackedAnswer(target, added.trackedAnswer);
  } else {
    // The edit shows its message's question answers but leaves them with the message.
    const held = new Set(draft.artifactAnswers.map(({ contextId }) => contextId));
    store.addArtifactAnswers(
      target,
      messageAnswers.filter(({ contextId }) => referenced.has(contextId) && !held.has(contextId)),
      { appendReference: false },
    );
  }
  const now = store.getComposerDraft(target);
  if (now === null) return;
  // The message kept its own pictures, files and excerpts; a chip without one blocks sending.
  const left = new Set<string>((message.context?.records ?? []).map(({ contextId }) => contextId));
  for (const { contextId } of [
    ...now.threadContexts,
    ...now.environmentContexts,
    ...now.waitingItems,
    ...now.pageAnswers,
    ...now.goals,
    ...now.artifactAnswers,
  ])
    left.delete(contextId);
  store.setPrompt(target, chipsAsWords(now.prompt, left));
}

const chipsAsWords = (prompt: string, contextIds: ReadonlySet<string>) =>
  replaceComposerContextReferences(prompt, (reference) =>
    contextIds.has(reference.contextId) ? reference.label : reference.source,
  );

/**
 * Ends an unsaved edit. A changed one moves into the thread's draft when that is empty; "stash"
 * leaves it where it is for `stashQueuedEdit`, so the other draft stays as it is.
 */
export function recoverQueuedMessageEdit(input: {
  readonly editTarget: ComposerThreadTarget;
  /** Null while another edit covers the thread's draft, which then takes nothing. */
  readonly threadTarget: ComposerThreadTarget | null;
  readonly originalText: string;
  readonly removedExistingAttachment?: boolean;
  readonly message: LeftQueuedMessage;
}): "kept" | "stash" | "discarded" | "clean" {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(input.editTarget);
  const added = draft && addedByEdit(draft, input.message);
  // Another window can have saved the same words, so the message counts as well as the start.
  const textChanged =
    draft !== null &&
    draft.prompt.trim() !== input.originalText.trim() &&
    draft.prompt.trim() !== messageDraftText(input.message).trim();
  if (added) detachFromMessage(input.editTarget, input.message, added);
  const left = store.getComposerDraft(input.editTarget);
  const empty =
    left === null ||
    (left.prompt.trim() === "" &&
      left.images.length === 0 &&
      left.files.length === 0 &&
      left.trackedAnswer === undefined);
  const recovery = resolveQueuedEditExit({
    editChanged:
      input.removedExistingAttachment === true ||
      textChanged ||
      (added !== null &&
        (added.images.length > 0 ||
          added.files.length > 0 ||
          added.pageAnswers.length > 0 ||
          added.artifactAnswers.length > 0 ||
          added.trackedAnswer.track ||
          added.trackedAnswer.discuss.length > 0 ||
          added.replyTo !== null)),
    // A cleared edit has nothing to put back, so it can only be discarded.
    threadDraftEmpty:
      !empty &&
      input.threadTarget !== null &&
      !composerDraftHasUserContent(store.getComposerDraft(input.threadTarget)),
  });
  if (recovery === "discarded" && !empty) return "stash";
  if (recovery === "kept" && input.threadTarget !== null) {
    store.moveComposerContent(input.editTarget, input.threadTarget);
    store.clearComposerContent(input.editTarget);
  } else {
    discardQueuedEditDraft(input.editTarget);
  }
  return recovery;
}

/** A question chip's pictures stay with its question and come back with the chip. */
function stashableImages(target: ComposerThreadTarget) {
  const noteImageIds = composerQuestionNoteImageIds(target);
  const images = useComposerDraftStore.getState().getComposerDraft(target)?.images ?? [];
  return images.filter(({ id }) => !noteImageIds.has(id));
}

/** Packs the edit's pictures, again when the edit was opened and got others meanwhile. */
export async function packQueuedEditImages(
  target: ComposerThreadTarget,
): Promise<PackedStashImages> {
  const ids = () => stashableImages(target).map(({ id }) => id);
  const packing = ids();
  const packed = await packStashImages(stashableImages(target));
  return Equal.equals(ids(), packing) ? packed : packQueuedEditImages(target);
}

/**
 * Moves an interrupted edit into the prompt stash in one write, so a reload finds it either there or
 * still in its draft. Call it inside `changePromptStash`. Without a lasting entry the draft stays:
 * "unsaved" means that browser storage refused it, and the next page load tries again. "superseded" means that nothing was left to move by then.
 */
export function stashQueuedEdit(input: {
  readonly editTarget: ComposerThreadTarget;
  readonly thread: ScopedThreadRef;
  readonly runId: RunId;
  readonly pictures: PackedStashImages;
}): "stashed" | "stashed-until-reload" | "unsaved" | "superseded" {
  const { editTarget, thread, pictures } = input;
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(editTarget);
  if (draft === null) return "superseded";
  const images = stashableImages(editTarget);
  const files = draft.files.flatMap((file): PersistedComposerFileAttachment[] => {
    const upload = readAttachmentUpload(file.id);
    const uploaded =
      upload?.status === "ready"
        ? { attachmentId: upload.attachmentId, environmentId: upload.environmentId }
        : file.uploadedAttachmentId && file.uploadEnvironmentId
          ? { attachmentId: file.uploadedAttachmentId, environmentId: file.uploadEnvironmentId }
          : null;
    if (uploaded === null) return [];
    const { id, name, mimeType, sizeBytes, source } = file;
    return [{ id, name, mimeType, sizeBytes, ...uploaded, ...(source ? { source } : {}) }];
  });
  const stashedFileIds = new Set(files.map(({ id }) => id));
  const lostFiles = draft.files.filter(({ id }) => !stashedFileIds.has(id));
  const content = {
    // The stash holds neither of these, and their chips could not be sent without them.
    prompt: chipsAsWords(
      draft.prompt,
      new Set<string>([
        ...draft.waitingItems.map(({ contextId }) => contextId),
        ...lostFiles.map((file) => fileContextReference(file).contextId),
      ]),
    ),
    files,
    records: stashRecords(draft, images),
    ...(draft.trackedAnswer ? { trackedAnswer: draft.trackedAnswer } : {}),
  };
  // Windows that set the same edit aside make one entry; any difference makes another.
  const snapshot = JSON.stringify([
    input.runId,
    content,
    images.map(({ id }) => id),
    draft.waitingItems,
    lostFiles.map(({ id }) => id),
  ]);
  const { written, durable } = stashPrompt({
    ...content,
    id: `queued-edit:${bytesToHex(sha256(utf8ToBytes(snapshot)))}`,
    images: {
      ...pictures,
      unreadableImageNames: [
        ...pictures.unreadableImageNames,
        ...lostFiles.map(({ name }) => name),
      ],
    },
    thread,
  });
  if (!written) return "unsaved";
  if (!durable) return "stashed-until-reload";
  // The stash entry owns the uploads of its files now.
  releaseDraftAttachments([...draft.images, ...lostFiles]);
  revokeImagePreviews(draft);
  store.clearComposerContent(editTarget);
  return "stashed";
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

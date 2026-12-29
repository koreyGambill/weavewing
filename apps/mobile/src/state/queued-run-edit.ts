import type {
  ChatAttachment,
  ComposerContextRecord,
  MessageId,
  OrchestrationMessageContext,
  RunId,
  UploadChatAttachment,
} from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  replaceComposerContextReferences,
  stripAttachmentOnlyBootstrapPrompt,
} from "@weave/shared/composerContextReferences";
import * as Equal from "effect/Equal";
import { Atom } from "effect/reactivity";
import {
  howQueuedMessageLeft,
  makeQueuedRunEditStore,
  type QueuedRunsAtom,
} from "@weave/client-runtime/queued-run-edit";

import { uploadedComposerContext } from "../lib/composerContext";
import { appAtomRegistry } from "./atom-registry";
import {
  abortComposerDraftOperations,
  hasComposerDraftOperations,
} from "./composerDraftOperations";
import { queuedEditDraftKey } from "./queued-edit-draft-key";
import { setThreadComposerError } from "./thread-composer-error";
import {
  clearComposerDraft,
  getComposerDraftSnapshot,
  deleteStoredComposerDraft,
  moveInterruptedEdit,
  noteRemovedMessageAttachment,
  readQueuedEditTypedAt,
  setAsideEditsAtom,
  setComposerDraftContext,
  startQueuedEditDraft,
  updateComposerDraftContent,
  type InterruptedEditCause,
  type SetAsideEdit,
} from "./use-composer-drafts";

export interface QueuedRunEdit {
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly originalText: string;
  readonly existingAttachments: ReadonlyArray<ChatAttachment>;
  readonly context?: OrchestrationMessageContext;
  /** Removing a server attachment changes the message even when the draft looks untouched. */
  readonly removedExistingAttachment?: true;
}

const queuedRunEdits = makeQueuedRunEditStore<QueuedRunEdit>({
  registry: appAtomRegistry,
  label: "mobile-queued-run-edits",
});

export { queuedEditDraftKey } from "./queued-edit-draft-key";

export const getQueuedRunEdit = queuedRunEdits.get;

/**
 * The draft a sheet opened for `requestedKey` should edit now: a queued edit's
 * draft only while that edit is still open, else the thread's own draft.
 */
export function activeComposerDraftKey(
  threadKey: string,
  requestedKey: string,
  edit: QueuedRunEdit | null,
): string {
  if (requestedKey === threadKey) return threadKey;
  return edit !== null && queuedEditDraftKey(threadKey, edit.runId) === requestedKey
    ? requestedKey
    : threadKey;
}

export function useQueuedRunEdit(threadKey: string | null): QueuedRunEdit | null {
  const edits = useAtomValue(queuedRunEdits.atom);
  return threadKey === null ? null : (edits[threadKey] ?? null);
}

export const interruptedEditMessage: Record<InterruptedEditCause, string> = {
  sent: "Your message was sent before you saved your edit.",
  removed: "Your message was removed before you saved your edit.",
  unknown: "Your message left the queue before you saved your edit.",
  replaced: "You opened another message before you saved your edit.",
  restarted: "You left before you saved your edit.",
};

type ThreadProjection = Parameters<typeof howQueuedMessageLeft>[0];

/** Answers the agent got with the message, as it holds them, are not kept for a second time. */
function dropDeliveredAnswers(
  projection: ThreadProjection,
  edit: QueuedRunEdit,
  draftKey: string,
): void {
  const message = projection?.messages.find(({ id }) => id === edit.messageId);
  const given = new Map(message?.context?.records.map((record) => [record.contextId, record]));
  updateComposerDraftContent(draftKey, ({ text, context }) => {
    const gone = new Set(
      (context?.records ?? [])
        .filter((record) => isAnswer(record) && Equal.equals(given.get(record.contextId), record))
        .map(({ contextId }) => contextId),
    );
    return {
      text: replaceComposerContextReferences(text, (reference) =>
        gone.has(reference.contextId) ? "" : reference.source,
      ),
      context,
    };
  });
}

const isAnswer = ({ kind }: ComposerContextRecord) =>
  kind === "page-answer" || kind === "artifact-answer";

/** Whether the message says all of this already, such as after a save the app did not see finish. */
export function isAlreadyInMessage(edit: SetAsideEdit, projection: ThreadProjection): boolean {
  const run = projection?.runs.find(({ id }) => edit.key.endsWith(`~${id}`));
  const message = projection?.messages.find(({ id }) => id === run?.userMessageId);
  if (message === undefined) return false;
  const { text, attachments, context, messageEdit } = edit.draft;
  const given = new Map(message.context?.records.map((record) => [record.contextId, record]));
  const words = (value: string) =>
    replaceComposerContextReferences(value, ({ kind, label, source }) =>
      kind === "image" || kind === "file" ? label : source,
    ).trim();
  return (
    words(text) === words(stripAttachmentOnlyBootstrapPrompt(message.text)) &&
    (context?.records ?? []).every(
      (record) => !isAnswer(record) || Equal.equals(given.get(record.contextId), record),
    ) &&
    attachments.every(({ name, mimeType, sizeBytes }) =>
      message.attachments.some(
        (sent) => sent.name === name && sent.mimeType === mimeType && sent.sizeBytes === sizeBytes,
      ),
    ) &&
    !message.attachments.some(({ id }) => messageEdit?.removedAttachmentIds?.includes(id))
  );
}

const hasContent = (key: string) => {
  const { text, attachments } = getComposerDraftSnapshot(key);
  return text.trim().length > 0 || attachments.length > 0;
};

/**
 * Keeps what an unsaved edit changed: in the thread's composer when that is empty, above it
 * otherwise. Another message being opened leaves the composer to that one. False when storage
 * refuses, which leaves the edit as it is.
 */
async function keepInterruptedEdit(
  threadKey: string,
  edit: QueuedRunEdit,
  projection: ThreadProjection,
  replaced: boolean,
): Promise<boolean> {
  const draftKey = queuedEditDraftKey(threadKey, edit.runId);
  const how = howQueuedMessageLeft(projection, edit);
  const cause = replaced && how === "unknown" ? "replaced" : how;
  if (how === "sent") dropDeliveredAnswers(projection, edit, draftKey);
  if (!hasContent(draftKey)) {
    clearComposerDraft(draftKey);
    if (!replaced)
      setThreadComposerError(
        threadKey,
        `${interruptedEditMessage[cause]} Your changes were discarded.`,
      );
    return true;
  }
  const to = replaced || hasContent(threadKey) ? "row" : "message-box";
  const kept = await moveInterruptedEdit({ draftKey, threadKey, to, cause });
  if (!kept)
    setThreadComposerError(
      threadKey,
      "Your edit could not be stored, so it stays open. Free up space on this device.",
    );
  else if (to === "message-box")
    setThreadComposerError(
      threadKey,
      `${interruptedEditMessage[cause]} Your changes are in the message box.`,
    );
  return kept;
}

function isChanged(threadKey: string, edit: QueuedRunEdit): boolean {
  const { text, attachments } = getComposerDraftSnapshot(queuedEditDraftKey(threadKey, edit.runId));
  return (
    text !== edit.originalText || attachments.length > 0 || edit.removedExistingAttachment === true
  );
}

const TYPING_PAUSE_MS = 1_000;
const BUSY_RETRY_MS = 200;

const STORAGE_RETRY_MS = 5_000;

/**
 * Runs `then` once nobody types in the open edit, its pictures are ready and no save is under way.
 * The wait belongs to that edit, so it ends with it.
 */
function whenEditRests(threadKey: string, runId: RunId, then: (edit: QueuedRunEdit) => void): void {
  const edit = getQueuedRunEdit(threadKey);
  if (edit?.runId !== runId) return;
  const draftKey = queuedEditDraftKey(threadKey, runId);
  const busy =
    hasComposerDraftOperations(draftKey) ||
    threadKey in appAtomRegistry.get(queuedRunEdits.savingAtom);
  const wait = Math.max(
    readQueuedEditTypedAt(draftKey) + TYPING_PAUSE_MS - Date.now(),
    busy ? BUSY_RETRY_MS : 0,
  );
  if (wait <= 0) return then(edit);
  setTimeout(() => whenEditRests(threadKey, runId, then), wait);
}

/** The message whose pencil was pressed last in each thread, which alone counts after a wait. */
const lastPencil = new Map<string, QueuedRunEdit>();

/** `runs` is the thread's runs; the edit ends when its run leaves the queue. */
export function beginQueuedRunEdit(
  threadKey: string,
  edit: QueuedRunEdit,
  runs: QueuedRunsAtom,
  readProjection: () => ThreadProjection = () => null,
): void {
  lastPencil.set(threadKey, edit);
  const previous = getQueuedRunEdit(threadKey);
  // Its pencil was pressed again, so the open edit goes on.
  if (previous?.runId === edit.runId) return;
  const { runId } = edit;
  const open = () => {
    const waits = appAtomRegistry
      .get(runs)
      ?.some(({ id, status }) => id === edit.runId && status === "queued");
    if (lastPencil.get(threadKey) !== edit || waits === false) return;
    // The composer moves off the thread draft, so a paste or pick still running for it is dropped.
    abortComposerDraftOperations(threadKey);
    const draftKey = queuedEditDraftKey(threadKey, edit.runId);
    const originalText = stripAttachmentOnlyBootstrapPrompt(edit.originalText);
    clearComposerDraft(draftKey);
    startQueuedEditDraft(draftKey, originalText);
    setComposerDraftContext(draftKey, edit.context);
    queuedRunEdits.begin(
      threadKey,
      { ...edit, originalText },
      {
        runs,
        delayExit: (exit) => {
          const leave = () =>
            whenEditRests(threadKey, runId, (open) => {
              if (!isChanged(threadKey, open)) return exit();
              void keepInterruptedEdit(threadKey, open, readProjection(), false).then((kept) =>
                kept ? exit() : setTimeout(leave, STORAGE_RETRY_MS),
              );
            });
          leave();
        },
        onRunLeftQueue: () => clearComposerDraft(draftKey),
      },
    );
  };
  if (previous === null) return open();
  whenEditRests(threadKey, previous.runId, (replaced) => {
    if (lastPencil.get(threadKey) !== edit) return;
    if (!isChanged(threadKey, replaced)) {
      clearComposerDraft(queuedEditDraftKey(threadKey, replaced.runId));
      return open();
    }
    void keepInterruptedEdit(threadKey, replaced, readProjection(), true).then((kept) => {
      if (kept) open();
    });
  });
}

const UNDO_MS = 5_000;
/** Deleted edits that can still come back, by key. The app closing in between keeps them. */
export const deletedEditsAtom = Atom.make<Readonly<Record<string, ReturnType<typeof setTimeout>>>>(
  {},
).pipe(Atom.keepAlive, Atom.withLabel("mobile:deleted-set-aside-edits"));

export function undoDeleteSetAsideEdit(editKey: string): void {
  const { [editKey]: timer, ...others } = appAtomRegistry.get(deletedEditsAtom);
  clearTimeout(timer);
  appAtomRegistry.set(deletedEditsAtom, others);
}

/** The row stays hidden until the deletion is stored, and comes back when storage refuses it. */
export async function finishDeleteSetAsideEdit(threadKey: string, editKey: string): Promise<void> {
  if (!(await deleteStoredComposerDraft(editKey)))
    setThreadComposerError(
      threadKey,
      "Your edit could not be deleted. Free up space on this device.",
    );
  undoDeleteSetAsideEdit(editKey);
}

export function deleteSetAsideEdit(threadKey: string, editKey: string): void {
  appAtomRegistry.set(deletedEditsAtom, {
    ...appAtomRegistry.get(deletedEditsAtom),
    [editKey]: setTimeout(() => void finishDeleteSetAsideEdit(threadKey, editKey), UNDO_MS),
  });
}

/** A deleted thread takes its open and interrupted edits along, and whatever still waits for them. */
export function forgetThreadEdits(threadKey: string): void {
  endQueuedRunEdit(threadKey);
  for (const { key } of appAtomRegistry.get(setAsideEditsAtom(threadKey))) {
    undoDeleteSetAsideEdit(key);
    clearComposerDraft(key);
  }
}

export function removeQueuedRunEditAttachment(threadKey: string, attachmentId: string): void {
  const open = getQueuedRunEdit(threadKey);
  if (open !== null)
    noteRemovedMessageAttachment(queuedEditDraftKey(threadKey, open.runId), attachmentId);
  queuedRunEdits.update(threadKey, (edit) => ({
    ...edit,
    removedExistingAttachment: true,
    existingAttachments: edit.existingAttachments.filter(
      (attachment) => attachment.id !== attachmentId,
    ),
  }));
}

export function endQueuedRunEdit(
  threadKey: string,
  options?: { readonly deferAttachmentCleanup?: boolean },
): void {
  const edit = getQueuedRunEdit(threadKey);
  if (edit === null) return;
  lastPencil.delete(threadKey);
  clearComposerDraft(queuedEditDraftKey(threadKey, edit.runId), options);
  queuedRunEdits.end(threadKey);
}

/**
 * Claims the open edit for a save; while it runs, the save's result decides the
 * edit's fate. Null when there is no edit or a save is already in flight.
 */
export const startQueuedRunEditSave = queuedRunEdits.startSave;

/** Attachments replace wholesale; resend kept server attachments with uploads in composer order. */
export function resolveQueuedEditPayload(input: {
  readonly edit: QueuedRunEdit;
  readonly draftContext: OrchestrationMessageContext | undefined;
  readonly draftAttachments: ReadonlyArray<{ readonly id: string }>;
  readonly uploaded: ReadonlyArray<ChatAttachment | UploadChatAttachment>;
}): {
  readonly attachments: ReadonlyArray<ChatAttachment | UploadChatAttachment>;
  readonly context: OrchestrationMessageContext | undefined;
} {
  const attachments = [...input.edit.existingAttachments, ...input.uploaded];
  const rebound = uploadedComposerContext(
    input.draftContext,
    input.draftAttachments,
    input.uploaded,
  );
  if (rebound === undefined) return { attachments, context: undefined };
  const liveIds = new Set(
    attachments.flatMap((attachment) =>
      "id" in attachment && attachment.id ? [attachment.id] : [],
    ),
  );
  const records = rebound.records.filter(
    (record) => !("attachmentId" in record) || liveIds.has(record.attachmentId),
  );
  return {
    attachments,
    context: records.length > 0 ? { version: 1, records } : undefined,
  };
}

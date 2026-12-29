import type {
  ChatAttachment,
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
  readQueuedEditTypedAt,
  setComposerDraftContext,
  setQueuedEditAside,
  startQueuedEditDraft,
  takeBackSetAsideEdit,
  updateComposerDraftContent,
  type InterruptedEditCause,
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
  restarted: "The app closed before you saved your edit.",
};

/** Answers the agent surely has are not kept for a second time. */
function dropAnswersOf(edit: QueuedRunEdit, draftKey: string): void {
  const given = new Map(edit.context?.records.map((record) => [record.contextId, record]));
  updateComposerDraftContent(draftKey, ({ text, context }) => {
    const gone = new Set(
      (context?.records ?? [])
        .filter(
          (record) =>
            (record.kind === "page-answer" || record.kind === "artifact-answer") &&
            Equal.equals(given.get(record.contextId), record),
        )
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

/**
 * Ends an unsaved edit. A changed one goes back into the thread's composer when that is empty, and
 * waits above it otherwise. Another message being opened leaves the composer to that one.
 */
function interruptQueuedRunEdit(
  threadKey: string,
  edit: QueuedRunEdit,
  cause: InterruptedEditCause,
): void {
  const draftKey = queuedEditDraftKey(threadKey, edit.runId);
  const hasContent = (key: string) => {
    const { text, attachments } = getComposerDraftSnapshot(key);
    return text.trim().length > 0 || attachments.length > 0;
  };
  const { text, attachments } = getComposerDraftSnapshot(draftKey);
  const changed =
    text !== edit.originalText || attachments.length > 0 || edit.removedExistingAttachment === true;
  if (changed && cause === "sent") dropAnswersOf(edit, draftKey);
  if (!changed || !hasContent(draftKey)) {
    clearComposerDraft(draftKey);
    if (changed && cause !== "replaced")
      setThreadComposerError(
        threadKey,
        `${interruptedEditMessage[cause]} Your changes were discarded.`,
      );
    return;
  }
  const editKey = setQueuedEditAside(draftKey, cause);
  if (cause === "replaced" || hasContent(threadKey)) return;
  if (takeBackSetAsideEdit(threadKey, editKey))
    setThreadComposerError(
      threadKey,
      `${interruptedEditMessage[cause]} Your changes are in the message box.`,
    );
}

const TYPING_PAUSE_MS = 1_000;
const BUSY_RETRY_MS = 200;

/** Waits until nobody types in the open edit, its pictures are ready and no save is under way. */
function whenEditRests(threadKey: string, draftKey: string, run: () => void): void {
  const busy =
    hasComposerDraftOperations(draftKey) ||
    threadKey in appAtomRegistry.get(queuedRunEdits.savingAtom);
  const wait = Math.max(
    readQueuedEditTypedAt(draftKey) + TYPING_PAUSE_MS - Date.now(),
    busy ? BUSY_RETRY_MS : 0,
  );
  if (wait <= 0) return run();
  setTimeout(() => whenEditRests(threadKey, draftKey, run), wait);
}

/** The message whose pencil was pressed last in each thread, which alone counts after a wait. */
const lastPencil = new Map<string, QueuedRunEdit>();

/** `runs` is the thread's runs; the edit ends when its run leaves the queue. */
export function beginQueuedRunEdit(
  threadKey: string,
  edit: QueuedRunEdit,
  runs: QueuedRunsAtom,
  readProjection: () => Parameters<typeof howQueuedMessageLeft>[0] = () => null,
): void {
  lastPencil.set(threadKey, edit);
  const previous = getQueuedRunEdit(threadKey);
  // Its pencil was pressed again, so the open edit goes on.
  if (previous?.runId === edit.runId) return;
  const open = () => {
    const waits = appAtomRegistry
      .get(runs)
      ?.some(({ id, status }) => id === edit.runId && status === "queued");
    if (lastPencil.get(threadKey) !== edit || waits === false) return;
    const replaced = getQueuedRunEdit(threadKey);
    if (replaced !== null) interruptQueuedRunEdit(threadKey, replaced, "replaced");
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
        delayExit: (exit) => whenEditRests(threadKey, draftKey, exit),
        onRunLeftQueue: (_, left) =>
          interruptQueuedRunEdit(threadKey, left, howQueuedMessageLeft(readProjection(), left)),
      },
    );
  };
  if (previous === null) open();
  else whenEditRests(threadKey, queuedEditDraftKey(threadKey, previous.runId), open);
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

export function finishDeleteSetAsideEdit(editKey: string): void {
  clearComposerDraft(editKey);
  undoDeleteSetAsideEdit(editKey);
}

export function deleteSetAsideEdit(editKey: string): void {
  appAtomRegistry.set(deletedEditsAtom, {
    ...appAtomRegistry.get(deletedEditsAtom),
    [editKey]: setTimeout(() => finishDeleteSetAsideEdit(editKey), UNDO_MS),
  });
}

export function removeQueuedRunEditAttachment(threadKey: string, attachmentId: string): void {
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

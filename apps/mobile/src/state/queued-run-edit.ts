import type {
  ChatAttachment,
  ComposerContextRecord,
  MessageId,
  OrchestrationMessageContext,
  RunId,
  ScopedThreadRef,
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
import { draftWithReplyQuote, type SelectedPassage } from "../lib/replyCitation";
import { scopedThreadKey } from "../lib/scopedEntities";
import { appAtomRegistry } from "./atom-registry";
import {
  abortComposerDraftOperations,
  areComposerDraftOperationsMoving,
  hasComposerDraftOperations,
} from "./composerDraftOperations";
import { queuedEditDraftKey } from "./queued-edit-draft-key";
import { setThreadComposerError } from "./thread-composer-error";
import {
  clearComposerDraft,
  composerDraftsAtom,
  getComposerDraftSnapshot,
  isEditChanged,
  moveInterruptedEdit,
  noteRemovedMessageAttachment,
  readQueuedEditTypedAt,
  setComposerDraftText,
  setAsideEditsAtom,
  startQueuedEditDraft,
  takeBackSetAsideEdit,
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

type LeftMessage = NonNullable<ThreadProjection>["messages"][number];

/** Whether a record is an answer that the message holds just like this. */
const isAnswerOf = (message: LeftMessage | undefined, record: ComposerContextRecord) =>
  (record.kind === "page-answer" || record.kind === "artifact-answer") &&
  message?.context?.records.some((given) => Equal.equals(given, record)) === true;

/** Leaves out answers that the agent got with the message, as it holds them. */
function dropDeliveredAnswers(draftKey: string, message: LeftMessage | undefined): void {
  updateComposerDraftContent(draftKey, ({ text, context }) => ({
    context,
    text: replaceComposerContextReferences(text, ({ contextId, source }) =>
      context?.records.some(
        (record) => record.contextId === contextId && isAnswerOf(message, record),
      )
        ? ""
        : source,
    ),
  }));
}

/** The message of a waiting edit, and whether the agent surely has it. */
function messageOf(editKey: string, projection: ThreadProjection) {
  const run = projection?.runs.find(({ id }) => editKey.endsWith(`~${id}`));
  const message = projection?.messages.find(({ id }) => id === run?.userMessageId);
  if (run === undefined || message === undefined) return null;
  const how = howQueuedMessageLeft(projection, { runId: run.id, messageId: message.id });
  return { message, isQueued: run.status === "queued", isDelivered: how === "sent" };
}

/** Adds a waiting edit to the thread's draft. False, changing nothing, when its files do not fit. */
export function takeBackEdit(
  threadKey: string,
  editKey: string,
  projection: ThreadProjection,
): boolean {
  const left = messageOf(editKey, projection);
  if (left?.isDelivered) dropDeliveredAnswers(editKey, left.message);
  return takeBackSetAsideEdit(threadKey, editKey);
}

/** Whether the message says all of this already, such as after a save the app did not see finish. */
export function isAlreadyInMessage(edit: SetAsideEdit, projection: ThreadProjection): boolean {
  const left = messageOf(edit.key, projection);
  if (left === null || !(left.isQueued || left.isDelivered)) return false;
  const { message } = left;
  const { text, attachments, context, messageEdit } = edit.draft;
  const words = (value: string) =>
    replaceComposerContextReferences(value, ({ kind, label, source }) =>
      kind === "image" || kind === "file" ? label : source,
    ).trim();
  return (
    words(text) === words(stripAttachmentOnlyBootstrapPrompt(message.text)) &&
    (context?.records ?? []).every(
      (record) => !record.kind.endsWith("-answer") || isAnswerOf(message, record),
    ) &&
    attachments.every(({ uploadedAttachmentId }) =>
      message.attachments.some(({ id }) => id === uploadedAttachmentId),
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
  const missing = hasComposerDraftOperations(draftKey)
    ? ["An attachment you were adding is missing."]
    : [];
  const say = (...outcome: ReadonlyArray<string>) =>
    setThreadComposerError(threadKey, [interruptedEditMessage[cause], ...outcome].join(" "));
  if (!isEditChanged(getComposerDraftSnapshot(draftKey))) {
    if (missing.length > 0) say(...missing);
    return true;
  }
  if (how === "sent")
    dropDeliveredAnswers(
      draftKey,
      projection?.messages.find(({ id }) => id === edit.messageId),
    );
  if (!hasContent(draftKey)) return true;
  const waits = replaced || hasContent(threadKey);
  if (!(await moveInterruptedEdit(draftKey, cause, waits ? null : threadKey))) {
    say("Your changes could not be stored, so they stay open. Free up space on this device.");
    return false;
  }
  if (!waits) say("Your changes are in the message box.", ...missing);
  return true;
}

const TYPING_PAUSE_MS = 1_000;
const BUSY_RETRY_MS = 200;

/**
 * Runs `then` once nobody types in the open edit, its pictures are ready and no save is under way.
 * The wait belongs to that edit, so it ends with it.
 */
function whenEditRests(threadKey: string, runId: RunId, then: (edit: QueuedRunEdit) => void): void {
  const edit = getQueuedRunEdit(threadKey);
  if (edit?.runId !== runId) return;
  const draftKey = queuedEditDraftKey(threadKey, runId);
  const busy =
    areComposerDraftOperationsMoving(draftKey) ||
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
  const draftKey = queuedEditDraftKey(threadKey, runId);
  // Only the pencil pressed last counts after a wait, and only while its message still waits.
  const isWanted = () =>
    lastPencil.get(threadKey) === edit &&
    appAtomRegistry.get(runs)?.some(({ id, status }) => id === runId && status === "queued") !==
      false;
  const open = () => {
    if (!isWanted()) return;
    // The composer moves off the thread draft, so a paste or pick still running for it is dropped.
    abortComposerDraftOperations(threadKey);
    const originalText = stripAttachmentOnlyBootstrapPrompt(edit.originalText);
    clearComposerDraft(draftKey);
    startQueuedEditDraft(draftKey, originalText, edit.context);
    queuedRunEdits.begin(
      threadKey,
      { ...edit, originalText },
      {
        runs,
        delayExit: (exit) => {
          const leave = () =>
            whenEditRests(threadKey, runId, async (open) => {
              if (await keepInterruptedEdit(threadKey, open, readProjection(), false))
                return exit();
              // Storage refused. The next change to the edit tries again.
              const refused = getComposerDraftSnapshot(draftKey).text;
              const stop = appAtomRegistry.subscribe(composerDraftsAtom, () => {
                if (getComposerDraftSnapshot(draftKey).text === refused) return;
                stop();
                leave();
              });
            });
          leave();
        },
        onRunLeftQueue: () => clearComposerDraft(draftKey),
      },
    );
  };
  if (previous === null) return open();
  whenEditRests(threadKey, previous.runId, async (replaced) => {
    if (!isWanted()) return;
    if (!(await keepInterruptedEdit(threadKey, replaced, readProjection(), true))) return;
    clearComposerDraft(queuedEditDraftKey(threadKey, replaced.runId));
    open();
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

/** A deleted thread takes its draft and its edits along, and whatever still waits for them. */
export function forgetThreadDrafts(threadKey: string): void {
  clearComposerDraft(threadKey);
  endQueuedRunEdit(threadKey);
  for (const { key } of appAtomRegistry.get(setAsideEditsAtom(threadKey)))
    finishDeleteSetAsideEdit(key);
}

export function removeQueuedRunEditAttachment(threadKey: string, attachmentId: string): void {
  const open = getQueuedRunEdit(threadKey);
  if (open === null) return;
  noteRemovedMessageAttachment(queuedEditDraftKey(threadKey, open.runId), attachmentId);
  queuedRunEdits.update(threadKey, (edit) => ({
    ...edit,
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

/**
 * Quotes a passage in the draft the message box shows now, or says why it cannot. A save clears
 * the edit's draft when it succeeds, so nothing may be added to it meanwhile.
 */
export function quoteReplyInComposer(
  source: ScopedThreadRef & { readonly messageId: MessageId },
  passage: SelectedPassage,
): ReturnType<typeof draftWithReplyQuote> {
  const threadKey = scopedThreadKey(source.environmentId, source.threadId);
  if (threadKey in appAtomRegistry.get(queuedRunEdits.savingAtom))
    return { refusal: "Your edit is being saved. Try again in a moment." };
  const edit = getQueuedRunEdit(threadKey);
  const draftKey = edit === null ? threadKey : queuedEditDraftKey(threadKey, edit.runId);
  const quoted = draftWithReplyQuote(getComposerDraftSnapshot(draftKey).text, source, passage);
  if ("draft" in quoted) setComposerDraftText(draftKey, quoted.draft);
  return quoted;
}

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

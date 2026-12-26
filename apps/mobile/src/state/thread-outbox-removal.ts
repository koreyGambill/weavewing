import type { EnvironmentId } from "@weave/contracts";

import { appAtomRegistry } from "./atom-registry";
import { threadOutboxManager } from "./thread-outbox";
import type { QueuedThreadMessage } from "./thread-outbox-model";
import type { DraftComposerAttachment } from "../lib/composerImages";
import {
  attachmentFileUris,
  clearComposerDraft,
  composerDraftsAtom,
  flushComposerDrafts,
  releaseUnusedComposerAttachmentFiles,
  scheduleUnusedComposerAttachmentCleanup,
  stripAttachmentUploadReference,
  waitForComposerDraftsLoaded,
} from "./use-composer-drafts";

/** Clears drafts of removed new threads. Returns their attachments too, or null when that failed. */
async function attachmentsOfRemovedMessages(
  removedMessages: ReadonlyArray<QueuedThreadMessage>,
): Promise<ReadonlyArray<DraftComposerAttachment> | null> {
  const attachments = removedMessages.flatMap((message) => message.attachments);
  const removedCreations = removedMessages.filter((message) => message.creation !== undefined);
  if (removedCreations.length === 0) return attachments;

  try {
    await waitForComposerDraftsLoaded();
    const liveMessageIds = new Set(
      Object.values(appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom))
        .flat()
        .map((message) => message.messageId),
    );
    const drafts = appAtomRegistry.get(composerDraftsAtom);
    let clearedDraft = false;
    for (const message of removedCreations) {
      if (liveMessageIds.has(message.messageId)) {
        continue;
      }
      const draftKey = `pending-task:${message.messageId}`;
      const draft = drafts[draftKey];
      if (draft === undefined) {
        continue;
      }
      attachments.push(...draft.attachments);
      clearComposerDraft(draftKey, { deferAttachmentCleanup: true });
      clearedDraft = true;
    }
    if (clearedDraft) {
      await flushComposerDrafts();
    }
  } catch (error) {
    // Removal is already durable; retain files and report secondary cleanup failure without changing success.
    console.warn("[thread-outbox] failed to clean up removed pending task drafts", error);
    return null;
  }
  return attachments;
}

/** Returns false without releasing files if expectedRevision changed or canRemove rejects current ownership. */
export async function removeThreadOutboxMessage(
  message: QueuedThreadMessage,
  expectedRevision?: number,
  canRemove?: () => boolean,
): Promise<boolean> {
  const removed = await threadOutboxManager.remove(message, expectedRevision, canRemove);
  if (removed === null) {
    return false;
  }
  // Clean the removed payload; accepted updates may contain files absent from the caller's snapshot.
  const attachments = await attachmentsOfRemovedMessages([removed]);
  if (attachments !== null) scheduleUnusedComposerAttachmentCleanup(attachments);
  return true;
}

/** Returns what could not be deleted: whether messages are still stored, and attachment files. */
export async function clearThreadOutboxEnvironment(
  environmentId: EnvironmentId,
): Promise<{ readonly messagesLeft: boolean; readonly filesLeft: ReadonlyArray<string> }> {
  // Use the actual removed set, including persisted messages missed by an earlier failed hydration.
  const { removed, left } = await threadOutboxManager.clearEnvironment(environmentId);
  const attachments = await attachmentsOfRemovedMessages(removed);
  return {
    messagesLeft: left.length > 0,
    filesLeft:
      attachments === null
        ? removed.flatMap((message) => attachmentFileUris(message.attachments))
        : // As for drafts: the removal would wait for its own server to drop the uploads.
          await releaseUnusedComposerAttachmentFiles(
            attachments.map(stripAttachmentUploadReference),
          ),
  };
}

import { OutgoingConversationCheck } from "../../threadHandoff";
import type { ChatComposerProps } from "./ChatComposer";
import {
  type ComposerContextRecord,
  type EnvironmentId,
  type PreviewAnnotationPayload,
  type ScopedThreadRef,
  type ThreadContextRecord,
} from "@weave/contracts";
import {
  type ComposerFileAttachment,
  type ComposerThreadDraftState,
  type PersistedComposerFileAttachment,
  composerFileDedupKey,
  composerFileMatchesReattachMarker,
  composerFileNeedsReattach,
  composerQuestionNoteImageIds,
  composerTargetKey,
  hydrateImagesFromPersisted,
  isQueuedRunEditDraft,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { type ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import { dropsRefusedReference } from "../composerInlineTokenPaste";
import {
  changePromptStash,
  type PromptStashEntry,
  usePromptStashStore,
} from "../../promptStashStore";
import { announceClosedStashThread, readStashThread } from "./stashThread";
import { stashPrompt, stashRecords } from "./stashPrompt";
import type { PendingUserInputProgress } from "../../pendingUserInput";
import { type PendingUserInput } from "../../session-logic";
import { type ReviewCommentContext } from "../../reviewCommentContext";
import { collapseExpandedComposerCursor } from "../../composer-logic";
import { collectComposerPromptInlineTokens } from "../../composer-editor-mentions";
import {
  collectInlineContextIds,
  formatInlineContextReference,
} from "~/lib/composerContextReferences";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { pendingDraftWork } from "./pendingDraftWork";
import { countPreparingComposerImages } from "./preparingComposerImages";
import { imageContextReference, isResponseContextRecord } from "~/lib/composerContextRecords";
import { randomUUID } from "~/lib/utils";
import {
  readAttachmentUpload,
  releaseAttachmentUpload,
  releasePersistedAttachmentUpload,
  verifyStashedAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import { composerImageDedupKey } from "./composerAttachmentFiles";
import { replaceComposerContextReferences } from "@weave/shared/composerContextReferences";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { registerCommands } from "../../shortcuts/dispatcher";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../../terminalUiStateStore";
import { toastManager } from "../ui/toast";
import type { useComposerTriggerState } from "./useComposerTriggerState";
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  use,
  useEffect,
  useRef,
  useState,
} from "react";
import { BackgroundThreadContext } from "./backgroundThread";
import {
  isInSideChatPane,
  messageBoxPaneKey,
  relatedPaneHasMessageBox,
  RelatedThreadWorkspaceContext,
} from "../../lib/sideChatPane";
import {
  eventPathContainsSelector,
  TYPE_TO_FOCUS_EDITABLE_SELECTOR,
} from "./composerFocusRedirect";
import { useStableCallback } from "../../hooks/useStableCallback";

/** How long an entry waits for its thread to open; a later visit is no longer about it. */
const RESTORE_REQUEST_MS = 30_000;

/**
 * The prompt stash: saving the draft aside, restoring or deleting an entry, the badge pulse,
 * and the stash shortcut. Its state lives here so the composer body only wires it up.
 */
export function useComposerStash(input: {
  readonly environmentId: EnvironmentId;
  readonly composerDraftTarget: ChatComposerProps["composerDraftTarget"];
  readonly promptRef: ChatComposerProps["promptRef"];
  readonly readAttachmentDraft: () => Pick<ComposerThreadDraftState, "images" | "files">;
  readonly readTerminalContexts: () => ComposerThreadDraftState["terminalContexts"];
  readonly routeThreadRef: ChatComposerProps["routeThreadRef"];
  readonly projectSelectionRequired: boolean;
  readonly pendingUserInputs: ReadonlyArray<PendingUserInput>;
  readonly activePendingProgress: PendingUserInputProgress | null;
  readonly prompt: string;
  readonly composerMenuOpen: boolean;
  readonly isComposerCollapsedMobile: boolean;
  readonly composerPreviewAnnotations: ReadonlyArray<PreviewAnnotationPayload>;
  readonly composerReviewComments: ReadonlyArray<ReviewCommentContext>;
  readonly composerThreadContexts: ReadonlyArray<ThreadContextRecord>;
  readonly attachmentTargetKey: string;
  readonly isComposerDraftTargetOpen: (targetKey: string) => boolean;
  readonly composerEditorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly isRevertingCheckpoint: () => boolean;
  readonly setComposerCursor: Dispatch<SetStateAction<number>>;
  readonly setComposerTrigger: ReturnType<typeof useComposerTriggerState>["setTrigger"];
  readonly importContextRecords: (
    records: ReadonlyArray<ComposerContextRecord>,
    sourceEnvironmentId: EnvironmentId | null,
    threadDraftTarget?: ChatComposerProps["composerDraftTarget"],
  ) => ReadonlyMap<string, string>;
  readonly openThread: (threadRef: ScopedThreadRef) => void;
  readonly onOpenMenu?: () => void;
  readonly expandMobileComposer: () => void;
}) {
  const {
    environmentId,
    composerDraftTarget,
    promptRef,
    readAttachmentDraft,
    readTerminalContexts,
    routeThreadRef,
    projectSelectionRequired,
    pendingUserInputs,
    activePendingProgress,
    prompt,
    composerMenuOpen,
    isComposerCollapsedMobile,
    composerPreviewAnnotations,
    composerReviewComments,
    composerThreadContexts,
    attachmentTargetKey,
    isComposerDraftTargetOpen,
    composerEditorRef,
    isRevertingCheckpoint,
    setComposerCursor,
    setComposerTrigger,
    importContextRecords,
    expandMobileComposer,
  } = input;
  const getComposerDraft = useComposerDraftStore((store) => store.getComposerDraft);
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const setComposerDraftReplyTo = useComposerDraftStore((store) => store.setReplyTo);
  const addComposerDraftImages = useComposerDraftStore((store) => store.addImages);
  const addComposerDraftFiles = useComposerDraftStore((store) => store.addFiles);
  const removeComposerDraftPreviewAnnotation = useComposerDraftStore(
    (store) => store.removePreviewAnnotation,
  );
  const removeComposerDraftReviewComment = useComposerDraftStore(
    (store) => store.removeReviewComment,
  );
  const clearComposerDraftTerminalContexts = useComposerDraftStore(
    (store) => store.clearTerminalContexts,
  );
  const clearComposerDraftPromptAndImages = useComposerDraftStore(
    (store) => store.clearComposerPromptAndImages,
  );
  const setComposerDraftThreadContexts = useComposerDraftStore((store) => store.setThreadContexts);
  const setComposerDraftArtifactAnswers = useComposerDraftStore(
    (store) => store.setArtifactAnswers,
  );
  const setComposerDraftEnvironmentContexts = useComposerDraftStore(
    (store) => store.setEnvironmentContexts,
  );
  const [isStashMenuOpen, setIsStashMenuOpen] = useState(false);
  // Each stash bumps the key; the badge replays its one-shot pulse animation per key.
  const [stashPulseKey, setStashPulseKey] = useState(0);
  const toggleMenu = () => {
    if (!isStashMenuOpen) input.onOpenMenu?.();
    setIsStashMenuOpen(!isStashMenuOpen);
  };
  const stashInFlightRef = useRef<Set<string>>(new Set());

  const stashQueue = usePromptStashStore((state) => state.entries);
  const takeStashEntry = usePromptStashStore((state) => state.takeEntry);

  const pulseStashBadge = () => {
    setStashPulseKey((key) => key + 1);
  };

  // Stable, so the check after the verify await sees a question that opened during it.
  const refuseMachinesInAnswer = useStableCallback((menuEntry: PromptStashEntry) => {
    // An answer to an agent's question carries no machines, so restoring here would drop them.
    if (
      pendingUserInputs.length > 0 &&
      menuEntry.records?.some((record) => record.kind === "environment")
    ) {
      toastManager.add({
        type: "error",
        title: "Stashed machines can't go in an answer",
        description: "Restore this prompt after the agent's question is answered.",
      });
      return true;
    }
    return false;
  });

  /** Answers go back only into their own thread, so an entry with some is restored over there. */
  const sendToOwnThread = async (menuEntry: PromptStashEntry) => {
    const { thread } = menuEntry;
    if (!thread) return false;
    const threadKey = scopedThreadKey(thread);
    if (threadKey !== scopedThreadKey(routeThreadRef)) {
      const state = await readStashThread(thread);
      if (state !== "open") {
        announceClosedStashThread(menuEntry, state);
        return true;
      }
      setIsStashMenuOpen(false);
      usePromptStashStore.setState({
        restoreRequest: { entryId: menuEntry.id, threadKey, requestedAt: Date.now() },
      });
      input.openThread(thread);
      return true;
    }
    if (typeof composerDraftTarget !== "string") return false;
    toastManager.add({
      type: "error",
      title: "Stashed answers can't go into a queued message",
      description: "Save or cancel your edit, then restore this prompt.",
    });
    return true;
  };

  const reportRefusedRemoval = (action: "restore" | "delete") => {
    toastManager.add({
      type: "error",
      title: `Could not ${action} this prompt`,
      description: "Browser storage rejected the change, so the prompt is still under Stashes.",
      data: { hideCopyButton: true },
    });
  };

  const placeStashEntry = (entry: PromptStashEntry, expiredAttachmentIds: ReadonlySet<string>) => {
    // Restoring chips appends their references to the stored prompt; the stashed prompt below
    // carries them already, so it goes after the prompt as it was before any of them.
    const currentPrompt = promptRef.current;
    const rewrittenContextIds = entry.records
      ? importContextRecords(entry.records, null, composerDraftTarget)
      : new Map<string, string>();
    // Setting the chips again brings back the images their question notes mark.
    const restoredAnswers = getComposerDraft(composerDraftTarget)?.artifactAnswers ?? [];
    if (entry.records?.some((record) => record.kind === "artifact-answer"))
      setComposerDraftArtifactAnswers(composerDraftTarget, restoredAnswers);
    // A reply only makes sense in the thread that holds the response, and one already pending wins.
    const stashedReply = entry.records?.find(isResponseContextRecord);
    if (
      stashedReply &&
      !getComposerDraft(composerDraftTarget)?.replyTo &&
      typeof composerDraftTarget !== "string" &&
      stashedReply.citation.threadId === composerDraftTarget.threadId &&
      stashedReply.citation.environmentId === composerDraftTarget.environmentId
    ) {
      setComposerDraftReplyTo(composerDraftTarget, stashedReply);
    }
    const stashedTracking = entry.trackedAnswer;
    if (stashedTracking) {
      const now = getComposerDraft(composerDraftTarget)?.trackedAnswer;
      const picked = new Set(now?.discuss.map(({ id }) => id));
      useComposerDraftStore.getState().setTrackedAnswer(composerDraftTarget, {
        track: stashedTracking.track || now?.track === true,
        discuss: [
          ...(now?.discuss ?? []),
          ...stashedTracking.discuss.filter(({ id }) => !picked.has(id)),
        ].slice(0, 20),
      });
    }
    const restoredPrompt = replaceComposerContextReferences(entry.prompt, (reference) => {
      const contextId = rewrittenContextIds.get(reference.contextId);
      return contextId
        ? formatInlineContextReference({
            ...reference,
            contextId,
            kind: reference.kind === "element" ? "preview-annotation" : reference.kind,
          })
        : // A page answer restores only into its own thread and a goal only on its own machine;
          // anywhere else their chips could not resolve.
          dropsRefusedReference(reference.kind)
          ? ""
          : reference.source;
    });
    const nextPrompt =
      restoredPrompt.length === 0
        ? currentPrompt
        : currentPrompt.trim().length
          ? `${currentPrompt.replace(/\s+$/, "")}\n\n${restoredPrompt}`
          : restoredPrompt;
    let promptChanged = nextPrompt !== currentPrompt;
    if (promptChanged) {
      promptRef.current = nextPrompt;
      setComposerDraftPrompt(composerDraftTarget, nextPrompt);
      setComposerCursor(collapseExpandedComposerCursor(nextPrompt, nextPrompt.length));
      setComposerTrigger(null);
    }

    const expiredFileNames: string[] = [];
    const stashedFiles = entry.files ?? [];
    if (stashedFiles.length > 0) {
      const composerFilesNow = readAttachmentDraft().files;
      const existingFileIds = new Set(composerFilesNow.map((file) => file.id));
      const retainedUploadIds = new Set(
        composerFilesNow.flatMap((file) =>
          file.uploadedAttachmentId ? [file.uploadedAttachmentId] : [],
        ),
      );
      const existingFileKeys = new Set(composerFilesNow.map(composerFileDedupKey));
      const reattachMarkers = composerFilesNow.filter(composerFileNeedsReattach);
      const restoredMarkerIds = new Set<string>();
      const duplicateFiles: PersistedComposerFileAttachment[] = [];
      const markerReplacements: ComposerFileAttachment[] = [];
      const appendedFiles: ComposerFileAttachment[] = [];
      for (const file of stashedFiles) {
        const expired = expiredAttachmentIds.has(file.attachmentId);
        const key = composerFileDedupKey(file);
        const restored: ComposerFileAttachment = {
          type: "file",
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          file: null,
          ...(file.source ? { source: file.source } : {}),
          ...(expired
            ? {}
            : { uploadedAttachmentId: file.attachmentId, uploadEnvironmentId: environmentId }),
        };
        if (existingFileIds.has(file.id)) {
          if (!expired && !retainedUploadIds.has(file.attachmentId)) {
            duplicateFiles.push(file);
          }
          continue;
        }
        const reattachMarker = reattachMarkers.find(
          (marker) =>
            !restoredMarkerIds.has(marker.id) && composerFileMatchesReattachMarker(marker, file),
        );
        if (reattachMarker) {
          restoredMarkerIds.add(reattachMarker.id);
          existingFileIds.add(file.id);
          existingFileKeys.add(key);
          if (expired) {
            expiredFileNames.push(file.name);
          } else {
            retainedUploadIds.add(file.attachmentId);
            markerReplacements.push(restored);
          }
          continue;
        }
        if (existingFileKeys.has(key)) {
          if (!expired && !retainedUploadIds.has(file.attachmentId)) {
            duplicateFiles.push(file);
          }
          continue;
        }
        existingFileIds.add(file.id);
        existingFileKeys.add(key);
        if (expired) {
          expiredFileNames.push(file.name);
        } else {
          retainedUploadIds.add(file.attachmentId);
        }
        appendedFiles.push(restored);
      }
      for (const file of duplicateFiles) {
        releasePersistedAttachmentUpload({
          id: file.id,
          environmentId,
          attachmentId: file.attachmentId,
        });
      }
      const restoredFiles = [...markerReplacements, ...appendedFiles];
      if (restoredFiles.length > 0) {
        addComposerDraftFiles(composerDraftTarget, restoredFiles, {
          appendReference: true,
          pastLimit: true,
        });
        const restoredFilePrompt = getComposerDraft(composerDraftTarget)?.prompt;
        if (restoredFilePrompt !== undefined && restoredFilePrompt !== promptRef.current) {
          promptRef.current = restoredFilePrompt;
          setComposerCursor(
            collapseExpandedComposerCursor(restoredFilePrompt, restoredFilePrompt.length),
          );
          setComposerTrigger(null);
          promptChanged = true;
        }
      }
    }

    if (entry.attachments.length > 0) {
      const attachmentDraft = readAttachmentDraft();
      const existingIds = new Set(attachmentDraft.images.map((image) => image.id));
      const existingDedupKeys = new Set(attachmentDraft.images.map(composerImageDedupKey));
      // A picture the draft already holds is left out, unless the restored text has a mark for it.
      const marked = new Set(collectInlineContextIds(entry.prompt));
      const restoredImages = hydrateImagesFromPersisted(entry.attachments).filter(
        (image) =>
          !existingIds.has(image.id) &&
          (marked.has(imageContextReference(image).contextId) ||
            !existingDedupKeys.has(composerImageDedupKey(image))),
      );
      // The entry is gone by now, so all of it comes back, even past the limit. Sending waits then.
      addComposerDraftImages(composerDraftTarget, restoredImages, {
        allowDuplicates: true,
        pastLimit: true,
      });
    }

    const missingImageReasons: string[] = [];
    if (entry.droppedImageNames.length > 0) {
      missingImageReasons.push(
        `${entry.droppedImageNames.join(", ")} exceeded the stash size limit when this prompt was saved.`,
      );
    }
    if (entry.unreadableImageNames && entry.unreadableImageNames.length > 0) {
      missingImageReasons.push(
        `${entry.unreadableImageNames.join(", ")} could not be read when this prompt was saved.`,
      );
    }
    if (expiredFileNames.length > 0) {
      missingImageReasons.push(
        `${expiredFileNames.join(", ")}: stashed files are kept for 24 hours and this upload expired. Attach the file again.`,
      );
    }
    if (missingImageReasons.length > 0) {
      toastManager.add({
        type: "warning",
        title: "Some attachments were not restored",
        description: missingImageReasons.join(" "),
      });
    }

    if (promptChanged) {
      window.requestAnimationFrame(() => {
        composerEditorRef.current?.focusAtEnd();
      });
    }
  };

  const restoreStashEntry = async (menuEntry: PromptStashEntry) => {
    if (menuEntry.thread && (await sendToOwnThread(menuEntry))) return;
    const filesToVerify = menuEntry.files ?? [];
    if (filesToVerify.some((file) => file.environmentId !== environmentId)) {
      toastManager.add({
        type: "error",
        title: "Stashed files belong to another environment",
        description: "Restore this prompt in the environment that received its files.",
      });
      return;
    }
    if (refuseMachinesInAnswer(menuEntry)) return;
    setIsStashMenuOpen(false);

    // An expired upload restores as a needs-reattach row instead of a reference
    // the next send would fail to verify. Verify BEFORE taking: the take
    // removes the entry from durable storage, and a tab closed during this
    // await must still find it there after reload.
    const verifications = await Promise.all(
      filesToVerify.map((file) =>
        verifyStashedAttachmentUpload({ environmentId, attachmentId: file.attachmentId }),
      ),
    );
    const expiredAttachmentIds = new Set(
      filesToVerify
        .filter((_, index) => verifications[index]?.status === "missing")
        .map((file) => file.attachmentId),
    );

    await changePromptStash(() => {
      // A thread switch during a wait would mix the new thread's prompt with this invocation's
      // captured target. Nothing was taken yet, so the entry stays restorable.
      if (
        isRevertingCheckpoint() ||
        !isComposerDraftTargetOpen(composerTargetKey(composerDraftTarget)) ||
        refuseMachinesInAnswer(menuEntry)
      ) {
        return;
      }
      const { entry, written } = takeStashEntry(menuEntry.id);
      // Another window that took it has the prompt now, so there is nothing to do here.
      if (entry) placeStashEntry(entry, expiredAttachmentIds);
      else if (!written) reportRefusedRemoval("restore");
    });
  };
  const restoreStashEntryStable = useStableCallback(restoreStashEntry);

  const deleteStashEntry = async (entry: PromptStashEntry) => {
    const { entry: removed, written } = await changePromptStash(() => takeStashEntry(entry.id));
    if (!written) {
      reportRefusedRemoval("delete");
      return;
    }
    if (usePromptStashStore.getState().entries.length === 0) setIsStashMenuOpen(false);
    for (const file of removed?.files ?? []) {
      releasePersistedAttachmentUpload({
        id: file.id,
        environmentId: file.environmentId,
        attachmentId: file.attachmentId,
      });
    }
  };
  const deleteStashEntryStable = useStableCallback(deleteStashEntry);

  /** Stashes the draft as it is now, and returns what is left to do once the stash is free again. */
  const stashNow = useStableCallback((): (() => void | Promise<void>) | null => {
    // Stashing clears the draft. A pasted attachment still downloading would then land in the
    // emptied composer instead of travelling with the entry it belongs to.
    if (pendingDraftWork.has(attachmentTargetKey)) {
      toastManager.add({
        type: "info",
        title: "Still bringing attached context into this message.",
        description: "Stash again once its chip resolves.",
      });
      return null;
    }
    const draft = getComposerDraft(composerDraftTarget);
    const trimmedPrompt = promptRef.current.trim();
    // A trailing chip only parses with whitespace after it, so keep one space to restore it.
    const endsWithChip =
      collectComposerPromptInlineTokens(promptRef.current).at(-1)?.end ===
      promptRef.current.trimEnd().length;
    const prompt = endsWithChip ? `${trimmedPrompt} ` : trimmedPrompt;
    const attachmentDraft = readAttachmentDraft();
    // A question chip's note images stay with its question and come back with the chip.
    const questionNoteImageIds = composerQuestionNoteImageIds(composerDraftTarget);
    const images = attachmentDraft.images.filter((image) => !questionNoteImageIds.has(image.id));
    const artifactAnswers = draft?.artifactAnswers ?? [];
    const files = [...attachmentDraft.files];
    const records = stashRecords(
      {
        replyTo: draft?.replyTo ?? null,
        threadContexts: composerThreadContexts,
        environmentContexts: draft?.environmentContexts ?? [],
        pageAnswers: draft?.pageAnswers ?? [],
        goals: draft?.goals ?? [],
        artifactAnswers,
        terminalContexts: readTerminalContexts(),
        reviewComments: composerReviewComments,
        previewAnnotations: composerPreviewAnnotations,
      },
      images,
    );
    if (prompt.length === 0 && images.length === 0 && files.length === 0) {
      const entries = usePromptStashStore.getState().entries;
      const entry = entries.length === 1 ? entries[0] : undefined;
      return entry && !entry.pendingImageCount ? () => restoreStashEntry(entry) : toggleMenu;
    }
    // The snapshot only holds compressed images; a still-compressing one would land in the
    // emptied composer instead of travelling with this entry.
    if (countPreparingComposerImages(attachmentTargetKey) > 0) {
      toastManager.add({
        type: "info",
        title: "Still compressing a pasted image.",
        description: "Stash again once it finishes compressing.",
      });
      return null;
    }
    const stashedFiles: PersistedComposerFileAttachment[] = [];
    for (const file of files) {
      if (composerFileNeedsReattach(file)) {
        toastManager.add({
          type: "error",
          title: "Attach dropped files again or remove them before stashing",
        });
        return null;
      }
      const upload = readAttachmentUpload(file.id);
      if (upload?.status !== "ready" || upload.environmentId !== environmentId) {
        toastManager.add({
          type: "error",
          title: "Wait for file uploads before stashing this prompt",
        });
        return null;
      }
      stashedFiles.push({
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        attachmentId: upload.attachmentId,
        environmentId,
        ...(file.source ? { source: file.source } : {}),
      });
    }
    // Deduplicate the snapshot while encoding, not all stashes: new drafts or
    // thread switches must still be able to create their own entries.
    const attachmentKey = images
      .map((image) => `image:${image.id}`)
      .concat(files.map((file) => `file:${file.id}`))
      .join(",");
    const snapshotKey = [String(composerDraftTarget), prompt, attachmentKey].join("\n");
    if (stashInFlightRef.current.has(snapshotKey)) return null;

    const stashTarget = composerDraftTarget;
    // Ordering matters in both directions: writing before clearing means a
    // crash or closed tab mid-encode still leaves the prompt recoverable,
    // while clearing before the async image work means edits typed during
    // encoding are not wiped.
    const {
      written,
      durable,
      images: imagesStored,
    } = stashPrompt({
      id: randomUUID(),
      prompt,
      images,
      files: stashedFiles,
      records,
      // A new thread has no answers of its own, and nothing could open it again.
      thread:
        typeof stashTarget !== "string" || isQueuedRunEditDraft(stashTarget)
          ? routeThreadRef
          : null,
    });

    // If it was rejected (quota) the store has already rolled itself back,
    // so leave the composer untouched rather than making it the second
    // casualty of a reload.
    if (!written) {
      toastManager.add({
        type: "error",
        title: "Could not stash this prompt",
        description:
          "Browser storage rejected the write, so the composer was left as-is. Free up site data and try again.",
        data: { hideCopyButton: true },
      });
      return null;
    }
    if (!durable) {
      toastManager.add({
        type: "warning",
        title: "Stashed prompt will not survive a reload",
        description:
          "Browser storage is unavailable, so this stash is kept in memory only for this session.",
        data: { hideCopyButton: true },
      });
    }

    stashInFlightRef.current.add(snapshotKey);
    promptRef.current = "";
    if (artifactAnswers.length > 0) setComposerDraftArtifactAnswers(stashTarget, []);
    clearComposerDraftPromptAndImages(stashTarget);
    clearComposerDraftTerminalContexts(stashTarget);
    setComposerDraftThreadContexts(stashTarget, []);
    setComposerDraftEnvironmentContexts(stashTarget, []);
    setComposerDraftReplyTo(stashTarget, null);
    useComposerDraftStore.getState().setPageAnswers(stashTarget, []);
    useComposerDraftStore.getState().setGoals(stashTarget, []);
    for (const comment of composerReviewComments) {
      removeComposerDraftReviewComment(stashTarget, comment.id);
    }
    for (const annotation of composerPreviewAnnotations) {
      releaseAttachmentUpload(annotation.id);
      removeComposerDraftPreviewAnnotation(stashTarget, annotation.id);
    }
    setComposerDraftPrompt(stashTarget, "");
    for (const image of images) {
      releaseAttachmentUpload(image.id);
    }
    setComposerCursor(0);
    setComposerTrigger(null);
    pulseStashBadge();
    return () => imagesStored.finally(() => stashInFlightRef.current.delete(snapshotKey));
  });
  const stashCurrentPrompt = async () => {
    const targetKey = composerTargetKey(composerDraftTarget);
    const finish = await changePromptStash(() =>
      isComposerDraftTargetOpen(targetKey) ? stashNow() : null,
    );
    await finish?.();
  };
  const stashCurrentPromptStable = useStableCallback(stashCurrentPrompt);

  const toggleStashMenu = () => {
    if (isComposerCollapsedMobile) {
      expandMobileComposer();
      input.onOpenMenu?.();
      setIsStashMenuOpen(true);
      return;
    }
    toggleMenu();
  };
  const toggleStashMenuStable = useStableCallback(toggleStashMenu);

  const [stashMenuClosesOn, setStashMenuClosesOn] = useState({ prompt, composerMenuOpen });
  if (
    stashMenuClosesOn.prompt !== prompt ||
    stashMenuClosesOn.composerMenuOpen !== composerMenuOpen
  ) {
    setStashMenuClosesOn({ prompt, composerMenuOpen });
    if (stashMenuClosesOn.prompt !== prompt || composerMenuOpen) setIsStashMenuOpen(false);
  }

  const paneKey =
    use(RelatedThreadWorkspaceContext) === null ? null : scopedThreadKey(routeThreadRef);
  // Read at event time, so the scope registers once per mounted composer instead of
  // re-registering (and reshuffling capture-scope priority) whenever a guard flips.
  const handleStashShortcut = useStableCallback((event: KeyboardEvent) => {
    // Always claim the shortcut so the browser save dialog never opens,
    // even when the composer is in a state that can't stash.
    event.preventDefault();
    event.stopPropagation();
    if (isCommandPaletteOpen() || isRevertingCheckpoint()) return;
    // A file saves by itself, but its editor's save key is not meant for the message box.
    if (
      eventPathContainsSelector(event, "[data-file-find-scope]") &&
      eventPathContainsSelector(event, TYPE_TO_FOCUS_EDITABLE_SELECTOR)
    )
      return;
    if (messageBoxPaneKey(event.target) !== paneKey) return;
    if (pendingUserInputs.length > 0) {
      toggleMenu();
      return;
    }
    if (projectSelectionRequired || activePendingProgress !== null) return;
    void stashCurrentPromptStable();
  });
  // Capture phase while the composer is mounted, so Mod+S never reaches the browser's save
  // dialog even when a focused widget (the model picker search) stops the key.
  const backgroundThread = use(BackgroundThreadContext);
  const isOutgoing = use(OutgoingConversationCheck);
  const restoreRequest = usePromptStashStore((state) => state.restoreRequest);
  const restoreRequested = useStableCallback(() => {
    const { restoreRequest: request, entries } = usePromptStashStore.getState();
    if (request?.threadKey !== scopedThreadKey(routeThreadRef)) return;
    usePromptStashStore.setState({ restoreRequest: null });
    const entry = entries.find(({ id }) => id === request.entryId);
    if (entry && Date.now() - request.requestedAt < RESTORE_REQUEST_MS)
      void restoreStashEntry(entry);
  });
  const routeThreadKey = scopedThreadKey(routeThreadRef);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- finishes a restore that began in another thread's composer, once navigation has opened this one
  useEffect(() => {
    if (!backgroundThread && restoreRequest?.threadKey === routeThreadKey) restoreRequested();
  }, [backgroundThread, restoreRequest, restoreRequested, routeThreadKey]);
  const readShortcutContext = useStableCallback(() => ({
    terminalOpen: Boolean(
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        routeThreadRef,
      ).terminalOpen,
    ),
  }));
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- registers the capture-phase stash shortcut with the command registry while the composer is mounted
  useEffect(() => {
    if (backgroundThread) return;
    return registerCommands(
      { "composer.stash": handleStashShortcut },
      {
        capture: true,
        context: readShortcutContext,
        when: (event) => {
          if (isOutgoing() || isInSideChatPane(event.target)) return false;
          const owner = messageBoxPaneKey(event.target);
          // The main chat keeps the browser's save dialog shut for a chat without a message box.
          return (
            owner === paneKey ||
            (paneKey === null && owner !== null && !relatedPaneHasMessageBox(owner))
          );
        },
      },
    );
  }, [backgroundThread, handleStashShortcut, isOutgoing, paneKey, readShortcutContext]);

  return {
    stashQueue,
    isStashMenuOpen,
    setIsStashMenuOpen,
    stashPulseKey,
    restoreStashEntryStable,
    deleteStashEntryStable,
    toggleStashMenuStable,
  };
}

import { useAtomValue } from "@effect/atom-react";
import {
  makeQueuedRunEditStore,
  makeQueuedRunsAtom,
  queuedEditAttachments,
} from "@weave/client-runtime/queued-run-edit";
import type { ComposerDispatchMode } from "@weave/client-runtime/state/composer-dispatch";
import type { ThreadStructure } from "@weave/client-runtime/state/shell";
import { deriveThreadQueueWorkflowState } from "@weave/client-runtime/state/thread-workflows";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type ChatAttachment,
  type ComposerContextRecord,
  type EnvironmentContextRecord,
  type WaitingItemContextRecord,
  type PageAnswerContextRecord,
  type GoalContextRecord,
  type ArtifactAnswerContextRecord,
  type ResponseContextRecord,
  type EnvironmentId,
  type MessageId,
  type OrchestrationMessageContext,
  type PreviewAnnotationPayload,
  type RunId,
  type ScopedThreadRef,
  type ThreadContextRecord,
  type ThreadId,
} from "@weave/contracts";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { restoreAttachmentOnlyBootstrapPrompt } from "@weave/shared/composerContextReferences";
import { Atom } from "effect/reactivity";
import { useEffect, type RefObject } from "react";
import { useAssetUrls } from "../../assets/assetUrls";
import {
  composerDraftHasUserContent,
  queuedRunEditDraftId,
  storedQueuedRunEditRunId,
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerThreadTarget,
  type DraftId,
} from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  isAttachmentUploadMoving,
  refreshExpiredAttachmentUploads,
  releaseDraftAttachments,
  startAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import {
  buildMessageContext,
  terminalContextReference,
  unattachedContextMessage,
} from "../../lib/composerContextRecords";
import {
  collectInlineContextIds,
  removeInlineContextReference,
} from "../../lib/composerContextReferences";
import { readFileAsDataUrl } from "../../lib/imageCompression";
import { afterTypingPause, trackTyping } from "../../lib/typingPause";
import type { TerminalContextDraft } from "../../lib/terminalContext";
import type { ComposerSubmissionIntent } from "../../composer-logic";
import type { ReviewCommentContext } from "../../reviewCommentContext";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../../state/server";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { clearApprovalsForQueuedSteer } from "@weave/client-runtime/state/approval-guard";
import { askBeforeDeclining } from "./ApprovalDeclineDialog";
import type { ChatComposerHandle } from "./ChatComposer";
import { fileAttachmentCapabilityBlockReason } from "./composerAttachmentFiles";
import { composerDraftContentChanged } from "./composerSend.logic";
import { pendingDraftWork } from "./pendingDraftWork";
import { countPreparingComposerImages } from "./preparingComposerImages";
import {
  discardQueuedEditDraft,
  messageDraftText,
  packQueuedEditImages,
  prepareQueuedEditAttachments,
  recoverQueuedMessageEdit,
  restoreMessageDraft,
  stashQueuedEdit,
  type LeftQueuedMessage,
} from "./queuedMessageEdit";
import type { EditQueuedRunRequest } from "./QueuedRunsControl";
import { changePromptStash } from "../../promptStashStore";

interface EditingQueuedRun {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly originalText: string;
  readonly existingAttachments: ReadonlyArray<ChatAttachment>;
  readonly context?: OrchestrationMessageContext | undefined;
  /** Removing a server attachment changes the message even when the draft looks untouched. */
  readonly removedExistingAttachment?: true;
}

// Keyed by the route thread, so an edit survives navigating away and back.
const queuedRunEdits = makeQueuedRunEditStore<EditingQueuedRun>({
  registry: appAtomRegistry,
  label: "web-queued-run-edits",
});

// Threads whose stored edit was looked for since this page loaded. Later, a stored edit without an
// open one belongs to another window.
const resumedThreadKeys = new Set<string>();

const interruptedEditNotice = {
  kept: { type: "info", where: "are in the message box." },
  stashed: { type: "info", where: "are under Stashes, above the message box." },
  "stashed-until-reload": {
    type: "warning",
    where: "are under Stashes, above the message box, until you reload this page.",
  },
  unsaved: {
    type: "warning",
    where: "could not be stashed, because browser storage is full. Free up space, then reload.",
  },
  discarded: { type: "warning", where: "were discarded." },
} as const;

const interruptedEditTitle = {
  replaced: "You opened another message before you saved your edit",
  sent: "Your message was sent before you saved your edit",
  removed: "Your message was removed before you saved your edit",
  unknown: "Your message left the queue before you saved your edit",
} as const;

function announceInterruptedEdit(
  threadRef: ScopedThreadRef,
  how: keyof typeof interruptedEditTitle,
  outcome: keyof typeof interruptedEditNotice,
): void {
  const title = appAtomRegistry.get(environmentThreadShells.threadShellAtom(threadRef))?.title;
  const { type, where } = interruptedEditNotice[outcome];
  toastManager.add(
    stackedThreadToast({
      type,
      title: interruptedEditTitle[how],
      description: `Your changes${title === undefined ? "" : ` in “${title}”`} ${where}`,
    }),
  );
}

/** The last pencil pressed in each thread, which alone counts once a wait is over. */
const lastPencil = new Map<string, EditQueuedRunRequest>();

/** Whether a picture or file is still on its way into the edit, which moves only as a whole. */
const isEditBusy = (target: DraftId) =>
  pendingDraftWork.has(target) ||
  countPreparingComposerImages(target) > 0 ||
  (useComposerDraftStore.getState().getComposerDraft(target)?.files ?? []).some(({ id }) =>
    isAttachmentUploadMoving(id),
  );

/** The edited message as the thread holds it now, and how it left as far as that is certain. */
function messageThatLeft(
  threadRef: ScopedThreadRef,
  edit: EditingQueuedRun,
): LeftQueuedMessage & { readonly how: keyof typeof interruptedEditTitle } {
  const projection = appAtomRegistry.get(
    environmentThreadDetails.quietThreadAtom(threadRef),
  )?.projection;
  const message = projection?.messages.find((candidate) => candidate.id === edit.messageId);
  const run = projection?.runs.find((candidate) => candidate.id === edit.runId);
  // A message that joined a running or a shared turn ends its own run as cancelled, too.
  const removed =
    run?.status === "cancelled" &&
    run.mergedIntoRunId === undefined &&
    message?.runId === edit.runId;
  const carrier =
    run?.mergedIntoRunId === undefined
      ? run
      : projection?.runs.find((candidate) => candidate.id === run.mergedIntoRunId);
  // A run can start and still fail to reach the agent. Only these two prove that it did.
  const sent =
    carrier?.activeAttemptId != null &&
    projection?.providerTurns.some(
      (turn) =>
        turn.runAttemptId === carrier.activeAttemptId &&
        (turn.promptAcknowledged === true || turn.status === "completed"),
    );
  return {
    text: message?.text ?? edit.originalText,
    context: message?.context ?? edit.context,
    attachments: message?.attachments ?? edit.existingAttachments,
    delivered: !removed && sent === true,
    how: removed ? "removed" : sent ? "sent" : "unknown",
  };
}

export function useQueuedRunEditTarget(threadRef: ScopedThreadRef | null) {
  const edit = useAtomValue(queuedRunEdits.atom)[threadRef ? scopedThreadKey(threadRef) : ""];
  return threadRef && edit ? queuedRunEditDraftId(threadRef, edit.runId) : null;
}

interface QueuedRunEditContent {
  readonly prompt: string;
  readonly images: ReadonlyArray<ComposerImageAttachment>;
  readonly files: ReadonlyArray<ComposerFileAttachment>;
  readonly terminalContexts: ReadonlyArray<TerminalContextDraft>;
  readonly reviewComments: ReadonlyArray<ReviewCommentContext>;
  readonly previewAnnotations: ReadonlyArray<PreviewAnnotationPayload>;
  readonly threadContexts: ReadonlyArray<ThreadContextRecord>;
  readonly environmentContexts: ReadonlyArray<EnvironmentContextRecord>;
  readonly waitingItems?: ReadonlyArray<WaitingItemContextRecord>;
  readonly pageAnswers?: ReadonlyArray<PageAnswerContextRecord>;
  readonly goals?: ReadonlyArray<GoalContextRecord>;
  readonly artifactAnswers: ReadonlyArray<ArtifactAnswerContextRecord>;
  readonly replyTo?: ResponseContextRecord | null;
}

type ImageContextRecord = Extract<ComposerContextRecord, { kind: "image"; attachmentId: string }>;

/** The images a queued message was sent with that had a mark in its text. */
const markedImageRecords = (editing: EditingQueuedRun) =>
  (editing.context?.records ?? []).filter(
    (record): record is ImageContextRecord => record.kind === "image" && "attachmentId" in record,
  );

function imageIdsOfContexts(
  editing: EditingQueuedRun,
  contextIds: ReadonlyArray<string>,
): ReadonlySet<string> {
  return new Set(
    markedImageRecords(editing)
      .filter((record) => contextIds.includes(record.contextId))
      .map((record) => record.attachmentId),
  );
}

/** What of the message's own attachments the edit still sends with this text. */
const attachmentsToSend = (
  editing: EditingQueuedRun,
  text: string,
  deletedIds: ReadonlyArray<string> | undefined,
) =>
  queuedEditAttachments({
    attachments: editing.existingAttachments,
    markedIds: imageIdsOfContexts(editing, collectInlineContextIds(text)),
    removedIds: new Set(deletedIds),
  }).sent;

const isDraftOwnedRecord = (record: ComposerContextRecord) =>
  record.kind === "thread" ||
  record.kind === "environment" ||
  record.kind === "waiting-item" ||
  record.kind === "page-answer" ||
  record.kind === "goal";

async function submitQueuedRunEdit(input: {
  readonly environmentId: EnvironmentId;
  readonly draftTarget: ComposerThreadTarget;
  readonly editing: EditingQueuedRun;
  readonly content: QueuedRunEditContent;
  readonly editQueuedRun: ReturnType<typeof useEditQueuedRunCommand>;
  readonly draftChanged: () => boolean;
}): Promise<string | null> {
  const { environmentId, draftTarget, editing, content } = input;
  const sendableTerminalContexts = content.terminalContexts.filter(
    (context) => context.text.trim().length > 0,
  );
  const editText = content.terminalContexts
    .filter((context) => !sendableTerminalContexts.includes(context))
    .reduce(
      (text, context) =>
        removeInlineContextReference(text, terminalContextReference(context).contextId).prompt,
      content.prompt,
    )
    .trim();
  const answerDraft = useComposerDraftStore.getState().getComposerDraft(draftTarget)?.trackedAnswer;
  const newAttachments = [...content.images, ...content.files];
  const uploadFiles = async (files: ReadonlyArray<ComposerFileAttachment>) => {
    const validateFiles = () => {
      const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId) ?? null;
      const reason = fileAttachmentCapabilityBlockReason({
        files,
        attachmentUploadsCapabilityKnown: config !== null,
        supportsAttachmentUploads: config !== null,
        maxFileAttachmentBytes:
          config?.environment.capabilities.fileAttachments?.maxUploadBytes ?? null,
      });
      if (reason !== null) throw new Error(reason);
    };
    validateFiles();
    for (const file of files) startAttachmentUpload({ environmentId, image: file, draftTarget });
    await awaitAttachmentUploads(files.map((file) => file.id));
    await refreshExpiredAttachmentUploads({ environmentId, images: files, draftTarget });
    validateFiles();
    const uploaded = getUploadedAttachments({ environmentId, images: files });
    if (uploaded === null) throw new Error("Retry or remove failed uploads before saving.");
    return uploaded;
  };
  try {
    const uploads = await prepareQueuedEditAttachments({
      existingAttachments: editing.existingAttachments,
      images: content.images,
      files: content.files,
      readImage: readFileAsDataUrl,
      uploadFiles,
    });
    if (input.draftChanged())
      return "Draft changed while preparing this message. Review it and save again.";
    // The edit draft owns thread and machine mentions, so a chip removed while editing is dropped.
    const keptRecords = (editing.context?.records ?? []).filter(
      (record) =>
        !isDraftOwnedRecord(record) &&
        (!("attachmentId" in record) ||
          editing.existingAttachments.some((attachment) => attachment.id === record.attachmentId)),
    );
    const context = buildMessageContext({
      terminalContexts: sendableTerminalContexts,
      reviewComments: content.reviewComments,
      previewAnnotations: content.previewAnnotations,
      threadContexts: content.threadContexts,
      environmentContexts: content.environmentContexts,
      waitingItems: content.waitingItems ?? [],
      pageAnswers: content.pageAnswers ?? [],
      goals: content.goals ?? [],
      artifactAnswers: content.artifactAnswers,
      replyTo: content.replyTo ?? null,
      attachments: newAttachments.map((attachment, index) => ({
        attachment,
        attachmentId: uploads[editing.existingAttachments.length + index]?.id ?? attachment.id,
      })),
      retainedRecords: keptRecords,
      trackedAnswer: { text: editText, draft: answerDraft },
    }) ?? { version: 1 as const, records: [] };
    const unattached = unattachedContextMessage(editText, context);
    if (unattached !== null) return unattached;
    const result = await input.editQueuedRun({
      environmentId,
      input: {
        threadId: editing.threadId,
        runId: editing.runId,
        text: restoreAttachmentOnlyBootstrapPrompt(editText, uploads.length > 0),
        edit: {
          messageId: editing.messageId,
          attachments: uploads,
          context: {
            ...context,
            ...(editing.context?.trackedAsk && !answerDraft?.track
              ? { clearTrackedAsk: true as const }
              : {}),
            ...(editing.context?.discussAnswers?.length && !answerDraft?.discuss.length
              ? { discussAnswers: [] }
              : {}),
          },
        },
      },
    });
    return result._tag === "Failure" ? "Could not save the edited queued message." : null;
  } catch (error) {
    return error instanceof Error ? error.message : "Could not save the edited queued message.";
  }
}

function useEditQueuedRunCommand() {
  return useAtomCommand(threadEnvironment.editQueuedRun, { reportFailure: false });
}

/** Edits preserve the thread draft; attachment removals stay local until save. */
export function useQueuedRunEdit(input: {
  readonly environmentId: EnvironmentId;
  readonly routeThreadRef: ScopedThreadRef;
  readonly threadDraftTarget: ComposerThreadTarget;
  readonly activeThreadId: ThreadId | null;
  readonly serverProjection: ThreadStructure | null;
  readonly promptRef: { current: string };
  readonly composerRef: RefObject<ChatComposerHandle | null>;
}) {
  const {
    environmentId,
    routeThreadRef,
    threadDraftTarget,
    activeThreadId,
    serverProjection,
    promptRef,
    composerRef,
  } = input;
  const editQueuedRunCommand = useEditQueuedRunCommand();
  const promoteQueuedRun = useAtomCommand(threadEnvironment.promoteQueuedRun);
  const respondToApproval = useAtomCommand(threadEnvironment.respondToApproval);
  const editKey = scopedThreadKey(routeThreadRef);
  const storedEdit = useAtomValue(queuedRunEdits.atom)[editKey] ?? null;
  const editing = activeThreadId === null ? null : storedEdit;
  const isSaving = useAtomValue(queuedRunEdits.savingAtom)[editKey] === true;
  const draftTarget =
    editing === null ? threadDraftTarget : queuedRunEditDraftId(routeThreadRef, editing.runId);

  const deletedIds = useComposerDraftStore(
    (store) => store.getComposerDraft(draftTarget)?.deletedSentAttachmentIds,
  );
  const imageResources = (editing?.existingAttachments ?? [])
    .filter((attachment) => attachment.type === "image")
    .map((attachment) => ({ _tag: "attachment" as const, attachmentId: attachment.id }));
  const imageUrls = useAssetUrls(environmentId, imageResources);
  const urlByAttachmentId = new Map(
    imageResources.map((resource, index) => [resource.attachmentId, imageUrls[index] ?? null]),
  );
  const editingAttachments =
    editing === null
      ? null
      : editing.existingAttachments.map((attachment) => ({
          attachment,
          url: urlByAttachmentId.get(attachment.id) ?? null,
          mark:
            markedImageRecords(editing).find((record) => record.attachmentId === attachment.id) ??
            null,
          deleted: deletedIds?.includes(attachment.id) === true,
        }));

  const focusComposerSoon = () => {
    window.requestAnimationFrame(() => composerRef.current?.focusAtEnd());
  };
  const clearEditDraft = (runId: RunId) => {
    const target = queuedRunEditDraftId(routeThreadRef, runId);
    // A save in flight still sends these uploads.
    if (isSaving) useComposerDraftStore.getState().clearComposerContent(target);
    else discardQueuedEditDraft(target);
  };

  const setReplacedEditAside = async (edit: EditingQueuedRun) => {
    const threadRef = { environmentId, threadId: edit.threadId };
    const editTarget = queuedRunEditDraftId(routeThreadRef, edit.runId);
    const pictures = await packQueuedEditImages(editTarget);
    const outcome = await changePromptStash(() => {
      // Opened again meanwhile, so it goes on as an edit.
      if (queuedRunEdits.get(editKey)?.runId === edit.runId) return "superseded";
      const before = useComposerDraftStore.getState().getComposerDraft(editTarget);
      const recovery = recoverQueuedMessageEdit({
        editTarget,
        threadTarget: null,
        originalText: edit.originalText,
        removedExistingAttachment: edit.removedExistingAttachment === true,
        message: messageThatLeft(threadRef, edit),
      });
      if (recovery !== "stash") return "superseded";
      const stashed = stashQueuedEdit({
        editTarget,
        thread: threadRef,
        runId: edit.runId,
        pictures,
      });
      // It stays an edit of its message then, so it gets its chips back.
      if (stashed !== "stashed" && before !== null)
        useComposerDraftStore.setState(({ draftsByThreadKey }) => ({
          draftsByThreadKey: { ...draftsByThreadKey, [editTarget]: before },
        }));
      return stashed;
    });
    if (outcome !== "superseded") announceInterruptedEdit(threadRef, "replaced", outcome);
  };

  const openEdit = (request: EditQueuedRunRequest, draft: "from-message" | "stored") => {
    if (activeThreadId === null) return;
    if (editing !== null && editing.runId !== request.runId) void setReplacedEditAside(editing);
    const target = queuedRunEditDraftId(routeThreadRef, request.runId);
    const context = serverProjection?.messages.find(
      (message) => message.id === request.messageId,
    )?.context;
    // What is stored for this message is an unsaved edit, such as one whose files still upload.
    const isStored =
      draft === "stored" ||
      composerDraftHasUserContent(useComposerDraftStore.getState().getComposerDraft(target));
    const text = isStored
      ? messageDraftText({ text: request.text, context })
      : restoreMessageDraft({
          target,
          text: request.text,
          context,
          trackedAsks: serverProjection?.thread.trackedAsks ?? [],
        });
    const storedDeletions = useComposerDraftStore
      .getState()
      .getComposerDraft(target)?.deletedSentAttachmentIds;
    const threadRef = { environmentId, threadId: activeThreadId };
    trackTyping();
    queuedRunEdits.begin(
      editKey,
      {
        threadId: activeThreadId,
        runId: request.runId,
        messageId: request.messageId,
        originalText: text,
        existingAttachments: request.attachments,
        context,
        ...(storedDeletions ? { removedExistingAttachment: true as const } : {}),
      },
      {
        runs: makeQueuedRunsAtom({
          threadId: activeThreadId,
          snapshot: threadEnvironment.snapshotAtom(environmentId),
          detailStatus: environmentThreadDetails.statusAtom(threadRef),
          runs: Atom.make(
            (get) =>
              get(environmentThreadDetails.quietThreadAtom(threadRef))?.projection.runs ?? null,
          ),
        }),
        // The next letter, or Enter, must not land in the draft that comes back.
        delayExit: (exit) => afterTypingPause(exit, () => isEditBusy(target)),
        // The run started or was cancelled from another client. A changed
        // edit moves into the thread's own draft when that draft is empty,
        // and into the stash otherwise. Edits outlive navigation, so the toast
        // is unscoped and names the thread: the user may be anywhere by now.
        onRunLeftQueue: (_, edit) => {
          const editTarget = queuedRunEditDraftId(routeThreadRef, edit.runId);
          const message = messageThatLeft(threadRef, edit);
          const recovery = recoverQueuedMessageEdit({
            editTarget,
            threadTarget: threadDraftTarget,
            originalText: edit.originalText,
            removedExistingAttachment: edit.removedExistingAttachment === true,
            message,
          });
          if (recovery === "clean") return;
          if (recovery !== "stash")
            return announceInterruptedEdit(threadRef, message.how, recovery);
          const setAside = async () => {
            const pictures = await packQueuedEditImages(editTarget);
            const outcome = await changePromptStash(() =>
              stashQueuedEdit({ editTarget, thread: threadRef, runId: edit.runId, pictures }),
            );
            if (outcome !== "superseded") announceInterruptedEdit(threadRef, message.how, outcome);
          };
          void setAside();
        },
      },
    );
  };
  const openFromPencil = useStableCallback((threadKey: string, request: EditQueuedRunRequest) => {
    if (threadKey !== editKey || lastPencil.get(editKey) !== request) return;
    const runs = appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(routeThreadRef))
      ?.projection.runs;
    if (runs && !runs.some(({ id, status }) => id === request.runId && status === "queued")) return;
    openEdit(request, "from-message");
    focusComposerSoon();
  });
  const beginEdit = useStableCallback((request: EditQueuedRunRequest) => {
    lastPencil.set(editKey, request);
    const open = () => openFromPencil(editKey, request);
    const openTarget = () => {
      const edit = queuedRunEdits.get(editKey);
      return edit === null || edit.runId === request.runId
        ? null
        : queuedRunEditDraftId(routeThreadRef, edit.runId);
    };
    if (openTarget() === null) return open();
    // The other edit also needs the answer to its save before it can be set aside.
    afterTypingPause(open, () => {
      const target = openTarget();
      return (
        target !== null &&
        (editKey in appAtomRegistry.get(queuedRunEdits.savingAtom) || isEditBusy(target))
      );
    });
  });
  // Open edits live in memory and their drafts in storage, so a reload leaves only the draft.
  const resumeStoredEdit = useStableCallback((structure: ThreadStructure) => {
    if (resumedThreadKeys.has(editKey)) return;
    const runId = editing === null ? storedQueuedRunEditRunId(routeThreadRef) : null;
    if (runId === null) {
      resumedThreadKeys.add(editKey);
      return;
    }
    // A thread loads in steps. Without its message, a saved edit would drop the attachments.
    const run = structure.runs.find((candidate) => candidate.id === runId);
    const message = structure.messages.find((candidate) => candidate.id === run?.userMessageId);
    if (run === undefined || message === undefined) return;
    resumedThreadKeys.add(editKey);
    openEdit(
      { runId, messageId: message.id, text: message.text, attachments: message.attachments },
      "stored",
    );
    // The composer took focus while it was still empty, which leaves the caret before the text.
    if (document.activeElement?.closest('[data-workspace-area="composer"]')) focusComposerSoon();
  });
  const loadedStructure = activeThreadId === null ? null : serverProjection;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reopens an edit left in browser storage by a reload, once the thread has loaded its message
  useEffect(() => {
    if (loadedStructure !== null) resumeStoredEdit(loadedStructure);
  }, [loadedStructure, resumeStoredEdit]);
  const cancelEdit = useStableCallback(() => {
    if (editing === null) return;
    clearEditDraft(editing.runId);
    queuedRunEdits.end(editKey);
    focusComposerSoon();
  });
  const removeEditingAttachment = useStableCallback((attachmentId: string) => {
    const current = appAtomRegistry.get(queuedRunEdits.atom)[editKey];
    if (current) {
      const target = queuedRunEditDraftId(routeThreadRef, current.runId);
      const store = useComposerDraftStore.getState();
      let nextPrompt = store.getComposerDraft(target)?.prompt ?? "";
      const initialPrompt = nextPrompt;
      for (const record of current.context?.records ?? []) {
        if (!("attachmentId" in record) || record.attachmentId !== attachmentId) continue;
        nextPrompt = removeInlineContextReference(nextPrompt, record.contextId).prompt;
      }
      if (nextPrompt !== initialPrompt) {
        promptRef.current = nextPrompt;
        store.setPrompt(target, nextPrompt);
      }
      const deleted = store.getComposerDraft(target)?.deletedSentAttachmentIds ?? [];
      store.setDeletedSentAttachments(target, [...new Set([...deleted, attachmentId])]);
    }
    queuedRunEdits.update(editKey, (current) => ({
      ...current,
      removedExistingAttachment: true,
      existingAttachments: current.existingAttachments.filter(
        (attachment) => attachment.id !== attachmentId,
      ),
    }));
  });

  const noteImageMarks = useStableCallback(
    (removedContextIds: ReadonlyArray<string>, contextIds: ReadonlyArray<string>) => {
      const current = appAtomRegistry.get(queuedRunEdits.atom)[editKey];
      if (!current) return;
      const target = queuedRunEditDraftId(routeThreadRef, current.runId);
      const store = useComposerDraftStore.getState();
      const marked = imageIdsOfContexts(current, contextIds);
      const before = store.getComposerDraft(target)?.deletedSentAttachmentIds ?? [];
      const deleted = new Set(
        [...before, ...imageIdsOfContexts(current, removedContextIds)].filter(
          (id) => !marked.has(id),
        ),
      );
      if (deleted.size === before.length && before.every((id) => deleted.has(id))) return;
      store.setDeletedSentAttachments(target, [...deleted]);
    },
  );

  // The same move as the queued row's "Send now" while a turn runs.
  const steerSavedRun = async (edited: EditingQueuedRun) => {
    const projection = appAtomRegistry.get(
      environmentThreadDetails.quietThreadAtom({ environmentId, threadId: edited.threadId }),
    )?.projection;
    if (!projection) return;
    const workflow = deriveThreadQueueWorkflowState(projection);
    const queued = workflow.queuedRuns.find(({ run }) => run.id === edited.runId);
    if (
      queued === undefined ||
      queued.switchesProvider ||
      workflow.activeRun === null ||
      !workflow.canPromoteToSteer ||
      (queued.run.freshContext === true && !workflow.promoteSkipsCompaction)
    ) {
      return;
    }
    const cleared = await clearApprovalsForQueuedSteer({
      projection,
      run: queued.run,
      ask: askBeforeDeclining,
      respond: (requestId, decision) =>
        respondToApproval({
          environmentId,
          input: { threadId: edited.threadId, requestId, decision },
        }),
    });
    if (!cleared) return;
    await promoteQueuedRun({
      environmentId,
      input: {
        threadId: edited.threadId,
        queuedRunId: edited.runId,
        targetRunId: workflow.activeRun.id,
      },
    });
  };

  const saveEdit = async (
    content: QueuedRunEditContent,
    setThreadError: (threadId: ThreadId, error: string | null) => void,
    submission?: {
      readonly dispatchMode: ComposerDispatchMode;
      readonly submissionIntent: ComposerSubmissionIntent;
    },
  ) => {
    if (editing === null || isSaving) return;
    const newAttachments = [...content.images, ...content.files];
    const keptAttachments = attachmentsToSend(
      editing,
      content.prompt,
      useComposerDraftStore.getState().getComposerDraft(draftTarget)?.deletedSentAttachmentIds,
    );
    if (keptAttachments.length + newAttachments.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
      setThreadError(
        editing.threadId,
        `A message can have at most ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} attachments.`,
      );
      return;
    }
    if (
      content.prompt.trim().length === 0 &&
      keptAttachments.length === 0 &&
      newAttachments.length === 0
    ) {
      return;
    }
    // The save's result decides the edit's fate, even if the run starts meanwhile.
    const finishSave = queuedRunEdits.startSave(editKey);
    if (finishSave === null) return;
    const draftBeforeSave = useComposerDraftStore.getState().getComposerDraft(draftTarget);
    const draftChanged = () =>
      appAtomRegistry.get(queuedRunEdits.atom)[editKey] !== editing ||
      composerDraftContentChanged(
        draftBeforeSave,
        useComposerDraftStore.getState().getComposerDraft(draftTarget),
      );
    const error = await submitQueuedRunEdit({
      environmentId,
      draftTarget,
      editing: { ...editing, existingAttachments: keptAttachments },
      content,
      editQueuedRun: editQueuedRunCommand,
      draftChanged,
    });
    const changedAfterSave = error === null && draftChanged();
    setThreadError(
      editing.threadId,
      changedAfterSave
        ? "The earlier edit was saved. Review your newer changes and save again."
        : error,
    );
    const current = finishSave(error === null && !changedAfterSave);
    if (!current) {
      // A failed save can recover into the thread draft; a newer edit can also retain resources.
      const drafts = Object.values(useComposerDraftStore.getState().draftsByThreadKey);
      const retainedIds = new Set(
        drafts.flatMap((draft) =>
          [...draft.images, ...draft.files].map((attachment) => attachment.id),
        ),
      );
      releaseDraftAttachments(
        newAttachments.filter((attachment) => !retainedIds.has(attachment.id)),
      );
      const retainedPreviews = new Set(
        drafts.flatMap((draft) => draft.images.map((image) => image.previewUrl)),
      );
      for (const image of content.images) {
        if (image.previewUrl.startsWith("blob:") && !retainedPreviews.has(image.previewUrl)) {
          URL.revokeObjectURL(image.previewUrl);
        }
      }
      return;
    }
    if (error !== null) return;
    if (changedAfterSave) return;
    releaseDraftAttachments(newAttachments);
    promptRef.current = "";
    clearEditDraft(editing.runId);
    composerRef.current?.resetCursorState();
    focusComposerSoon();
    // A plain submit means "Update queued message"; only the opposite-action shortcut or
    // modifier-click asks to steer, as it does for a new follow-up.
    if (submission?.submissionIntent === "alternate" && submission.dispatchMode === "steer") {
      await steerSavedRun(editing);
    }
  };

  return {
    editingRunId: editing?.runId ?? null,
    isEditing: editing !== null,
    isSaving,
    draftTarget,
    editingAttachments,
    beginEdit,
    cancelEdit,
    removeEditingAttachment,
    noteImageMarks,
    saveEdit,
  };
}

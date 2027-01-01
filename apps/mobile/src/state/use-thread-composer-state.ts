import { useComposerAttachmentActions } from "./use-composer-attachment-actions";
import * as Dialog from "../components/ui/Dialog";
import { AuthOrchestrationOperateScope } from "@weave/contracts";
import { readEnvironmentScope } from "./session";
import { useAtomValue } from "@effect/atom-react";
import { threadRuntimeIsActive } from "@weave/client-runtime/state/shell";
import type { ThreadCheckpointSummary } from "@weave/client-runtime/state/thread-checkpoints";
import {
  resolveActiveThreadRun,
  threadSteersDuringCompaction,
  threadSupportsActiveSteering,
} from "@weave/client-runtime/state/thread-workflows";
import { providerSwitchWaitPlaceholder } from "@weave/client-runtime/state/thread-requests";
import {
  resolvePendingContextCarry,
  resolvePendingHandoff,
  switchSummaryAvailable,
  threadHasUndeliveredSwitch,
} from "@weave/client-runtime/handoff";
import {
  announcedRun,
  isDetailBehindShell,
} from "@weave/client-runtime/state/thread-activity-announcement";
import {
  canResumeThread,
  deriveProviderSubagentStatus,
  deriveProviderExtensionStatuses,
  deriveResumableRunId,
  deriveLatestThreadRun,
  deriveRunlessWorkStartedAt,
  deriveThreadActivityRun,
  deriveThreadRuntime,
  threadRuntimeHasInterruptibleRun,
} from "@weave/client-runtime/state/thread-execution";
import { useEffect, useRef, useState } from "react";

import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type ArtifactAnswerContextRecord,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationMessageContext,
  type RuntimeMode,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";

import {
  parseCodexFeedbackCommand,
  submitCodexFeedback,
  type CodexFeedbackSubmission,
} from "@weave/client-runtime/state/threads";
import { resolveTurnWorkingStartedAt } from "@weave/client-runtime/state/models";
import { draftedAnswersForComposer } from "@weave/client-runtime/state/thread-question-composer";
import { getComposerPromptLengthValidationMessage } from "@weave/shared/assistantCitations";
import { upgradeLegacyContextMessage } from "@weave/shared/composerContextLegacy";
import { restoreAttachmentOnlyBootstrapPrompt } from "@weave/shared/composerContextReferences";
import {
  composerContextSendBlockReason,
  reidentifyComposerContext,
  serializeComposerMessageForServer,
  uploadedComposerContext,
} from "../lib/composerContext";
import { uuidv4 } from "../lib/uuid";

import { makeQueuedMessageMetadata } from "../lib/commandMetadata";
import {
  describeUnavailableModelSelection,
  isModelSelectionUnavailable,
} from "../lib/modelOptions";

import type { DraftComposerImageAttachment } from "../lib/composerImages";
import { scopedThreadKey } from "../lib/scopedEntities";
import { buildThreadFeed, createThreadFeedCache } from "../lib/threadActivity";
import {
  acknowledgedThreadMessagesAtom,
  pruneCaughtUpAcknowledgedThreadMessages,
} from "./acknowledged-thread-messages";
import {
  appendPendingThreadMessages,
  selectPendingAcknowledgedMessages,
  splitMessagesJoiningQueue,
} from "../features/threads/pending-thread-feed";
import { threadAllowsProviderSwitch } from "./thread-provider-switching";
import { appAtomRegistry } from "./atom-registry";
import { pendingThreadCreationMessage } from "./pending-thread-creation";
import {
  composerAttachmentUploadBlockReason,
  composerAttachmentUploadsAtom,
} from "./composer-attachment-uploads";
import {
  releaseComposerDraftRuntimeMode,
  appendComposerDraftAttachments,
  insertComposerDraftContext,
  clearComposerDraft,
  clearComposerDraftContent,
  composerContextImportsAtom,
  composerDraftsAtom,
  getComposerDraftSnapshot,
  isFreshSessionPending,
  isSideChatRefreshArmed,
  mergeComposerDraftContent,
  removeComposerDraftAttachment,
  updateComposerDraftSettings,
  scheduleUnusedComposerAttachmentCleanup,
  setComposerDraftText,
  setFreshSessionPending,
  setSideChatRefreshArmed,
  useComposerDraft,
  useComposerDraftSettings,
} from "./use-composer-drafts";
import {
  awaitPendingThreadRuntimeModeApply,
  pendingThreadRuntimeMode,
  resolveCommittedThreadRuntimeMode,
} from "./thread-runtime-mode";
import { isClearComposerCommand, parseSideChatCommand } from "@weave/shared/composerTrigger";
import { orchestrationV2WorktreePending } from "@weave/shared/orchestrationV2ThreadError";
import {
  compactionBlocksSteering,
  resolveComposerDispatchMode,
  resolveFollowUpBehavior,
  type ActiveTurnComposerAction,
} from "@weave/client-runtime/state/composer-dispatch";
import { Atom } from "effect/reactivity";
import { AsyncResult } from "effect/reactivity";
import { settlePromise, squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import { prepareTurnAttachments } from "../lib/attachmentUpload";
import { DEFAULT_FOLLOW_UP_BEHAVIOR } from "../lib/followUpBehavior";
import { mobilePreferencesAtom } from "./preferences";
import { environmentThreadDetails } from "./threads";
import {
  endQueuedRunEdit,
  getQueuedRunEdit,
  queuedEditDraftKey,
  removeQueuedRunEditAttachment,
  resolveQueuedEditPayload,
  startQueuedRunEditSave,
  useQueuedRunEdit,
} from "./queued-run-edit";
import { setPendingConnectionError } from "./use-remote-environment-registry";
import {
  clearRenderedThreadComposerError,
  setThreadComposerError,
  threadComposerErrorsAtom,
} from "./thread-composer-error";
import {
  useSelectedThreadProjection,
  useSelectedThreadVisibleTurnItems,
} from "./use-thread-detail";
import { useThreadSelection } from "./use-thread-selection";
import { enqueueThreadOutboxMessage } from "./thread-outbox";
import { threadSubmissionAtom } from "./thread-submission";
import {
  dispatchingQueuedMessageIdAtom,
  retryingQueuedMessageIdsAtom,
  useThreadOutboxMessages,
} from "./use-thread-outbox";
import { threadEnvironment } from "./threads";
import { useAtomCommand } from "./use-atom-command";
import { useThreadQuestionsWorkspace } from "./thread-questions";
import {
  addQuestionRecordsToComposer,
  settleComposerQuestionAnswers,
} from "../features/threads/questions/questionComposer";
import { leftOutAnswers } from "../features/threads/questions/leftOutAnswers";
import { designGroupAnswerRecords } from "../features/threads/questions/questionCard.logic";
import { questionDraft } from "../features/threads/questions/questionDrafts";
import {
  saveDiscussedNotes,
  withDiscussNotes,
} from "@weave/client-runtime/state/waiting-item-references";
import { APP_BASE_NAME } from "../lib/mobileBranding";
import { deriveThreadTitleSeed } from "@weave/client-runtime/operations";
import {
  blockedProviderSwitch,
  clearProviderSwitch,
  markSendPreviewedWithoutSwitch,
  previewProviderSwitchSend,
  providerSwitchConsentAtom,
  switchDraftChanged,
  switchSendStep,
} from "../features/threads/provider-switch-consent";
import { withImplicitFastModeSelection } from "../lib/providerOptions";

const EMPTY_QUEUE_WORKFLOW_ATOM = Atom.make<null>(null).pipe(
  Atom.withLabel("mobile-thread-queue-workflow:empty"),
);
const EMPTY_CHECKPOINT_SUMMARIES_ATOM = Atom.make<ReadonlyArray<ThreadCheckpointSummary>>([]);
const EMPTY_THREAD_SEQUENCE_ATOM = Atom.make(0);

export function appendReviewCommentToDraft(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly attachments?: ReadonlyArray<DraftComposerImageAttachment>;
}): void {
  const threadKey = scopedThreadKey(input.environmentId, input.threadId);
  const upgraded = upgradeLegacyContextMessage(input.text);
  if (
    !insertComposerDraftContext(
      threadKey,
      reidentifyComposerContext(upgraded.text, upgraded.records, uuidv4),
    )
  ) {
    Dialog.alert("Too many context items", "Remove some context from the draft and try again.");
    return;
  }
  if (input.attachments && input.attachments.length > 0) {
    const rejectedCount = appendComposerDraftAttachments(threadKey, input.attachments, {
      appendReference: true,
    });
    if (rejectedCount > 0) {
      setPendingConnectionError(
        `${rejectedCount} comment attachment${rejectedCount === 1 ? " was" : "s were"} not added. Messages can contain at most ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} attachments.`,
      );
    }
  }
}

/** Resolve per call so callbacks created before editing still target the current draft. */
function activeComposerDraftKey(thread: {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
}): string {
  const threadKey = scopedThreadKey(thread.environmentId, thread.id);
  const edit = getQueuedRunEdit(threadKey);
  return edit === null ? threadKey : queuedEditDraftKey(threadKey, edit.runId);
}

export function useThreadDraftForThread(input: {
  readonly environmentId?: EnvironmentId;
  readonly threadId?: ThreadId;
}) {
  const threadKey =
    input.environmentId && input.threadId
      ? scopedThreadKey(input.environmentId, input.threadId)
      : null;
  const draft = useComposerDraft(threadKey);

  return {
    draftMessage: draft.text,
    draftContext: draft.context,
    draftAttachments: draft.attachments,
  };
}

// A hook's return value is frozen to the compiler, so the later hooks can't drag the feed and
// everything else built from these messages into an uncached scope.
function useQueuedThreadMessages(threadKey: string | null) {
  const queuedMessagesByThreadKey = useThreadOutboxMessages();
  return threadKey === null
    ? []
    : (queuedMessagesByThreadKey[threadKey] ?? []).filter(
        (message) => message.creation === undefined,
      );
}

/**
 * The messages on their way to the server: those that the queue counts already, and those that the
 * chat still shows. A hook, because the compiler takes what a hook returns as finished; worked out
 * inside the composer's state, it made the compiler stop caching the chat's feed.
 */
function useMessagesJoiningQueue({
  acknowledgedMessages,
  listedRuns,
  turnActive,
  connected,
  ...thread
}: Parameters<typeof selectPendingAcknowledgedMessages>[1] & {
  readonly acknowledgedMessages: Parameters<typeof selectPendingAcknowledgedMessages>[0];
  readonly listedRuns:
    | ReadonlyArray<{ readonly run: { readonly userMessageId: MessageId } }>
    | undefined;
  readonly turnActive: boolean;
  readonly connected: boolean;
}) {
  const retryingMessageIds = useAtomValue(retryingQueuedMessageIdsAtom);
  const queue = { turnActive, connected, retryingMessageIds };
  const outbox = splitMessagesJoiningQueue(thread.queuedMessages, queue);
  const acknowledged = splitMessagesJoiningQueue(
    selectPendingAcknowledgedMessages(acknowledgedMessages, thread),
    queue,
  );
  // The server can list a message before it has confirmed the send.
  const listed = new Set(listedRuns?.map(({ run }) => run.userMessageId));
  return {
    pendingInChat: outbox.inChat,
    acknowledgedInChat: acknowledged.inChat,
    count: [...outbox.joining, ...acknowledged.joining].filter(
      ({ messageId }) => !listed.has(messageId),
    ).length,
  };
}

export function useThreadComposerState(input: {
  /** Forks the thread into a side chat that gets `prompt`; resolves false when it did not start. */
  readonly startSideChat: (
    source: ScopedThreadRef,
    prompt: string,
    settings: { readonly runtimeMode: RuntimeMode; readonly modelSelection: ModelSelection },
  ) => Promise<boolean>;
}) {
  const {
    selectedThread: selectedThreadShell,
    selectedThreadCreation,
    selectedThreadDetailRef,
    selectedThreadProject,
    selectedEnvironmentRuntime,
  } = useThreadSelection();
  const selectedThreadProjection = useSelectedThreadProjection();
  const selectedThreadVisibleTurnItems = useSelectedThreadVisibleTurnItems();
  const acknowledgedMessages = useAtomValue(acknowledgedThreadMessagesAtom);
  const dispatchingQueuedMessageId = useAtomValue(dispatchingQueuedMessageIdAtom);
  const threadComposerErrors = useAtomValue(threadComposerErrorsAtom);
  const [feedbackSubmissionsByThreadKey, setFeedbackSubmissionsByThreadKey] = useState<
    Record<string, ReadonlyArray<CodexFeedbackSubmission>>
  >({});
  const uploadThreadFeedback = useAtomCommand(threadEnvironment.uploadFeedback, {
    reportFailure: false,
  });
  const prepareTurnCommand = useAtomCommand(threadEnvironment.prepareTurnCommand, {
    reportFailure: false,
  });
  const previewProviderSwitch = useAtomCommand(threadEnvironment.previewProviderSwitch, {
    reportFailure: false,
  });
  const cancelProviderSwitch = useAtomCommand(threadEnvironment.cancelProviderSwitch, {
    reportFailure: false,
  });
  const editQueuedRun = useAtomCommand(threadEnvironment.editQueuedRun, {
    label: "edit queued message",
    reportFailure: false,
  });
  const [isSavingQueuedEdit, setIsSavingQueuedEdit] = useState(false);
  const savingQueuedEditRef = useRef(false);
  const startingSideChatRef = useRef(false);

  const selectedThreadKey = selectedThreadShell
    ? scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id)
    : null;
  const selectedThreadQueuedMessages = useQueuedThreadMessages(selectedThreadKey);
  const onFreshSession = () => {
    if (selectedThreadKey === null) return;
    clearProviderSwitch(selectedThreadKey, cancelProviderSwitch);
    setFreshSessionPending(selectedThreadKey, true);
  };
  const renderedComposerError =
    selectedThreadKey === null ? null : (threadComposerErrors[selectedThreadKey] ?? null);
  const questionThreadRef = selectedThreadShell
    ? { environmentId: selectedThreadShell.environmentId, threadId: selectedThreadShell.id }
    : null;
  const { workspace: questionWorkspace } = useThreadQuestionsWorkspace(questionThreadRef);
  const [answerSubmission, setAnswerSubmission] = useState<{
    readonly threadKey: string;
    readonly messageId: MessageId;
    readonly drafts: readonly ArtifactAnswerContextRecord[];
  } | null>(null);
  /**
   * Saves the notes of discussed cards still waiting to save, so the server compares the note the
   * message cites with the draft it holds. A failed save still sends; its note stays on the card.
   */
  const saveDiscussedDrafts = (context: OrchestrationMessageContext | undefined) =>
    context === undefined || questionThreadRef === null
      ? Promise.resolve(new Map<string, string>())
      : saveDiscussedNotes(context.records, {
          pendingNote: (questionId) =>
            questionDraft(questionThreadRef, questionId).pending()?.notes,
          save: (questionId) => questionDraft(questionThreadRef, questionId).flush(),
        });
  /** A message's context as it sends: each question's Discuss reference carries its card's note. */
  const contextForSend = (
    context: OrchestrationMessageContext | undefined,
    savedNotes: ReadonlyMap<string, string>,
  ) => {
    if (context === undefined || questionThreadRef === null) return context;
    return {
      ...context,
      records: withDiscussNotes(context.records, {
        questions: questionWorkspace?.questions ?? [],
        pendingNote: (questionId) =>
          questionDraft(questionThreadRef, questionId).pending()?.notes ??
          savedNotes.get(questionId),
      }),
    };
  };
  const feedbackSubmissions = selectedThreadKey
    ? (feedbackSubmissionsByThreadKey[selectedThreadKey] ?? [])
    : [];
  const dismissFeedback = (id: MessageId) => {
    if (!selectedThreadKey) return;
    setFeedbackSubmissionsByThreadKey((current) => ({
      ...current,
      [selectedThreadKey]: (current[selectedThreadKey] ?? []).filter((entry) => entry.id !== id),
    }));
  };
  const selectedThreadMessages = selectedThreadProjection?.projection.messages;
  const questionComposerContext = useAtomValue(composerDraftsAtom, (drafts) =>
    selectedThreadKey === null ? undefined : drafts[selectedThreadKey]?.context,
  );
  const acceptedMessages = acknowledgedMessages.filter(
    (entry) => scopedThreadKey(entry.environmentId, entry.threadId) === selectedThreadKey,
  );
  const omittedAnswers =
    questionThreadRef === null ||
    answerSubmission === null ||
    answerSubmission.threadKey !== selectedThreadKey
      ? []
      : leftOutAnswers({
          threadId: questionThreadRef.threadId,
          submitted:
            acceptedMessages.some((message) => message.messageId === answerSubmission.messageId) ||
            selectedThreadMessages?.some((message) => message.id === answerSubmission.messageId) ===
              true,
          atSend: answerSubmission.drafts,
          current:
            draftedAnswersForComposer(questionThreadRef.threadId, questionWorkspace ?? null, {
              saved: null,
            }) ?? [],
          pendingContexts: [
            questionComposerContext,
            selectedThreadMessages?.find((message) => message.id === answerSubmission.messageId)
              ?.context,
            ...selectedThreadQueuedMessages.map((message) => message.context),
            ...acceptedMessages.map((message) => message.context),
          ],
          deliveredContexts: (selectedThreadMessages ?? []).map((message) => message.context),
        });
  const addOmittedAnswers = async () => {
    if (questionThreadRef === null || questionWorkspace == null || omittedAnswers.length === 0)
      return;
    const questionIds = omittedAnswers.map((answer) => answer.questionId);
    const flushed = await Promise.all(
      questionIds.map((id) => questionDraft(questionThreadRef, id).flush()),
    );
    const records = designGroupAnswerRecords({
      threadId: questionThreadRef.threadId,
      workspace: questionWorkspace,
      questionIds,
      flushed,
      discussing: new Set(),
    });
    if (records === null) {
      Dialog.alert("An answer did not save", "Try again once the connection is back.");
    } else {
      addQuestionRecordsToComposer(questionThreadRef, records);
    }
  };
  const selectedThreadAttempts = selectedThreadProjection?.projection.attempts;
  const selectedThreadNodes = selectedThreadProjection?.projection.nodes;
  const selectedThreadSequence = useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_THREAD_SEQUENCE_ATOM
      : environmentThreadDetails.sequenceAtom(selectedThreadDetailRef),
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- prunes the app-wide acknowledged atom when the mounted thread catches up
  useEffect(() => {
    if (selectedThreadKey === null || acknowledgedMessages.length === 0) return;
    pruneCaughtUpAcknowledgedThreadMessages(selectedThreadKey, {
      sequence: selectedThreadSequence,
      messages: selectedThreadMessages,
    });
  }, [acknowledgedMessages, selectedThreadKey, selectedThreadSequence, selectedThreadMessages]);
  const checkpointSummaries = useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_CHECKPOINT_SUMMARIES_ATOM
      : environmentThreadDetails.checkpointSummariesAtom(selectedThreadDetailRef),
  );
  const selectedThreadRuntime = selectedThreadProjection
    ? deriveThreadRuntime(selectedThreadProjection.projection)
    : (selectedThreadShell?.runtime ?? null);
  const activeThreadBusy = threadRuntimeIsActive(selectedThreadRuntime);
  const queueWorkflow = useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_QUEUE_WORKFLOW_ATOM
      : environmentThreadDetails.queueWorkflowAtom(selectedThreadDetailRef),
  );
  const joining = useMessagesJoiningQueue({
    threadKey: selectedThreadKey,
    queuedMessages: selectedThreadQueuedMessages,
    acknowledgedMessages,
    sequence: selectedThreadSequence,
    projectedMessages: selectedThreadMessages,
    turnActive: activeThreadBusy,
    connected: selectedEnvironmentRuntime?.connectionState === "connected",
    listedRuns: queueWorkflow?.queuedRuns,
  });
  // A thread whose creation has not delivered its turn yet: the prompt only
  // exists in the outbox, so it is appended to whatever the server has. The
  // detail is usually present but empty during a worktree checkout, so this
  // cannot be an either/or with the loaded messages.
  const pendingCreationMessage = selectedThreadCreation?.message ?? null;
  const [feedCache] = useState(createThreadFeedCache);
  const selectedThreadFeed = (() => {
    const pendingCreation =
      pendingCreationMessage !== null &&
      !selectedThreadMessages?.some((message) => message.id === pendingCreationMessage.messageId)
        ? [pendingThreadCreationMessage(pendingCreationMessage)]
        : [];
    const feed = buildThreadFeed(selectedThreadVisibleTurnItems, {
      anchoredMessages: pendingCreation,
      attempts: selectedThreadAttempts,
      nodes: selectedThreadNodes,
      checkpointSummaries,
      cache: feedCache,
    });
    if (joining.acknowledgedInChat.length === 0) return feed;
    return appendPendingThreadMessages(feed, feed, joining.acknowledgedInChat).map((entry) =>
      entry.pendingMessage ? { ...entry, acknowledged: true } : entry,
    );
  })();

  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const followUpDefaultBehavior = AsyncResult.isSuccess(preferencesResult)
    ? (preferencesResult.value.followUpBehavior ?? DEFAULT_FOLLOW_UP_BEHAVIOR)
    : DEFAULT_FOLLOW_UP_BEHAVIOR;
  const followUpBehaviorByProvider = AsyncResult.isSuccess(preferencesResult)
    ? preferencesResult.value.followUpBehaviorByProvider
    : undefined;
  const queuedRunEdit = useQueuedRunEdit(selectedThreadKey);
  const composerDraftKey =
    selectedThreadKey === null
      ? null
      : queuedRunEdit === null
        ? selectedThreadKey
        : queuedEditDraftKey(selectedThreadKey, queuedRunEdit.runId);
  const selectedDraft = useComposerDraftSettings(selectedThreadKey);
  const selectedThreadQueueCount = selectedThreadQueuedMessages.length;
  const selectedThread = selectedThreadShell;
  const modelSelection = selectedDraft.modelSelection ?? selectedThread?.modelSelection ?? null;
  const serverConfig = selectedEnvironmentRuntime?.serverConfig;
  const pendingHandoff = resolvePendingHandoff(
    selectedThreadProjection?.projection,
    isModelSelectionUnavailable(serverConfig, modelSelection, selectedThread?.projectId ?? null)
      ? null
      : modelSelection,
    serverConfig?.providers ?? [],
    {
      contextCarryMoves: serverConfig?.environment.capabilities.contextCarryMoves === true,
      projectWorkspaceRoot: selectedThreadProject?.workspaceRoot ?? null,
    },
  );
  const summaryCarryAvailable = switchSummaryAvailable(
    serverConfig?.environment.capabilities ?? {},
  );
  const switchPending =
    pendingHandoff !== null ||
    threadHasUndeliveredSwitch({
      contextHandoffs: selectedThreadProjection?.projection.contextHandoffs ?? [],
      activeProviderThreadId:
        selectedThreadProjection?.projection.thread.activeProviderThreadId ?? null,
    });
  // A send with no choice carries the whole conversation; startThreadTurn names it.
  const pendingContextCarry = resolvePendingContextCarry({
    pendingHandoff,
    draftCarry: selectedDraft.contextCarry,
    threadPendingCarry: selectedThreadProjection?.projection.thread.pendingContextCarry,
    summaryAvailable: summaryCarryAvailable,
  });
  const sendWaitPlaceholder = providerSwitchWaitPlaceholder({
    activeRun: selectedThreadProjection
      ? resolveActiveThreadRun(selectedThreadProjection.projection)
      : null,
    selection: modelSelection,
    providers: serverConfig?.providers ?? [],
  });
  const runtimeMode = selectedDraft.runtimeMode ?? selectedThread?.runtimeMode ?? null;
  // Plan mode is not offered to users; every send runs in build mode.
  const interactionMode = selectedThread ? DEFAULT_PROVIDER_INTERACTION_MODE : null;
  const canSwitchThreadProvider = threadAllowsProviderSwitch({
    thread: selectedThreadShell,
    projection: selectedThreadProjection?.projection,
  });
  const selectedThreadActivityRun = selectedThreadProjection
    ? deriveThreadActivityRun(selectedThreadProjection.projection)
    : (selectedThreadShell?.latestRun ?? null);
  const selectedThreadAnnouncedRun = announcedRun(
    selectedThreadActivityRun,
    selectedThreadProjection?.projection.runs ?? [],
  );
  const selectedThreadDetailBehindShell = isDetailBehindShell(
    selectedThreadProjection ? deriveLatestThreadRun(selectedThreadProjection.projection) : null,
    selectedThreadShell?.latestRun ?? null,
  );

  const activeRunId =
    selectedThreadRuntime?.activeRunId && threadRuntimeIsActive(selectedThreadRuntime)
      ? selectedThreadRuntime.activeRunId
      : null;
  const compactCommandIsActive = (() => {
    const queuedCompact = selectedThreadQueuedMessages.some(
      (message) =>
        message.messageId === dispatchingQueuedMessageId &&
        message.text.trim().toLowerCase() === "/compact" &&
        message.attachments.length === 0,
    );
    if (queuedCompact) return true;
    if (!activeRunId) return false;
    const compactMessage = selectedThreadVisibleTurnItems.findLast(
      ({ item }) =>
        item.runId === activeRunId &&
        item.type === "user_message" &&
        item.text.trim().toLowerCase() === "/compact" &&
        item.attachments.length === 0,
    );
    if (!compactMessage) return false;
    return !selectedThreadVisibleTurnItems.some(
      ({ item }) =>
        item.runId === activeRunId &&
        item.type === "compaction" &&
        (item.status === "completed" ||
          item.status === "failed" ||
          item.status === "interrupted" ||
          item.status === "cancelled"),
    );
  })();
  const compactionRunning =
    activeRunId !== null &&
    selectedThreadVisibleTurnItems.some(
      ({ item }) =>
        item.runId === activeRunId && item.type === "compaction" && item.status === "running",
    );
  const isCompacting = compactCommandIsActive || compactionRunning;
  const compactionBlocksSteer = compactionBlocksSteering({
    compactCommandIsActive,
    compactionRunning,
    steersDuringCompaction: threadSteersDuringCompaction(selectedThreadProjection?.projection),
    run: selectedThreadProjection?.projection.runs.find((run) => run.id === activeRunId),
    messages: selectedThreadMessages,
  });
  const canSteerActiveTurn = queueWorkflow?.canPromoteToSteer === true && !compactionBlocksSteer;
  const activeFollowUpProviderInstanceId =
    queueWorkflow?.activeRun?.modelSelection.instanceId ??
    selectedThread?.modelSelection.instanceId ??
    null;
  const followUpBehavior = resolveFollowUpBehavior({
    defaultBehavior: followUpDefaultBehavior,
    byProvider: followUpBehaviorByProvider,
    providerInstanceId: activeFollowUpProviderInstanceId,
    supportsActiveSteering:
      threadSupportsActiveSteering(selectedThreadProjection?.projection) ??
      (activeFollowUpProviderInstanceId !== null
        ? serverConfig?.providers?.find(
            (provider) => provider.instanceId === activeFollowUpProviderInstanceId,
          )?.supportsActiveSteering
        : undefined),
  });
  // A stop or a restart holds the queue, completion wakes included, until it
  // is resumed; the queue sheet lists only the user's own messages.
  const queueHeld = queueWorkflow?.isHeld === true;
  const resumableRunId = selectedThreadProjection
    ? deriveResumableRunId(selectedThreadProjection.projection, selectedThreadRuntime)
    : null;
  const canResume = selectedThreadProjection
    ? canResumeThread(selectedThreadProjection.projection, resumableRunId, queueHeld)
    : queueHeld;

  const runlessWorkStartedAt = selectedThreadProjection
    ? deriveRunlessWorkStartedAt(selectedThreadProjection.projection)
    : null;
  const activeWorkStartedAt = (() => {
    if (!selectedThreadShell) {
      return null;
    }
    return (
      resolveTurnWorkingStartedAt({
        latestRun: selectedThreadActivityRun,
        runtime: selectedThreadRuntime,
      }) ?? runlessWorkStartedAt
    );
  })();
  const runlessWorkActive = runlessWorkStartedAt !== null;

  const providerSubagentStatus = selectedThreadProjection
    ? deriveProviderSubagentStatus(selectedThreadProjection.projection)
    : null;

  const interruptibleRunId = threadRuntimeHasInterruptibleRun(selectedThreadRuntime)
    ? (selectedThreadRuntime?.activeRunId ?? null)
    : null;

  const cancelQueuedRunEdit = () => {
    if (selectedThreadKey === null || savingQueuedEditRef.current) return;
    endQueuedRunEdit(selectedThreadKey);
  };

  const onRemoveQueuedEditAttachment = (attachmentId: string) => {
    if (selectedThreadKey === null) return;
    removeQueuedRunEditAttachment(selectedThreadKey, attachmentId);
  };

  const saveQueuedRunEdit = async () => {
    const thread = selectedThreadShell;
    if (!thread || savingQueuedEditRef.current) return;
    const threadKey = scopedThreadKey(thread.environmentId, thread.id);
    const edit = getQueuedRunEdit(threadKey);
    if (edit === null) return;
    const draft = getComposerDraftSnapshot(queuedEditDraftKey(threadKey, edit.runId));
    const text = draft.text.trim();
    if (
      text.length === 0 &&
      edit.existingAttachments.length === 0 &&
      draft.attachments.length === 0
    ) {
      Dialog.alert("Add a message", "A queued message cannot be left empty.");
      return;
    }
    const tooLong = getComposerPromptLengthValidationMessage(text);
    if (tooLong !== null) {
      Dialog.alert("Queued message not updated", tooLong);
      return;
    }
    if (
      edit.existingAttachments.length + draft.attachments.length >
      PROVIDER_SEND_TURN_MAX_ATTACHMENTS
    ) {
      Dialog.alert(
        "Too many attachments",
        `Remove attachments until there are at most ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS}.`,
      );
      return;
    }
    // A queued message stays in its thread, so saving `/side` would send it to main.
    if (parseSideChatCommand(text)) {
      Dialog.alert(
        "Queued message not updated",
        "A queued message can't move to a side chat. Remove /side or /btw to save it.",
      );
      return;
    }
    const finishSave = startQueuedRunEditSave(threadKey);
    if (finishSave === null) return;
    savingQueuedEditRef.current = true;
    setIsSavingQueuedEdit(true);
    const capabilities = selectedEnvironmentRuntime?.serverConfig?.environment.capabilities;
    const prepared = await settlePromise(() =>
      prepareTurnAttachments({
        environmentId: thread.environmentId,
        attachments: draft.attachments,
        supportsImageUploads: capabilities !== undefined,
      }),
    );
    if (AsyncResult.isFailure(prepared)) {
      savingQueuedEditRef.current = false;
      setIsSavingQueuedEdit(false);
      finishSave(false);
      const error = squashAtomCommandFailure(prepared);
      Dialog.alert(
        "Could not save the queued message",
        error instanceof Error ? error.message : "Your edit is still in the composer.",
      );
      return;
    }
    if (prepared.value.status !== "ready") {
      savingQueuedEditRef.current = false;
      setIsSavingQueuedEdit(false);
      finishSave(false);
      return;
    }
    const payload = resolveQueuedEditPayload({
      edit,
      // A queued message keeps the notes it was sent with; its cards no longer hold them.
      draftContext: draft.context,
      draftAttachments: draft.attachments,
      uploaded: prepared.value.attachments,
    });
    const result = await editQueuedRun({
      environmentId: thread.environmentId,
      input: {
        threadId: thread.id,
        runId: edit.runId,
        text: restoreAttachmentOnlyBootstrapPrompt(text, payload.attachments.length > 0),
        edit: {
          messageId: edit.messageId,
          attachments: payload.attachments,
          ...(payload.context ? { context: payload.context } : {}),
        },
      },
    });
    savingQueuedEditRef.current = false;
    setIsSavingQueuedEdit(false);
    if (result._tag !== "Success") {
      // The run left the queue during the save; its exit already told the composer what happened.
      if (!finishSave(false)) return;
      Dialog.alert(
        "Could not save the queued message",
        "It may have already started. Your edit is still in the composer.",
      );
      return;
    }
    // False when the edit was cancelled or begun again meanwhile; its draft is the newer edit's.
    if (finishSave(true)) {
      clearComposerDraft(queuedEditDraftKey(threadKey, edit.runId), {
        deferAttachmentCleanup: true,
      });
    }
    scheduleUnusedComposerAttachmentCleanup(draft.attachments);
  };

  const onSendMessage = async (
    followUpOverride?: ActiveTurnComposerAction,
    beforeDispatch?: (
      text: string,
      hasAttachmentsOrContext: boolean,
    ) => Promise<boolean | "responded" | "queue">,
    /** `joinsQueue` says the message will wait behind the running turn, not show in the chat. */
    onWillEnqueue?: (send: { readonly joinsQueue: boolean }) => void,
  ) => {
    if (
      selectedThreadShell &&
      selectedEnvironmentRuntime?.connectionState === "connected" &&
      !readEnvironmentScope(selectedThreadShell.environmentId, AuthOrchestrationOperateScope)
    )
      return null;
    if (!selectedThreadShell) {
      return null;
    }
    // Before thread creation succeeds, follow-ups could become orphaned and be dropped by the drain.
    if (selectedThreadCreation !== null) {
      return null;
    }

    const editKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
    if (getQueuedRunEdit(editKey) !== null) {
      await saveQueuedRunEdit();
      return null;
    }

    const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
    if (appAtomRegistry.get(threadSubmissionAtom(threadKey))?.kind === "rewind") return null;
    // Answer chips carry what their cards saved, so an edit still saving or refused never sends stale.
    if (questionThreadRef !== null) {
      const refusal = await settleComposerQuestionAnswers(
        questionThreadRef,
        questionWorkspace ?? null,
      );
      if (refusal !== null) {
        Dialog.alert("Your message did not send", refusal);
        return null;
      }
    }
    // Before the snapshot, so nothing typed while the save runs is left out of it.
    const savedNotes = await saveDiscussedDrafts(getComposerDraftSnapshot(threadKey).context);
    const draft = getComposerDraftSnapshot(threadKey);
    if (appAtomRegistry.get(composerContextImportsAtom)[threadKey]) return null;
    const thread = selectedThreadShell;
    const text = draft.text.trim();
    const attachments = draft.attachments;
    if (
      composerAttachmentUploadBlockReason({
        environmentId: selectedThreadShell.environmentId,
        attachments,
        connected: selectedEnvironmentRuntime?.connectionState === "connected",
        serverConfig: selectedEnvironmentRuntime?.serverConfig ?? null,
        states: appAtomRegistry.get(composerAttachmentUploadsAtom),
      }) !== null
    )
      return null;
    if (text.length === 0 && attachments.length === 0) {
      return null;
    }
    const tooLong = getComposerPromptLengthValidationMessage(text);
    if (tooLong !== null) {
      Dialog.alert("Your message did not send", tooLong);
      return null;
    }
    const modelSelection = draft.modelSelection ?? thread.modelSelection;
    const serverConfig = selectedEnvironmentRuntime?.serverConfig;
    const modelUnavailable =
      selectedEnvironmentRuntime?.connectionState === "connected" &&
      isModelSelectionUnavailable(serverConfig, modelSelection, thread.projectId);
    const alertModelUnavailable = () => {
      const { title, detail } = describeUnavailableModelSelection(
        serverConfig,
        modelSelection,
        thread.projectId,
      );
      Dialog.alert(title, detail);
    };
    // A redirect's text answers its approval, so `/side` there is that text, not the command.
    const sideChatCommand = beforeDispatch === undefined ? parseSideChatCommand(text) : null;
    if (sideChatCommand) {
      if (sideChatUnavailableReason !== null) {
        Dialog.alert("Side chat not started", sideChatUnavailableReason);
      } else if (attachments.length > 0 || (draft.context?.records.length ?? 0) > 0) {
        Dialog.alert(
          "Side chats take text only",
          "Remove the attachments and context, then send it again.",
        );
      } else if (sideChatCommand.prompt.length === 0) {
        Dialog.alert("Ask a side question", "Type the question after /side, then send it.");
      } else if (modelUnavailable) {
        alertModelUnavailable();
      } else if (!startingSideChatRef.current) {
        clearProviderSwitch(threadKey, cancelProviderSwitch);
        startingSideChatRef.current = true;
        const started = await input
          .startSideChat(
            { environmentId: thread.environmentId, threadId: thread.id },
            sideChatCommand.prompt,
            {
              runtimeMode: draft.runtimeMode ?? thread.runtimeMode,
              modelSelection,
            },
          )
          .finally(() => {
            startingSideChatRef.current = false;
          });
        // Clear only what was sent; the draft may have changed while the side chat started.
        const current = getComposerDraftSnapshot(threadKey);
        if (
          started &&
          current.text === draft.text &&
          current.attachments.length === 0 &&
          (current.context?.records.length ?? 0) === 0
        ) {
          clearComposerDraftContent(threadKey);
        }
      }
      return null;
    }
    // A redirect's text answers its approval, so /clear there is that text, not the command.
    if (
      beforeDispatch === undefined &&
      selectedEnvironmentRuntime?.serverConfig?.environment.capabilities.freshContext === true &&
      thread.latestRun != null &&
      attachments.length === 0 &&
      draft.context === undefined &&
      isClearComposerCommand(text)
    ) {
      onFreshSession();
      clearComposerDraftContent(threadKey);
      return null;
    }
    // Recovery preserves over-cap attachments; require trimming or outbox delivery would reject indefinitely.
    if (attachments.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
      Dialog.alert(
        "Too many attachments",
        `Remove attachments until there are at most ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS}.`,
      );
      return null;
    }

    const contextBlockReason = composerContextSendBlockReason(draft.context);
    if (contextBlockReason) {
      Dialog.alert("Too much context", contextBlockReason);
      return null;
    }

    if (modelUnavailable) {
      alertModelUnavailable();
      return null;
    }
    const provider = serverConfig?.providers.find(
      (entry) => entry.instanceId === modelSelection.instanceId,
    );
    const feedbackCommand =
      attachments.length === 0 && provider?.driver === "codex"
        ? parseCodexFeedbackCommand(text)
        : null;
    if (feedbackCommand) {
      if (!readEnvironmentScope(selectedThreadShell.environmentId, AuthOrchestrationOperateScope))
        return null;
      if (thread.activeProviderThreadId === null) {
        Dialog.alert("Start a Codex thread first", "Send a message before you submit feedback.");
        return null;
      }
      const metadata = makeQueuedMessageMetadata();
      await submitCodexFeedback({
        submission: {
          id: MessageId.make(metadata.messageId),
          command: text,
          createdAt: metadata.createdAt,
        },
        clearDraft: () => clearComposerDraftContent(threadKey),
        onUpdate: (submission) => {
          setFeedbackSubmissionsByThreadKey((current) => {
            const existing = current[threadKey] ?? [];
            const found = existing.some((entry) => entry.id === submission.id);
            return {
              ...current,
              [threadKey]: found
                ? existing.map((entry) => (entry.id === submission.id ? submission : entry))
                : [...existing, submission],
            };
          });
        },
        upload: () =>
          uploadThreadFeedback({
            environmentId: thread.environmentId,
            input: { threadId: thread.id, ...feedbackCommand },
          }),
      });
      return null;
    }

    // Set once the user keeps the waiting approval, so this same message queues as any other does.
    let queueInstead = false;
    if (beforeDispatch !== undefined) {
      const response = await beforeDispatch(
        text,
        attachments.length > 0 || draft.context !== undefined,
      );
      if (!response) return null;
      // A context paste still landing, or any draft or settings change while approvals were
      // declined, means this snapshot is no longer what the user sent.
      if (appAtomRegistry.get(composerContextImportsAtom)[threadKey]) return null;
      const current = getComposerDraftSnapshot(threadKey);
      if (
        current.text !== draft.text ||
        JSON.stringify(current.context) !== JSON.stringify(draft.context) ||
        JSON.stringify(current.modelSelection) !== JSON.stringify(draft.modelSelection) ||
        current.runtimeMode !== draft.runtimeMode ||
        current.interactionMode !== draft.interactionMode ||
        current.attachments.length !== attachments.length ||
        current.attachments.some((attachment, index) => attachment.id !== attachments[index]?.id)
      )
        return null;
      if (response === "responded") {
        clearComposerDraftContent(threadKey);
        return null;
      }
      queueInstead = response === "queue";
    }
    const redirects = beforeDispatch !== undefined && !queueInstead;
    const followUpChoice = queueInstead ? "queue" : followUpOverride;

    // Resolve at send time because outbox delivery may be delayed.
    // Steering uses "auto" so an ended turn queues a run instead of restoring the draft.
    // An approval redirect must steer the waiting turn instead of queueing behind it.
    const activeTurnDefault = redirects ? "steer" : followUpBehavior;
    const followUpAction = resolveComposerDispatchMode({
      running: activeThreadBusy && canSteerActiveTurn,
      alternateModifier: followUpChoice !== undefined && followUpChoice !== activeTurnDefault,
      activeTurnDefault,
    });
    const setupRunning = [selectedThreadActivityRun?.status, selectedThreadRuntime?.status].some(
      (status) => status === "preparing" || status === "starting",
    );
    // A redirect belongs to the approval it answers; the armed session waits for the next message.
    const freshContext = !redirects && isFreshSessionPending(threadKey);
    // A fresh session carries nothing, and a redirect never switches providers.
    const contextCarry =
      !redirects && !freshContext
        ? resolvePendingContextCarry({
            pendingHandoff,
            draftCarry: draft.contextCarry,
            threadPendingCarry: selectedThreadProjection?.projection.thread.pendingContextCarry,
            summaryAvailable: summaryCarryAvailable,
          })
        : undefined;
    const draftContextCarry = draft.contextCarry;
    // Like a fresh session, the refresh waits for the next regular prompt in this side chat.
    const refreshSideChatContext =
      !redirects &&
      !freshContext &&
      !text.startsWith("/") &&
      thread.lineage.sideChat === true &&
      isSideChatRefreshArmed(threadKey);
    if (
      refreshSideChatContext &&
      serverConfig &&
      serverConfig.environment.capabilities.sideChatContextRefresh !== true
    ) {
      Dialog.alert(
        "Newest context unavailable",
        "Turn off Get newest context to send this message with the current context.",
      );
      return null;
    }
    await awaitPendingThreadRuntimeModeApply(threadKey);
    const effectiveThreadRuntimeMode = resolveCommittedThreadRuntimeMode(
      { environmentId: selectedThreadShell.environmentId, threadId: selectedThreadShell.id },
      thread.runtimeMode,
    );
    const settledDraftRuntimeMode = getComposerDraftSnapshot(threadKey).runtimeMode;
    const pendingRuntimeMode = pendingThreadRuntimeMode(
      settledDraftRuntimeMode,
      effectiveThreadRuntimeMode,
    );
    if (
      pendingRuntimeMode !== undefined &&
      serverConfig &&
      serverConfig.environment.capabilities.runtimeModeApply !== true
    ) {
      Dialog.alert(
        "Access level change unavailable",
        "This server does not support changing the access level with a message. Update the server or keep the current access level.",
      );
      return null;
    }
    const followUpDispatchMode =
      setupRunning || (refreshSideChatContext && activeThreadBusy)
        ? "queue"
        : followUpAction === "auto"
          ? null
          : followUpAction === "queue"
            ? "queue"
            : "auto";
    const metadata = makeQueuedMessageMetadata();
    const messageId = MessageId.make(metadata.messageId);
    if (appAtomRegistry.get(threadSubmissionAtom(threadKey))?.kind === "rewind") return null;
    // A send that switches providers waits for the user's choice of history; the draft stays.
    const switchStep = !redirects
      ? switchSendStep({
          serverPreviewsSwitches:
            serverConfig?.environment.capabilities.providerSwitchConsent === true,
          threadHasRun: thread.latestRun != null,
          pendingHandoff: switchPending,
          freshContext,
          threadProviderInstanceId: thread.providerInstanceId,
          selectedProviderInstanceId: modelSelection.instanceId,
          threadBusy: activeThreadBusy || setupRunning || followUpDispatchMode === "queue",
        })
      : "send";
    const consentAtom = providerSwitchConsentAtom(threadKey);
    if (switchStep === "after_active_turn") {
      clearProviderSwitch(threadKey, cancelProviderSwitch);
      appAtomRegistry.set(consentAtom, { phase: "after_active_turn" });
      return null;
    }
    if (switchStep === "preview") {
      if (selectedEnvironmentRuntime?.connectionState !== "connected") {
        clearProviderSwitch(threadKey, cancelProviderSwitch);
        appAtomRegistry.set(
          consentAtom,
          blockedProviderSwitch(
            "Reconnect to switch models. Your message stays here until you can review what the new model will receive.",
          ),
        );
        return null;
      }
      // Settled settings, such as an access level applied above, with the message as captured.
      const previewDraft = getComposerDraftSnapshot(threadKey);
      if (switchDraftChanged(draft, previewDraft, "message")) return null;
      const changedDuringPreview = () =>
        switchDraftChanged(previewDraft, getComposerDraftSnapshot(threadKey));
      const previewResult = await threadEnvironment.prepareHandoff(
        appAtomRegistry,
        threadKey,
        async () => {
          const uploads = await settlePromise(() =>
            prepareTurnAttachments({
              environmentId: thread.environmentId,
              attachments,
              supportsImageUploads: true,
            }),
          );
          if (AsyncResult.isFailure(uploads)) {
            const error = squashAtomCommandFailure(uploads);
            clearProviderSwitch(threadKey, cancelProviderSwitch);
            appAtomRegistry.set(
              consentAtom,
              blockedProviderSwitch(
                error instanceof Error ? error.message : "An attachment could not upload.",
              ),
            );
            return null;
          }
          if (uploads.value.status !== "ready") return null;
          const sendContext = contextForSend(draft.context, savedNotes);
          const outcome = await previewProviderSwitchSend({
            environmentId: thread.environmentId,
            turn: {
              commandId: CommandId.make(metadata.commandId),
              createdAt: metadata.createdAt,
              creationSource: "mobile",
              threadId: thread.id,
              message: {
                messageId,
                origin: { kind: "user" as const },
                role: "user",
                ...serializeComposerMessageForServer(
                  text,
                  uploadedComposerContext(sendContext, attachments, uploads.value.attachments),
                ),
                attachments: uploads.value.attachments,
              },
              modelSelection: withImplicitFastModeSelection(
                modelSelection,
                serverConfig?.providers ?? [],
              ),
              titleSeed: deriveThreadTitleSeed({ text, attachments }),
              runtimeMode: pendingRuntimeMode ?? effectiveThreadRuntimeMode,
              ...(pendingRuntimeMode === undefined
                ? {}
                : {
                    runtimeModeChange: pendingRuntimeMode,
                    expectedRuntimeMode: effectiveThreadRuntimeMode,
                  }),
              interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
              dispatchMode: followUpDispatchMode ?? "start",
              ...(freshContext ? { freshContext: true } : {}),
              ...(contextCarry ? { contextCarry } : {}),
              ...(refreshSideChatContext ? { refreshSideChatContext: true } : {}),
            },
            planId: uuidv4(),
            draft: previewDraft,
            afterSend: "clear_draft",
            prepareTurnCommand,
            previewProviderSwitch,
          });
          clearProviderSwitch(threadKey, cancelProviderSwitch);
          if (outcome.type === "hold") appAtomRegistry.set(consentAtom, outcome.consent);
          if (changedDuringPreview()) {
            clearProviderSwitch(threadKey, cancelProviderSwitch);
            setThreadComposerError(
              threadKey,
              "The message changed while the switch was previewed. Review it and send again.",
            );
            return null;
          }
          if (outcome.type === "hold") return null;
          markSendPreviewedWithoutSwitch(messageId, {
            latestRunId: thread.latestRun?.runId ?? null,
            providerInstanceId: thread.providerInstanceId,
          });
          return true;
        },
      );
      if (!previewResult) return null;
    } else {
      // A send that stays on the thread's provider supersedes any switch waiting for review.
      clearProviderSwitch(threadKey, cancelProviderSwitch);
    }
    onWillEnqueue?.({
      joinsQueue:
        followUpDispatchMode === "queue" || (activeThreadBusy && followUpDispatchMode === null),
    });
    clearRenderedThreadComposerError(threadKey, renderedComposerError);
    setAnswerSubmission({
      threadKey,
      messageId,
      drafts:
        draftedAnswersForComposer(thread.id, questionWorkspace ?? null, { saved: null }) ?? [],
    });
    const enqueuePromise = enqueueThreadOutboxMessage({
      environmentId: selectedThreadShell.environmentId,
      threadId: selectedThreadShell.id,
      messageId,
      commandId: CommandId.make(metadata.commandId),
      text,
      attachments,
      context: contextForSend(draft.context, savedNotes),
      modelSelection,
      ...(pendingRuntimeMode === undefined
        ? {}
        : {
            runtimeModeChange: {
              from: effectiveThreadRuntimeMode,
              to: pendingRuntimeMode,
            },
          }),
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      ...(followUpDispatchMode === null ? {} : { dispatchMode: followUpDispatchMode }),
      ...(freshContext ? { freshContext: true } : {}),
      ...(contextCarry ? { contextCarry } : {}),
      ...(refreshSideChatContext ? { refreshSideChatContext: true } : {}),
      createdAt: metadata.createdAt,
    });
    clearComposerDraftContent(threadKey, { deferAttachmentCleanup: true });
    if (freshContext) setFreshSessionPending(threadKey, false);
    if (draftContextCarry) updateComposerDraftSettings(threadKey, { contextCarry: undefined });
    if (refreshSideChatContext) setSideChatRefreshArmed(threadKey, false);
    enqueuePromise.then(
      () => {
        if (pendingRuntimeMode !== undefined) {
          releaseComposerDraftRuntimeMode(threadKey, pendingRuntimeMode);
        }
        scheduleUnusedComposerAttachmentCleanup(attachments);
      },
      (error: unknown) => {
        // Restore with uncapped append; capped merge could drop attachments added during the failed write.
        void mergeComposerDraftContent(threadKey, {
          text,
          context: draft.context,
          attachments: [],
        });
        appendComposerDraftAttachments(threadKey, attachments, { restore: true });
        if (freshContext) setFreshSessionPending(threadKey, true);
        if (draftContextCarry) {
          updateComposerDraftSettings(threadKey, { contextCarry: draftContextCarry });
        }
        if (refreshSideChatContext) setSideChatRefreshArmed(threadKey, true);
        setThreadComposerError(
          threadKey,
          error instanceof Error ? error.message : "Failed to save the queued message.",
        );
      },
    );
    return messageId;
  };

  // Side chats do not nest or start from subagents, and need a server that forks them.
  const sideChatUnavailableReason = (() => {
    const serverConfig = selectedEnvironmentRuntime?.serverConfig;
    if (selectedThreadShell?.lineage.sideChat === true)
      return "Side chats cannot start side chats.";
    if (selectedThreadShell?.lineage.relationshipToParent === "subagent") {
      return "Subagent threads cannot start side chats.";
    }
    if (!selectedThreadShell || !serverConfig) {
      return "Side chats are not ready yet. Try again in a moment.";
    }
    if (serverConfig.environment.capabilities.sideChats !== true) {
      return `Update this environment's ${APP_BASE_NAME} server to use side chats.`;
    }
    if (selectedThreadCreation !== null) return "Side chats start after the first message.";
    if (
      orchestrationV2WorktreePending(
        selectedThreadShell.worktreePath ?? null,
        selectedThreadProjection?.projection.runs ?? [],
      )
    ) {
      return "Available once the thread's worktree is set up.";
    }
    return null;
  })();

  const onChangeDraftMessage = (value: string) => {
    if (!selectedThreadShell) {
      return;
    }

    const threadKey = activeComposerDraftKey(selectedThreadShell);
    setComposerDraftText(threadKey, value);
  };

  const { onPickDraftMedia, onPickDraftFiles, onNativePasteImages, onNativePasteText } =
    useComposerAttachmentActions({
      draftKey: selectedThreadShell ? activeComposerDraftKey(selectedThreadShell) : null,
      serverConfig: selectedEnvironmentRuntime?.serverConfig,
    });

  const onRemoveDraftImage = (imageId: string) => {
    if (!selectedThreadShell) {
      return;
    }

    const threadKey = activeComposerDraftKey(selectedThreadShell);
    removeComposerDraftAttachment(threadKey, imageId);
  };

  return {
    onFreshSession,
    feedbackSubmissions,
    dismissFeedback,
    selectedThreadFeed,
    selectedThreadActivityRun,
    selectedThreadAnnouncedRun,
    selectedThreadDetailBehindShell,
    selectedThreadQueueCount,
    chatPendingMessages: joining.pendingInChat,
    joiningQueueCount: joining.count,
    dispatchingQueuedMessageId,
    activeWorkStartedAt,
    runlessWorkActive,
    extensionStatuses: deriveProviderExtensionStatuses(
      selectedThreadProjection?.projection ?? null,
    ),
    providerSubagentStatus,
    isCompacting,
    composerDraftKey,
    followUpBehavior,
    canSteerActiveTurn,
    queueHeld,
    resumableRunId,
    canResume,
    queuedRunEdit,
    isSavingQueuedEdit,
    cancelQueuedRunEdit,
    onRemoveQueuedEditAttachment,
    modelSelection,
    pendingHandoff,
    switchPending,
    pendingContextCarry,
    sendWaitPlaceholder,
    canSwitchThreadProvider,
    runtimeMode,
    interactionMode,
    activeThreadBusy,
    interruptibleRunId,
    onChangeDraftMessage,
    onPickDraftMedia,
    onPickDraftFiles,
    onNativePasteImages,
    onNativePasteText,
    onRemoveDraftImage,
    onSendMessage,
    omittedAnswerCount: omittedAnswers.length,
    addOmittedAnswers,
    sideChatUnavailableReason,
  };
}

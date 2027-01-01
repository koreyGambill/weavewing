import { refuseComputer } from "../../profiles/otherComputers";
import { homeOn } from "../../profiles/profiles";
import { focusThreadComposer } from "../waiting/waitingItemComposer";
import { readThreadShell } from "../../state/entities";
import * as Schema from "effect/Schema";
import { isClearComposerCommand, parseSideChatCommand } from "@weave/shared/composerTrigger";
import {
  awaitPendingRuntimeModeApply,
  readRuntimeModeChange,
  releaseRuntimeModeChange,
} from "./ComposerRuntimeModeChange";
import { armFreshSession, disarmFreshSession, readFreshSessionArm } from "./freshSessionArms";
import { consumeSideChatRefresh, readSideChatRefreshArm } from "./sideChatContextRefresh";
import {
  mergeDirectPreviewAnnotation,
  resolveBackgroundDraftWorkspaceOptions,
  shouldDockDraftHeroForSubmission,
  buildExpiredTerminalContextToastCopy,
  composerElementContextCount,
  deriveComposerSendState,
  boundAttachmentIds,
  formatOutgoingPrompt,
  optimisticMessageAttachments,
  planComposerTurn,
  sendTitleFallbackLabels,
  snapshotComposerSend,
  withMessageContext,
  makeThreadErrorSetter,
} from "../ChatView.logic";
import { isUsageLimitsCommand } from "@weave/shared/usageLimits";
import {
  AuthOrchestrationOperateScope,
  type ChatAttachment,
  CommandId,
  DEFAULT_MODEL,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationMessageContext,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2ContextCarry,
  type PreviewAnnotationPayload,
  type ScopedThreadRef,
  type ThreadId,
  type WaitingItemContextRecord,
  ProviderInteractionMode,
  RuntimeMode,
  XwingEnvironmentId,
} from "@weave/contracts";
import { deriveThreadTitleSeed } from "@weave/client-runtime/operations";
import { wasBootstrapThreadDeleted } from "@weave/client-runtime/errors";
import {
  declinePendingApprovals,
  sendApprovalFeedback,
} from "@weave/client-runtime/state/thread-requests";
import {
  approvalsDeclinedBySend,
  declineQuestion,
} from "@weave/client-runtime/state/approval-guard";
import { askBeforeDeclining } from "./ApprovalDeclineDialog";
import { resolveActiveThreadRun } from "@weave/client-runtime/state/thread-workflows";
import {
  parseCodexFeedbackCommand,
  submitCodexFeedback,
  type CodexFeedbackSubmission,
} from "@weave/client-runtime/state/threads";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@weave/client-runtime/environment";
import { createModelSelection } from "@weave/shared/model";
import { type SetStateAction, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import {
  type ComposerSubmissionIntent,
  collapseExpandedComposerCursor,
} from "../../composer-logic";
import { type ChatMessage, DEFAULT_INTERACTION_MODE } from "../../types";
import { recordPromptSent } from "../GitHubStarPrompt";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { newMessageId, newThreadId, randomUUID } from "~/lib/utils";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  beginBackgroundDraftSubmissionByRef,
  clearBackgroundDraftSubmissionByRef,
  finalizePromotedDraftThreadByRef,
  markPromotedDraftThreadByRef,
  restoreFailedDraftThread,
  checkoutPullRequestUrlToLink,
  composerDraftHasUserContent,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftThreadEnvMode,
  useComposerArtifactAnswers,
  useComposerDraftStore,
  useComposerWaitingItems,
  clearSentTrackedAnswer,
  DraftId,
} from "../../composerDraftStore";
import {
  filterTerminalContextsWithText,
  type TerminalContextDraft,
} from "../../lib/terminalContext";
import {
  collectInlineContextIds,
  ensureInlineContextReferences,
  formatInlineContextReference,
} from "../../lib/composerContextReferences";
import {
  buildMessageContext,
  unattachedContextMessage,
  previewAnnotationContextReference,
  responseContextReference,
} from "../../lib/composerContextRecords";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { runMobileComposerTransition } from "./draftHeroTransition";
import { useClientSettingsHydrated } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { environmentPresentations } from "../../state/presentation";
import {
  APPROVAL_ARRIVED_NOTICE,
  APPROVAL_RESPONDING_NOTICE,
  approvalRedirectNotice,
  composerDraftContentChanged,
  loadBalancingSendWarning,
  multipleModelSendBlock,
  referencedThreadContexts,
} from "./composerSend.logic";
import { useMultipleModelSend } from "./useMultipleModelSend";
import { providerSwitchNotApprovableMessage } from "@weave/client-runtime/handoff";
import {
  consentFromPreview,
  type ProviderSwitchCurrent,
  threadRunsKeepBusy,
  providerSwitchConsentAtom,
  switchSendPlan,
} from "./providerSwitchConsent";
import { holdBusySwitch } from "./holdSwitchForReview";
import { type ComposerDispatchMode } from "@weave/client-runtime/state/composer-dispatch";
import {
  getUploadedAttachments,
  refreshExpiredAttachmentUploads,
  readAttachmentUpload,
  releaseDraftAttachments,
  retryAttachmentUpload,
  startAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { fileAttachmentCapabilityBlockReason } from "./composerAttachmentFiles";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { readEnvironmentScope } from "../../state/session";
import {
  canSendOrQueueAtom,
  enqueueOfflineSubmission,
  offlineOutbox,
} from "../../state/offlineOutbox";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import {
  readReturnedQuestionsWorkspace,
  useSaveQuestionDraft,
  useThreadQuestionsWorkspace,
} from "../../state/threadQuestions";
import { questionDraftWriter } from "../questions/questionDraftWriter";
import { prepareQuestionSend, type QuestionSendPrepared } from "../questions/prepareQuestionSend";
import { noticeAnswersAlreadySent, noticeAnswersNotSent } from "../questions/answersNotSentNotice";
import { removeQuestionAnswerFromComposer } from "../questions/questionComposer";
import { markAnswersSent, markAnswersUnsent, questionsInMessage } from "../questions/sentAnswers";
import { isThreadQuestionRecord } from "@weave/client-runtime/state/thread-questions";
import { withDiscussNotes } from "@weave/client-runtime/state/waiting-item-references";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  goalContextsOutsideEnvironment,
  threadContextsOutsideEnvironment,
  replaceComposerContextReferences,
} from "@weave/shared/composerContextReferences";
import {
  draftSendState,
  pendingTurnSubmissionAtom,
  PendingTurnSubmission,
  type MultipleModelTarget,
  resolveMultipleModelTargets,
  prepareTurnAttachments,
  bringBackMessage,
  restoreComposerDraft,
} from "./chatViewSend";
import type { EnvironmentProject, EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import type { Dispatch } from "react";
import type { ComposerThreadTarget } from "../../composerDraftStore";
import type { ProviderInstanceEntry } from "../../providerInstances";
import type { SessionPhase } from "../../types";
import type { DraftSessionState } from "../../composerDraftStore";
import type { ComposerHandleRef } from "../../composerHandleContext";
import type { useLogicalProjectEnvironments } from "../../hooks/useLogicalProjectEnvironments";
import type { useDraftEnvironmentRouting } from "./useDraftEnvironmentRouting";
import type { useLocalDispatchState } from "./useLocalDispatchState";
import type { usePendingThreadRequests } from "./usePendingThreadRequests";
import type { useQueuedRunEdit } from "./useQueuedRunEdit";
import type { useTimelineFollow } from "./useTimelineFollow";
import type { useUsageLimitsPanel } from "./useUsageLimitsPanel";
import type { useWorktreeSetup } from "./useWorktreeSetup";

function readEnvironmentPresentation(environmentId: EnvironmentId) {
  return appAtomRegistry.get(environmentPresentations.presentationsAtom).get(environmentId);
}

function draftHasNonPromptContent(target: ComposerThreadTarget) {
  const draft = useComposerDraftStore.getState().getComposerDraft(target);
  return draft ? composerDraftHasUserContent({ ...draft, prompt: "" }) : false;
}

type PendingThreadRequests = ReturnType<typeof usePendingThreadRequests>;
type LocalDispatchState = ReturnType<typeof useLocalDispatchState>;
type DraftEnvironmentRouting = ReturnType<typeof useDraftEnvironmentRouting>;
type UsageLimitsPanel = ReturnType<typeof useUsageLimitsPanel>;
type TimelineFollow = ReturnType<typeof useTimelineFollow>;

interface ComposerSendInput {
  readonly environmentId: EnvironmentId;
  readonly routeThreadKey: string;
  readonly currentRouteThreadKeyRef: { readonly current: string | null };
  readonly draftId: DraftId | null;
  readonly draftThread: DraftSessionState | null;
  readonly activeThread: EnvironmentThreadShell | undefined;
  readonly activeThreadKey: string | null;
  readonly activeThreadBranch: string | null;
  readonly activeProject: EnvironmentProject | null;
  readonly activeProjectIsScratch: boolean;
  readonly activeProjectDefaultModelSelection: ModelSelection | null;
  readonly activeMessageCount: number;
  readonly isServerThread: boolean;
  readonly isLocalDraftThread: boolean;
  readonly isGitRepo: boolean;
  readonly phase: SessionPhase;
  readonly runtimeMode: RuntimeMode;
  readonly sendEnvMode: DraftThreadEnvMode;
  readonly startFromOrigin: boolean;
  readonly localCheckoutBranchMismatch: {
    readonly threadBranch: string;
    readonly currentBranch: string;
  } | null;
  readonly logicalProjectEnvironments: ReturnType<typeof useLogicalProjectEnvironments>;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly composerRef: ComposerHandleRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly promptRef: { current: string };
  readonly composerImagesRef: { current: ComposerImageAttachment[] };
  readonly composerFilesRef: { current: ComposerFileAttachment[] };
  readonly composerTerminalContextsRef: { current: TerminalContextDraft[] };
  readonly feedbackUploadsInFlightRef: { readonly current: Set<string> };
  readonly queuedRunEdit: ReturnType<typeof useQueuedRunEdit>;
  readonly isRevertingCheckpoint: boolean;
  readonly threadDetailLoading: boolean;
  readonly activeEnvironmentUnavailable: boolean;
  readonly isSendBusy: boolean;
  readonly sendQueuesBehindSetup: boolean;
  readonly isDraftHeroState: boolean;
  readonly panelAnimationsActive: boolean;
  readonly panelAnimationDurationMs: number;
  /** `/clear` can arm a fresh session on this thread. */
  readonly freshSessionAvailable: boolean;
  /** The pending switch's carry; undefined without a switch or a server that honors one. */
  readonly contextCarry: OrchestrationV2ContextCarry | undefined;
  /** The composer's provider-switch state, which a held preview is checked against. */
  readonly providerSwitch: ProviderSwitchCurrent;
  readonly waitingCardsEnabled?: boolean;
  readonly sideChatRefreshAvailable: boolean;
  readonly usageLimitsKey: string | null;
  readonly usageLimitsOffered: boolean;
  readonly openUsageLimits: UsageLimitsPanel["open"];
  readonly clearUsageLimitsFor: UsageLimitsPanel["clearFor"];
  readonly needsLoadBalancing: boolean;
  readonly loadBalancing: DraftEnvironmentRouting["loadBalancing"];
  readonly refreshBeforeSend: DraftEnvironmentRouting["refreshBeforeSend"];
  readonly readPendingEnvironmentChange: DraftEnvironmentRouting["readPendingEnvironmentChange"];
  readonly pendingApprovals: PendingThreadRequests["pendingApprovals"];
  readonly respondingRequestIds: PendingThreadRequests["respondingRequestIds"];
  readonly activePendingUserInput: PendingThreadRequests["activePendingUserInput"];
  readonly onAdvanceActivePendingUserInput: PendingThreadRequests["onAdvanceActivePendingUserInput"];
  readonly onRespondToApproval: PendingThreadRequests["onRespondToApproval"];
  readonly beginLocalDispatch: LocalDispatchState["beginLocalDispatch"];
  readonly resetLocalDispatch: LocalDispatchState["resetLocalDispatch"];
  readonly beginWorktreeSetup: ReturnType<typeof useWorktreeSetup>["begin"];
  readonly captureDraftHeroComposerRect: () => void;
  readonly setDockedDraftHeroThreadKey: Dispatch<SetStateAction<string | null>>;
  readonly setSetupQueueSendThreadKey: Dispatch<SetStateAction<string | null>>;
  readonly setOptimisticUserMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  /** Takes ownership of, and later releases, an optimistic message's blob previews. */
  readonly optimisticBlobPreviews: {
    readonly track: (message: ChatMessage) => void;
    readonly release: (message: ChatMessage) => void;
  };
  readonly setFeedbackSubmissionsByThreadKey: Dispatch<
    SetStateAction<Record<string, ReadonlyArray<CodexFeedbackSubmission>>>
  >;
  readonly setThreadError: ReturnType<typeof makeThreadErrorSetter>;
  readonly interruptSubmittedTurn: (threadId: ThreadId) => Promise<void>;
  readonly anchorNewTurn: TimelineFollow["anchorNewTurn"];
  readonly acknowledgeActiveThreadWoke: () => void;
  /** Resolves true once the side chat started and got the prompt. */
  readonly onSideChat?:
    | ((prompt: string, context?: OrchestrationMessageContext) => Promise<boolean>)
    | undefined;
  /** Refuses `/side` with this reason and keeps the draft. */
  readonly sideChatDisabledReason: string | null;
  readonly handleNewThreadInActiveProject: () => void;
  readonly persistThreadSettingsForNextTurn: (input: {
    threadId: ThreadId;
    createdAt: string;
    branch?: string;
    interactionMode: ProviderInteractionMode;
  }) => Promise<AtomCommandResult<void, unknown>>;
  /** Links a checked-out pull request to its thread; best effort, failures only logged. */
  readonly linkCheckoutPullRequest: (threadRef: ScopedThreadRef, url: string) => void;
}

/**
 * Everything the composer's send button can start: a turn on this thread or a new one,
 * a multiple-model start, a queued or steering message, a plan follow-up or implementation
 * thread, a feedback upload, and resuming an interrupted run. Each path restores the draft
 * when it fails.
 */
const NO_DISCUSS_NOTES: ReadonlyMap<string, string> = new Map();

function showApprovalNotice(title: string) {
  toastManager.add({ type: "info", title, description: "Send again when it's ready." });
}

const DOUBLE_PRESS_MS = 400;

const once = (run: () => void) => {
  let ran = false;
  return () => {
    if (ran) return;
    ran = true;
    run();
  };
};

const isDispatchCommandError = Schema.is(OrchestrationV2DispatchCommandError);

/** The questions a refused send named as answered by another message; none from an older server. */
function answersAlreadySent(
  failure: AtomCommandResult<unknown, unknown> | null,
): ReadonlyArray<string> {
  if (failure === null || failure._tag !== "Failure" || isAtomCommandInterrupted(failure))
    return [];
  const error = squashAtomCommandFailure(failure);
  return isDispatchCommandError(error) ? (error.answersAlreadySent ?? []) : [];
}

export function useComposerSend(input: ComposerSendInput) {
  const {
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    draftId,
    draftThread,
    activeThread,
    activeThreadKey,
    activeThreadBranch,
    activeProject,
    activeProjectIsScratch,
    activeProjectDefaultModelSelection,
    activeMessageCount,
    isServerThread,
    isLocalDraftThread,
    isGitRepo,
    phase,
    runtimeMode,
    sendEnvMode,
    startFromOrigin,
    localCheckoutBranchMismatch,
    logicalProjectEnvironments,
    providerInstanceEntries,
    composerRef,
    composerDraftTarget,
    promptRef,
    composerImagesRef,
    composerFilesRef,
    composerTerminalContextsRef,
    feedbackUploadsInFlightRef,
    queuedRunEdit,
    isRevertingCheckpoint,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    isSendBusy,
    sendQueuesBehindSetup,
    isDraftHeroState,
    panelAnimationsActive,
    panelAnimationDurationMs,
    freshSessionAvailable,
    contextCarry,
    usageLimitsKey,
    usageLimitsOffered,
    openUsageLimits,
    clearUsageLimitsFor,
    needsLoadBalancing,
    loadBalancing,
    refreshBeforeSend,
    readPendingEnvironmentChange,
    pendingApprovals,
    respondingRequestIds,
    activePendingUserInput,
    onAdvanceActivePendingUserInput,
    onRespondToApproval: onRespondToApprovalStable,
    beginLocalDispatch,
    resetLocalDispatch,
    beginWorktreeSetup,
    captureDraftHeroComposerRect,
    setDockedDraftHeroThreadKey,
    setSetupQueueSendThreadKey,
    setOptimisticUserMessages,
    optimisticBlobPreviews,
    setFeedbackSubmissionsByThreadKey,
    setThreadError,
    anchorNewTurn,
    acknowledgeActiveThreadWoke,
    onSideChat,
    sideChatDisabledReason,
    handleNewThreadInActiveProject,
    persistThreadSettingsForNextTurn,
    linkCheckoutPullRequest,
  } = input;
  const linkedEnvironments = useLinkedEnvironments(environmentId);
  const questionThreadRef = activeThread
    ? scopeThreadRef(activeThread.environmentId, activeThread.id)
    : null;
  // Read only while the composer discusses a question, whose card already loaded them.
  const discussesQuestion = useComposerWaitingItems(composerDraftTarget).some(
    (record) => record.itemKind === "question",
  );
  // Or while it answers one, whose draft the message then carries as saved at Send.
  const answersQuestion =
    useComposerArtifactAnswers(questionThreadRef).some(isThreadQuestionRecord);
  const { workspace: questionWorkspace } = useThreadQuestionsWorkspace(
    questionThreadRef,
    input.waitingCardsEnabled === true && (discussesQuestion || answersQuestion),
  );
  const saveQuestionDraft = useSaveQuestionDraft(questionThreadRef);
  /** The Discuss references as they send: each question's carries the note its card holds now. */
  const discussRecordsForSend = <R extends WaitingItemContextRecord>(
    records: ReadonlyArray<R>,
    discussNotes: ReadonlyMap<string, string>,
  ) => {
    if (questionThreadRef === null || !records.some((record) => record.itemKind === "question"))
      return records;
    const writer = questionDraftWriter(scopedThreadKey(questionThreadRef));
    return withDiscussNotes(records, {
      questions: questionWorkspace?.questions ?? [],
      pendingNote: (questionId) =>
        writer.state(questionId).unsaved?.notes ?? discussNotes.get(questionId),
    });
  };
  const handleNewThread = useNewThreadHandler();
  const navigate = useNavigate();
  const goToThread = (ref: ScopedThreadRef) =>
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  const clientSettingsHydrated = useClientSettingsHydrated();
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const scheduleMessage = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "send later",
    reportFailure: false,
  });
  const uploadThreadFeedback = useOrchestrationCommand(threadEnvironment.uploadFeedback, {
    reportFailure: false,
  });
  const prepareTurnCommand = useAtomCommand(threadEnvironment.prepareTurnCommand, {
    reportFailure: false,
  });
  const previewProviderSwitch = useAtomCommand(threadEnvironment.previewProviderSwitch, {
    reportFailure: false,
  });
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const clearComposerDraftContent = useComposerDraftStore((store) => store.clearComposerContent);
  const setComposerContextCarry = useComposerDraftStore((store) => store.setContextCarry);
  const sendToMultipleModels = useMultipleModelSend({
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    draftId,
    composerDraftTarget,
    composerRef,
    promptRef,
    runtimeMode,
    startFromOrigin,
    resetLocalDispatch,
    setThreadError,
  });
  const { sendInFlight: sendInFlightRef } = draftSendState(routeThreadKey);
  const composerSendGenerationRef = useRef(0);
  // A send awaits uploads before it declines, so it reads the approvals pending by then.
  const pendingApprovalsRef = useRef(pendingApprovals);
  const respondingRequestIdsRef = useRef(respondingRequestIds);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- mirrors approvals into refs that an async send reads after awaiting uploads
  useLayoutEffect(() => {
    pendingApprovalsRef.current = pendingApprovals;
    respondingRequestIdsRef.current = respondingRequestIds;
  }, [pendingApprovals, respondingRequestIds]);

  /** Resolves `queue` when the user keeps a waiting approval and queues the message instead. */
  const attemptSend = async (
    e?: { preventDefault: () => void },
    dispatchMode: ComposerDispatchMode = "auto",
    submissionIntent: ComposerSubmissionIntent = "foreground",
    directAnnotation?: {
      annotation: PreviewAnnotationPayload;
      image: ComposerImageAttachment | null;
    },
    prepared?: QuestionSendPrepared,
    /** Schedules the message for this time instead of sending it now. */
    sendLater?: { readonly runAt: string },
  ) => {
    e?.preventDefault();
    if (sendLater !== undefined) {
      const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId) ?? null;
      const prompt = promptRef.current;
      const tracking = useComposerDraftStore
        .getState()
        .getComposerDraft(composerDraftTarget)?.trackedAnswer;
      const reason =
        config?.environment.capabilities.scheduledMessages !== true || activeEnvironmentUnavailable
          ? "This server can't send messages later. Update it, or send now."
          : !isServerThread
            ? "Send the first message now. Later messages in this thread can wait."
            : queuedRunEdit.isEditing || activePendingUserInput
              ? "Finish what the composer is doing first."
              : directAnnotation !== undefined ||
                  (tracking?.track ?? false) ||
                  (tracking?.discuss.length ?? 0) > 0 ||
                  (composerRef.current?.getSendContext()?.multipleModelSelections ?? null) !==
                    null ||
                  parseSideChatCommand(prompt) !== null ||
                  isUsageLimitsCommand(prompt) ||
                  isClearComposerCommand(prompt.trim())
                ? "This message can only be sent now."
                : null;
      if (reason !== null) {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: "Can't send this later",
            description: reason,
          }),
        );
        return;
      }
    }
    const discussNotes = prepared?.discussNotes ?? NO_DISCUSS_NOTES;
    // What the user pressed send on; uploads below can take a while, and a redirect must not
    // decline approvals for a draft that changed meanwhile.
    const promptAtSend = promptRef.current;
    const answerDraft = input.waitingCardsEnabled
      ? useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)?.trackedAnswer
      : undefined;
    if (
      usageLimitsOffered &&
      usageLimitsKey !== null &&
      !directAnnotation &&
      !draftHasNonPromptContent(composerDraftTarget) &&
      isUsageLimitsCommand(promptRef.current)
    ) {
      if (openUsageLimits()) {
        promptRef.current = "";
        setComposerDraftPrompt(composerDraftTarget, "");
        composerRef.current?.resetCursorState();
      }
      return;
    }

    const sendCtx = composerRef.current?.getSendContext();
    // `/side` beats an open question and a plan follow-up, which would send the text to main.
    const sideChatCommand =
      sendCtx && !directAnnotation && !queuedRunEdit.isEditing
        ? parseSideChatCommand(promptAtSend)
        : null;
    const answeringQuestion =
      Boolean(activePendingUserInput) && sendCtx?.answeringPendingUserInput !== false;
    const startsSideChat =
      onSideChat !== undefined && sideChatCommand !== null && sideChatDisabledReason === null;
    // An answer responds to the open request rather than starting a turn, so the new-message
    // guards below (loading, busy, provider) must not swallow it.
    if (answeringQuestion && !startsSideChat && !directAnnotation) {
      if (readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) && activeThread) {
        onAdvanceActivePendingUserInput();
      }
      return;
    }
    if (
      (!answeringQuestion || startsSideChat) &&
      !queuedRunEdit.isEditing &&
      (answerDraft?.track || answerDraft?.discuss.length) &&
      sendCtx?.trackAnswerAvailable !== true
    ) {
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: "This agent can't give tracked answers",
          description:
            "Choose an agent that can answer, or turn off tracking and remove any follow-up chips.",
        }),
      );
      return;
    }

    const notifyDirectAnnotationAttached = () => {
      if (!directAnnotation) return;
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: "Annotation attached to draft",
          description: "Sending is unavailable right now. Finish the current action, then send.",
        }),
      );
    };
    if (
      !appAtomRegistry.get(canSendOrQueueAtom(environmentId)) ||
      !activeThread ||
      isRevertingCheckpoint ||
      !clientSettingsHydrated ||
      threadDetailLoading ||
      readPendingEnvironmentChange() !== null ||
      feedbackUploadsInFlightRef.current.has(routeThreadKey)
    ) {
      notifyDirectAnnotationAttached();
      return;
    }
    if ((isSendBusy && !sendQueuesBehindSetup) || sendInFlightRef.current) {
      if (directAnnotation) {
        notifyDirectAnnotationAttached();
      } else {
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: "Still sending your previous message.",
            description: "Send again once it goes through or fails.",
          }),
        );
      }
      return;
    }
    if (needsLoadBalancing) {
      const draft = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
      toastManager.add({
        type: "warning",
        ...loadBalancingSendWarning({
          pending: loadBalancing.pending,
          threadContexts: draft ? referencedThreadContexts(draft) : [],
          candidateEnvironmentIds: logicalProjectEnvironments.map(
            (candidate) => candidate.environmentId,
          ),
        }),
      });
      return;
    }
    const heldSwitch = appAtomRegistry.get(providerSwitchConsentAtom(routeThreadKey));
    if (heldSwitch?.phase === "awaiting" && heldSwitch.sending) {
      toastManager.add({
        type: "info",
        title: "A provider switch is still sending",
        description: "Your draft is kept. Send it once the switch lands.",
      });
      return;
    }
    if (activeEnvironmentUnavailable) {
      const context = composerRef.current?.getSendContext();
      const serverId =
        readEnvironmentPresentation(environmentId)?.serverConfig?.environment.environmentId;
      const reason =
        !isServerThread || !context || !serverId
          ? "Offline queue is available for existing threads after connecting once."
          : context.images.length > 0 || context.files.length > 0 || directAnnotation
            ? "Attachments cannot be queued offline. Your draft is saved; send it after reconnecting."
            : activePendingUserInput ||
                pendingApprovalsRef.current.length > 0 ||
                queuedRunEdit.isEditing ||
                readFreshSessionArm(routeThreadKey) !== undefined ||
                promptAtSend.trimStart().startsWith("/")
              ? "This action needs a connection. Your draft is saved; send it after reconnecting."
              : runtimeMode !== activeThread.runtimeMode || localCheckoutBranchMismatch !== null
                ? "Mode and workspace changes need a connection. Your draft is saved; send it after reconnecting."
                : input.providerSwitch.switchPending && input.providerSwitch.serverPreviews
                  ? "Switching models needs a connection to review the history it carries. Your draft is saved; send it after reconnecting."
                  : null;
      if (reason || !context || !serverId) {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: "Message kept as a draft",
            description: reason ?? undefined,
          }),
        );
        return;
      }
      if (!promptAtSend.trim()) return;
      const text = formatOutgoingPrompt({
        provider: context.selectedProvider,
        model: context.selectedModel,
        models: context.selectedProviderModels,
        effort: context.selectedPromptEffort,
        text: promptAtSend,
      });
      if (composerRef.current?.validateProviderInput(text) === false) return;
      enqueueOfflineSubmission(
        {
          environmentId,
          serverId,
          input: {
            commandId: CommandId.make(randomUUID()),
            threadId: activeThread.id,
            message: {
              messageId: newMessageId(),
              origin: { kind: "user" as const },
              role: "user",
              attachments: [],
              ...withMessageContext({
                text,
                context: buildMessageContext({
                  terminalContexts: filterTerminalContextsWithText(context.terminalContexts),
                  reviewComments: context.reviewComments,
                  previewAnnotations: context.previewAnnotations,
                  threadContexts: context.threadContexts,
                  environmentContexts: context.environmentContexts,
                  waitingItems: discussRecordsForSend(context.waitingItems, discussNotes),
                  pageAnswers: context.pageAnswers,
                  goals: context.goals,
                  artifactAnswers: context.artifactAnswers,
                  attachments: [],
                  trackedAnswer: { text: promptAtSend, draft: answerDraft },
                }),
              }),
            },
            modelSelection: context.selectedModelSelection,
            runtimeMode,
            interactionMode: DEFAULT_INTERACTION_MODE,
            dispatchMode: "queue",
            ...(contextCarry === undefined ? {} : { contextCarry }),
            createdAt: new Date().toISOString(),
          },
        },
        composerDraftTarget,
      );
      return;
    }
    if (
      offlineOutbox
        .getSnapshot()
        .some(
          (entry) =>
            entry.environmentId === environmentId && entry.input.threadId === activeThread.id,
        )
    )
      return;
    // Where side chats are unavailable, `/side` text can still be a literal answer.
    if (sideChatDisabledReason !== null && sideChatCommand && !answeringQuestion) {
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: "Side chat not started",
          description: sideChatDisabledReason,
        }),
      );
      return;
    }
    if (onSideChat && sendCtx && sideChatCommand && sideChatDisabledReason === null) {
      if (answerDraft?.discuss.length) {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: "Send the follow-up in its original thread",
            description: "A tracked answer can only be discussed in the thread that owns it.",
          }),
        );
        return;
      }
      if (
        sendCtx.images.length > 0 ||
        sendCtx.files.length > 0 ||
        filterTerminalContextsWithText(sendCtx.terminalContexts).length > 0 ||
        sendCtx.previewAnnotations.length > 0 ||
        sendCtx.reviewComments.length > 0 ||
        sendCtx.threadContexts.length > 0 ||
        sendCtx.environmentContexts.length > 0 ||
        sendCtx.waitingItems.length > 0 ||
        sendCtx.pageAnswers.length > 0 ||
        sendCtx.goals.length > 0 ||
        sendCtx.artifactAnswers.length > 0 ||
        useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)?.replyTo
      ) {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: "Side chats take text only",
            description: "Remove the attachments and context, then send it again.",
          }),
        );
        return;
      }
      const sidePrompt = sideChatCommand.prompt;
      const context = sidePrompt.trim()
        ? buildMessageContext({
            terminalContexts: [],
            reviewComments: [],
            previewAnnotations: [],
            trackedAnswer: { text: sidePrompt, draft: answerDraft },
          })
        : undefined;
      const started = await onSideChat(sidePrompt, context);
      if (started && context?.trackedAsk && answerDraft)
        clearSentTrackedAnswer(composerDraftTarget, answerDraft);
      // Clear only what was sent; the user may have edited the draft or left meanwhile.
      if (
        started &&
        currentRouteThreadKeyRef.current === routeThreadKey &&
        promptRef.current === promptAtSend
      ) {
        promptRef.current = "";
        setComposerDraftPrompt(composerDraftTarget, "");
        composerRef.current?.resetCursorState();
      }
      return;
    }
    if (answeringQuestion) {
      if (directAnnotation) {
        notifyDirectAnnotationAttached();
        return;
      }
      onAdvanceActivePendingUserInput();
      return;
    }
    if (!sendCtx?.providerAvailable) {
      notifyDirectAnnotationAttached();
      return;
    }
    const multipleModelSelections = sendCtx.multipleModelSelections;
    const multipleModelBlock =
      multipleModelSelections === null
        ? null
        : multipleModelSendBlock({
            selectionCount: multipleModelSelections.length,
            serverSupportsWorktreeBootstrap:
              readEnvironmentPresentation(activeThread.environmentId)?.serverConfig?.environment
                .capabilities.requiredWorktreeBootstrap === true,
            isLocalDraftThread,
            isGitRepo,
            branch: activeThreadBranch,
          });
    if (multipleModelBlock === "server-outdated") {
      setThreadError(activeThread.id, "Update this server before starting multiple models.");
      return;
    }
    if (multipleModelBlock === "needs-new-git-thread") {
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: "Choose models and a base branch",
          description:
            "Multiple models need a new thread in a Git project. Each gets its own worktree.",
        }),
      );
      return;
    }
    const {
      images: sendContextImages,
      files: composerFiles,
      terminalContexts: composerTerminalContexts,
      previewAnnotations: sendContextPreviewAnnotations,
      reviewComments: composerReviewComments,
      threadContexts: composerThreadContexts,
      environmentContexts: composerEnvironmentContexts,
      waitingItems: draftWaitingItems,
      pageAnswers: composerPageAnswers,
      goals: composerGoals,
      artifactAnswers: draftArtifactAnswers,
      selectedProvider: ctxSelectedProvider,
      selectedModel: ctxSelectedModel,
      selectedProviderModels: ctxSelectedProviderModels,
      selectedPromptEffort: ctxSelectedPromptEffort,
      selectedModelSelection: ctxSelectedModelSelection,
    } = sendCtx;
    const { images: composerImages, previewAnnotations: composerPreviewAnnotations } =
      mergeDirectPreviewAnnotation({
        images: sendContextImages,
        fileCount: composerFiles.length,
        previewAnnotations: sendContextPreviewAnnotations,
        direct: directAnnotation,
      });
    // A queued message keeps the notes it was sent with; its cards no longer hold them.
    const composerWaitingItems = queuedRunEdit.isEditing
      ? draftWaitingItems
      : discussRecordsForSend(draftWaitingItems, discussNotes);
    // Send's question step already rewrote the answer chips to their saved drafts.
    const composerArtifactAnswers = draftArtifactAnswers;
    // A direct "send annotation" writes the draft and sends in the same tick; the reference
    // must be in the text now, not after the next render.
    const draftPrompt = directAnnotation
      ? ensureInlineContextReferences(promptRef.current, [
          previewAnnotationContextReference(directAnnotation.annotation),
        ])
      : promptRef.current;
    const replyTo =
      useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)?.replyTo ?? null;
    // The reply leads the message, so its card sits above the text it is about. Text that
    // already points at that response, from a pasted card, keeps its one reference.
    const promptForSend =
      replyTo && !collectInlineContextIds(draftPrompt).includes(replyTo.contextId)
        ? `${formatInlineContextReference(responseContextReference(replyTo))} ${draftPrompt}`
        : draftPrompt;
    const strandedThread = threadContextsOutsideEnvironment({
      text: promptForSend,
      records: composerThreadContexts,
      environmentId,
      linkedEnvironments,
    })[0];
    if (strandedThread) {
      const owner =
        readEnvironmentPresentation(strandedThread.environmentId)?.entry.target.label ??
        "its machine";
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: "Attached thread is on another machine",
          description: `This machine's agent can't read "${strandedThread.title}". Remove it, or switch back to ${owner} to send.`,
        }),
      );
      return;
    }
    const strandedGoal = goalContextsOutsideEnvironment({
      text: promptForSend,
      records: composerGoals,
      environmentId,
    })[0];
    if (strandedGoal) {
      const owner =
        readEnvironmentPresentation(strandedGoal.environmentId)?.entry.target.label ??
        "its machine";
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: "Cited goal is on another machine",
          description: `This machine's agent can't find "${strandedGoal.title}". Remove it, or send from a thread on ${owner}.`,
        }),
      );
      return;
    }
    if (queuedRunEdit.isEditing) {
      // A queued message stays in its thread, so saving `/side` would send it to main.
      if (!directAnnotation && parseSideChatCommand(promptAtSend)) {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: "Queued message not updated",
            description:
              "A queued message can't move to a side chat. Remove /side or /btw to save it.",
          }),
        );
        return;
      }
      // Edit mode repurposes the composer: sending saves the queued message
      // in place instead of dispatching a new turn.
      await queuedRunEdit.saveEdit(
        {
          prompt: promptForSend,
          images: composerImages,
          files: composerFiles,
          terminalContexts: composerTerminalContexts,
          reviewComments: composerReviewComments,
          previewAnnotations: composerPreviewAnnotations,
          threadContexts: composerThreadContexts,
          environmentContexts: composerEnvironmentContexts,
          waitingItems: composerWaitingItems,
          pageAnswers: composerPageAnswers,
          goals: composerGoals,
          artifactAnswers: composerArtifactAnswers,
          replyTo,
        },
        setThreadError,
        { dispatchMode, submissionIntent },
      );
      return;
    }
    const {
      trimmedPrompt: trimmed,
      sendableTerminalContexts: sendableComposerTerminalContexts,
      expiredTerminalContextCount,
      hasSendableContent,
    } = deriveComposerSendState({
      prompt: promptForSend,
      imageCount: composerImages.length + composerFiles.length,
      terminalContexts: composerTerminalContexts,
      elementContextCount: composerElementContextCount({
        previewAnnotations: composerPreviewAnnotations,
        reviewComments: composerReviewComments,
        threadContexts: composerThreadContexts,
        environmentContexts: composerEnvironmentContexts,
        waitingItems: composerWaitingItems,
        pageAnswers: composerPageAnswers,
        goals: composerGoals,
        artifactAnswers: composerArtifactAnswers,
      }),
    });
    const feedbackCommand =
      ctxSelectedProvider === "codex" &&
      composerImages.length === 0 &&
      composerFiles.length === 0 &&
      sendableComposerTerminalContexts.length === 0 &&
      composerPreviewAnnotations.length === 0 &&
      composerReviewComments.length === 0 &&
      composerThreadContexts.length === 0 &&
      composerEnvironmentContexts.length === 0 &&
      composerWaitingItems.length === 0 &&
      composerPageAnswers.length === 0 &&
      composerGoals.length === 0 &&
      composerArtifactAnswers.length === 0
        ? parseCodexFeedbackCommand(trimmed)
        : null;
    if (feedbackCommand && multipleModelSelections === null) {
      if (!isServerThread || activeThread.activeProviderThreadId === null) {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: "Start a Codex thread first",
            description: "Send a message before you submit feedback.",
          }),
        );
        return;
      }
      feedbackUploadsInFlightRef.current.add(routeThreadKey);
      await submitCodexFeedback({
        submission: {
          id: newMessageId(),
          command: trimmed,
          createdAt: new Date().toISOString(),
        },
        clearDraft: () => {
          promptRef.current = "";
          clearComposerDraftContent(composerDraftTarget, { retainTrackedAnswer: true });
          composerRef.current?.resetCursorState();
        },
        onUpdate: (submission) => {
          setFeedbackSubmissionsByThreadKey((current) => {
            const existing = current[routeThreadKey] ?? [];
            const found = existing.some((entry) => entry.id === submission.id);
            return {
              ...current,
              [routeThreadKey]: found
                ? existing.map((entry) => (entry.id === submission.id ? submission : entry))
                : [...existing, submission],
            };
          });
        },
        upload: () =>
          uploadThreadFeedback({
            environmentId: activeThread.environmentId,
            input: { threadId: activeThread.id, ...feedbackCommand },
          }),
      }).finally(() => {
        feedbackUploadsInFlightRef.current.delete(routeThreadKey);
      });

      return;
    }
    const composerHoldsOnlyText =
      composerImages.length === 0 &&
      composerFiles.length === 0 &&
      sendableComposerTerminalContexts.length === 0 &&
      composerPreviewAnnotations.length === 0 &&
      composerReviewComments.length === 0 &&
      composerThreadContexts.length === 0 &&
      composerEnvironmentContexts.length === 0 &&
      composerWaitingItems.length === 0 &&
      composerPageAnswers.length === 0 &&
      composerGoals.length === 0 &&
      composerArtifactAnswers.length === 0 &&
      replyTo === null;
    if (freshSessionAvailable && composerHoldsOnlyText && isClearComposerCommand(trimmed)) {
      armFreshSession(routeThreadKey);
      promptRef.current = "";
      clearComposerDraftContent(composerDraftTarget, { retainTrackedAnswer: true });
      composerRef.current?.resetCursorState();
      return;
    }
    // Read once: an arm made while this send is in flight belongs to the next message.
    const freshArm = freshSessionAvailable ? readFreshSessionArm(routeThreadKey) : undefined;
    if (!hasSendableContent) {
      if (expiredTerminalContextCount > 0) {
        const toastCopy = buildExpiredTerminalContextToastCopy(
          expiredTerminalContextCount,
          "empty",
        );
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: toastCopy.title,
            description: toastCopy.description,
          }),
        );
      }
      return;
    }
    if (!activeProject) {
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: "Choose a project first",
          description: "This draft no longer points to an available project.",
        }),
      );
      return;
    }
    // The pickers offer no such computer, but a draft can be older than its profile.
    if (isLocalDraftThread && refuseComputer(activeProject.environmentId)) return;
    const threadIdForSend = activeThread.id;
    const sendSnapshot = snapshotComposerSend({
      prompt: promptForSend,
      images: composerImages,
      files: composerFiles,
      terminalContexts: composerTerminalContexts,
      sendableTerminalContexts: sendableComposerTerminalContexts,
      previewAnnotations: composerPreviewAnnotations,
      reviewComments: composerReviewComments,
      threadContexts: composerThreadContexts,
      environmentContexts: composerEnvironmentContexts,
      waitingItems: composerWaitingItems,
      pageAnswers: composerPageAnswers,
      goals: composerGoals,
      artifactAnswers: composerArtifactAnswers,
      replyTo,
    });
    const {
      files: composerFilesSnapshot,
      attachments: composerAttachmentsSnapshot,
      terminalContexts: composerTerminalContextsSnapshot,
      previewAnnotations: composerPreviewAnnotationsSnapshot,
      reviewComments: composerReviewCommentsSnapshot,
      threadContexts: composerThreadContextsSnapshot,
      environmentContexts: composerEnvironmentContextsSnapshot,
      waitingItems: composerWaitingItemsSnapshot,
      pageAnswers: composerPageAnswersSnapshot,
      goals: composerGoalsSnapshot,
      artifactAnswers: composerArtifactAnswersSnapshot,
      messageText: messageTextForSend,
    } = sendSnapshot;
    const refreshArm =
      input.sideChatRefreshAvailable &&
      freshArm === undefined &&
      !messageTextForSend.trimStart().startsWith("/")
        ? readSideChatRefreshArm(routeThreadKey)
        : undefined;
    const {
      missingWorktreeBaseBranch,
      baseBranchForWorktree,
      turnDispatchMode,
      shouldQueueBehindActiveRun,
    } = planComposerTurn({
      messageText: messageTextForSend,
      sendQueuesBehindSetup,
      isServerThread,
      activeMessageCount,
      sendEnvMode,
      worktreePath: activeThread.worktreePath,
      activeThreadBranch,
      isScratchProject: activeProjectIsScratch,
      phase,
      dispatchMode,
      requiresNewTurn: freshArm !== undefined || refreshArm !== undefined,
    });
    if (missingWorktreeBaseBranch) {
      setThreadError(threadIdForSend, "Select a base branch before sending in New worktree mode.");
      return;
    }
    // Records bind attachments by the id each side knows: the local id for the optimistic
    // row, the upload id (or local id on the data-URL path) on the wire; the server
    // rebinds them to the persisted id.
    const buildOutgoingMessageContext = (attachmentIds: ReadonlyArray<string>) =>
      buildMessageContext({
        terminalContexts: composerTerminalContextsSnapshot,
        reviewComments: composerReviewCommentsSnapshot,
        previewAnnotations: composerPreviewAnnotationsSnapshot,
        threadContexts: composerThreadContextsSnapshot,
        environmentContexts: composerEnvironmentContextsSnapshot,
        waitingItems: composerWaitingItemsSnapshot,
        pageAnswers: composerPageAnswersSnapshot,
        goals: composerGoalsSnapshot,
        artifactAnswers: composerArtifactAnswersSnapshot,
        replyTo,
        attachments: composerAttachmentsSnapshot.map((attachment, index) => ({
          attachment,
          attachmentId: attachmentIds[index] ?? attachment.id,
        })),
        trackedAnswer: { text: messageTextForSend, draft: answerDraft },
      });
    const outgoingMessageContext = buildOutgoingMessageContext(
      composerAttachmentsSnapshot.map((attachment) => attachment.id),
    );
    // The draft stays as it is, so the user can fix the reference and send again.
    const unattached = unattachedContextMessage(messageTextForSend, outgoingMessageContext);
    if (unattached !== null) {
      toastManager.add(
        stackedThreadToast({ type: "error", title: "Message not sent", description: unattached }),
      );
      return;
    }
    const messageIdForSend = newMessageId();
    const messageCreatedAt = new Date().toISOString();
    const outgoingMessageText = formatOutgoingPrompt({
      provider: ctxSelectedProvider,
      model: ctxSelectedModel,
      models: ctxSelectedProviderModels,
      effort: ctxSelectedPromptEffort,
      text: messageTextForSend || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
    });
    if (composerRef.current?.validateProviderInput(outgoingMessageText) === false) {
      return;
    }

    const readLiveAttachmentCapabilities = () => {
      const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId) ?? null;
      const liveSupportsAttachmentUploads = config !== null;
      return {
        supportsAttachmentUploads: liveSupportsAttachmentUploads,
        fileBlockReason: fileAttachmentCapabilityBlockReason({
          files: composerFilesSnapshot,
          attachmentUploadsCapabilityKnown: config !== null,
          supportsAttachmentUploads: liveSupportsAttachmentUploads,
          maxFileAttachmentBytes:
            config?.environment.capabilities.fileAttachments?.maxUploadBytes ?? null,
        }),
      };
    };

    const multipleTargets: MultipleModelTarget[] = [];
    for (const resolved of resolveMultipleModelTargets({
      selections: multipleModelSelections ?? [],
      providerInstanceEntries,
      messageText: messageTextForSend,
    })) {
      if ("error" in resolved) {
        setThreadError(threadIdForSend, resolved.error);
        return;
      }
      if (composerRef.current?.validateProviderInput(resolved.text) === false) return;
      multipleTargets.push(resolved);
    }

    const draftBeforePreparation = useComposerDraftStore
      .getState()
      .getComposerDraft(composerDraftTarget);
    const draftChangedDuringPreparation = () => {
      if (composerRef.current?.hasPendingAttachments() === true) return true;
      const draft = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
      return composerDraftContentChanged(draftBeforePreparation, draft);
    };
    // Everything above has accepted the send, so local commands and rejected drafts leave waiting
    // approvals alone. The user agrees here to the approvals this send declines, and to no others.
    const approvalsDeclined = () =>
      approvalsDeclinedBySend({
        approvals: pendingApprovalsRef.current,
        activeRun: resolveActiveThreadRun(
          appAtomRegistry.get(
            environmentThreadDetails.quietThreadAtom({ environmentId, threadId: threadIdForSend }),
          )?.projection ?? { runs: [] },
        ),
        selection: ctxSelectedModelSelection,
        dispatchMode: turnDispatchMode,
        changesAccessLevel,
      });
    const changesAccessLevel =
      isServerThread &&
      readRuntimeModeChange(composerDraftTarget, activeThread.runtimeMode) !== undefined;
    const approvalsToConfirm = sendLater === undefined ? approvalsDeclined() : [];
    const agreedApprovalIds = new Set(approvalsToConfirm.map((approval) => approval.requestId));
    if (approvalsToConfirm.length > 0) {
      if (approvalsToConfirm.some((a) => respondingRequestIdsRef.current.includes(a.requestId))) {
        showApprovalNotice(APPROVAL_RESPONDING_NOTICE);
        return;
      }
      if (
        approvalsToConfirm[0]?.supportsFeedback &&
        (composerAttachmentsSnapshot.length > 0 || outgoingMessageContext !== undefined)
      ) {
        setThreadError(
          threadIdForSend,
          "Send approval feedback without attachments or added context.",
        );
        return;
      }
      sendInFlightRef.current = true;
      const answer = await askBeforeDeclining(
        declineQuestion(approvalsToConfirm, { canQueue: !changesAccessLevel }),
      );
      sendInFlightRef.current = false;
      if (
        answer === "answer" ||
        currentRouteThreadKeyRef.current !== routeThreadKey ||
        draftChangedDuringPreparation()
      )
        return;
      if (answer === "queue") return "queue" as const;
    }
    sendInFlightRef.current = true;
    const sendGeneration = ++composerSendGenerationRef.current;
    const attachmentCapabilitiesBeforeUpload = readLiveAttachmentCapabilities();
    if (attachmentCapabilitiesBeforeUpload.fileBlockReason !== null) {
      sendInFlightRef.current = false;
      setThreadError(threadIdForSend, attachmentCapabilitiesBeforeUpload.fileBlockReason);
      return;
    }
    const turnUsesAttachmentUploads =
      composerFilesSnapshot.length > 0
        ? attachmentCapabilitiesBeforeUpload.supportsAttachmentUploads
        : (readEnvironmentPresentation(environmentId)?.serverConfig ?? null) !== null;
    // Uploads finish after the message shows as sending; the turn starts once they land.
    if (turnUsesAttachmentUploads) {
      for (const attachment of composerAttachmentsSnapshot) {
        const upload =
          readAttachmentUpload(attachment.id)?.status === "failed"
            ? retryAttachmentUpload
            : startAttachmentUpload;
        upload({
          environmentId,
          image: attachment,
          draftTarget: composerDraftTarget,
        });
      }
    }

    if (sendLater !== undefined) {
      const finish = (error: string | null) => {
        sendInFlightRef.current = false;
        if (error !== null) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Message not scheduled",
              description: error,
            }),
          );
        }
      };
      const prepared = await settlePromise(() =>
        prepareTurnAttachments({
          environmentId,
          attachments: composerAttachmentsSnapshot,
          usesAttachmentUploads: turnUsesAttachmentUploads,
          draftTarget: composerDraftTarget,
        }),
      );
      if (prepared._tag === "Failure") {
        const cause = squashAtomCommandFailure(prepared);
        return finish(cause instanceof Error ? cause.message : String(cause));
      }
      const attachments = prepared.value.filter(
        (attachment): attachment is ChatAttachment => !("dataUrl" in attachment),
      );
      if (attachments.length !== prepared.value.length) {
        return finish("This server can't keep these files until later. Send now instead.");
      }
      if (draftChangedDuringPreparation()) {
        return finish("The draft changed while its files uploaded. Review it and try again.");
      }
      const result = await scheduleMessage({
        environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          title: "Scheduled message",
          prompt: "Scheduled message",
          enabled: true,
          schedule: { type: "once", runAt: sendLater.runAt },
          projectId: activeProject.id,
          threadId: threadIdForSend,
          threadMode: "continue",
          workspaceStrategy: { type: "root" },
          modelSelection: ctxSelectedModelSelection,
          runtimeMode,
          interactionMode: DEFAULT_INTERACTION_MODE,
          message: {
            attachments,
            ...withMessageContext({
              text: outgoingMessageText,
              context: buildOutgoingMessageContext(
                boundAttachmentIds(attachments, composerAttachmentsSnapshot),
              ),
            }),
          },
        },
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return finish(null);
        const cause = squashAtomCommandFailure(result);
        return finish(cause instanceof Error ? cause.message : String(cause));
      }
      finish(null);
      clearComposerDraftContent(composerDraftTarget, { retainTrackedAnswer: true });
      if (currentRouteThreadKeyRef.current === routeThreadKey) {
        promptRef.current = "";
        composerRef.current?.resetCursorState();
      }
      return;
    }

    if (
      multipleModelSelections === null &&
      shouldDockDraftHeroForSubmission({ isDraftHeroState, activeThreadKey, submissionIntent }) &&
      activeThreadKey
    ) {
      const docking = runMobileComposerTransition(
        () => {
          captureDraftHeroComposerRect();
          setDockedDraftHeroThreadKey(activeThreadKey);
        },
        {
          active: panelAnimationsActive,
          durationMs: panelAnimationDurationMs,
        },
      );
      // Awaiting only a real transition keeps an inline dock in the same render as the send.
      if (docking) await docking;
    }

    const attachmentCapabilitiesBeforeDispatch = readLiveAttachmentCapabilities();
    if (draftChangedDuringPreparation()) {
      sendInFlightRef.current = false;
      setThreadError(
        threadIdForSend,
        "Draft changed while preparing this message. Review it and send again.",
      );
      setDockedDraftHeroThreadKey((currentThreadKey) =>
        currentThreadKey === activeThreadKey ? null : currentThreadKey,
      );
      return;
    }
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      attachmentCapabilitiesBeforeDispatch.fileBlockReason !== null
    ) {
      sendInFlightRef.current = false;
      setThreadError(
        threadIdForSend,
        attachmentCapabilitiesBeforeDispatch.fileBlockReason ??
          "This connection cannot change threads.",
      );
      setDockedDraftHeroThreadKey((currentThreadKey) =>
        currentThreadKey === activeThreadKey ? null : currentThreadKey,
      );
      return;
    }
    // Declining is irreversible, so a redirect waits for its uploads instead of failing after.
    if (
      turnUsesAttachmentUploads &&
      composerAttachmentsSnapshot.length > 0 &&
      agreedApprovalIds.size > 0
    ) {
      await refreshExpiredAttachmentUploads({
        environmentId,
        images: composerAttachmentsSnapshot,
        draftTarget: composerDraftTarget,
      });
      if (draftChangedDuringPreparation()) {
        sendInFlightRef.current = false;
        setThreadError(
          threadIdForSend,
          "Draft changed while preparing this message. Review it and send again.",
        );
        setDockedDraftHeroThreadKey((currentThreadKey) =>
          currentThreadKey === activeThreadKey ? null : currentThreadKey,
        );
        return;
      }
      const uploadBlockReason =
        readLiveAttachmentCapabilities().fileBlockReason ??
        (getUploadedAttachments({ environmentId, images: composerAttachmentsSnapshot }) === null
          ? "Retry or remove failed uploads before sending."
          : null);
      if (uploadBlockReason !== null) {
        sendInFlightRef.current = false;
        setThreadError(threadIdForSend, uploadBlockReason);
        setDockedDraftHeroThreadKey((currentThreadKey) =>
          currentThreadKey === activeThreadKey ? null : currentThreadKey,
        );
        return;
      }
    }
    // After navigating away during an upload, the waiting approvals are another thread's, so this
    // send leaves them alone.
    const approvalsToDecline =
      currentRouteThreadKeyRef.current === routeThreadKey ? approvalsDeclined() : [];
    if (approvalsToDecline.some((approval) => !agreedApprovalIds.has(approval.requestId))) {
      sendInFlightRef.current = false;
      setDockedDraftHeroThreadKey((currentThreadKey) =>
        currentThreadKey === activeThreadKey ? null : currentThreadKey,
      );
      showApprovalNotice(APPROVAL_ARRIVED_NOTICE);
      return;
    }
    const approvalFeedbackTarget = approvalsToDecline.find((approval) => approval.supportsFeedback);
    if (approvalsToDecline.length > 0) {
      // A draft edited since send, or a paste still landing in it, is no longer the message
      // the user sent.
      const attachmentIdsAtSend = composerAttachmentsSnapshot.map((attachment) => attachment.id);
      // A direct annotation send writes its image and reference into the draft as it sends,
      // so the live draft may still lack them; anything else differing is a real edit.
      const annotationImageId = directAnnotation?.image?.id;
      const attachmentIdsBeforeAnnotation = attachmentIdsAtSend.filter(
        (id) => id !== annotationImageId,
      );
      const sameIds = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
        left.length === right.length && left.every((id, index) => id === right[index]);
      const draftChangedSinceSend = () => {
        if (composerRef.current?.hasPendingAttachments() === true) return true;
        const sendContext = composerRef.current?.getSendContext();
        const attachmentIds = sendContext
          ? [...sendContext.images, ...sendContext.files].map((attachment) => attachment.id)
          : attachmentIdsAtSend;
        const promptUnchanged =
          promptRef.current === promptAtSend || promptRef.current === promptForSend;
        const attachmentsUnchanged =
          sameIds(attachmentIds, attachmentIdsAtSend) ||
          (annotationImageId !== undefined &&
            sameIds(attachmentIds, attachmentIdsBeforeAnnotation));
        // The reply is not in the prompt, so cancelling or changing it is checked on its own.
        const liveReply =
          useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)?.replyTo ?? null;
        return !promptUnchanged || !attachmentsUnchanged || liveReply !== replyTo;
      };
      const draftBeforeDecline = useComposerDraftStore
        .getState()
        .getComposerDraft(composerDraftTarget);
      const draftContentChangedSinceDecline = () =>
        composerDraftContentChanged(
          draftBeforeDecline,
          useComposerDraftStore.getState().getComposerDraft(composerDraftTarget),
        );
      const changedBeforeDecline = draftChangedSinceSend();
      const pendingIdsBeforeDecline = pendingApprovalsRef.current.map(
        (approval) => approval.requestId,
      );
      const approvalResponding = approvalsToDecline.some((approval) =>
        respondingRequestIdsRef.current.includes(approval.requestId),
      );
      if (approvalFeedbackTarget !== undefined) {
        if (
          changedBeforeDecline ||
          approvalResponding ||
          currentRouteThreadKeyRef.current !== routeThreadKey
        ) {
          sendInFlightRef.current = false;
          return;
        }
        const sent = await sendApprovalFeedback(
          approvalFeedbackTarget,
          messageTextForSend,
          onRespondToApprovalStable,
        ).catch(() => false);
        sendInFlightRef.current = false;
        if (
          sent &&
          !draftChangedSinceSend() &&
          currentRouteThreadKeyRef.current === routeThreadKey &&
          !draftContentChangedSinceDecline()
        ) {
          promptRef.current = "";
          clearComposerDraftContent(composerDraftTarget, { retainTrackedAnswer: true });
          composerRef.current?.resetCursorState();
        }
        return;
      }
      const declined =
        !changedBeforeDecline &&
        !approvalResponding &&
        (await declinePendingApprovals(approvalsToDecline, onRespondToApprovalStable).catch(
          () => false,
        ));
      const draftChanged =
        changedBeforeDecline || draftChangedSinceSend() || draftContentChangedSinceDecline();
      // An approval that arrived during the decline would block the redirect; keep the draft so
      // the next send declines it too.
      const approvalArrived = pendingApprovalsRef.current.some(
        (approval) => !pendingIdsBeforeDecline.includes(approval.requestId),
      );
      if (
        !declined ||
        draftChanged ||
        approvalArrived ||
        currentRouteThreadKeyRef.current !== routeThreadKey
      ) {
        sendInFlightRef.current = false;
        setDockedDraftHeroThreadKey((currentThreadKey) =>
          currentThreadKey === activeThreadKey ? null : currentThreadKey,
        );
        const notice = approvalRedirectNotice({
          draftChanged,
          declined,
          approvalResponding,
          approvalArrived,
        });
        if (notice !== null) showApprovalNotice(notice);
        return;
      }
    }
    // A send that switches providers waits for the user's choice of history; the draft stays.
    const switchState = input.providerSwitch;
    const switchPlan = switchSendPlan({
      serverPreviewsSwitches: switchState.serverPreviews,
      isServerThread: isServerThread && !isLocalDraftThread,
      startsWorktree: Boolean(baseBranchForWorktree),
      multipleModels: multipleModelSelections !== null,
      queuesBehindActiveRun: shouldQueueBehindActiveRun,
      threadBusy: switchState.threadBusy,
      freshSession: freshArm !== undefined,
      dispatchMode: turnDispatchMode,
      switchPending: switchState.switchPending,
    });
    let previewedAttachments: Awaited<ReturnType<typeof prepareTurnAttachments>> | undefined;
    if (switchPlan !== "ordinary") {
      const holdForSwitch = async (error: string | null) => {
        sendInFlightRef.current = false;
        if (error !== null) setThreadError(threadIdForSend, error);
        setDockedDraftHeroThreadKey((currentThreadKey) =>
          currentThreadKey === activeThreadKey ? null : currentThreadKey,
        );
      };
      if (switchPlan === "hold") {
        holdBusySwitch(routeThreadKey);
        return holdForSwitch(null);
      }
      const failureText = (result: {
        readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
      }) => {
        const cause = squashAtomCommandFailure(result);
        return cause instanceof Error ? cause.message : "Could not preview the provider switch.";
      };
      const previewResult = await threadEnvironment.prepareHandoff(
        appAtomRegistry,
        routeThreadKey,
        async () => {
          const draftAtPreview = draftBeforePreparation;
          const attachmentsResult = await settlePromise(() =>
            prepareTurnAttachments({
              environmentId,
              attachments: composerAttachmentsSnapshot,
              usesAttachmentUploads: turnUsesAttachmentUploads,
              draftTarget: composerDraftTarget,
            }),
          );
          if (attachmentsResult._tag === "Failure")
            return holdForSwitch(failureText(attachmentsResult));
          if (draftChangedDuringPreparation()) {
            return holdForSwitch(
              "Draft changed while preparing this message. Review it and send again.",
            );
          }
          await awaitPendingRuntimeModeApply(composerDraftTarget);
          const switchRuntimeModeChange = readRuntimeModeChange(
            composerDraftTarget,
            activeThread.runtimeMode,
          );
          const settingsResult = await persistThreadSettingsForNextTurn({
            threadId: threadIdForSend,
            createdAt: messageCreatedAt,
            ...(localCheckoutBranchMismatch
              ? { branch: localCheckoutBranchMismatch.currentBranch }
              : {}),
            interactionMode: DEFAULT_INTERACTION_MODE,
          });
          if (settingsResult._tag === "Failure") return holdForSwitch(failureText(settingsResult));
          const prepared = await prepareTurnCommand({
            environmentId,
            input: {
              threadId: threadIdForSend,
              message: {
                messageId: messageIdForSend,
                origin: { kind: "user" as const },
                role: "user",
                attachments: attachmentsResult.value,
                ...withMessageContext({
                  text: outgoingMessageText,
                  context: buildOutgoingMessageContext(
                    boundAttachmentIds(attachmentsResult.value, composerAttachmentsSnapshot),
                  ),
                }),
              },
              modelSelection: ctxSelectedModelSelection,
              titleSeed: deriveThreadTitleSeed({
                text: messageTextForSend,
                attachments: composerAttachmentsSnapshot,
                fallbackLabels: sendTitleFallbackLabels(sendSnapshot),
              }),
              runtimeMode,
              ...switchRuntimeModeChange,
              interactionMode: DEFAULT_INTERACTION_MODE,
              dispatchMode: turnDispatchMode,
              ...(freshArm === undefined ? {} : { freshContext: true }),
              ...(contextCarry === undefined ? {} : { contextCarry }),
              ...(refreshArm === undefined ? {} : { refreshSideChatContext: true }),
            },
          });
          if (prepared._tag === "Failure") return holdForSwitch(failureText(prepared));
          const previewed = await previewProviderSwitch({
            environmentId,
            input: { command: prepared.value, planId: randomUUID() },
          });
          if (previewed._tag === "Failure") return holdForSwitch(failureText(previewed));
          const consent = consentFromPreview(previewed.value, {
            command: prepared.value,
            draftTarget: composerDraftTarget,
            draft: draftAtPreview,
            baseline: switchState,
            sent: {
              ...(switchRuntimeModeChange === undefined
                ? {}
                : { runtimeModeChange: switchRuntimeModeChange.runtimeModeChange }),
              ...(answerDraft === undefined ? {} : { answerDraft }),
              ...(refreshArm === undefined ? {} : { refreshArm }),
            },
            // An idle thread's no_switch needs no review; one that started a run meanwhile would
            // queue this send, which could then switch without it.
            holdNoSwitch: threadRunsKeepBusy(
              appAtomRegistry.get(
                environmentThreadDetails.quietThreadAtom({
                  environmentId,
                  threadId: threadIdForSend,
                }),
              )?.projection?.runs ?? [],
            ),
            notApprovableMessage: providerSwitchNotApprovableMessage,
          });
          if (consent !== null) {
            setThreadError(threadIdForSend, null);
            appAtomRegistry.set(providerSwitchConsentAtom(routeThreadKey), consent);
            return holdForSwitch(null);
          }
          if (draftChangedDuringPreparation()) {
            return holdForSwitch(
              "Draft changed while preparing this message. Review it and send again.",
            );
          }
          return attachmentsResult.value;
        },
      );
      if (!previewResult) return;
      previewedAttachments = previewResult;
    }
    const pendingTurn =
      !shouldQueueBehindActiveRun && multipleModelSelections === null
        ? new PendingTurnSubmission(threadIdForSend)
        : null;
    const pendingAtom = pendingTurnSubmissionAtom(routeThreadKey);
    appAtomRegistry.set(
      pendingAtom,
      pendingTurn === null ? null : { submission: pendingTurn, acceptedMessageId: null },
    );
    if (sendQueuesBehindSetup) {
      setSetupQueueSendThreadKey(activeThreadKey);
    } else {
      beginLocalDispatch({
        // With several models each message goes to a thread of its own.
        sentMessageId: multipleModelSelections === null ? messageIdForSend : null,
        preparingWorktree: multipleModelSelections !== null || Boolean(baseBranchForWorktree),
        submissionIntent:
          submissionIntent === "background" && !isLocalDraftThread
            ? "foreground"
            : submissionIntent,
      });
      beginWorktreeSetup(
        multipleModelSelections === null && baseBranchForWorktree
          ? { environmentId: activeThread.environmentId, threadId: threadIdForSend }
          : null,
      );
    }

    // A send previewed as switching nothing reuses the uploads its preview stored.
    const turnAttachmentsPromise =
      previewedAttachments === undefined
        ? prepareTurnAttachments({
            environmentId,
            attachments: composerAttachmentsSnapshot,
            usesAttachmentUploads: turnUsesAttachmentUploads,
            draftTarget: composerDraftTarget,
          })
        : Promise.resolve(previewedAttachments);
    if (multipleModelSelections !== null) {
      await sendToMultipleModels({
        threadId: threadIdForSend,
        project: activeProject,
        groupSource: draftThread?.groupSource,
        homeProfileId: draftThread?.homeProfileId,
        branch: activeThreadBranch!,
        selections: multipleModelSelections,
        targets: multipleTargets,
        sendSnapshot,
        createdAt: messageCreatedAt,
        attachmentsPromise: turnAttachmentsPromise,
        usesAttachmentUploads: turnUsesAttachmentUploads,
        readFileBlockReason: () => readLiveAttachmentCapabilities().fileBlockReason,
        buildOutgoingMessageContext,
        isCurrentSend: () => composerSendGenerationRef.current === sendGeneration,
        draftChangedDuringPreparation,
      });
      return;
    }
    const optimisticAttachments = optimisticMessageAttachments(composerAttachmentsSnapshot);
    anchorNewTurn(
      scopedThreadKey(scopeThreadRef(activeThread.environmentId, threadIdForSend)),
      shouldQueueBehindActiveRun ? null : messageIdForSend,
    );
    const optimisticMessage: ChatMessage = {
      id: messageIdForSend,
      role: "user",
      text: outgoingMessageText,
      ...(optimisticAttachments.length > 0 ? { attachments: optimisticAttachments } : {}),
      ...(outgoingMessageContext !== undefined ? { context: outgoingMessageContext } : {}),
      runId: null,
      createdAt: messageCreatedAt,
      updatedAt: messageCreatedAt,
      streaming: false,
      ...(shouldQueueBehindActiveRun
        ? { inputIntent: "queued_turn" as const }
        : phase === "running" && dispatchMode === "steer"
          ? { inputIntent: "steer" as const }
          : {}),
    };
    // After leaving the thread during an upload, its previews were already released and the
    // message is never shown, so tracking them would keep them alive past the thread.
    if (currentRouteThreadKeyRef.current === routeThreadKey) {
      optimisticBlobPreviews.track(optimisticMessage);
    } else {
      optimisticBlobPreviews.release(optimisticMessage);
    }
    setOptimisticUserMessages((existing) => [...existing, optimisticMessage]);
    setThreadError(threadIdForSend, null);
    if (expiredTerminalContextCount > 0) {
      const toastCopy = buildExpiredTerminalContextToastCopy(
        expiredTerminalContextCount,
        "omitted",
      );
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: toastCopy.title,
          description: toastCopy.description,
        }),
      );
    }
    const sentDraftThreadRef = isLocalDraftThread
      ? scopeThreadRef(environmentId, threadIdForSend)
      : null;
    // Keep new-thread flows from reusing this draft while attachments and worktree setup settle.
    if (sentDraftThreadRef) markPromotedDraftThreadByRef(sentDraftThreadRef);
    const sendThreadRef = scopeThreadRef(environmentId, threadIdForSend);
    markAnswersSent(sendThreadRef, messageIdForSend, {
      artifactAnswers: composerArtifactAnswersSnapshot,
      waitingItems: composerWaitingItemsSnapshot,
    });
    clearComposerDraftContent(composerDraftTarget, { retainTrackedAnswer: true });
    // The prompt ref and cursor belong to the thread on screen, which may no longer be this one.
    if (currentRouteThreadKeyRef.current === routeThreadKey) {
      promptRef.current = "";
      composerRef.current?.resetCursorState();
    }

    const title = deriveThreadTitleSeed({
      text: messageTextForSend,
      attachments: composerAttachmentsSnapshot,
      fallbackLabels: sendTitleFallbackLabels(sendSnapshot),
    });
    const threadCreateModelSelection = createModelSelection(
      ctxSelectedModelSelection.instanceId,
      ctxSelectedModel || activeProjectDefaultModelSelection?.model || DEFAULT_MODEL,
      ctxSelectedModelSelection.options,
    );

    let failure: AtomCommandResult<unknown, unknown> | null = null;

    if (failure === null && isServerThread) {
      const settingsResult = await persistThreadSettingsForNextTurn({
        threadId: threadIdForSend,
        createdAt: messageCreatedAt,
        ...(localCheckoutBranchMismatch
          ? { branch: localCheckoutBranchMismatch.currentBranch }
          : {}),
        interactionMode: DEFAULT_INTERACTION_MODE,
      });
      if (settingsResult._tag === "Failure") {
        failure = settingsResult;
      }
    }

    const turnAttachmentsResult = await settlePromise(async () => {
      const turnAttachments = await turnAttachmentsPromise;
      const liveFileBlockReason = readLiveAttachmentCapabilities().fileBlockReason;
      if (liveFileBlockReason !== null) {
        throw new Error(liveFileBlockReason);
      }
      return turnAttachments;
    });
    if (failure === null && turnAttachmentsResult._tag === "Failure") {
      failure = turnAttachmentsResult;
    }
    if (isServerThread && failure === null && pendingTurn?.stopRequested !== true) {
      await awaitPendingRuntimeModeApply(composerDraftTarget);
    }

    let backgroundDraftOpened = false;
    let turnStartSucceeded = false;
    const stoppedBeforeDispatch = pendingTurn?.stopRequested === true;
    if (!stoppedBeforeDispatch && failure === null && turnAttachmentsResult._tag === "Success") {
      const bootstrap =
        isLocalDraftThread || baseBranchForWorktree
          ? {
              ...(isLocalDraftThread
                ? {
                    createThread: {
                      projectId: activeProject.id,
                      ...homeOn(activeProject.environmentId, draftThread?.homeProfileId),
                      ...(draftThread?.groupSource ? { groupSource: draftThread.groupSource } : {}),
                      title,
                      modelSelection: threadCreateModelSelection,
                      runtimeMode,
                      interactionMode: DEFAULT_INTERACTION_MODE,
                      branch: activeThreadBranch,
                      worktreePath: activeThread.worktreePath,
                      ...(draftThread?.xwingEnvironment
                        ? {
                            xwingEnvironmentId: XwingEnvironmentId.make(
                              draftThread.xwingEnvironment.id,
                            ),
                          }
                        : {}),
                      createdAt: activeThread.createdAt,
                    },
                  }
                : {}),
              ...(baseBranchForWorktree
                ? {
                    prepareWorktree: {
                      projectCwd: activeProject.workspaceRoot,
                      baseBranch: baseBranchForWorktree,
                      ...(startFromOrigin ? { startFromOrigin: true } : {}),
                    },
                    runSetupScript: true,
                  }
                : {}),
            }
          : undefined;
      const backgroundThreadRef =
        submissionIntent === "background" && isLocalDraftThread
          ? scopeThreadRef(environmentId, threadIdForSend)
          : null;
      // Read the live session, not the render snapshot: the draft is finalized away once the
      // thread exists.
      const checkoutPullRequestUrl = isLocalDraftThread
        ? checkoutPullRequestUrlToLink(
            draftId === null ? null : useComposerDraftStore.getState().getDraftSession(draftId),
          )
        : null;
      if (backgroundThreadRef) beginBackgroundDraftSubmissionByRef(backgroundThreadRef);
      const runtimeModeChange = isServerThread
        ? readRuntimeModeChange(composerDraftTarget, activeThread.runtimeMode)
        : undefined;
      const startPromise = startThreadTurn({
        environmentId,
        input: {
          threadId: threadIdForSend,
          message: {
            messageId: messageIdForSend,
            origin: { kind: "user" as const },
            role: "user",
            attachments: turnAttachmentsResult.value,
            ...withMessageContext({
              text: outgoingMessageText,
              context: buildOutgoingMessageContext(
                boundAttachmentIds(turnAttachmentsResult.value, composerAttachmentsSnapshot),
              ),
            }),
          },
          modelSelection: ctxSelectedModelSelection,
          titleSeed: title,
          runtimeMode,
          ...runtimeModeChange,
          interactionMode: DEFAULT_INTERACTION_MODE,
          dispatchMode: turnDispatchMode,
          ...(freshArm === undefined ? {} : { freshContext: true }),
          ...(contextCarry === undefined ? {} : { contextCarry }),
          ...(refreshArm === undefined ? {} : { refreshSideChatContext: true }),
          ...(bootstrap ? { bootstrap } : {}),
          createdAt: messageCreatedAt,
        },
      });
      if (backgroundThreadRef) {
        try {
          backgroundDraftOpened = Boolean(
            await handleNewThread(
              scopeProjectRef(activeProject.environmentId, activeProject.id),
              resolveBackgroundDraftWorkspaceOptions({
                envMode: sendEnvMode,
                branch: activeThreadBranch,
                startFromOrigin,
              }),
            ),
          );
        } catch (error) {
          clearBackgroundDraftSubmissionByRef(backgroundThreadRef);
          toastManager.add(
            stackedThreadToast({
              type: "warning",
              title: "Could not open a fresh composer",
              description: error instanceof Error ? error.message : undefined,
            }),
          );
        }
      }
      const startResult = await startPromise;
      if (startResult._tag === "Failure") {
        failure = startResult;
      } else {
        turnStartSucceeded = true;
        if (runtimeModeChange !== undefined) {
          releaseRuntimeModeChange(
            composerDraftTarget,
            runtimeModeChange.runtimeModeChange,
            startResult.value.sequence,
          );
        }
        if (answerDraft) clearSentTrackedAnswer(composerDraftTarget, answerDraft);
        if (pendingTurn !== null) {
          // Wait for the receipt so Stop cannot overtake the send on the server.
          if (pendingTurn.stopRequested) {
            await input.interruptSubmittedTurn(threadIdForSend);
            appAtomRegistry.set(pendingAtom, null);
          } else {
            appAtomRegistry.set(pendingAtom, {
              submission: pendingTurn,
              acceptedMessageId: messageIdForSend,
            });
          }
        }
        if (checkoutPullRequestUrl) {
          linkCheckoutPullRequest(
            scopeThreadRef(environmentId, threadIdForSend),
            checkoutPullRequestUrl,
          );
        }
        if (freshArm !== undefined) disarmFreshSession(routeThreadKey, freshArm);
        if (contextCarry !== undefined) setComposerContextCarry(composerDraftTarget, null);
        if (refreshArm !== undefined) consumeSideChatRefresh(routeThreadKey, refreshArm);
        clearUsageLimitsFor(routeThreadKey);
        if (turnUsesAttachmentUploads) {
          releaseDraftAttachments(composerAttachmentsSnapshot);
        }
        acknowledgeActiveThreadWoke();
        // A draft still on screen finalizes once its thread route takes over.
        if (sentDraftThreadRef) {
          if (backgroundDraftOpened || currentRouteThreadKeyRef.current !== routeThreadKey) {
            finalizePromotedDraftThreadByRef(sentDraftThreadRef);
          } else {
            clearBackgroundDraftSubmissionByRef(sentDraftThreadRef);
          }
        }
        if (backgroundThreadRef) {
          if (backgroundDraftOpened) {
            toastManager.add({
              type: "success",
              title: "Started in background",
              timeout: 5_000,
              actionProps: {
                children: "Open",
                onClick: () => {
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(backgroundThreadRef),
                  });
                },
              },
            });
          }
        } else if (
          submissionIntent === "background" &&
          currentRouteThreadKeyRef.current === routeThreadKey
        ) {
          handleNewThreadInActiveProject();
        }
        void recordPromptSent(environmentId);
      }
    }

    if (failure !== null || stoppedBeforeDispatch) {
      markAnswersUnsent(sendThreadRef, messageIdForSend);
      // Another message, often from the user's other window, already took these answers along.
      const alreadySent = answersAlreadySent(failure);
      const answersNotSent = new Set(
        [
          ...questionsInMessage(sendThreadRef, {
            artifactAnswers: composerArtifactAnswersSnapshot,
            waitingItems: composerWaitingItemsSnapshot,
          }),
        ].filter((id) => !alreadySent.includes(id)),
      );
      if (!stoppedBeforeDispatch && failure !== null) {
        const error = squashAtomCommandFailure(failure);
        noticeAnswersNotSent(
          sendThreadRef,
          answersNotSent,
          isAtomCommandInterrupted(failure)
            ? "The connection ended before the server confirmed the message."
            : error instanceof Error
              ? error.message
              : "The server refused the message.",
          () => goToThread(sendThreadRef),
        );
      }
      if (isLocalDraftThread && draftId && draftThread) {
        restoreFailedDraftThread(
          draftId,
          draftThread,
          failure !== null && wasBootstrapThreadDeleted(squashAtomCommandFailure(failure))
            ? newThreadId()
            : threadIdForSend,
        );
        clearBackgroundDraftSubmissionByRef(scopeThreadRef(environmentId, threadIdForSend));
      }
      // Only an acknowledged send replaces its optimistic row, so a failed one leaves here.
      setOptimisticUserMessages((existing) => {
        const next = existing.filter((message) => message.id !== messageIdForSend);
        return next.length === existing.length ? existing : next;
      });
      // A restored draft clones its images, so the sent copies are no longer used.
      optimisticBlobPreviews.release(optimisticMessage);
      let restLeft = false;
      let offersToBringBack = false;
      const newThreadOutOfSight =
        draftId !== null &&
        (backgroundDraftOpened || currentRouteThreadKeyRef.current !== routeThreadKey);
      if (
        composerDraftHasUserContent(
          useComposerDraftStore.getState().getComposerDraft(composerDraftTarget),
        )
      ) {
        // A draft typed meanwhile keeps the composer, so the failed text stays reachable here.
        const failedText = sendSnapshot.draftText;
        const hasText = failedText.trim().length > 0;
        const ownText = replaceComposerContextReferences(failedText, () => "").trim();
        const onlyAnswers =
          answersNotSent.size + alreadySent.length > 0 &&
          ownText === "" &&
          composerAttachmentsSnapshot.length === 0 &&
          !stoppedBeforeDispatch;
        // An image-only message has nothing to copy, but its failure still needs a notice. A
        // message of answers alone has one, and its answers are kept on their questions.
        if (!onlyAnswers) {
          offersToBringBack = true;
          const error = failure === null ? null : squashAtomCommandFailure(failure);
          // A new thread keeps its error only while it is open, so the notice gives the reason.
          const reason =
            newThreadOutOfSight &&
            !stoppedBeforeDispatch &&
            error instanceof Error &&
            failure !== null &&
            !isAtomCommandInterrupted(failure)
              ? error.message.replace(/[.\s]*$/, ".")
              : null;
          // Read at the click: an answer can go out from another window or message meanwhile.
          const isSettled = (questionId: string) => {
            const waiting = readThreadShell(sendThreadRef)?.waiting;
            return (
              alreadySent.includes(questionId) ||
              (waiting !== undefined &&
                !waiting.some(
                  (item) =>
                    item.kind === "question" && item.key === questionId && item.sent !== true,
                ))
            );
          };
          const bringBack = async () => {
            bringBackMessage(composerDraftTarget, sendSnapshot, isSettled);
            if (isLocalDraftThread && draftId)
              await navigate({ to: "/draft/$draftId", params: { draftId } });
            else
              await navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(sendThreadRef),
              });
            // The second press of a double click meets the notice, not what lies under it.
            await new Promise((resolve) => setTimeout(resolve, DOUBLE_PRESS_MS));
            toastManager.close(toastId);
            // A failed first message can leave its draft with a new thread ID.
            const draft = draftId && useComposerDraftStore.getState().getDraftSession(draftId);
            focusThreadComposer(
              draft ? scopeThreadRef(draft.environmentId, draft.threadId) : sendThreadRef,
            );
          };
          const toastId = toastManager.add(
            stackedThreadToast({
              type: "error",
              title: stoppedBeforeDispatch
                ? "Message cancelled"
                : failure !== null && isAtomCommandInterrupted(failure)
                  ? "Message may not have been sent"
                  : "Message not sent",
              description: `${readThreadShell(sendThreadRef)?.title ?? "New thread"}: ${reason === null ? "your" : `${reason} Your`} new draft was kept. Bring the failed message back to send both together.`,
              // The toast holds the only trace of the failed message, so it stays until dismissed.
              timeout: 0,
              actionProps: {
                children: "Bring it back",
                onClick: once(() => void bringBack()),
              },
              data: {
                hideCopyButton: true,
                ...(hasText
                  ? {
                      secondaryActionProps: {
                        children: "Copy message",
                        onClick: () => {
                          void writeTextToClipboard(failedText, "failed message").catch(
                            () => undefined,
                          );
                        },
                      },
                    }
                  : {}),
              },
            }),
          );
        }
      } else {
        const retryComposerImages = restoreComposerDraft(composerDraftTarget, sendSnapshot);
        if (currentRouteThreadKeyRef.current === routeThreadKey) {
          promptRef.current = sendSnapshot.draftText;
          composerImagesRef.current = retryComposerImages;
          composerFilesRef.current = composerFilesSnapshot;
          composerTerminalContextsRef.current = composerTerminalContextsSnapshot;
          composerRef.current?.resetCursorState({
            cursor: collapseExpandedComposerCursor(
              sendSnapshot.draftText,
              sendSnapshot.draftText.length,
            ),
            prompt: sendSnapshot.draftText,
            detectTrigger: true,
          });
        }
        // What went out with the other message leaves this one; the rest stays to be sent.
        for (const id of alreadySent)
          removeQuestionAnswerFromComposer(sendThreadRef, id, composerDraftTarget);
        restLeft = composerDraftHasUserContent(
          useComposerDraftStore.getState().getComposerDraft(composerDraftTarget),
        );
      }
      if (alreadySent.length > 0)
        noticeAnswersAlreadySent(sendThreadRef, alreadySent, restLeft, () =>
          goToThread(sendThreadRef),
        );
      else if (!stoppedBeforeDispatch && failure !== null && !isAtomCommandInterrupted(failure)) {
        const error = squashAtomCommandFailure(failure);
        setThreadError(
          threadIdForSend,
          error instanceof Error ? error.message : "Failed to send message.",
        );
        if (
          draftId &&
          newThreadOutOfSight &&
          // That notice opens the draft too, and this one would lie on top of it.
          !offersToBringBack
        ) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title:
                submissionIntent === "background"
                  ? "Background task failed"
                  : "Could not start thread",
              description: error instanceof Error ? error.message : "Failed to send message.",
              actionProps: {
                children: "Open draft",
                onClick: () => {
                  void navigate({ to: "/draft/$draftId", params: { draftId } });
                },
              },
            }),
          );
        }
      }
    }
    sendInFlightRef.current = false;
    setSetupQueueSendThreadKey((current) => (current === activeThreadKey ? null : current));
    if (!turnStartSucceeded) {
      appAtomRegistry.set(pendingAtom, null);
      setDockedDraftHeroThreadKey((currentThreadKey) =>
        currentThreadKey === activeThreadKey ? null : currentThreadKey,
      );
      if (!sendQueuesBehindSetup) resetLocalDispatch();
    }
  };

  const onSend = async (...args: Parameters<typeof attemptSend>) => {
    if ((await attemptSend(...args)) !== "queue") return;
    const [, , submissionIntent, directAnnotation, prepared] = args;
    await attemptSend(undefined, "queue", submissionIntent, directAnnotation, prepared);
  };

  const onSendLatest = useStableCallback(onSend);
  const routeSend = async (...args: Parameters<typeof onSend>) => {
    args[0]?.preventDefault();
    if (
      args[3] ||
      sendInFlightRef.current ||
      !activeThread ||
      readPendingEnvironmentChange() !== null
    ) {
      return onSend(...args);
    }
    const submission = new PendingTurnSubmission(activeThread.id);
    const refresh = refreshBeforeSend(() => submission.stopRequested);
    if (refresh === null) return onSend(...args);
    const pendingAtom = pendingTurnSubmissionAtom(routeThreadKey);
    appAtomRegistry.set(pendingAtom, { submission, acceptedMessageId: null });
    sendInFlightRef.current = true;
    const ready = await refresh.finally(() => {
      sendInFlightRef.current = false;
      appAtomRegistry.set(pendingAtom, null);
    });
    if (ready && !submission.stopRequested) return onSendLatest(...args);
  };
  const routeSendLatest = useStableCallback(routeSend);
  /**
   * Send in one awaited sequence: save the composer's question drafts, stop if one did not save
   * or its chip no longer sends, abandon if the user left the thread, rewrite the chips to the
   * saved drafts, then send with what that step returned.
   */
  const onSendWithRouting = async (...args: Parameters<typeof onSend>) => {
    args[0]?.preventDefault();
    const [event, dispatchMode, submissionIntent, directAnnotation] = args;
    const draft = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
    const answers = draft?.artifactAnswers ?? [];
    const waitingItems = draft?.waitingItems ?? [];
    if (
      sendInFlightRef.current ||
      queuedRunEdit.isEditing ||
      args[5] !== undefined ||
      questionThreadRef === null ||
      (!answers.some(isThreadQuestionRecord) &&
        !waitingItems.some((record) => record.itemKind === "question"))
    )
      return routeSend(...args);
    const startedOn = routeThreadKey;
    const target = composerDraftTarget;
    sendInFlightRef.current = true;
    const prepared = await prepareQuestionSend({
      threadId: questionThreadRef.threadId,
      answers,
      waitingItems,
      writer: questionDraftWriter(scopedThreadKey(questionThreadRef)),
      save: saveQuestionDraft,
      workspace: () => {
        const returned = readReturnedQuestionsWorkspace(questionThreadRef);
        return returned !== null && returned.revision > (questionWorkspace?.revision ?? -1)
          ? returned
          : (questionWorkspace ?? null);
      },
      isCurrent: () => currentRouteThreadKeyRef.current === startedOn,
      // Synchronously, so the composer's send context and note images read the rewritten chips.
      apply: (next) =>
        flushSync(() => useComposerDraftStore.getState().setArtifactAnswers(target, next)),
      warn: (toast) => toastManager.add(stackedThreadToast({ type: "warning", ...toast })),
    }).finally(() => {
      sendInFlightRef.current = false;
    });
    if (prepared === null) {
      if (currentRouteThreadKeyRef.current !== startedOn)
        noticeAnswersNotSent(
          questionThreadRef,
          questionsInMessage(questionThreadRef, { artifactAnswers: answers, waitingItems }),
          "You left the thread before the message went out.",
          () => goToThread(questionThreadRef),
        );
      return;
    }
    return routeSendLatest(event, dispatchMode, submissionIntent, directAnnotation, prepared);
  };
  const onSendLater = (runAt: string) =>
    onSendWithRouting(undefined, "auto", "foreground", undefined, undefined, { runAt });
  return { onSend: onSendWithRouting, onSendLater };
}

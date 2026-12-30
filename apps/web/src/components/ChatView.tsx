import { useGT } from "gt-react";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { downloadSignedAsset } from "./media/mediaContent";
import { getClientSettings } from "~/hooks/useSettings";
import { desktopNamesThreadInTile } from "./chat/tileSpacing";
import { ChatHeaderBar } from "./chat/ChatHeaderBar";
import { useWorkspaceVisit } from "./reviews/WorkspaceHistoryButton";
import * as DateTime from "effect/DateTime";
import { ContextArchiveRow } from "./chat/ContextArchiveRow";
import SideChatPane from "./chat/SideChatPane";
import { Button } from "./ui/button";
import { ComposerConversationMenu } from "./chat/ComposerConversationMenu";
import { SideChatContextButton } from "./chat/SideChatContextButton";
import type { RightPanelSurface } from "../rightPanelStore";
import { ThreadTileWorkspace } from "./chat/ThreadTileWorkspace";
import { useMoveToDropdownMenu } from "./terminal/useTerminalMoveMenus";
import { LegacyTerminalTileBridge } from "./chat/LegacyTerminalTileBridge";
import { ChildThreadApprovals } from "./chat/ChildThreadApprovals";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { sourceControlClients } from "@weave/client-runtime/source-control-clients";
import { resolveNewThreadModelSelection } from "@weave/shared/usageLimits";
import { queuedRunEditBlockedReason } from "@weave/client-runtime/queued-run-edit";
import { ComposerChangesControl } from "./chat/ComposerChangesControl";
import {
  ScrollToEndButton,
  TimelineNavigationControls,
  WorkspaceFileDropOverlay,
} from "./chat/TimelineOverlays";
import { usePasteToFocusComposer } from "./chat/usePasteToFocusComposer";
import { openQuestionCard } from "./questions/openThreadQuestions";
import { useThreadContextSidebarStore } from "../threadContextSidebarStore";
import { revealPageInChat } from "./questions/questionReveal";
import { useFocusComposerOnThreadOpen } from "./chat/useFocusComposerOnThreadOpen";
import { configuredHostedAppUrl } from "../hostedPairing";
import {
  announcedRun,
  isDetailBehindShell,
} from "@weave/client-runtime/state/thread-activity-announcement";
import {
  deriveAvailableRevertTurnCounts,
  deriveThreadPendingBackgroundTasks,
  presentThreadShellFromProjection,
  turnBlockedOnUser,
} from "./ChatView.logic";
import { usePullRequestDraftThread } from "./chat/usePullRequestDraftThread";
import { usePullRequestLinking } from "../hooks/usePullRequestLinking";
import { useComposerSelection } from "./chat/useComposerSelection";
import { useComposerFocus } from "./chat/useComposerFocus";
import { useProjectCloneBanner } from "./chat/useProjectCloneBanner";
import { useAttachmentPreviewHandoff } from "./chat/useAttachmentPreviewHandoff";
import {
  applyOptimisticUserMessagesAction,
  createOptimisticBlobPreviews,
  emptyOptimisticUserMessages,
  reconcileOptimisticUserMessages,
} from "./chat/optimisticUserMessages";
import { useTimelineRewind } from "./chat/useTimelineRewind";
import { useThreadLifecycle } from "./chat/useThreadLifecycle";
import { useRightPanelActions } from "./chat/useRightPanelActions";
import { type TerminalLaunchContext, useChatTerminalActions } from "./chat/useChatTerminalActions";
import { useComposerSend } from "./chat/useComposerSend";
import { useComposerResume } from "./chat/useComposerResume";
import { ThreadFind, ThreadFindCanvas } from "./chat/ThreadFindProvider";
import { closeThreadFind, openThreadFind, useThreadFindOpen } from "./chat/threadFindStore";
import { THREAD_FIND_BAR_RESERVED_HEIGHT } from "./chat/ThreadFindBar";
import { usageLimitRecoveryBannerItem } from "./chat/UsageLimitRecoveryBanner";
import { isThreadEnvironmentLocked, resolveDraftHeroState } from "./ChatView.logic";
import { useQueuedRunEdit } from "./chat/useQueuedRunEdit";
import { recallCheckoutIsRepo, rememberCheckoutIsRepo } from "./ChatView.logic";
import { useLogicalProjectEnvironments } from "../hooks/useLogicalProjectEnvironments";
import { useStableCallback } from "../hooks/useStableCallback";
import { useProjectScriptEditing } from "./chat/useProjectScriptEditing";
import { RightPanelSurfaceContent } from "./chat/RightPanelSurfaceContent";
import { usePendingThreadRequests } from "./chat/usePendingThreadRequests";
import { isScratchProject } from "@weave/client-runtime/state/projects";
import { visibleThreadPullRequests } from "@weave/shared/threadPullRequests";
import type { UsageLimitSourceSnapshots } from "@weave/contracts";
import { feedbackBannerItem } from "./chat/ComposerFeedback";
import { freshSessionBannerItem } from "./chat/ComposerFreshSession";
import { armFreshSession, disarmFreshSession, useFreshSessionArmed } from "./chat/freshSessionArms";
import { useUsageLimitsPanel } from "./chat/useUsageLimitsPanel";
import { useWorktreeSetup } from "./chat/useWorktreeSetup";
import { useChatShortcuts } from "./chat/useChatShortcuts";
import { ChatBannerLane } from "./chat/ChatBannerLane";
import type { ThreadHeaderRelationship } from "./chat/ThreadHeaderRelationship";
import * as Schema from "effect/Schema";
import {
  citedHtmlPage,
  citedThreadQuestion,
  isListedThreadLineage,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  type AssistantCitation,
  type ResponseContextRecord,
  type ChatFileAttachment,
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  isProviderNativeSubagentThread,
  isStableForkRun,
  type EnvironmentId,
  type MessageFollowUp,
  type MessageId,
  type RunId,
  type ModelSelection,
  type ScheduledTaskMessage,
  type OrchestrationV2ContextCarry,
  type PreviewAnnotationPayload,
  type ServerProvider,
  type ScopedThreadRef,
  type SideChatAnchor,
  type ThreadId,
  ProviderInteractionMode,
} from "@weave/contracts";
import {
  canResumeThread,
  deriveProviderSubagentStatus,
  deriveProviderExtensionStatuses,
  deriveReportedModelSelection,
  deriveResumableRunId,
  formatModelSelectionEffort,
  deriveRunlessWorkStartedAt,
  deriveThreadActivityRun,
  deriveLatestThreadRun,
  deriveThreadStructureRuntime,
  finishedRunTimes,
  limitRecoveryOwnsSnooze,
} from "@weave/client-runtime/state/thread-execution";
import {
  resolveWorkflowOpening,
  workflowOpeningParentThreadId,
} from "@weave/client-runtime/state/subagentRuntime";
import {
  resolveLatestForkableAssistantItem,
  getUserQueuedThreadRuns,
  threadSteersDuringCompaction,
  threadSupportsActiveSteering,
  threadAnswerToolSession,
  threadSupportsProviderHandoff,
  resolveActiveThreadRun,
} from "@weave/client-runtime/state/thread-workflows";
import { providerSwitchWaitPlaceholder } from "@weave/client-runtime/state/thread-requests";
import {
  compactionBlocksSteering,
  resolveFollowUpBehavior,
} from "@weave/client-runtime/state/composer-dispatch";
import {
  resolvePendingContextCarry,
  resolvePendingHandoff,
  shouldRevealPendingHandoff,
  switchSummaryAvailable,
  threadHasUndeliveredSwitch,
  type PendingHandoffRevealState,
} from "@weave/client-runtime/handoff";
import { HandoffRow } from "./chat/V2LifecycleRow";
import { ContextCarryMenu } from "./chat/ContextCarryMenu";
import { ProviderSwitchConsentPanel } from "./chat/ProviderSwitchConsentPanel";
import {
  providerSwitchConsentAtom,
  type ProviderSwitchCurrent,
  threadRunsKeepBusy,
} from "./chat/providerSwitchConsent";
import { useSideChatRefreshArmed } from "./chat/sideChatContextRefresh";
import {
  codexFeedbackMessage,
  deriveWorkspaceMutationId,
  isCompleteTurnItemRow,
  shouldShowLoadEarlierControl,
  type CodexFeedbackSubmission,
} from "@weave/client-runtime/state/threads";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@weave/client-runtime/environment";
import { formatModelSlugName, resolveSelectableModel } from "@weave/shared/model";
import { resumeReleases } from "@weave/shared/queuedRunOrder";
import { projectScriptCwd, resolveProjectScripts } from "@weave/shared/projectScripts";
import { resolveProjectSettings } from "@weave/shared/projectSettings";
import { orchestrationV2WorktreePending } from "@weave/shared/orchestrationV2ThreadError";
import { resolveThreadReferenceCopyTarget } from "@weave/client-runtime/thread-reference";
import { resolveTerminalSessionLabel } from "@weave/shared/terminalLabels";
import { useAtomValue } from "@effect/atom-react";
import {
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
  use,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { BackgroundThreadContext } from "./chat/backgroundThread";
import { WorkspaceMutationIdContext } from "./chat/ChatMarkdownMedia";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  assistantCitationFromLocation,
  messageRevealFromLocation,
  messageRevealNavigation,
  selectChatRevealHref,
  selectChatRevealKey,
  useSideChatCitationReveal,
} from "../lib/assistantCitationNavigation";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { useStore } from "zustand";
import { shallow } from "zustand/vanilla/shallow";
import { useShallow } from "zustand/react/shallow";
import {
  isAtomCommandInterrupted,
  mapAtomCommandResult,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { isElectron } from "../env";
import { useActiveThreadRef } from "../hooks/useActiveThreadRef";
import { composerRequiresModifier } from "../composer-logic";
import {
  derivePhase,
  deriveActiveWorkStartedAt,
  deriveCanInterruptRunningThread,
  findRevertCheckpoint,
  isLatestRunSettled,
} from "../session-logic";
import { type LegendListRef } from "@legendapp/list/react";
import { useWorkspaceMutationRefresh } from "../hooks/useWorkspaceMutationRefresh";
import { DEFAULT_INTERACTION_MODE, type ChatMessage } from "../types";
import { buildThreadRouteParams } from "../threadRoutes";
import { useTheme } from "../hooks/useTheme";
import { copyThreadReference } from "../lib/copyThreadReference";
import { subscribeSnapShotComposerFocus } from "../lib/desktopSnapShot";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { FileMetadataThreadProvider } from "../hooks/FileMetadataThreadProvider";
import { PopoverCreateHandle } from "./ui/popover";
import {
  selectActiveRightPanel,
  selectActiveRightPanelSurface,
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../rightPanelStore";
import { isPreviewSupportedInRuntime, useThreadPreviewState } from "../previewStateStore";
import { previewRuntimeTabId } from "../browser/previewRuntimeTabId";
import {
  ThreadPreviewMiniPlayer,
  useThreadPreviewCanvasSource,
} from "./preview/ThreadPreviewMiniPlayer";
import { createChatCanvasStore, resolveChatCanvasModel } from "./chat/canvasStore";
import { usePreviewSession } from "./preview/usePreviewSession";
import { getConfiguredPreviewUrls } from "./preview/previewEmptyStateLogic";

import {
  previewMiniPlayerSourceKey,
  selectThreadPreviewMiniPlayer,
  usePreviewMiniPlayerStore,
} from "../previewMiniPlayerStore";
import { LinkPullRequestDialogHost } from "./pullRequest/LinkPullRequestDialog";
import { useDeviceState } from "~/state/device";
import { BranchToolbar, type BranchToolbarHandle } from "./BranchToolbar";
import { ComposerContextPermissions } from "./ComposerContextPermissions";
import { makeWorkspaceFileDropHandlers } from "./chat/workspaceFileDrop";
import { isEditableFocused } from "../lib/editableFocus";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@weave/shared/keybindings";
import { shortcutLabelForCommand } from "../keybindings";
import { cn } from "~/lib/utils";
import { toastManager } from "./ui/toast";
import { projectScriptIdFromCommand } from "~/projectScripts";
import { newMessageId } from "~/lib/utils";
import {
  bringThreadToDraft,
  focusThreadDraft,
  isInSideChatPane,
  RelatedThreadWorkspaceContext,
  resolveThreadOpenRoute,
  revealWorkspaceThread,
  showThreadConversation,
  ThreadOpenerContext,
  type InlineSideChatExpansion,
  type SideChatParentPanel,
} from "~/lib/sideChatPane";
import {
  NO_PROVIDER_MODEL_SELECTION,
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
  shouldShowInstanceBadge,
} from "../providerInstances";
import {
  useClientSettings,
  useClientSettingsHydrated,
  useEnvironmentSettings,
} from "../hooks/useSettings";
import { useNowMinute } from "../hooks/useNowMinute";
import { usePanelAnimationSettings } from "../panelAnimations";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useOpenPanelPullRequestUrl } from "../hooks/useOpenPanelPullRequestUrl";
import { isPreviewFocused } from "../lib/previewFocus";
import { getTerminalFocusOwner } from "../lib/terminalFocus";
import {
  draftModelSelectionApplies,
  threadAgentIsUnchosen,
  threadHasStarted,
} from "../lib/chatThreadActions";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@weave/client-runtime/state/project-grouping";
import {
  isSameSidebarThreadRef,
  useSidebarPendingFileDropStore,
} from "../sidebarPendingFileDropStore";
import {
  composerDraftHasUserContent,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftThreadEnvMode,
  useComposerDraftStore,
  DraftId,
} from "../composerDraftStore";
import { type TerminalContextDraft } from "../lib/terminalContext";
import { collectInlineContextIds } from "../lib/composerContextReferences";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useKnownTerminalSessions, useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "../state/query";
import { threadUserTurnsGet } from "../state/threadInsights";
import { useEnvironmentScope } from "~/state/session";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../state/server";
import { hostEnvironmentIdAtom } from "../state/primaryEnvironment";
import { threadEnvironment } from "../state/threads";
import {
  resolveProviderSkillsForCwd,
  resolveProvidersForCwd,
} from "@weave/client-runtime/providerSkills";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, vcsEnvironment } from "../state/vcs";
import {
  type EnvironmentPresentation,
  useEnvironment,
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironment,
} from "../state/environments";
import {
  resolveThreadDetailRef,
  useEnvironmentSupportsServerBrowser,
  useProject,
  useQuietThreadProjection,
  useSideChatShells,
  useInlineSideChatFamilies,
  useThreadUpdatedAt,
  useThreadLastVisitedAt,
  useQuietThreadVisibleTurnItems,
  useThreadStatus,
  useThreadHistory,
  useQuietThreadShell,
  useThreadCheckpointSummaries,
} from "../state/entities";
import { useEnvironmentShellHasSnapshot } from "../state/shell";
import { useDockedToolClearanceRef } from "./dockedToolClearance";
import { ChatComposer, type ChatComposerHandle } from "./chat/ChatComposer";
import { DraftHeroHeadline } from "./chat/DraftHeroHeadline";
import { ComposerWhereLine } from "./chat/ComposerWhereLine";
import type { ComposerLocationHandle } from "./chat/composerLocationActions";
import { ExpandedImageDialogHost, openExpandedImagePreview } from "./chat/ExpandedImageDialog";
import {
  BranchRestoreConfirmHost,
  DeviceSetupDialogHost,
  openBranchRestoreConfirm,
  PullRequestThreadDialogHost,
  RevertConfirmHost,
} from "./chat/ChatOverlayHosts";
import type { AssistantCitationRequest } from "./chat/AssistantCitationSource";
import { bookmarkInPlaceNavigation } from "./reviews/bookmarks.logic";
import {
  hasThreadBookmarks,
  selectionBookmarkToggle,
  stepThreadBookmark,
} from "./chat/threadBookmarkActions";
import { useCitedHistory } from "./chat/citationProcedure";
import type { MessagesTimelineHistoryControls } from "./chat/MessagesTimeline";
import { RemoteMediaConsentContext } from "./chat/RemoteMediaGate";
import { ThreadTimeline } from "./chat/ThreadTimeline";
import { ImportedSessionProgress } from "./chat/ImportedSessionProgress";
import { useWorkspaceSupport } from "./reviews/useWorkspaceSupport";
import { NativeChildWorkDialog } from "./chat/NativeChildWorkDialog";
import { ProviderSubagentBar } from "./chat/ProviderSubagentBar";
import { getTriggerDisplayModelName } from "./chat/providerIconUtils";
import { resolveScrollToEndClearance } from "./composerFooterLayout";
import { ChatHeader } from "./chat/ChatHeader";
import { InlineSideChat } from "./chat/InlineSideChat";
import { useSideChatSource } from "./chat/useSideChatSource";
import { useSideChat } from "./chat/useSideChat";
import { useRemoteOpenState } from "~/remoteOpen";
import { shouldShowOpenInPicker } from "./chat/OpenInPicker.logic";
import { useOpenFavoriteEditorShortcut } from "./chat/OpenInPickerShortcut";
import type { ExpandedImagePreview } from "./chat/ExpandedImagePreview";
import { useThreadDetailsDestinations } from "./chat/ThreadDetailsDestination";
import { DETAILS_PARTS } from "./ToolSidebar.logic";
import { ThreadDetailsPanel } from "./chat/ThreadDetailsPanel";
import { useThreadApiCost } from "./chat/useThreadApiCost";
import { ComposerRow } from "./chat/ComposerRow";
import { useThreadComposerRowItems } from "./chat/threadComposerRowItems";
import { NoActiveThreadState } from "./NoActiveThreadState";
import { resolveEffectiveEnvMode, resolveLocalCheckoutBranchMismatch } from "./BranchToolbar.logic";
import {
  getProviderStatusDismissalKey,
  shouldShowProviderStatusBanner,
  useProviderStatusBannerDismissed,
} from "./chat/ProviderStatusBanner";
import {
  getThreadErrorBannerKey,
  isThreadErrorBannerDismissedForSession,
  shouldShowThreadErrorBanner,
} from "./chat/ThreadErrorBanner";
import {
  QueuedRunsControl,
  type QueuedRunsControlHandle,
  type TakeBackQueuedRun,
} from "./chat/QueuedRunsControl";
import { restoreMessageDraft, takeBackIntoDraft } from "./chat/queuedMessageEdit";
import { useThreadLinkedPullRequest } from "./pullRequest/useThreadLinkedPullRequest";
import { useProactivePanels } from "../hooks/useProactivePanels";
import { useIncrementalTimelineEntries } from "../hooks/useIncrementalTimelineEntries";
import { useRightPanelSurfaceClose } from "../hooks/useRightPanelSurfaceClose";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./chat/ComposerBannerStack";
import { useExpiredLinkBanner } from "./chat/ExpiredLinkBanner";
import {
  pendingRuntimeModeBannerItem,
  useApplyThreadRuntimeMode,
} from "./chat/ComposerRuntimeModeChange";
import { useThreadWaiting } from "./waiting/useThreadWaiting";
import { ComposerLocalControls } from "./chat/ComposerLocalControls";
import { ComposerOverrideReceipts } from "./threadRecord/OverrideReceipts";
import { waitingRefreshKey } from "./waiting/waitingStrip.logic";
import { questionDismissals as deriveQuestionDismissals } from "@weave/client-runtime/state/question-dismissals";
import { questionSurfaceIdsToClose } from "@weave/client-runtime/state/question-surfaces";
import { modelFallbackBannerItem } from "./chat/ComposerUsageLimits";
import { ComposerSurface } from "./chat/ComposerSurface";
import { resolveThreadSyncPhase } from "../threadSync";
import { hasAvailableCompactionProvider } from "./chat/compaction.logic";
import {
  composerContextReading,
  deriveLatestContextWindowSnapshot,
  latestProviderTurnContextBreakdown,
  latestProviderTurnTokenUsage,
} from "@weave/client-runtime/state/context-window";
import {
  MOBILE_COMPOSER_VIEW_TRANSITION_NAME,
  MOBILE_DRAFT_HEADLINE_VIEW_TRANSITION_NAME,
} from "./chat/draftHeroTransition";
import {
  buildLocalDraftThread,
  deriveAcknowledgedServerUserMessageIds,
  deriveCommittedServerUserMessageIds,
  deriveTimelineWorking,
  dismissBranchMismatchForSession,
  shouldRenderPreviewMiniPlayer,
  deriveLockedProvider,
  resolveFileAttachmentUrl,
  resolveComposerProviderSelection,
  resolveThreadMetadataUpdateForNextTurn,
  resolveSendEnvMode,
  startNewThreadForProject,
  codexArtifactTemplatePromptToAppend,
  shouldRefocusComposerOnWindowFocus,
  hasCompactableConversation,
} from "./ChatView.logic";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useComposerHandleContext } from "../composerHandleContext";
import { clampFileAttachmentUploadBytes } from "@weave/client-runtime/state/attachments";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { assetEnvironment } from "../state/assets";
import { readEnvironmentScope, readPreparedConnection } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { observeResize } from "~/lib/observeResize";
import { ThreadVisitWatermark } from "./chat/ThreadVisitWatermark";
import { useDraftEnvironmentRouting } from "./chat/useDraftEnvironmentRouting";
import { branchMismatchBannerItem, extensionStatusBannerItem } from "./chat/ThreadActivityBanners";
import { ThreadNow, ThreadSyncLine } from "./chat/ThreadNow";
import type { ThreadStructure } from "@weave/client-runtime/state/shell";
import { useDelayedStatus } from "../hooks/useDelayedStatus";
import { useTimelineFollow } from "./chat/useTimelineFollow";
import type { TimelineViewport } from "./chat/timelineViewport";
import { useTimelinePromptNavigation } from "./chat/useTimelinePromptNavigation";
import {
  type EnvironmentUnavailableState,
  useSystemComposerBanners,
} from "./chat/useSystemComposerBanners";
import { useDraftHeroLayoutTransition } from "./chat/useDraftHeroLayoutTransition";
import { useLocalDispatchState } from "./chat/useLocalDispatchState";
import {
  draftFanoutSelectionsAtom,
  draftSendState,
  pendingTurnSubmissionAtom,
} from "./chat/chatViewSend";
import {
  isCompactCommandMessage,
  type LocalThreadErrorEntry,
  makeThreadErrorSetter,
} from "./ChatView.logic";
import { APP_BASE_NAME } from "~/branding";

const EMPTY_PROVIDERS: ServerProvider[] = [];
const EMPTY_PROVIDER_MODELS: ServerProvider["models"] = [];
const EMPTY_USAGE_LIMIT_SOURCES: UsageLimitSourceSnapshots = [];
import type { CodexArtifactTemplate } from "@weave/shared/codexArtifactTemplates";

const EMPTY_FEEDBACK_SUBMISSIONS: ReadonlyArray<CodexFeedbackSubmission> = [];
const EMPTY_PROVIDER_SKILLS: ServerProvider["skills"] = [];
const EMPTY_TURN_ITEMS: ThreadStructure["turnItems"] = [];
const EMPTY_RUNS: ThreadStructure["runs"] = [];
const EMPTY_AUTO_UPDATE_ENVIRONMENTS: ReadonlyArray<EnvironmentPresentation> = [];
const EMPTY_COMPOSER_BANNER_ITEMS: ReadonlyArray<ComposerBannerStackItem> = [];
const EMPTY_QUESTION_DISMISSALS: ReturnType<typeof deriveQuestionDismissals> = [];

const EMPTY_PENDING_FILE_SURFACE_IDS: ReadonlySet<string> = new Set();

type ChatViewProps =
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      forceExpandedMobileComposer?: boolean;
      /** A side chat in its parent's right panel; the parent keeps the keyboard and workspace UI. */
      embedded?: SideChatParentPanel;
      inlineSideChatDepth?: number;
      inlineSideChatExpansion?: InlineSideChatExpansion | undefined;
      inlineArchiveRunIds?: ReadonlySet<RunId> | undefined;
      routeKind: "server";
      draftId?: never;
    }
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      forceExpandedMobileComposer?: boolean;
      embedded?: never;
      inlineSideChatDepth?: never;
      inlineSideChatExpansion?: never;
      inlineArchiveRunIds?: never;
      routeKind: "draft";
      draftId: DraftId;
    };

const DismissedFallbackWindowSchema = Schema.NullOr(Schema.String);

const ignoreComposerFocus = () => {};

export default function ChatView(props: ChatViewProps) {
  const {
    environmentId,
    threadId,
    routeKind,
    onDiffPanelOpen,
    reserveTitleBarControlInset = true,
    forceExpandedMobileComposer = false,
    embedded: parentPanel,
    inlineSideChatDepth = 0,
    inlineSideChatExpansion,
    inlineArchiveRunIds,
  } = props;
  const embedded = parentPanel !== undefined;
  const inlineSideChat = inlineSideChatDepth > 0;
  const gt = useGT();
  const canOperateThread = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const draftId = routeKind === "draft" ? props.draftId : null;
  const handleNewThread = useNewThreadHandler();
  const routeThreadRef = scopeThreadRef(environmentId, threadId);
  const relatedWorkspace = useContext(RelatedThreadWorkspaceContext);
  const workspaceThreadRef = relatedWorkspace ?? parentPanel?.hostRef ?? routeThreadRef;
  const routeThreadKey = scopedThreadKey(routeThreadRef);
  const sideChatRefreshArmed = useSideChatRefreshArmed(routeThreadKey);
  const currentRouteThreadKeyRef = useRef<string | null>(routeThreadKey);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- publishes the committed route thread key to a ref that async handlers check before applying results
  useLayoutEffect(() => {
    currentRouteThreadKeyRef.current = routeThreadKey;
    return () => {
      currentRouteThreadKeyRef.current = null;
    };
  }, [routeThreadKey]);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const canWriteSourceControl = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const setThreadInteractionMode = useOrchestrationCommand(threadEnvironment.setInteractionMode, {
    reportFailure: false,
  });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const createAttachmentAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const loadEarlierThreadHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();
  const primaryEnvironment = usePrimaryEnvironment();
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const baseComposerDraftTarget: ScopedThreadRef | DraftId =
    routeKind === "server" ? routeThreadRef : props.draftId;
  const draftThread = useComposerDraftStore((store) =>
    routeKind === "server"
      ? store.getDraftSessionByRef(routeThreadRef)
      : draftId
        ? store.getDraftSession(draftId)
        : null,
  );
  const serverThreadShell = useQuietThreadShell(routeThreadRef);
  const routeThreadDetailRef = resolveThreadDetailRef(routeThreadRef, {
    shellExists: serverThreadShell !== null,
    waitForShell: draftThread !== null,
  });
  const serverThreadProjection = useQuietThreadProjection(routeThreadDetailRef);
  const serverProjection = serverThreadProjection?.projection ?? null;
  // Only the shell-less fallback needs these; with a shell, the shell carries them.
  const fallbackDetailRef = serverThreadShell === null ? routeThreadDetailRef : null;
  const fallbackUpdatedAt = useThreadUpdatedAt(fallbackDetailRef);
  const fallbackLastVisitedAt = useThreadLastVisitedAt(fallbackDetailRef);
  const serverThread =
    serverThreadShell !== null || serverProjection === null || fallbackUpdatedAt === null
      ? serverThreadShell
      : presentThreadShellFromProjection(environmentId, threadId, serverProjection, {
          updatedAt: fallbackUpdatedAt,
          lastVisitedAt: fallbackLastVisitedAt,
        });
  const promptRef = useRef("");
  const [composerLocalControlsOutlet, setComposerLocalControlsOutlet] =
    useState<HTMLDivElement | null>(null);
  const localComposerRef = useRef<ChatComposerHandle | null>(null);
  const composerRef = useComposerHandleContext() ?? localComposerRef;
  const queuedRunEdit = useQueuedRunEdit({
    environmentId,
    routeThreadRef,
    threadDraftTarget: baseComposerDraftTarget,
    activeThreadId: serverThread !== null || draftThread !== null ? threadId : null,
    serverProjection,
    promptRef,
    composerRef,
  });
  const composerDraftTarget = queuedRunEdit.draftTarget;
  const reportedModelSelection = serverProjection
    ? deriveReportedModelSelection(serverProjection)
    : null;
  const threadStatus = useThreadStatus(routeThreadDetailRef);
  const threadSyncPhase = resolveThreadSyncPhase({
    detailExists: serverProjection !== null,
    shellExists: serverThread !== null,
    status: threadStatus,
  });
  const threadDetailLoading = threadSyncPhase === "loading";
  // Held back briefly, so a quick sync does not flash a status line at the end of the timeline.
  const delayedThreadSyncPhase = useDelayedStatus(routeThreadKey, threadSyncPhase);
  const activeProviderThread = serverProjection?.providerThreads.find(
    (thread) => thread.id === serverProjection.thread.activeProviderThreadId,
  );
  const activeThreadLiveTokenUsage = latestProviderTurnTokenUsage(
    serverProjection?.providerTurns ?? [],
    serverProjection,
    activeProviderThread,
  );
  const serverVisibleTurnItems = useQuietThreadVisibleTurnItems(routeThreadDetailRef);
  const serverThreadHistory = useThreadHistory(routeThreadDetailRef);
  const threadHistoryControls = (() => {
    if (routeThreadDetailRef === null || !shouldShowLoadEarlierControl(serverThreadHistory)) {
      return undefined;
    }
    return {
      hasMoreHistory: serverThreadHistory.hasMoreHistory,
      historyCursor: serverThreadHistory.historyCursor,
      loading: serverThreadHistory.loading,
      error: serverThreadHistory.error,
      onLoadEarlier: (throughEntryId) =>
        loadEarlierThreadHistory({
          environmentId: routeThreadDetailRef.environmentId,
          input: {
            threadId: routeThreadDetailRef.threadId,
            ...(throughEntryId === undefined ? {} : { throughEntryId }),
          },
        }),
    };
  })() as MessagesTimelineHistoryControls | undefined;
  const committedServerMessageIds = deriveCommittedServerUserMessageIds(serverVisibleTurnItems);
  const serverAcknowledgedUserMessageIds = deriveAcknowledgedServerUserMessageIds(
    committedServerMessageIds,
    serverProjection,
  );
  const settings = useEnvironmentSettings(environmentId);
  const clientSettingsHydrated = useClientSettingsHydrated();
  const timestampFormat = settings.timestampFormat;
  const navigate = useNavigate();
  const revealHref = useLocation({ select: selectChatRevealHref });
  const revealActivation = useLocation({ select: selectChatRevealKey });
  const locationCitation = revealHref === null ? null : assistantCitationFromLocation(revealHref);
  const citationActivation = revealActivation ?? revealHref ?? "";
  const inlineReveal = useLocation({ select: (location) => location.state.openInlineSideChat });
  const revealKey =
    inlineReveal !== undefined &&
    locationCitation?.threadId === threadId &&
    locationCitation.environmentId === environmentId
      ? citationActivation
      : null;
  const [inlineOpen, setInlineOpen] = useState({
    revealKey: null as string | null,
    children: new Set<ThreadId>(),
  });
  const inlineOpenChildren =
    inlineReveal !== undefined && revealKey !== null && inlineOpen.revealKey !== revealKey
      ? new Set(inlineOpen.children).add(inlineReveal)
      : inlineOpen.children;
  if (inlineOpen.revealKey !== revealKey) {
    setInlineOpen({ revealKey, children: inlineOpenChildren });
  }
  const setLocalInlineChildOpen = (id: ThreadId, open: boolean) => {
    setInlineOpen((current) => {
      const children = new Set(current.children);
      if (open) children.add(id);
      else children.delete(id);
      return { ...current, children };
    });
  };
  const inlineExpansion = inlineSideChatExpansion ?? {
    children: inlineOpenChildren,
    setOpen: setLocalInlineChildOpen,
  };
  const locationReveal = revealHref === null ? null : messageRevealFromLocation(revealHref);
  const revealRequest = (
    locationCitation &&
    locationCitation.environmentId === environmentId &&
    locationCitation.threadId === threadId
      ? { citation: locationCitation, key: citationActivation }
      : locationReveal?.threadId === threadId
        ? {
            citation: { environmentId, threadId, messageId: locationReveal.messageId },
            key: citationActivation,
          }
        : null
  ) as AssistantCitationRequest | null;
  useSideChatCitationReveal(embedded ? null : routeThreadRef, locationCitation, citationActivation);
  const goalLinkKey = useLocation({
    select: ({ search, state, href }) =>
      "focusGoal" in search && search.focusGoal !== undefined ? (state.__TSR_key ?? href) : null,
  });
  // A quote or a Mark of a question leads to its card, which no message holds.
  const revealedQuestion =
    revealRequest === null ? null : citedThreadQuestion(revealRequest.citation.messageId);
  const revealedPage =
    revealRequest === null ? null : citedHtmlPage(revealRequest.citation.messageId);
  const citationRequest = revealedQuestion === null && revealedPage === null ? revealRequest : null;
  const linkInChat = embedded ? null : (revealRequest?.key ?? goalLinkKey);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a link to a message or goal arrives in the URL, also with a reload, and its target sits in a chat another tab may cover
  useEffect(() => {
    if (linkInChat !== null) showThreadConversation(scopeThreadRef(environmentId, threadId));
  }, [linkInChat, environmentId, threadId]);
  const questionLinkKey = embedded || revealedQuestion === null ? null : citationActivation;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a link to a question arrives in the URL, also with a reload, and its card may sit in earlier turns or only in the Collaboration view
  useEffect(() => {
    if (questionLinkKey !== null && revealedQuestion !== null)
      openQuestionCard(scopeThreadRef(environmentId, threadId), revealedQuestion, true);
  }, [questionLinkKey, revealedQuestion, environmentId, threadId]);
  const pageLinkKey = embedded || revealedPage === null ? null : citationActivation;
  const showPage = useEffectEvent(() => {
    if (revealedPage === null) return;
    const { kind, id, title } = revealedPage;
    const thread = scopeThreadRef(environmentId, threadId);
    if (kind === "page") revealPageInChat(scopedThreadKey(thread), id, title);
    else
      useThreadContextSidebarStore
        .getState()
        .show("links", { section: "links:artifacts", artifactId: id, thread });
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a link to a page arrives in the URL, also with a reload, and leads to the page in the chat or to its artifact
  useEffect(() => {
    if (pageLinkKey !== null) showPage();
  }, [pageLinkKey]);
  const citationHistory = useCitedHistory(citationRequest);
  const { resolvedTheme } = useTheme();
  const composerRuntimeMode = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.runtimeMode ?? null,
  );
  const composerActiveProvider = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.activeProvider ?? null,
  );
  const composerModelSelectionExplicit = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.modelSelectionExplicit === true,
  );
  const composerContextCarry = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.contextCarry,
  );
  const setComposerContextCarry = useComposerDraftStore((store) => store.setContextCarry);
  const composerSelectedModelSelection = useComposerDraftStore((store) => {
    const draft = store.getComposerDraft(composerDraftTarget);
    return draft?.activeProvider
      ? (draft.modelSelectionByProvider[draft.activeProvider] ?? null)
      : null;
  });
  const composerHasAttachments = useComposerDraftStore((store) => {
    const draft = store.getComposerDraft(composerDraftTarget);
    return (draft?.images.length ?? 0) > 0 || (draft?.files.length ?? 0) > 0;
  });
  const referencedThreadContexts = useComposerDraftStore(
    useShallow((store) => {
      const draft = store.getComposerDraft(composerDraftTarget);
      if (!draft?.threadContexts.length) return [];
      // Linked prompts can replace text without pruning stored context records.
      const referenced = new Set(collectInlineContextIds(draft.prompt));
      return draft.threadContexts.filter((record) => referenced.has(record.contextId));
    }),
  );
  const composerHasNonPromptContent = useComposerDraftStore((store) => {
    const draft = store.getComposerDraft(composerDraftTarget);
    return draft ? composerDraftHasUserContent({ ...draft, prompt: "" }) : false;
  });
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const composerImagesRef = useRef<ComposerImageAttachment[]>([]);
  const composerFilesRef = useRef<ComposerFileAttachment[]>([]);
  const composerTerminalContextsRef = useRef<TerminalContextDraft[]>([]);
  const branchToolbarRef = useRef<BranchToolbarHandle>(null);
  const composerLocationRef = useRef<ComposerLocationHandle>(null);
  const citeAssistantText = (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor,
  ) => {
    const inserted = composerRef.current?.citeAssistantText(citation, sourceAnchor) ?? false;
    if (!inserted) {
      toastManager.add({
        type: "warning",
        title: "The composer is not ready",
        description: "Try citing the selection after the connection or pending input is resolved.",
      });
    }
    return inserted;
  };
  const citeAssistantTextStable = useStableCallback(citeAssistantText);
  const replyToResponseStable = useStableCallback((response: ResponseContextRecord) => {
    const accepted = composerRef.current?.replyToResponse(response) ?? false;
    if (!accepted) {
      toastManager.add({
        type: "warning",
        title: "The composer is not ready",
        description: "Try replying after the connection or pending input is resolved.",
      });
    }
    return accepted;
  });
  const [isWorkspaceFileDragActive, setIsWorkspaceFileDragActive] = useState(false);
  const [optimisticBlobPreviews] = useState(createOptimisticBlobPreviews);
  const [heldOptimisticUserMessages, setHeldOptimisticUserMessages] = useState(() =>
    emptyOptimisticUserMessages(threadId),
  );
  // Acknowledged messages leave the timeline in the same render the server's copy enters it.
  const optimisticState = reconcileOptimisticUserMessages(
    heldOptimisticUserMessages,
    threadId,
    serverAcknowledgedUserMessageIds,
  );
  if (optimisticState !== heldOptimisticUserMessages) {
    // Idempotent, and a discarded render only delays revocation to the thread's end.
    optimisticBlobPreviews.handOff(optimisticState);
    setHeldOptimisticUserMessages(optimisticState);
  }
  const optimisticUserMessages = optimisticState.messages;
  const setOptimisticUserMessages = (action: SetStateAction<ChatMessage[]>) =>
    setHeldOptimisticUserMessages((state) =>
      applyOptimisticUserMessagesAction(state, threadId, action),
    );
  // Draft ids survive promotion and expire on navigation, keeping the pending resend scoped correctly.
  const [workLocallyResendDraftId, setWorkLocallyResendDraftId] = useState<DraftId | null>(null);
  const [feedbackSubmissionsByThreadKey, setFeedbackSubmissionsByThreadKey] = useState<
    Record<string, ReadonlyArray<CodexFeedbackSubmission>>
  >({});
  const feedbackSubmissions =
    feedbackSubmissionsByThreadKey[routeThreadKey] ?? EMPTY_FEEDBACK_SUBMISSIONS;
  const feedbackUploading = feedbackSubmissions.some(
    (submission) => submission.status === "uploading",
  );
  const [localDraftErrorsByDraftId, setLocalDraftErrorsByDraftId] = useState<
    Record<string, LocalThreadErrorEntry>
  >({});
  const [localServerErrorsByThreadKey, setLocalServerErrorsByThreadKey] = useState<
    Record<string, LocalThreadErrorEntry>
  >({});
  const isRevertingCheckpoint = useComposerDraftStore((store) =>
    store.rewindingThreadKeys.has(routeThreadKey),
  );

  const workspaceFileDragRouteKey = `${routeThreadKey}:${draftId ?? ""}`;
  const [workspaceFileDragRoute, setWorkspaceFileDragRoute] = useState(workspaceFileDragRouteKey);
  if (workspaceFileDragRoute !== workspaceFileDragRouteKey) {
    setWorkspaceFileDragRoute(workspaceFileDragRouteKey);
    setIsWorkspaceFileDragActive(false);
  }

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- window dragend listener that clears the workspace file drag state
  useEffect(() => {
    if (!isWorkspaceFileDragActive) return;
    const clearWorkspaceFileDrag = () => setIsWorkspaceFileDragActive(false);
    window.addEventListener("dragend", clearWorkspaceFileDrag);
    return () => window.removeEventListener("dragend", clearWorkspaceFileDrag);
  }, [isWorkspaceFileDragActive]);
  const isMobileViewport = useMediaQuery("max-sm");
  // Focusing the composer without a tap raises the on-screen keyboard on touch devices.
  const isCoarsePointer = useMediaQuery({ pointer: "coarse" });
  const [workspaceLayoutElement, setWorkspaceLayoutElement] = useState<HTMLDivElement | null>(null);
  const threadPanelPopoverAnchorRef = useRef<HTMLDivElement | null>(null);
  const [terminalUiLaunchContext, setTerminalUiLaunchContext] =
    useState<TerminalLaunchContext | null>(null);
  // Overrides chosen before a server thread's first turn; they belong to that thread only.
  const [pendingServerThreadEnvModeEntry, setPendingServerThreadEnvModeEntry] = useState<{
    readonly threadId: ThreadId;
    readonly mode: DraftThreadEnvMode;
  } | null>(null);
  const [pendingServerThreadBranchEntry, setPendingServerThreadBranchEntry] = useState<{
    readonly threadId: ThreadId;
    readonly branch: string | null;
  } | null>(null);
  const [
    pendingServerThreadStartFromOriginByThreadId,
    setPendingServerThreadStartFromOriginByThreadId,
  ] = useState<Record<string, boolean>>({});
  const legendListRef = useRef<LegendListRef | null>(null);
  const conversationArea = workspaceAreaProps("conversation", 1, "Conversation");
  const [composerOverlayElement, setComposerOverlayElement] = useState<HTMLDivElement | null>(null);
  const [composerTimelineInset, setComposerTimelineInset] = useState(0);
  const composerTimelineInsetRef = useRef(0);
  const [composerReservedHeight, setComposerReservedHeight] = useState(0);
  const composerReservedHeightRef = useRef(0);
  const composerExpandedHeightRef = useRef(0);
  const [scrollToEndClearance, setScrollToEndClearance] = useState(0);
  const fanoutSelectionsAtom = draftFanoutSelectionsAtom(routeThreadKey);
  const { sendInFlight: sendInFlightRef } = draftSendState(routeThreadKey);
  const multipleModelSelections = useAtomValue(fanoutSelectionsAtom);
  const setMultipleModelSelections = (
    selections: SetStateAction<ReadonlyArray<ModelSelection> | null>,
  ) => {
    appAtomRegistry.update(fanoutSelectionsAtom, (current) =>
      typeof selections === "function" ? selections(current) : selections,
    );
  };
  const setMultipleModelSelectionsStable = useStableCallback(setMultipleModelSelections);
  const feedbackUploadsInFlightRef = useRef(new Set<string>());

  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, routeThreadRef),
  );

  const fallbackDraftProjectRef = draftThread
    ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
    : null;
  const fallbackDraftProject = useProject(fallbackDraftProjectRef);
  const localDraftError = serverThread
    ? null
    : ((draftId ? localDraftErrorsByDraftId[draftId]?.message : null) ?? null);
  const localServerError = localServerErrorsByThreadKey[routeThreadKey]?.message ?? null;
  const promotedDraftError =
    serverThread && draftId ? localDraftErrorsByDraftId[draftId] : undefined;
  if (promotedDraftError !== undefined && draftId) {
    const remainingDraftErrors = { ...localDraftErrorsByDraftId };
    delete remainingDraftErrors[draftId];
    setLocalDraftErrorsByDraftId(remainingDraftErrors);
    const currentEntry = localServerErrorsByThreadKey[routeThreadKey];
    if (
      currentEntry === undefined ||
      (currentEntry.at <= promotedDraftError.at &&
        currentEntry.message !== promotedDraftError.message)
    ) {
      setLocalServerErrorsByThreadKey({
        ...localServerErrorsByThreadKey,
        [routeThreadKey]: promotedDraftError,
      });
    }
  }
  const nowMinute = useNowMinute();
  const draftDefaultModelSelection = draftThread
    ? resolveProjectSettings(
        settings,
        fallbackDraftProject?.id ?? null,
        fallbackDraftProject ?? undefined,
      ).settings.defaultModelSelection
    : null;
  const draftModelResolution = draftThread
    ? resolveNewThreadModelSelection({
        defaultSelection:
          draftDefaultModelSelection ??
          resolveProjectDefaultProviderModelSelection(
            providersByEnvironment.get(draftThread.environmentId) ?? [],
            settings,
            draftThread.projectId,
          ),
        fallbackSelection: settings.fallbackModelSelection,
        providers: providersByEnvironment.get(draftThread.environmentId) ?? [],
        settings,
        projectId: draftThread.projectId,
        now: minuteTickMs(nowMinute),
      })
    : null;
  const draftFallback = draftModelResolution?.fallback ? draftModelResolution : null;
  const localDraftThread = draftThread
    ? buildLocalDraftThread(
        threadId,
        draftThread,
        (draftFallback ? draftFallback.selection : draftDefaultModelSelection) ??
          NO_PROVIDER_MODEL_SELECTION,
      )
    : undefined;
  const isServerThread = serverThread !== null;
  // The server opens the first thread before it knows which agent is ready.
  const unchosenAgent =
    serverThread !== null && threadAgentIsUnchosen(serverThread)
      ? (resolveProjectDefaultProviderModelSelection(
          providersByEnvironment.get(serverThread.environmentId) ?? [],
          settings,
          serverThread.projectId,
        ) ?? serverThread.modelSelection)
      : null;
  const activeThread =
    serverThread === null
      ? localDraftThread
      : unchosenAgent === null
        ? serverThread
        : { ...serverThread, modelSelection: unchosenAgent };
  const serverLatestRun =
    serverProjection === null ? null : deriveLatestThreadRun(serverProjection);
  const serverActivityRun =
    serverProjection === null ? null : deriveThreadActivityRun(serverProjection);
  const serverRuntime =
    serverProjection === null ? null : deriveThreadStructureRuntime(serverProjection);
  const runlessWorkStartedAt =
    serverProjection === null ? null : deriveRunlessWorkStartedAt(serverProjection);
  const providerSubagentStatus =
    serverProjection === null ? null : deriveProviderSubagentStatus(serverProjection);
  const isProviderSubagent =
    serverThread !== null && isProviderNativeSubagentThread(serverThread.source);
  const supportsProviderSwitchingViaHandoff = threadSupportsProviderHandoff(serverProjection);
  const activeLatestRun = isServerThread ? serverLatestRun : (activeThread?.latestRun ?? null);
  const activeActivityRun = isServerThread ? serverActivityRun : (activeThread?.latestRun ?? null);
  const activeRuntime = isServerThread ? serverRuntime : (activeThread?.runtime ?? null);
  const hasHeldQueuedRuns = isServerThread && serverProjection?.runs.some(resumeReleases) === true;
  const resumableRunId =
    !isServerThread || serverProjection === null
      ? null
      : deriveResumableRunId(serverProjection, serverRuntime);
  const canResume =
    serverProjection !== null &&
    canResumeThread(serverProjection, resumableRunId, hasHeldQueuedRuns);
  const parentSubagentThreadId =
    activeThread?.lineage.relationshipToParent === "subagent"
      ? activeThread.lineage.parentThreadId
      : null;
  const parentSubagentEnvironmentId = activeThread?.environmentId ?? null;
  const parentSubagentThreadRef = (() => {
    if (parentSubagentEnvironmentId === null || parentSubagentThreadId === null) {
      return null;
    }
    return scopeThreadRef(parentSubagentEnvironmentId, parentSubagentThreadId);
  })();
  const parentSubagentThread = useQuietThreadShell(parentSubagentThreadRef);
  // Workflow threads open with a script; their replacement plan lives on the parent's coordinator row.
  const workflowOpeningParentId =
    serverProjection === null
      ? null
      : workflowOpeningParentThreadId({
          thread: serverProjection.thread,
          messages: serverProjection.messages,
        });
  const workflowOpeningParentProjection = useQuietThreadProjection(
    workflowOpeningParentId === null || parentSubagentEnvironmentId === null
      ? null
      : scopeThreadRef(parentSubagentEnvironmentId, workflowOpeningParentId),
  );
  const workflowOpening =
    serverProjection === null || workflowOpeningParentId === null
      ? null
      : resolveWorkflowOpening({
          thread: serverProjection.thread,
          messages: serverProjection.messages,
          parentSubagents: workflowOpeningParentProjection?.projection.subagents ?? null,
        });
  // A linked environment's agent may have delegated this thread from there.
  const delegatedFrom = activeThread?.delegatedFrom ?? null;
  const delegatedFromEnvironment = useEnvironment(delegatedFrom?.environmentId ?? null);
  const delegatedFromRef =
    delegatedFrom === null
      ? null
      : scopeThreadRef(delegatedFrom.environmentId, delegatedFrom.threadId);
  // The title it had at delegation, until this client sees the parent itself.
  const delegatedFromThread = useQuietThreadShell(delegatedFromRef);
  const sideChatParentRef =
    activeThread?.lineage.sideChat === true && activeThread.lineage.parentThreadId !== null
      ? scopeThreadRef(activeThread.environmentId, activeThread.lineage.parentThreadId)
      : null;
  const sideChatParent = useQuietThreadShell(sideChatParentRef);
  const forkParentThreadId =
    activeThread?.lineage.relationshipToParent === "fork" && !activeThread.lineage.sideChat
      ? activeThread.forkedFrom?.type === "run"
        ? activeThread.forkedFrom.threadId
        : activeThread.lineage.parentThreadId
      : null;
  const forkParentRef =
    forkParentThreadId !== null && activeThread
      ? scopeThreadRef(activeThread.environmentId, forkParentThreadId)
      : null;
  const forkParentThread = useQuietThreadShell(forkParentRef);
  const sideChatSource = useSideChatSource(
    routeThreadRef,
    embedded ? null : (serverThread?.source ?? null),
    embedded,
  );
  const parentThreadLink = (() => {
    if (sideChatParentRef !== null) {
      const title = sideChatParent?.title ?? "Parent thread";
      // Embedded, the parent is the view around it.
      if (embedded) return { title, sideChat: true };
      return {
        title,
        sideChat: true,
        ...(sideChatSource ? { open: sideChatSource.open, actionLabel: sideChatSource.label } : {}),
      };
    }
    if (parentSubagentThreadRef !== null) {
      return {
        title: parentSubagentThread?.title ?? "Parent thread",
        open: (): void => {
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(
              resolveThreadOpenRoute(parentSubagentThreadRef, parentSubagentThread),
            ),
          });
        },
      };
    }
    if (delegatedFrom === null || delegatedFromRef === null) return null;
    const parentRef = delegatedFromRef;
    return {
      title: delegatedFromThread?.title ?? delegatedFrom.title,
      environmentLabel: delegatedFromEnvironment?.label ?? activeThread?.linkOrigin?.label ?? "",
      // Only an environment this client is connected to can open the parent.
      ...(delegatedFromEnvironment === null
        ? {}
        : {
            open: (): void => {
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(parentRef),
              });
            },
          }),
    };
  })();
  const threadError = isServerThread
    ? (localServerError ?? serverRuntime?.lastError ?? null)
    : localDraftError;
  const threadErrorBannerKey = getThreadErrorBannerKey(routeThreadKey, threadError);
  const visibleThreadError = shouldShowThreadErrorBanner(
    routeThreadKey,
    threadError,
    isThreadErrorBannerDismissedForSession(threadErrorBannerKey),
  )
    ? threadError
    : null;
  const [, setThreadErrorBannerDismissTick] = useState(0);
  const threadErrorIsServerRuntimeError =
    localServerError === null && visibleThreadError === serverRuntime?.lastError;
  const defaultRuntimeMode = resolveProjectSettings(settings, activeThread?.projectId ?? null)
    .settings.defaultRuntimeMode;
  const runtimeMode =
    composerRuntimeMode ??
    (isServerThread ? activeThread?.runtimeMode : undefined) ??
    defaultRuntimeMode;
  const isLocalDraftThread = !isServerThread && localDraftThread !== undefined;
  // A pick on a started thread waits for Apply or the next send before the thread holds it.
  const pendingRuntimeMode =
    serverThread && composerRuntimeMode !== null && composerRuntimeMode !== serverThread.runtimeMode
      ? composerRuntimeMode
      : null;
  const { apply: applyRuntimeModeChange, applying: applyingRuntimeModeChange } =
    useApplyThreadRuntimeMode(composerDraftTarget);
  const canCheckoutPullRequestIntoThread = canWriteSourceControl && isLocalDraftThread;
  const activeThreadId = activeThread?.id ?? null;
  // Turn items can lag projection hydration; keep the environment locked through that gap.
  const activeMessageCount = isServerThread
    ? Math.max(committedServerMessageIds.size, serverProjection?.messages.length ?? 0)
    : 0;
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessionsRaw = useKnownTerminalSessions({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessions = (() => {
    if (activeThreadId === null || activeThreadKnownSessionsRaw === null) {
      return [];
    }
    return activeThreadKnownSessionsRaw.filter(
      (session) => session.target.threadId === activeThreadId,
    );
  })();
  const activeServerOrderedTerminalIds = activeThreadKnownSessions.map(
    (session) => session.target.terminalId,
  );
  const activeTerminalLabelsById = (() => {
    const labels = new Map<string, string>();
    for (const session of activeThreadKnownSessions) {
      labels.set(
        session.target.terminalId,
        resolveTerminalSessionLabel(session.target.terminalId, session.state.summary),
      );
    }
    return labels;
  })();
  const activeThreadRef = useActiveThreadRef(activeThread);
  useWorkspaceVisit(
    !embedded && isServerThread ? activeThreadRef : null,
    activeThread?.title ?? "",
  );
  const workspaceSupported = useWorkspaceSupport(activeThreadRef?.environmentId ?? null);
  const detailsDestinations = useThreadDetailsDestinations(activeThreadRef);
  // Views that hold parts of the details card show them; the card keeps the rest.
  const detailsInViews = DETAILS_PARTS.some((part) => detailsDestinations[part]);
  const detailsAllInViews = DETAILS_PARTS.every((part) => detailsDestinations[part]);
  const activeThreadKey = activeThreadRef ? scopedThreadKey(activeThreadRef) : null;
  const activeEnvironmentServerBrowser = useEnvironmentSupportsServerBrowser(
    activeThreadRef?.environmentId ?? null,
  );
  const browserAvailable = isPreviewSupportedInRuntime() || activeEnvironmentServerBrowser;
  const activeThreadShell = serverThread;
  const limitRecoveryRun =
    serverRuntime?.status === "failed" && serverRuntime.lastErrorClass === "usage_limit"
      ? (activeThreadShell?.latestRun ?? null)
      : null;
  // The recovery banner offers Wake now for a snooze it set.
  const limitRecoveryHoldsSnooze = limitRecoveryOwnsSnooze({
    runId: limitRecoveryRun?.runId,
    resetAt: serverRuntime?.usageLimitResetAt,
    recovery: activeThreadShell?.limitRecovery,
    snoozedUntil: activeThreadShell?.snoozedUntil,
  });
  // The timeline already shows these with their own actions, and a banner would cover the message.
  const timelineThreadError =
    (limitRecoveryRun !== null ||
      serverRuntime?.lastErrorCode === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE) &&
    visibleThreadError === serverRuntime?.lastError
      ? null
      : visibleThreadError;

  const [timelineAnchor, setTimelineAnchor] = useState<{
    readonly threadKey: string | null;
    readonly messageId: MessageId | null;
  }>({ threadKey: activeThreadKey, messageId: null });
  if (timelineAnchor.threadKey !== activeThreadKey) {
    setTimelineAnchor({ threadKey: activeThreadKey, messageId: null });
  }
  const timelineAnchorMessageId = timelineAnchor.messageId;
  // LegendList never recomputes anchored end-space geometry, leaving phantom scroll range after content fits.
  const anchorRunSettled = (() => {
    if (timelineAnchorMessageId === null) return false;
    const anchorRun = serverProjection?.runs.find(
      (run) => run.userMessageId === timelineAnchorMessageId,
    );
    if (anchorRun === undefined) return false;
    return (
      anchorRun.status !== "preparing" &&
      anchorRun.status !== "queued" &&
      anchorRun.status !== "starting" &&
      anchorRun.status !== "running" &&
      anchorRun.status !== "waiting"
    );
  })();
  if (anchorRunSettled) {
    setTimelineAnchor({ threadKey: activeThreadKey, messageId: null });
  }
  const activeRightPanelKind = useRightPanelStore((state) =>
    selectActiveRightPanel(state.byThreadKey, activeThreadRef),
  );
  const diffOpen = activeRightPanelKind === "diff";
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, activeThreadRef),
  );
  const environmentSettings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const questionSurfacesToClose = questionSurfaceIdsToClose(
    rightPanelState.surfaces,
    environmentSettings?.waitingCardsEnabled ?? null,
  ).join("\n");
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- closes persisted Questions tabs once the server setting that allows them reads off
  useEffect(() => {
    if (activeThreadRef === null || questionSurfacesToClose === "") return;
    for (const id of questionSurfacesToClose.split("\n"))
      useRightPanelStore.getState().closeSurface(activeThreadRef, id);
  }, [activeThreadRef, questionSurfacesToClose]);
  const tiledWorkspace = !embedded && relatedWorkspace === null;
  const activeRightPanelSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, activeThreadRef),
  );
  const activePreviewState = useThreadPreviewState(activeThreadRef);
  const activePreviewServerEpoch = activePreviewState.serverEpoch;
  const resolvePreviewRuntimeTabId = activeThreadRef
    ? (tabId: string) => previewRuntimeTabId(activeThreadRef, activePreviewServerEpoch, tabId)
    : undefined;
  const activePreviewMiniPlayer = usePreviewMiniPlayerStore((state) =>
    selectThreadPreviewMiniPlayer(state.byThreadKey, activeThreadRef),
  );
  const panelTerminalIds = new Set(
    rightPanelState.surfaces.flatMap((surface) =>
      surface.kind === "terminal" ? [surface.resourceId] : [],
    ),
  );
  const canReuseTerminal = activeThreadKnownSessionsRaw !== null;
  const previewPanelOpen = activeRightPanelKind === "preview" && browserAvailable;
  const rightPanelOpen = rightPanelState.isOpen;
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  const previewMiniPlayerVisible = shouldRenderPreviewMiniPlayer(
    activePreviewMiniPlayer?.source ?? null,
    activeRightPanelSurface,
  );
  const [threadPanelPopoverHandle] = useState(PopoverCreateHandle);
  const [chatCanvasStore] = useState(createChatCanvasStore);

  const latestRunSettled = isLatestRunSettled(activeLatestRun, activeRuntime);
  const activeThreadEnvironmentId = activeThread?.environmentId;
  const activeThreadProjectId = activeThread?.projectId;
  const activeProjectRef =
    activeThreadEnvironmentId !== undefined && activeThreadProjectId !== undefined
      ? scopeProjectRef(activeThreadEnvironmentId, activeThreadProjectId)
      : null;
  const activeProject = useProject(activeProjectRef);
  const activeProjectSettings = resolveProjectSettings(
    settings,
    activeProject?.id ?? null,
    activeProject ?? undefined,
  );
  const activeProjectScripts = activeProject ? resolveProjectScripts(settings, activeProject) : [];
  const expiredLinkBanner = useExpiredLinkBanner(environmentId);
  const { projectCloneBannerItem, projectCloneSendBlockReason } =
    useProjectCloneBanner(activeProjectRef);
  const activeProjectDefaultModelSelection =
    !isServerThread && draftFallback
      ? draftFallback.selection
      : activeProjectSettings.settings.defaultModelSelection;
  const handleNewThreadInActiveProject = () => {
    startNewThreadForProject(activeProjectRef, handleNewThread);
  };
  const handleNewThreadInActiveProjectStable = useStableCallback(handleNewThreadInActiveProject);
  const projectGroupingSettings = selectProjectGroupingSettings(settings);
  const activeDraftLogicalProjectKey =
    !isServerThread && activeProject
      ? deriveLogicalProjectKeyFromSettings(activeProject, projectGroupingSettings)
      : undefined;
  const handleOpenDraftProjectSettings = () => {
    if (!activeDraftLogicalProjectKey) return;
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey: activeDraftLogicalProjectKey },
    });
  };
  const handleOpenDraftProjectSettingsStable = useStableCallback(handleOpenDraftProjectSettings);
  const activeEnvironmentBootstrapComplete = useEnvironmentShellHasSnapshot(
    activeThread?.environmentId ?? null,
  );
  const activeProjectKey = activeProject
    ? `${activeProject.environmentId}:${activeProject.workspaceRoot}`
    : null;
  const [pendingFileSurfaceIdsByProject, setPendingFileSurfaceIdsByProject] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(() => new Map());
  const pendingFileSurfaceIds = activeProjectKey
    ? (pendingFileSurfaceIdsByProject.get(activeProjectKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS)
    : EMPTY_PENDING_FILE_SURFACE_IDS;
  const handleFilePendingChange = (relativePath: string, pending: boolean) => {
    if (!activeProjectKey) return;
    setPendingFileSurfaceIdsByProject((currentByProject) => {
      const current = currentByProject.get(activeProjectKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS;
      const surfaceId = `file:${relativePath}`;
      if (current.has(surfaceId) === pending) return currentByProject;
      const next = new Set(current);
      if (pending) next.add(surfaceId);
      else next.delete(surfaceId);
      const nextByProject = new Map(currentByProject);
      if (next.size === 0) nextByProject.delete(activeProjectKey);
      else nextByProject.set(activeProjectKey, next);
      return nextByProject;
    });
  };
  const handleFilePendingChangeStable = useStableCallback(handleFilePendingChange);
  const configuredPreviewUrls = getConfiguredPreviewUrls(activeProjectScripts);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- drops file surfaces from the right panel store once bootstrap shows the thread has no workspace
  useEffect(() => {
    if (!activeThreadRef || !activeEnvironmentBootstrapComplete) return;
    useRightPanelStore.getState().reconcileFileSurfaces(activeThreadRef, activeProject !== null);
  }, [activeEnvironmentBootstrapComplete, activeProject, activeThreadRef]);

  const activeEnvironment =
    activeThread == null ? null : (environmentById.get(activeThread.environmentId) ?? null);
  const activeEnvironmentUnavailable =
    activeEnvironment !== null && activeEnvironment.connection.phase !== "connected";
  const activeEnvironmentUnavailableLabel = activeEnvironment?.label ?? null;
  const activeEnvironmentUnavailableState = (() => {
    if (!activeEnvironmentUnavailable || !activeEnvironmentUnavailableLabel || !activeEnvironment) {
      return null;
    }

    return {
      environmentId: activeEnvironment.environmentId,
      label: activeEnvironmentUnavailableLabel,
      connection: activeEnvironment.connection,
    };
  })() as EnvironmentUnavailableState | null;
  const activeProjectIsScratch =
    activeProject !== null &&
    isScratchProject(
      activeProject,
      environmentById.get(activeProject.environmentId)?.serverConfig ?? null,
    );
  const logicalProjectEnvironments = useLogicalProjectEnvironments(
    activeProject,
    activeProjectIsScratch && draftId !== null,
  );
  const hasMultipleEnvironments = logicalProjectEnvironments.length > 1;
  const canAutoBalanceEnvironments = hasMultipleEnvironments && !activeProjectIsScratch;

  const pullRequestLinking = usePullRequestLinking(environmentId);
  // Best effort: the thread already exists, so a failed link is only logged.
  const linkCheckoutPullRequest = useStableCallback((threadRef: ScopedThreadRef, url: string) => {
    pullRequestLinking.changeLink(threadRef, url, true).catch((error: unknown) => {
      console.warn("Failed to link the checked-out pull request to its thread.", error);
    });
  });
  const { handlePreparedPullRequestThreadStable, openPullRequestDialogStable } =
    usePullRequestDraftThread({
      routeKind,
      draftId,
      settings,
      projectGroupingSettings,
      activeProject,
      activeThreadKey,
      isServerThread,
      canCheckoutPullRequestIntoThread,
    });
  const serverConfig = activeThread
    ? (activeEnvironment?.serverConfig ?? null)
    : (primaryEnvironment?.serverConfig ?? null);
  const providerEnvironmentId = (activeThread ? activeEnvironment : primaryEnvironment)
    ?.environmentId;
  const gitCwd = activeProject
    ? projectScriptCwd({
        project: { cwd: activeProject.workspaceRoot },
        worktreePath: activeThread?.worktreePath ?? null,
      })
    : null;
  const providerStatuses = resolveProvidersForCwd(
    (providerEnvironmentId === undefined
      ? undefined
      : providersByEnvironment.get(providerEnvironmentId)) ?? EMPTY_PROVIDERS,
    gitCwd,
  );
  const composerModelSelectionApplies = draftModelSelectionApplies(
    { modelSelectionExplicit: composerModelSelectionExplicit },
    threadHasStarted(activeThread),
  );
  const selectedProviderByThreadId = composerModelSelectionApplies ? composerActiveProvider : null;
  const threadProvider =
    activeThread?.modelSelection.instanceId ??
    activeProjectDefaultModelSelection?.instanceId ??
    null;
  const lockedProvider = deriveLockedProvider({
    thread: activeThread,
    selectedProvider: selectedProviderByThreadId,
    threadProvider,
    providers: providerStatuses,
  });
  const modelPickerLockedProvider = supportsProviderSwitchingViaHandoff ? null : lockedProvider;
  const pullRequestsCapabilityKnown = serverConfig !== null;
  const supportsPullRequests = serverConfig !== null;
  const attachmentEnvironmentConfig = environmentById.get(environmentId)?.serverConfig ?? null;
  const attachmentUploadsCapabilityKnown = attachmentEnvironmentConfig !== null;
  const supportsQuestionAttachments = attachmentEnvironmentConfig !== null;
  const supportsAttachmentUploads = attachmentEnvironmentConfig !== null;
  const advertisedFileAttachmentBytes =
    attachmentEnvironmentConfig?.environment.capabilities.fileAttachments?.maxUploadBytes ?? null;
  const maxFileAttachmentBytes =
    advertisedFileAttachmentBytes === null
      ? null
      : clampFileAttachmentUploadBytes(advertisedFileAttachmentBytes);
  const envLocked =
    Boolean(activeThread) &&
    isThreadEnvironmentLocked({
      messageCount: activeMessageCount,
      hasRuntime: activeRuntime !== null,
      activeProviderThreadId: serverThread?.activeProviderThreadId ?? null,
    });
  // onEnvironmentChange only retargets an unsent draft. envLocked alone does not
  // rule out a started thread: one whose machine is offline never loads its
  // messages, so it would otherwise be offered a machine picker that does nothing.
  const canChangeEnvironment =
    hasMultipleEnvironments && !envLocked && draftId !== null && !draftThread?.promotedTo;

  const loadBalancingSettings = useClientSettings((settings) => ({
    loadBalancingEnabled: settings.loadBalancingEnabled,
    loadBalancingWeights: settings.loadBalancingWeights,
  }));
  const automaticEnvironment = Boolean(
    clientSettingsHydrated &&
    draftId &&
    !envLocked &&
    canAutoBalanceEnvironments &&
    loadBalancingSettings.loadBalancingEnabled &&
    draftThread?.environmentSelection !== "manual" &&
    (!composerHasAttachments || Boolean(draftThread?.loadBalancedEnvironmentId)) &&
    (!draftThread?.branch || draftThread.environmentSelection === "auto") &&
    !draftThread?.worktreePath,
  );
  const autoUpdateEnvironments = automaticEnvironment
    ? logicalProjectEnvironments.flatMap(({ environmentId }) => {
        const environment = environmentById.get(environmentId);
        return environment ? [environment] : [];
      })
    : EMPTY_AUTO_UPDATE_ENVIRONMENTS;
  const threadWaiting = useThreadWaiting({
    threadRef: isServerThread ? activeThreadRef : null,
    environmentId,
    // Absent until the thread's first waiting item, so other threads never fetch their workspace.
    enabled: settings.waitingCardsEnabled && activeThreadShell?.waitingCounts !== undefined,
    waiting: activeThreadShell?.waiting,
    waitingCounts: activeThreadShell?.waitingCounts,
    waitingAnswers: activeThreadShell?.waitingAnswers,
    refreshKey: `${waitingRefreshKey(activeThreadShell?.waiting)}:${activeThreadShell?.latestRun?.runId}:${activeThreadShell?.latestRun?.status}`,
  });
  const systemComposerBannerItems = useSystemComposerBanners({
    activeEnvironment,
    activeEnvironmentUnavailable,
    activeEnvironmentUnavailableState,
    activeThreadEnvironmentId: activeThread?.environmentId ?? null,
    serverConfig,
    hasMultipleRegisteredEnvironments: environments.length > 1,
    automaticEnvironment,
    autoUpdateEnvironments,
  });
  const providerInstanceEntries = providerInstanceEntriesFor(
    providerStatuses,
    settings,
    activeProject?.id ?? null,
  );
  const activeThreadModelInstanceId = activeThread?.modelSelection.instanceId;
  const { selectedProviderEntry, requestedDriverKind } = resolveComposerProviderSelection({
    entries: providerInstanceEntries,
    candidateInstanceIds: [
      selectedProviderByThreadId,
      activeRuntime?.providerInstanceId,
      activeThreadModelInstanceId,
      activeProjectDefaultModelSelection?.instanceId,
    ],
    lockedProvider,
    lockedInstanceId: activeRuntime?.providerInstanceId ?? activeThreadModelInstanceId,
  });
  const selectedProvider = selectedProviderEntry?.driverKind ?? requestedDriverKind;
  const activeProviderInstanceId = selectedProviderEntry?.instanceId ?? null;
  const activeProviderStatus = selectedProviderEntry?.snapshot ?? null;
  const conversationProviderStatus =
    providerStatuses.find((status) => status.instanceId === activeRuntime?.providerInstanceId) ??
    activeProviderStatus;
  const supportsConversationRollback =
    canOperateThread &&
    conversationProviderStatus !== null &&
    conversationProviderStatus.supportsConversationRollback !== false;
  const phase = derivePhase(activeRuntime);
  const serverThreadId = serverThread?.id;
  const serverThreadEnvironmentId = serverThread?.environmentId;
  const setThreadError = makeThreadErrorSetter({
    routeThreadRef,
    routeThreadKey,
    draftId,
    serverThreadRef:
      serverThreadId !== undefined && serverThreadEnvironmentId !== undefined
        ? { threadId: serverThreadId, environmentId: serverThreadEnvironmentId }
        : null,
    setLocalServerErrorsByThreadKey,
    setLocalDraftErrorsByDraftId,
  });
  const {
    pendingApprovals,
    approvalCards,
    pendingUserInputs,
    activePendingApproval,
    activePendingUserInput,
    activePendingIsResponding,
    respondingRequestIds,
    onRespondToApproval: onRespondToApprovalStable,
    onDismissUserInput: onDismissUserInputStable,
    onSelectActivePendingUserInputOption: onSelectActivePendingUserInputOptionStable,
    onChangeActivePendingUserInputCustomAnswer,
    onAdvanceActivePendingUserInput,
    onAdvanceActivePendingUserInputStable,
    onPreviousActivePendingUserInputQuestion: onPreviousActivePendingUserInputQuestionStable,
  } = usePendingThreadRequests({
    environmentId,
    activeThreadId,
    serverProjection,
    supportsQuestionAttachments,
    composerDraftTarget,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError,
  });
  const [heldApprovalRequestIds, setHeldApprovalRequestIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const onHeldRequestIdsChange = useStableCallback((requestIds: ReadonlySet<string>) => {
    setHeldApprovalRequestIds((current) => (shallow(current, requestIds) ? current : requestIds));
  });
  // An approval or question the composer shows in place of its input, as it decides them.
  const composerRequestOpen =
    (activePendingApproval !== null &&
      !heldApprovalRequestIds.has(activePendingApproval.requestId)) ||
    (pendingUserInputs[0] !== undefined &&
      !heldApprovalRequestIds.has(pendingUserInputs[0].requestId));
  // Answering an approval or question on any client resumes quota spending, so include it in the key.
  const usageLimitsKey =
    activeProviderInstanceId === null || (isServerThread && activeThread === undefined)
      ? null
      : [
          routeThreadKey,
          activeProviderInstanceId,
          activeThread?.latestRun?.runId ?? "",
          activePendingApproval?.requestId ?? activePendingUserInput?.requestId ?? "",
        ].join(":");
  const {
    banner: usageLimitsBanner,
    offered: usageLimitsOffered,
    open: openUsageLimits,
    clearFor: clearUsageLimitsFor,
  } = useUsageLimitsPanel({
    environmentId,
    threadKey: routeThreadKey,
    panelKey: usageLimitsKey,
    providerInstanceId: activeProviderInstanceId,
    providerDriver: activeProviderStatus?.driver ?? null,
    providers: providerStatuses,
    sources: serverConfig?.usageLimitSources ?? EMPTY_USAGE_LIMIT_SOURCES,
  });
  const {
    beginLocalDispatch,
    resetLocalDispatch,
    localDispatchStartedAt,
    isPreparingWorktree: isLocallyPreparingWorktree,
    isSendBusy,
    backgroundSubmissionPending,
  } = useLocalDispatchState({
    environmentId,
    activeThread,
    activeLatestRun,
    latestUserMessageId:
      serverProjection?.messages.findLast((message) => message.role === "user")?.id ?? null,
    messages: serverProjection?.messages ?? null,
    phase,
    activePendingApproval: activePendingApproval?.requestId ?? null,
    activePendingUserInput: activePendingUserInput?.requestId ?? null,
    threadError,
  });
  const optimisticCompactionMessage = optimisticUserMessages.at(-1);
  const latestServerUserItem = serverVisibleTurnItems.findLast(
    (row) => row.item.type === "user_message",
  )?.item;
  const compactRequestIsActive =
    (isSendBusy &&
      optimisticCompactionMessage !== undefined &&
      isCompactCommandMessage(optimisticCompactionMessage)) ||
    (latestServerUserItem?.type === "user_message" &&
      latestServerUserItem.text.trim().toLowerCase() === "/compact" &&
      latestServerUserItem.attachments.length === 0 &&
      latestServerUserItem.runId === activeActivityRun?.runId &&
      !isLatestRunSettled(activeActivityRun, activeRuntime));
  const compactionSettled = serverVisibleTurnItems.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.runId === activeActivityRun?.runId &&
      (item.status === "completed" ||
        item.status === "failed" ||
        item.status === "interrupted" ||
        item.status === "cancelled"),
  );
  const compactionRunning = serverVisibleTurnItems.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.runId !== null &&
      item.runId === activeRuntime?.activeRunId &&
      item.status === "running",
  );
  const compactCommandIsActive = compactRequestIsActive && !compactionSettled;
  const isCompacting =
    (isSendBusy || phase === "connecting" || phase === "running") &&
    (compactionRunning || compactCommandIsActive);
  const compactionBlocksSteer = compactionBlocksSteering({
    compactCommandIsActive,
    compactionRunning,
    steersDuringCompaction: threadSteersDuringCompaction(serverProjection),
    run: serverProjection?.runs.find((run) => run.id === activeRuntime?.activeRunId),
    messages: serverProjection?.messages,
  });
  const activeRunForFollowUp =
    serverProjection?.runs.find((run) => run.id === activeRuntime?.activeRunId) ??
    (serverProjection ? resolveActiveThreadRun(serverProjection) : null);
  const activeFollowUpProviderInstanceId =
    activeRunForFollowUp?.modelSelection.instanceId ??
    activeThread?.modelSelection.instanceId ??
    null;
  const resolvedFollowUpBehavior = resolveFollowUpBehavior({
    defaultBehavior: settings.followUpBehavior,
    byProvider: settings.followUpBehaviorByProvider,
    providerInstanceId: activeFollowUpProviderInstanceId,
    supportsActiveSteering:
      threadSupportsActiveSteering(serverProjection) ??
      (activeFollowUpProviderInstanceId !== null
        ? providerStatuses.find(
            (provider) => provider.instanceId === activeFollowUpProviderInstanceId,
          )?.supportsActiveSteering
        : undefined),
  });
  const isWorking = deriveTimelineWorking({
    phase,
    isSendBusy,
    isCompacting,
    runlessWorkStartedAt,
  });
  const activeContextWindow = deriveLatestContextWindowSnapshot(
    serverVisibleTurnItems ?? [],
    activeThreadLiveTokenUsage,
    activeProviderThread,
  );
  const activeContextBreakdown = latestProviderTurnContextBreakdown(
    serverProjection?.providerTurns ?? [],
    activeProviderThread,
  );
  const activeThreadApiCost = useThreadApiCost({
    environmentId: activeThread?.environmentId ?? environmentId,
    threadId: isServerThread ? (activeThread?.id ?? null) : null,
    providerInstanceId: activeProviderInstanceId,
    providers: providerStatuses,
    settledAt: isWorking ? undefined : (activeContextWindow?.updatedAt ?? null),
  });
  const pendingBackgroundTasks = deriveThreadPendingBackgroundTasks(serverProjection);
  const activeWorkStartedAt =
    deriveActiveWorkStartedAt(activeActivityRun, activeRuntime, localDispatchStartedAt) ??
    runlessWorkStartedAt;
  const activeRunPreparing = activeActivityRun?.status === "preparing";
  const sendQueuesBehindSetup =
    isServerThread && (activeRunPreparing || activeActivityRun?.status === "starting");
  const [setupQueueSendThreadKey, setSetupQueueSendThreadKey] = useState<string | null>(null);
  const downloadFileAttachment = async (attachment: ChatFileAttachment) => {
    const connection = readPreparedConnection(environmentId);
    if (!connection) {
      toastManager.add({ type: "error", title: "The environment is not connected." });
      return;
    }

    try {
      const url = await resolveFileAttachmentUrl({
        attachment,
        environmentId,
        httpBaseUrl: connection.httpBaseUrl,
        createAssetUrl: createAttachmentAssetUrl,
      });
      await downloadSignedAsset(url, attachment.name);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not download " + attachment.name,
        description: error instanceof Error ? error.message : "The attachment is unavailable.",
      });
    }
  };
  const downloadFileAttachmentStable = useStableCallback(downloadFileAttachment);
  const openFileAttachment = (attachment: ChatFileAttachment) => {
    if (activeThreadRef) {
      useRightPanelStore
        .getState()
        .openAttachment(activeThreadRef, attachment, getClientSettings().linkTileDestination);
      return;
    }
  };
  const openFileAttachmentStable = useStableCallback(openFileAttachment);
  const { timelineAttachmentUrlById } = useAttachmentPreviewHandoff({
    environmentId,
    threadId,
    serverVisibleTurnItems,
    handoff: optimisticState.handoff,
    blobPreviews: optimisticBlobPreviews,
    setOptimisticUserMessages: setHeldOptimisticUserMessages,
  });
  const anchoredTimelineMessages = feedbackSubmissions.flatMap((submission) =>
    submission.status === "interrupted"
      ? []
      : [
          { ...codexFeedbackMessage(submission), runId: null },
          { ...codexFeedbackMessage(submission, "assistant"), runId: null },
        ],
  );
  const questionDismissals = settings.waitingCardsEnabled
    ? deriveQuestionDismissals(serverProjection?.thread.waiting)
    : EMPTY_QUESTION_DISMISSALS;
  const timelineEntriesInput = {
    environmentId,
    waitingCards: settings.waitingCardsEnabled,
    optimisticMessages: optimisticUserMessages,
    anchoredMessages: anchoredTimelineMessages,
    attachmentUrlById: timelineAttachmentUrlById,
    ...(serverProjection === null
      ? {}
      : {
          attempts: serverProjection.attempts,
          nodes: serverProjection.nodes,
          plans: serverProjection.plans,
          runs: serverProjection.runs,
        }),
  };
  // The structure has no assistant or reasoning text, so those rows stay out of
  // ChatView's own entries (anchoring, rewind, prompt history); ThreadTimeline
  // renders every row from the live turn items.
  const serverTimelineRows = serverVisibleTurnItems.filter(isCompleteTurnItemRow);
  const hasStreamedTimelineRows =
    isServerThread && serverTimelineRows.length !== serverVisibleTurnItems.length;
  const serverTimelineEntries = useIncrementalTimelineEntries(activeThreadKey, {
    ...timelineEntriesInput,
    visibleTurnItems: serverTimelineRows,
  });
  const draftTimelineEntries = optimisticUserMessages.map(
    (message) =>
      ({
        id: message.id,
        kind: "message",
        createdAt: message.createdAt,
        message,
      }) as const,
  );
  const timelineEntries = isServerThread ? serverTimelineEntries : draftTimelineEntries;
  const timelineMessages = timelineEntries.flatMap((entry) =>
    entry.kind === "message" ? [entry.message] : [],
  );
  const timelineEmpty = timelineEntries.length === 0 && !hasStreamedTimelineRows;
  const displayedTimelineKey = activeThreadKey ?? routeThreadKey;
  const besideScrollPositionKey =
    relatedWorkspace === null
      ? undefined
      : JSON.stringify([scopedThreadKey(relatedWorkspace), displayedTimelineKey]);
  const displayedThreadRef = parseScopedThreadKey(displayedTimelineKey);
  const canReadTurns = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const sideChatShells = useSideChatShells(isServerThread ? displayedThreadRef : null);
  const inlineSideChatFamilies = useInlineSideChatFamilies(
    isServerThread && !inlineSideChat ? displayedThreadRef : null,
  );
  const contextArchives = sideChatShells.flatMap((shell) =>
    shell.lineage.contextArchive
      ? [
          {
            ...shell.lineage.contextArchive,
            threadId: shell.id,
            createdAt: DateTime.formatIso(shell.createdAt),
          },
        ]
      : [],
  );
  const sideChatRefreshAvailable =
    isServerThread &&
    canOperateThread &&
    serverConfig?.environment.capabilities.sideChatContextRefresh === true &&
    (activeThread?.lineage.sideChat === true || sideChatShells.length > 0);
  const branchRunIds = new Set(
    sideChatShells.flatMap((shell) =>
      shell.lineage.sideChatAnchor === undefined &&
      shell.forkedFrom?.type === "run" &&
      shell.forkedFrom.threadId === displayedThreadRef?.threadId
        ? [shell.forkedFrom.runId]
        : [],
    ),
  );
  const branchOriginMessageIds = new Set(
    serverProjection?.runs.flatMap((run) => (branchRunIds.has(run.id) ? [run.userMessageId] : [])),
  );
  const inlineSideChatMarkers = inlineSideChatFamilies.flatMap(({ branch, members }) => {
    const anchor = branch.lineage.sideChatAnchor;
    if (!anchor) return [];
    const sourceRunId = branch.forkedFrom?.type === "run" ? branch.forkedFrom.runId : null;
    const sourceUserMessageId = serverProjection?.runs.find(
      (run) => run.id === sourceRunId,
    )?.userMessageId;
    return members.map((member) => ({
      threadId: member.id,
      title: member.title,
      sourceMessageId: anchor.messageId,
      sourceUserMessageId,
    }));
  });
  const userTurnsRef = isServerThread && canReadTurns ? displayedThreadRef : null;
  const userTurns = useEnvironmentQuery(
    userTurnsRef === null
      ? null
      : threadUserTurnsGet({
          environmentId: userTurnsRef.environmentId,
          input: { threadId: userTurnsRef.threadId },
        }),
  ).data?.turns;
  // Stable, so the timeline's cached rail never holds an earlier render and its thread structures.
  const revealBookmark = useStableCallback((bookmark: MessageFollowUp) => {
    if (displayedThreadRef === null) return;
    void navigate(bookmarkInPlaceNavigation(displayedThreadRef.environmentId, bookmark));
  });
  const revealUserTurn = (messageId: MessageId) => {
    if (userTurnsRef === null) return;
    const { hash, state } = messageRevealNavigation(
      userTurnsRef.environmentId,
      userTurnsRef.threadId,
      messageId,
    );
    void navigate({ to: ".", hash, state, resetScroll: false });
  };
  const {
    worktreeSetup,
    isPreparingWorktree,
    blocksSend: worktreeSetupBlocksSend,
    retryableRunIds: retryableWorkspacePreparationRunIds,
    begin: beginWorktreeSetup,
    cancel: cancelWorktreeSetup,
    retryPreparation: onRetryWorkspacePreparationStable,
    openSetupTerminal: onOpenWorktreeSetupTerminal,
  } = useWorktreeSetup({
    routeThreadRef,
    ownerKey: draftId ?? routeThreadKey,
    activeThread,
    threadRef: activeThreadRef,
    serverProjection,
    activityRun: activeActivityRun,
    localPreparing: isLocallyPreparingWorktree,
    sendQueuesBehindSetup,
    // Include optimistic sends to retire the row before the server echo.
    followUpSent: timelineMessages.filter((message) => message.role === "user").length > 1,
  });
  const onCancelWorktreeSetupStable = useStableCallback(() => void cancelWorktreeSetup());
  const [dockedDraftHeroThreadKey, setDockedDraftHeroThreadKey] = useState<string | null>(null);
  const draftHeroDockRequested =
    activeThreadKey !== null && dockedDraftHeroThreadKey === activeThreadKey;
  const isDraftHeroState = resolveDraftHeroState({
    isLocalDraftThread,
    hasTimelineEntries: !timelineEmpty,
    isWorking,
    draftHeroDockRequested,
    backgroundSubmissionPending,
    hasWorktreeSetupCard: worktreeSetup !== null,
  });
  const {
    transitionGroupRef: draftHeroTransitionGroupRef,
    composerAnchorRef: draftHeroComposerAnchorRef,
    captureComposerRect: captureDraftHeroComposerRect,
  } = useDraftHeroLayoutTransition(
    isDraftHeroState,
    panelAnimationsActive,
    panelAnimationDurationMs,
  );
  const turnDiffSummaries = useThreadCheckpointSummaries(routeThreadDetailRef);
  const availableRevertTurnCounts = deriveAvailableRevertTurnCounts(serverProjection);
  // A paged history window cannot identify the first loaded run as the thread start.
  const threadStartCheckpointAvailable =
    !serverThreadHistory.hasMoreHistory &&
    findRevertCheckpoint(serverProjection?.checkpoints ?? [], 0) !== undefined;

  const workspaceMutationId = deriveWorkspaceMutationId(
    serverVisibleTurnItems,
    turnDiffSummaries.at(-1)?.completedAt ?? null,
  );

  const gitStatusCwd = activeThread?.worktreePath ?? gitCwd;
  const gitStatusAtom =
    gitStatusCwd === null
      ? null
      : vcsEnvironment.status({
          environmentId,
          input: { cwd: gitStatusCwd },
        });
  const gitStatusQuery = {
    data: useAtomValue(gitStatusAtom ? chatGitStatusAtom(gitStatusAtom) : NO_CHAT_GIT_STATUS_ATOM),
    refresh: useEnvironmentQueryRefresh(gitStatusAtom).refresh,
  };
  useWorkspaceMutationRefresh({
    enabled: gitStatusCwd !== null,
    mutationId: workspaceMutationId,
    refresh: gitStatusQuery.refresh,
    resourceKey: `git-status:${activeThreadKey ?? ""}:${gitStatusCwd ?? ""}`,
  });
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const backgroundThread = use(BackgroundThreadContext);
  const scriptKeybindings =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.keybindings ??
    DEFAULT_RESOLVED_KEYBINDINGS;
  const openInEnvironmentId = activeThread?.environmentId ?? environmentId;
  const availableEditors =
    useAtomValue(serverEnvironment.configValueAtom(openInEnvironmentId))?.availableEditors ?? [];
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const remoteOpenState = useRemoteOpenState(openInEnvironmentId);
  const showOpenInPicker = shouldShowOpenInPicker({
    activeProjectName: activeProject?.title,
    activeThreadEnvironmentId: openInEnvironmentId,
    primaryEnvironmentId: primaryEnvironment?.environmentId ?? null,
    hostEnvironmentId,
    remoteOpenMode: remoteOpenState.mode,
  });
  useOpenFavoriteEditorShortcut({
    enabled: showOpenInPicker && !backgroundThread,
    environmentId: openInEnvironmentId,
    keybindings,
    availableEditors,
    openInCwd: gitCwd,
  });
  const manualCompactionProviderAvailable = hasAvailableCompactionProvider({
    providers: providerInstanceEntries,
    driverKind: selectedProvider,
    instanceId: activeProviderInstanceId,
    lockedInstanceId: lockedProvider
      ? (activeRuntime?.providerInstanceId ?? activeThread?.modelSelection.instanceId ?? null)
      : null,
  });
  const [dismissedFallbackWindow, setDismissedFallbackWindow] = useLocalStorage(
    `weave:fallback-notice-dismissed:${environmentId}`,
    null,
    DismissedFallbackWindowSchema,
  );
  const providerStatusDismissalKey = getProviderStatusDismissalKey(
    providerEnvironmentId,
    activeProviderStatus,
  );
  const providerStatusDismissed = useProviderStatusBannerDismissed(providerStatusDismissalKey);
  const visibleProviderStatus = shouldShowProviderStatusBanner(
    activeProviderStatus,
    providerStatusDismissed,
  )
    ? activeProviderStatus
    : null;
  const hasTimelineTopBanner = Boolean(timelineThreadError) || visibleProviderStatus !== null;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const activeThreadWorktreePath = activeThread?.worktreePath ?? null;
  const activeWorkspaceRoot = activeThreadWorktreePath ?? activeProjectCwd ?? undefined;
  const moveTerminalToDropdown = useMoveToDropdownMenu(activeThreadRef);
  const activeTerminalLaunchContext =
    terminalUiLaunchContext?.threadId === activeThreadId ? terminalUiLaunchContext : null;
  const liveIsGitRepo = gitStatusQuery.data?.isRepo;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- records live git repo status in the session cache read while the status query is unavailable
  useEffect(() => {
    if (gitStatusCwd !== null && liveIsGitRepo !== undefined) {
      rememberCheckoutIsRepo(environmentId, gitStatusCwd, liveIsGitRepo);
    }
  }, [environmentId, gitStatusCwd, liveIsGitRepo]);
  const isGitRepo = liveIsGitRepo ?? recallCheckoutIsRepo(environmentId, gitStatusCwd) ?? true;
  // Provider-native subagents cannot take messages; approvals and questions go to the top-level parent.
  const showProviderSubagentBar = isProviderSubagent;
  const composerMounted = !showProviderSubagentBar;
  const dockedToolClearanceRef = useDockedToolClearanceRef();
  const providerSubagentModels = selectedProviderEntry?.models ?? EMPTY_PROVIDER_MODELS;
  // Providers can report dated model ids or aliases.
  const providerSubagentModelSlug = selectedProviderEntry
    ? resolveSelectableModel(
        selectedProviderEntry.driverKind,
        activeThread?.modelSelection.model,
        providerSubagentModels,
      )
    : null;
  const providerSubagentCatalogModel = providerSubagentModels.find(
    (model) => model.slug === providerSubagentModelSlug,
  );
  const providerSubagentModelLabel = providerSubagentCatalogModel
    ? getTriggerDisplayModelName(providerSubagentCatalogModel, selectedProviderEntry?.driverKind)
    : formatModelSlugName(activeThread?.modelSelection.model ?? "");
  const providerSubagentEffortLabel =
    activeThread === undefined
      ? null
      : formatModelSelectionEffort(
          activeThread.modelSelection,
          providerSubagentModels,
          reportedModelSelection,
        );
  // The where-line reads the same before and after the first message.
  const showComposerContextStrip = !embedded && activeProject !== null && !showProviderSubagentBar;

  const {
    needsLoadBalancing,
    loadBalancing,
    refreshBeforeSend,
    onAutoEnvironmentStable,
    autoEnvironmentLabel,
    isEnvironmentChanging,
    readPendingEnvironmentChange,
    onEnvironmentChangeStable,
  } = useDraftEnvironmentRouting({
    draftId,
    draftThread,
    envLocked,
    automaticEnvironment,
    logicalProjectEnvironments,
    environmentById,
    providersByEnvironment,
    loadBalancingSettings,
    referencedThreadContexts,
    activeProviderInstanceId,
    selectedProvider,
    composerHasAttachments,
    activeProjectKey,
    activeProjectIsScratch,
    projectGroupingSettings,
    sendInFlightRef,
  });

  const { focusComposer: focusComposerStable, scheduleComposerFocus: scheduleComposerFocusStable } =
    useComposerFocus(composerRef);
  const hasInterruptibleRun = deriveCanInterruptRunningThread(
    activeThread !== undefined,
    activeRuntime,
  );
  const pendingTurnAtom = pendingTurnSubmissionAtom(routeThreadKey);
  const pendingTurn = useAtomValue(pendingTurnAtom);
  const submissionAcknowledged =
    pendingTurn?.acceptedMessageId != null &&
    serverProjection?.messages.some((message) => message.id === pendingTurn.acceptedMessageId);
  const canStopSubmission = pendingTurn !== null && !submissionAcknowledged;
  const canInterruptRunningThread = canOperateThread && (hasInterruptibleRun || canStopSubmission);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- retires the submission once its persisted message reaches the thread
  useEffect(() => {
    if (!submissionAcknowledged) return;
    if (appAtomRegistry.get(pendingTurnAtom) === pendingTurn) {
      appAtomRegistry.set(pendingTurnAtom, null);
    }
  }, [pendingTurnAtom, pendingTurn, submissionAcknowledged]);
  const interruptSubmittedTurn = async (targetThreadId: ThreadId) => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    const result = await interruptThreadTurn({
      environmentId,
      input: { threadId: targetThreadId },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setThreadError(
        targetThreadId,
        error instanceof Error ? error.message : "Failed to interrupt the current turn.",
      );
    }
  };
  const onInterrupt = () => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    if (hasInterruptibleRun && activeThread) return interruptSubmittedTurn(activeThread.id);
    const pending = canStopSubmission ? appAtomRegistry.get(pendingTurnAtom) : null;
    if (pending === null) return;
    if (pending.acceptedMessageId !== null)
      return interruptSubmittedTurn(pending.submission.threadId);
    pending.submission.requestStop();
  };
  const onInterruptStable = useStableCallback(onInterrupt);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- window listener for the desktop snapshot event that focuses the composer
  useEffect(
    () => (embedded ? undefined : subscribeSnapShotComposerFocus(focusComposerStable)),
    [embedded, focusComposerStable],
  );
  const insertArtifactTemplate = (template: CodexArtifactTemplate) => {
    const composer = composerRef.current;
    if (!composer) return;

    const currentDraft = composer.getSendContext().prompt;
    const prompt = codexArtifactTemplatePromptToAppend(currentDraft, template);
    if (prompt !== null && !composer.insertTextAtEnd(prompt, { ensureLeadingBoundary: true })) {
      toastManager.add({
        type: "error",
        title: "Unable to add to chat",
        description: "The composer is busy; try again once it is ready.",
      });
      return;
    }
    scheduleComposerFocusStable();
  };
  const insertArtifactTemplateStable = useStableCallback(insertArtifactTemplate);
  const sendAppMessage = async (text: string) => {
    if (!isServerThread || activeThreadId === null) {
      throw new Error("Messages from apps need a started thread.");
    }
    const result = await startThreadTurn({
      environmentId,
      input: {
        threadId: activeThreadId,
        message: {
          messageId: newMessageId(),
          origin: { kind: "system" as const, event: "app message" },
          role: "user",
          text,
          attachments: [],
        },
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        dispatchMode: "queue",
      },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      throw error instanceof Error ? error : new Error("Could not send the app's message.");
    }
  };
  const sendAppMessageStable = useStableCallback(sendAppMessage);
  const queuedRunsControlRef = useRef<QueuedRunsControlHandle>(null);

  const {
    addTerminalContextToDraftStable,
    addTerminalSurfaceStable,
    closePanelTerminalStable,
    lastInvokedScriptByProjectId,
    runProjectScriptStable,
    runShellCommandStable,
    shortcuts: terminalShortcuts,
  } = useChatTerminalActions({
    environmentId,
    composerRef,
    terminalUiState,
    activeThread,
    activeThreadId,
    activeThreadRef,
    activeProject,
    activeRightPanelSurface,
    runningTerminalIds,
    activeServerOrderedTerminalIds,
    activeTerminalLabelsById,
    panelTerminalIds,
    canReuseTerminal,
    gitCwd,
    setTerminalUiLaunchContext,
    setThreadError,
  });
  const {
    saveProjectScript: saveProjectScriptStable,
    updateProjectScript: updateProjectScriptStable,
    deleteProjectScript: deleteProjectScriptStable,
  } = useProjectScriptEditing({
    environmentId,
    project: activeProject,
    scripts: activeProjectScripts,
    settings,
  });
  const canOperatePreview = useEnvironmentScope(
    activeThreadRef?.environmentId ?? null,
    AuthPreviewOperateScope,
  );
  const shownPreviewMiniPlayer =
    !tiledWorkspace &&
    activeThreadRef &&
    activePreviewMiniPlayer &&
    previewMiniPlayerVisible &&
    (activePreviewMiniPlayer.source.kind === "device" || canOperatePreview)
      ? activePreviewMiniPlayer
      : null;
  const canvasPreview = useThreadPreviewCanvasSource(activeThreadRef, shownPreviewMiniPlayer);
  const threadPanelInlineOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, activeThreadRef, "inline"),
  );
  // Selects only the mode, so canvas resizes rerender the chat view only when the
  // card switches presentation.
  const threadPanelPresentation = useStore(
    chatCanvasStore,
    (state) =>
      resolveChatCanvasModel({
        measurements: state.measurements,
        detailsCardMeasurement: state.detailsCardMeasurement,
        threadRef: activeThreadRef,
        preview: canvasPreview,
        detailsCardInlineOpen: threadPanelInlineOpen,
      }).detailsCardMode,
  );
  const supportsThreadPullRequests = serverConfig !== null;
  const visiblePullRequests = visibleThreadPullRequests(
    (activeThreadShell ?? activeThread)?.pullRequests ?? [],
  );
  const visiblePullRequestCount = visiblePullRequests.length;
  const pullRequestsSurfaceAvailable =
    isServerThread && supportsThreadPullRequests && visiblePullRequestCount > 0;
  const { state: deviceState } = useDeviceState(activeThreadRef?.environmentId ?? null);
  // The thread's own change request, placed against the project it belongs to. Without a
  // project there is nothing to resolve it against, so the caller falls back to the browser.
  const activeProjectRepository = sourceControlClients.repositorySelector(
    activeProject?.repositoryIdentity,
  );
  const {
    linked: linkedThreadPullRequest,
    linkedKey: linkedThreadPullRequestKey,
    hasDetail: hasLinkedPullRequestDetail,
  } = useThreadLinkedPullRequest({
    serverThreadRef: isServerThread ? activeThreadRef : null,
    environmentId: activeThreadRef?.environmentId ?? null,
    persisted: isServerThread
      ? (activeThreadShell?.linkedPullRequest ?? activeThread?.linkedPullRequest ?? null)
      : (activeThread?.linkedPullRequest ?? null),
    projectId: activeProject?.id ?? null,
    projectRepository: activeProjectRepository,
    threadBranch: activeThread?.branch ?? null,
    gitStatus: gitStatusQuery.data ?? null,
  });
  const proactivePullRequestsKey = pullRequestsSurfaceAvailable
    ? JSON.stringify(
        visiblePullRequests.map((link) => [link.host, link.repository, link.number]).sort(),
      )
    : linkedThreadPullRequestKey;
  const activeRunningTurnId = activeRuntime?.activeRunId ?? null;
  useProactivePanels({
    threadRef: isServerThread && !embedded ? activeThreadRef : null,
    enabled: settings.proactivePanelsEnabled && !embedded,
    settingsHydrated: clientSettingsHydrated,
    threadDetailLoading,
    runningTurnId: activeRunningTurnId,
    latestRun: activeLatestRun,
    latestRunSettled,
    turnDiffSummaries,
    isGitRepo: gitStatusQuery.data?.isRepo,
    linkedPullRequest: linkedThreadPullRequest,
    hasLinkedPullRequestDetail,
    pullRequestsKey: proactivePullRequestsKey,
    pullRequestsCapabilityKnown,
    supportsPullRequests,
    pullRequestsSurfaceAvailable,
    visiblePullRequestCount,
    onDiffPanelOpen,
  });
  const {
    closeSurface: closeRightPanelSurface,
    closeOtherSurfaces: closeOtherRightPanelSurfacesStable,
    closeSurfacesToRight: closeRightPanelSurfacesToRightStable,
    closeAllSurfaces: closeAllRightPanelSurfacesStable,
    closeSurfacesWithoutTerminalPrompt: closeTileSurfacesStable,
  } = useRightPanelSurfaceClose({
    threadRef: activeThreadRef,
    terminalLabelsById: activeTerminalLabelsById,
  });
  const closeRightPanelSurfaceStable = closeRightPanelSurface;
  const persistThreadSettingsForNextTurn = async (input: {
    threadId: ThreadId;
    createdAt: string;
    branch?: string;
    interactionMode: ProviderInteractionMode;
  }): Promise<AtomCommandResult<void, unknown>> => {
    if (!serverThread) {
      return AsyncResult.success(undefined);
    }

    let result: AtomCommandResult<void, unknown> = AsyncResult.success(undefined);
    const metadataUpdate = resolveThreadMetadataUpdateForNextTurn({
      currentModelSelection: serverThread.modelSelection,
      currentBranch: serverThread.branch,
      ...(input.branch ? { nextBranch: input.branch } : {}),
    });
    if (metadataUpdate) {
      result = mapAtomCommandResult(
        await updateThreadMetadata({
          environmentId,
          input: {
            threadId: input.threadId,
            ...metadataUpdate,
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        return result;
      }
    }

    if (input.interactionMode !== serverThread.interactionMode) {
      const changed = mapAtomCommandResult(
        await setThreadInteractionMode({
          environmentId,
          input: {
            threadId: input.threadId,
            interactionMode: input.interactionMode,
            createdAt: input.createdAt,
          },
        }),
        () => undefined,
      );
      // The server refuses to leave Plan mode while background work runs. The message then goes in
      // Plan mode, which only asks more, rather than not at all.
      if (input.interactionMode !== DEFAULT_INTERACTION_MODE) result = changed;
    }
    return result;
  };

  const {
    showScrollToBottom,
    timelineLiveFollowEnabled,
    onComposerPageScrollKeyDownStable,
    onComposerPageScrollKeyUpStable,
    onComposerPageScrollReleaseStable,
    scrollToEnd,
    onTimelineAnchorReadyStable,
    onTimelineAnchorSizeChangedStable,
    onTimelineFooterGrowStable,
    onIsAtEndChangeStable,
    anchorNewTurn,
    attachTimelineViewport,
    attachComposerOverlay: attachFollowComposerOverlay,
  } = useTimelineFollow({
    legendListRef,
    composerTimelineInset,
    routeThreadKey,
    scrollPositionKey: besideScrollPositionKey,
    activeThreadKey,
    isServerThread,
    serverProjection,
    threadStatus,
    activeActivityRun,
    activeRunningTurnId,
    timelineEntries,
    timelineAnchorMessageId,
    setTimelineAnchor,
  });

  const showComposerTimelineNavigation =
    composerMounted && isServerThread && activeThreadRef !== null && !inlineSideChat;
  const promptNavigation = useTimelinePromptNavigation({
    listRef: legendListRef,
    threadKey: displayedTimelineKey,
    userTurns,
    composerInset: composerTimelineInset,
    enabled: showComposerTimelineNavigation,
    revealUserTurn,
  });
  const attachTimelineViewportStable = useStableCallback((viewport: TimelineViewport) => {
    const detachFollow = attachTimelineViewport(viewport);
    const detachNavigation = promptNavigation.attach(viewport);
    return () => {
      detachNavigation();
      detachFollow();
    };
  });
  const scrollToEndFromComposer = useStableCallback(() => {
    promptNavigation.reset();
    scrollToEnd(true);
  });

  useFocusComposerOnThreadOpen(
    activeThreadRef,
    workspaceLayoutElement,
    !embedded,
    terminalUiState.terminalOpen,
    isCoarsePointer ? ignoreComposerFocus : focusComposerStable,
  );

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- window focus listener that refocuses the composer after the window regains focus on a fine pointer
  useEffect(() => {
    if (
      embedded ||
      !activeThread?.id ||
      terminalUiState.terminalOpen ||
      isMobileViewport ||
      isCoarsePointer
    ) {
      return;
    }
    let frame: number | null = null;
    const onWindowFocus = () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      // Wait an extra frame after window focus so the composer treats focus as an expansion request.
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(() => {
          frame = null;
          if (document.querySelector("[data-mcp-app-fullscreen]") !== null) return;
          if (
            !isInSideChatPane(document.activeElement) &&
            shouldRefocusComposerOnWindowFocus(document.activeElement)
          ) {
            focusComposerStable();
          }
        });
      });
    };
    window.addEventListener("focus", onWindowFocus);
    return () => {
      window.removeEventListener("focus", onWindowFocus);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [
    activeThread?.id,
    embedded,
    focusComposerStable,
    isCoarsePointer,
    isMobileViewport,
    terminalUiState.terminalOpen,
  ]);

  // Promotion drops draftId while a send may still be dispatching, so key by thread.
  const [localDispatchThreadId, setLocalDispatchThreadId] = useState(threadId);
  if (localDispatchThreadId !== threadId) {
    setLocalDispatchThreadId(threadId);
    resetLocalDispatch();
  }

  const activeWorktreePath = activeThread?.worktreePath ?? null;
  const derivedEnvMode: DraftThreadEnvMode = resolveEffectiveEnvMode({
    activeWorktreePath,
    hasServerThread: isServerThread,
    draftThreadEnvMode: isLocalDraftThread ? draftThread?.envMode : undefined,
    preparingWorktree: isPreparingWorktree,
  });
  const canOverrideServerThreadEnvMode = Boolean(
    isServerThread &&
    activeThread &&
    activeMessageCount === 0 &&
    activeThread.worktreePath === null &&
    !envLocked,
  );
  if (
    !canOverrideServerThreadEnvMode &&
    (pendingServerThreadEnvModeEntry !== null || pendingServerThreadBranchEntry !== null)
  ) {
    setPendingServerThreadEnvModeEntry(null);
    setPendingServerThreadBranchEntry(null);
  }
  const pendingServerThreadEnvMode =
    pendingServerThreadEnvModeEntry !== null &&
    pendingServerThreadEnvModeEntry.threadId === activeThread?.id
      ? pendingServerThreadEnvModeEntry.mode
      : null;
  const pendingServerThreadBranchEntryForThread =
    pendingServerThreadBranchEntry?.threadId === activeThread?.id
      ? pendingServerThreadBranchEntry
      : null;
  const setPendingServerThreadBranch = (branch: string | null) => {
    if (activeThread) setPendingServerThreadBranchEntry({ threadId: activeThread.id, branch });
  };
  const requestedEnvMode: DraftThreadEnvMode = canOverrideServerThreadEnvMode
    ? (pendingServerThreadEnvMode ?? draftThread?.envMode ?? derivedEnvMode)
    : derivedEnvMode;
  // A saved worktree choice cannot start one while this machine refuses them.
  const envMode: DraftThreadEnvMode =
    activeWorktreePath === null && settings.worktreeProvider === "off" ? "local" : requestedEnvMode;
  const activeThreadBranch =
    canOverrideServerThreadEnvMode && pendingServerThreadBranchEntryForThread !== null
      ? pendingServerThreadBranchEntryForThread.branch
      : (activeThread?.branch ?? null);
  const startFromOrigin = isLocalDraftThread
    ? (draftThread?.startFromOrigin ?? false)
    : canOverrideServerThreadEnvMode
      ? (pendingServerThreadStartFromOriginByThreadId[activeThread?.id ?? ""] ??
        activeProjectSettings.settings.newWorktreesStartFromOrigin)
      : false;
  const sendEnvMode = resolveSendEnvMode({
    requestedEnvMode: envMode,
    isGitRepo,
    worktreeProvider: settings.worktreeProvider,
  });
  const localCheckoutBranchMismatch = isServerThread
    ? resolveLocalCheckoutBranchMismatch({
        effectiveEnvMode: envMode,
        activeWorktreePath,
        activeThreadBranch,
        currentGitBranch: gitStatusQuery.data?.refName ?? null,
      })
    : null;
  const publishComposerOverlayHeight = (height: number) => {
    const nextHeight = Math.ceil(height);
    if (nextHeight <= 0) return;
    if (composerTimelineInsetRef.current !== nextHeight) {
      composerTimelineInsetRef.current = nextHeight;
      setComposerTimelineInset(nextHeight);
    }
    // Reserve the expanded composer height for the terminal drawer and empty placeholder.
    // Keep it while the mobile strip collapses, but allow growth from approvals or tasks.
    // A hero overlay fills the pane, so reserve only its stack.
    const stack = composerOverlayElement?.querySelector<HTMLElement>(
      '[data-chat-composer-stack="true"]',
    );
    const expandedComposerHeight =
      isDraftHeroState && stack ? Math.ceil(stack.getBoundingClientRect().height) : nextHeight;
    const mobileCollapsed = Boolean(
      stack?.querySelector('[data-chat-composer-mobile-collapsed="true"]'),
    );
    if (!mobileCollapsed) composerExpandedHeightRef.current = expandedComposerHeight;
    const reservedHeight = Math.max(composerExpandedHeightRef.current, expandedComposerHeight);
    if (composerReservedHeightRef.current !== reservedHeight) {
      composerReservedHeightRef.current = reservedHeight;
      setComposerReservedHeight(reservedHeight);
    }
    const mainSurface = composerOverlayElement?.querySelector<HTMLElement>(
      '[data-chat-composer-main-surface="true"]',
    );
    const button =
      composerOverlayElement?.parentElement?.querySelector<HTMLElement>("[data-scroll-to-end]");
    const clearance =
      composerOverlayElement && mainSurface && button
        ? resolveScrollToEndClearance({
            overlayHeight: nextHeight,
            mainSurfaceTop: mainSurface.getBoundingClientRect().top,
            button: button.getBoundingClientRect(),
            attachments: Array.from(
              composerOverlayElement.querySelectorAll<HTMLElement>(
                '[data-composer-banner-surface="attached"]',
              ),
              (element) => element.getBoundingClientRect(),
            ),
          })
        : nextHeight;
    setScrollToEndClearance(clearance);
  };
  const publishComposerOverlayHeightStable = useStableCallback(publishComposerOverlayHeight);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- measures the composer overlay element before paint for a new thread or composer mount
  useLayoutEffect(() => {
    if (!composerOverlayElement) return;
    composerTimelineInsetRef.current = 0;
    composerReservedHeightRef.current = 0;
    composerExpandedHeightRef.current = 0;
    publishComposerOverlayHeightStable(composerOverlayElement.getBoundingClientRect().height);
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A thread switch or a composer mount/unmount must re-measure the overlay for the new timeline.
    activeThreadKey,
    composerMounted,
    composerOverlayElement,
    publishComposerOverlayHeightStable,
  ]);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- observes the composer overlay element's size before paint and publishes its height
  useLayoutEffect(() => {
    if (!composerOverlayElement) return;

    const updateHeight = () => {
      publishComposerOverlayHeightStable(composerOverlayElement.getBoundingClientRect().height);
    };

    updateHeight();
    // The hero overlay fills the pane, so the composer's own growth only shows on its stack.
    const stack = isDraftHeroState
      ? composerOverlayElement.querySelector<HTMLElement>('[data-chat-composer-stack="true"]')
      : null;
    return observeResize(
      stack ? [composerOverlayElement, stack] : composerOverlayElement,
      updateHeight,
    );
  }, [
    composerOverlayElement,
    isDraftHeroState,
    publishComposerOverlayHeightStable,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The scroll-to-bottom button changes the overlay's height without resizing the observed node first.
    showScrollToBottom,
  ]);
  const openPanelPullRequestUrl = useOpenPanelPullRequestUrl(activeThreadRef);
  const activeThreadReferenceCopyTarget =
    activeThreadRef === null || !isServerThread
      ? null
      : resolveThreadReferenceCopyTarget({
          threadRef: activeThreadRef,
          title: activeThread?.title ?? "",
          openPanelPullRequestUrl,
          pullRequests: activeThread?.pullRequests,
          linkedPullRequestUrl: linkedThreadPullRequest?.url ?? null,
          hostedAppUrl: configuredHostedAppUrl(),
        });
  const copyActiveThreadReference = () => {
    if (activeThreadReferenceCopyTarget === null) return;
    void copyThreadReference(activeThreadReferenceCopyTarget);
  };
  const {
    activateRightPanelSurfaceStable,
    addDeviceSurfaceStable,
    addDiffSurfaceStable,
    addFilesSurfaceStable,
    addPullRequestSurfaceStable,
    addPullRequestsSurfaceStable,
    copyRightPanelFilePathStable,
    createBrowserSurface,
    createBrowserSurfaceStable,
    moveRightPanelSurfaceStable,
    onOpenToolDiffStable,
    onOpenTurnDiffStable,
    openChangesFromThreadPanelStable,
    openFileSurfaceStable,
    shortcuts: rightPanelShortcuts,
  } = useRightPanelActions({
    activeThreadRef,
    activeProject,
    activePreviewState,
    deviceState,
    threadPanelPresentation,
    isServerThread,
    embedded,
    isGitRepo,
    browserAvailable,
    canOperatePreview,
    diffOpen,
    supportsPullRequests,
    pullRequestsSurfaceAvailable,
    gitCwd,
    activeProjectCwd,
    onDiffPanelOpen,
  });
  const pendingHandoffSelection =
    (composerModelSelectionApplies ? composerSelectedModelSelection : null) ??
    activeThread?.modelSelection;
  const pendingHandoffSelectionUsable = providerInstanceEntries.some(
    (entry) =>
      entry.instanceId === pendingHandoffSelection?.instanceId &&
      entry.enabled &&
      entry.isAvailable,
  );
  const pendingHandoff = resolvePendingHandoff(
    serverProjection,
    pendingHandoffSelectionUsable ? pendingHandoffSelection : null,
    providerStatuses,
    {
      contextCarryMoves: serverConfig?.environment.capabilities.contextCarryMoves === true,
      projectWorkspaceRoot: activeProjectCwd ?? null,
    },
  );
  const contextCarryAvailable = serverConfig?.environment.capabilities.contextCarry === true;
  const serverPreviewsSwitches =
    serverConfig?.environment.capabilities.providerSwitchConsent === true;
  // A switch the user approves can't carry a summary written after the send.
  const contextCarrySummaryAvailable = switchSummaryAvailable(
    serverConfig?.environment.capabilities ?? {},
  );
  // A send with no choice carries the whole conversation; startThreadTurn names it.
  const pendingContextCarry = resolvePendingContextCarry({
    pendingHandoff,
    draftCarry: composerContextCarry,
    threadPendingCarry: serverProjection?.thread.pendingContextCarry,
    summaryAvailable: contextCarrySummaryAvailable,
  });
  const providerSwitch: ProviderSwitchCurrent = {
    serverPreviews: serverPreviewsSwitches,
    switchPending:
      pendingHandoff !== null ||
      threadHasUndeliveredSwitch({
        contextHandoffs: serverProjection?.contextHandoffs ?? [],
        activeProviderThreadId: serverProjection?.thread.activeProviderThreadId ?? null,
      }),
    threadBusy:
      phase === "running" ||
      phase === "connecting" ||
      threadRunsKeepBusy(serverProjection?.runs ?? []),
    modelSelection: pendingHandoffSelection,
    runtimeMode,
    pendingRuntimeMode,
    contextCarry: pendingContextCarry,
    refreshArmed: sideChatRefreshArmed,
  };
  const pullRequestSurfaceAvailable = supportsPullRequests && isServerThread;
  const {
    acknowledgeActiveThreadWoke,
    activeBranchMismatchKey,
    attentionNow,
    workNow,
    childInputNow,
    childApprovalTitles,
    goalNow,
    handleSwitchCheckoutToThread,
    handleSwitchCheckoutToThreadStable,
    isRestoringThreadBranch,
    onOpenRelatedThreadStable,
    sendStandaloneCommand,
    setBranchMismatchDismissTick,
    showBranchMismatchBanner,
    threadStatusLine,
    shortcuts: threadLifecycleShortcuts,
  } = useThreadLifecycle({
    environmentId,
    contextCarry: pendingContextCarry,
    providerSwitch,
    routeThreadKey,
    workspaceThreadRef,
    currentRouteThreadKeyRef,
    canOperateThread,
    clientSettingsHydrated,
    activeThread,
    activeThreadId,
    activeThreadRef,
    threadDetailRef: routeThreadDetailRef,
    activeThreadKey,
    activeThreadShell,
    activeLatestRun,
    limitRecoveryHoldsSnooze,
    activeProjectCwd,
    serverConfig,
    runtimeMode,
    isWorking,
    // A waiting run is checkpoint drain; Stop there reaches its background work.
    runIsLive: (isWorking && activeRuntime?.status !== "waiting") || phase === "connecting",
    pendingBackgroundTasks,
    turnItems: serverProjection?.turnItems ?? EMPTY_TURN_ITEMS,
    projection: serverProjection,
    activePendingApproval,
    activePendingUserInput,
    localCheckoutBranchMismatch,
    gitStatusQuery,
    nowMinute,
    composerRef,
    composerDraftTarget,
    sendInFlightRef,
    setOptimisticUserMessages,
    setThreadError,
    clearUsageLimitsFor,
    beginLocalDispatch,
    resetLocalDispatch,
    scrollToEnd,
    persistThreadSettingsForNextTurn,
  });
  const activeThreadHasCompactableConversation = hasCompactableConversation({
    visibleTurnItems: serverVisibleTurnItems,
    hasMoreHistory: serverThreadHistory.hasMoreHistory,
    latestUserMessageAt: serverThread?.latestUserMessageAt ?? null,
  });
  const sendWaitPlaceholder = providerSwitchWaitPlaceholder({
    activeRun: serverProjection === null ? null : resolveActiveThreadRun(serverProjection),
    selection: pendingHandoffSelection,
    providers: providerStatuses,
  });
  const onContextCarryChange = (carry: OrchestrationV2ContextCarry) =>
    setComposerContextCarry(composerDraftTarget, carry);
  const onContextCarryChangeStable = useStableCallback(onContextCarryChange);
  const compactDisabledReason = (() => {
    if (!canOperateThread) return "You don’t have permission to compact this thread.";
    if (activeEnvironmentUnavailable) return "Reconnect the thread’s environment to compact.";
    if (pendingApprovals.length > 0 || pendingUserInputs.length > 0)
      return "Respond to the pending request before compacting.";
    if (isWorking || feedbackUploading) return "Wait for the current work to finish.";
    if (isRevertingCheckpoint || threadDetailLoading || isPreparingWorktree)
      return "Wait for the thread to finish preparing.";
    if (
      !activeThread ||
      !activeProject ||
      !isServerThread ||
      !activeThreadHasCompactableConversation
    )
      return "There is no conversation to compact yet.";
    if (!manualCompactionProviderAvailable)
      return "Manual compaction is unavailable for this provider.";
    return null;
  })();
  const compactThreadUnavailable = compactDisabledReason !== null;
  const freshSessionAvailable =
    activeMessageCount > 0 && serverConfig?.environment.capabilities.freshContext === true;
  // While a question or approval owns the composer, its text answers that, not the agent.
  const freshSessionCommandAvailable =
    freshSessionAvailable && activePendingApproval === null && pendingUserInputs.length === 0;
  const freshSessionArmed = useFreshSessionArmed(routeThreadKey);
  const armFreshSessionStable = useStableCallback(() => armFreshSession(routeThreadKey));
  const handleRestoreThreadBranch = () => {
    if (!canWriteSourceControl) return;
    if (gitStatusQuery.data?.hasWorkingTreeChanges) {
      if (activeThreadKey !== null) openBranchRestoreConfirm(activeThreadKey);
      return;
    }
    void handleSwitchCheckoutToThread();
  };
  const handleRestoreThreadBranchStable = useStableCallback(handleRestoreThreadBranch);
  const feedbackBannerItems = feedbackSubmissions.flatMap((submission) => {
    const item = feedbackBannerItem(submission, () => {
      setFeedbackSubmissionsByThreadKey((current) => ({
        ...current,
        [routeThreadKey]: (current[routeThreadKey] ?? []).filter(
          (entry) => entry.id !== submission.id,
        ),
      }));
    });
    return item ? [item] : [];
  });
  const limitRecoveryBanner =
    limitRecoveryRun !== null && activeThreadShell !== null
      ? usageLimitRecoveryBannerItem({
          runId: limitRecoveryRun.runId,
          errorCode: serverRuntime?.lastErrorCode ?? null,
          resetAt: serverRuntime?.usageLimitResetAt ?? null,
          stoppedAt: limitRecoveryRun.completedAt ?? activeThreadShell.updatedAt,
          settled: activeThreadShell.settledOverride === "settled",
          requestPending: pendingApprovals.length > 0 || pendingUserInputs.length > 0,
          recovery: activeThreadShell.limitRecovery ?? null,
          snoozedUntil: activeThreadShell.snoozedUntil,
          timestampFormat,
          onChange: async (limitRecovery) => {
            const result = await updateThreadMetadata({
              environmentId,
              input: { threadId: activeThreadShell.id, limitRecovery },
            });
            if (result._tag === "Failure") throw squashAtomCommandFailure(result);
          },
        })
      : null;
  // Comments live on a main thread; side chats, subagents and delegated tasks do not take them.
  const commentsEnabled =
    isServerThread &&
    serverConfig?.environment.capabilities.comments === true &&
    activeThread !== undefined &&
    isListedThreadLineage(activeThread.lineage) &&
    delegatedFrom === null;
  const composerHasDraft = useComposerDraftStore((store) =>
    composerDraftHasUserContent(store.getComposerDraft(composerDraftTarget)),
  );
  // A draft shows the first agent that is ready. Once the user has begun it, that agent stays,
  // also when the status of another one arrives later.
  const agentToKeep =
    !composerHasDraft || composerSelectedModelSelection !== null
      ? null
      : isServerThread
        ? unchosenAgent
        : draftDefaultModelSelection === null
          ? (draftModelResolution?.selection ?? null)
          : null;
  const setComposerModelSelection = useComposerDraftStore((store) => store.setModelSelection);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- content reaches a draft from many places, and provider statuses arrive from the server
  useEffect(() => {
    if (agentToKeep !== null) setComposerModelSelection(composerDraftTarget, agentToKeep);
  }, [agentToKeep, composerDraftTarget, setComposerModelSelection]);
  const restoreScheduledMessage = (target: ScopedThreadRef, message: ScheduledTaskMessage) => {
    restoreMessageDraft({
      target,
      text: message.text,
      context: message.context,
      trackedAsks: [],
    });
    if (scopedThreadKey(target) === routeThreadKey) scheduleComposerFocusStable();
  };
  const restoreScheduledMessageStable = useStableCallback(restoreScheduledMessage);
  const takeBackQueuedMessage = (message: Parameters<TakeBackQueuedRun["restore"]>[0]) => {
    const undo = takeBackIntoDraft(message);
    if (typeof message.target !== "string" && scopedThreadKey(message.target) === routeThreadKey)
      scheduleComposerFocusStable();
    return undo;
  };
  const takeBackQueuedMessageStable = useStableCallback(takeBackQueuedMessage);
  const scheduledEditBlockedReason =
    pendingUserInputs.length > 0
      ? "Answer or dismiss the question first."
      : queuedRunEdit.isEditing
        ? "Finish editing the queued message first."
        : composerHasDraft
          ? "Send or clear the composer's draft first."
          : null;
  const composerBannerItems = (() => {
    const fallbackSelection = draftFallback?.selection;
    const defaultSelection =
      draftDefaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(
        providerStatuses,
        settings,
        draftThread?.projectId ?? null,
      );
    const fallback =
      !isServerThread &&
      multipleModelSelections === null &&
      !composerModelSelectionExplicit &&
      draftFallback?.fallback &&
      (!composerSelectedModelSelection ||
        (composerSelectedModelSelection.instanceId === fallbackSelection?.instanceId &&
          composerSelectedModelSelection.model === fallbackSelection?.model))
        ? draftFallback.fallback
        : null;
    const fallbackWindow = fallback
      ? `${fallback.provider.instanceId}:${fallback.resetsAt ?? ""}`
      : null;
    const fallbackItems: ComposerBannerStackItem[] =
      fallback &&
      fallbackSelection &&
      defaultSelection &&
      fallbackWindow !== dismissedFallbackWindow
        ? [
            modelFallbackBannerItem({
              fallbackModelName:
                providerStatuses
                  .find((provider) => provider.instanceId === fallbackSelection.instanceId)
                  ?.models.find((model) => model.slug === fallbackSelection.model)?.name ??
                fallbackSelection.model,
              defaultProviderName: fallback.provider.displayName ?? fallback.provider.driver,
              defaultModelName:
                fallback.provider.models.find((model) => model.slug === defaultSelection.model)
                  ?.name ?? defaultSelection.model,
              resetsAt: fallback.resetsAt,
              timestampFormat,
              onUseDefault: () =>
                onProviderModelSelectStable(defaultSelection.instanceId, defaultSelection.model),
              onDismiss: () => setDismissedFallbackWindow(fallbackWindow),
            }),
          ]
        : [];
    const limitRecoveryItems = limitRecoveryBanner === null ? [] : [limitRecoveryBanner];
    const extensionStatusBanner = extensionStatusBannerItem(
      deriveProviderExtensionStatuses(serverProjection),
    );
    const extensionStatusItems = extensionStatusBanner === null ? [] : [extensionStatusBanner];
    const usageLimitsItems = usageLimitsBanner === null ? [] : [usageLimitsBanner];
    const projectCloneItems = projectCloneBannerItem === null ? [] : [projectCloneBannerItem];
    const expiredLinkItems = expiredLinkBanner === null ? [] : [expiredLinkBanner];
    // An approval's feedback goes to that approval; the armed session waits for the next message.
    const freshSessionItems =
      freshSessionAvailable && freshSessionArmed && activePendingApproval === null
        ? [freshSessionBannerItem(() => disarmFreshSession(routeThreadKey))]
        : [];
    const pendingRuntimeModeItems =
      pendingRuntimeMode === null || typeof composerDraftTarget === "string"
        ? []
        : [
            pendingRuntimeModeBannerItem({
              runtimeMode: pendingRuntimeMode,
              restartsTurn: isWorking,
              applying: applyingRuntimeModeChange || !canOperateThread,
              onApply: () => void applyRuntimeModeChange(composerDraftTarget, pendingRuntimeMode),
              onDiscard: () =>
                useComposerDraftStore.getState().setRuntimeMode(composerDraftTarget, null),
            }),
          ];
    if (!localCheckoutBranchMismatch || !showBranchMismatchBanner || !activeBranchMismatchKey) {
      return [
        ...feedbackBannerItems,
        ...fallbackItems,
        ...limitRecoveryItems,
        ...extensionStatusItems,
        ...usageLimitsItems,
        ...projectCloneItems,
        ...expiredLinkItems,
        ...freshSessionItems,
        ...pendingRuntimeModeItems,
        ...systemComposerBannerItems,
      ];
    }
    return [
      ...feedbackBannerItems,
      ...fallbackItems,
      ...limitRecoveryItems,
      ...extensionStatusItems,
      ...usageLimitsItems,
      ...projectCloneItems,
      ...expiredLinkItems,
      ...freshSessionItems,
      ...pendingRuntimeModeItems,
      ...systemComposerBannerItems,
      branchMismatchBannerItem({
        mismatchKey: activeBranchMismatchKey,
        mismatch: localCheckoutBranchMismatch,
        restoreDisabled: !canWriteSourceControl || isRestoringThreadBranch,
        restoring: isRestoringThreadBranch,
        onRestore: handleRestoreThreadBranchStable,
        onDismiss: () => {
          dismissBranchMismatchForSession(activeBranchMismatchKey);
          setBranchMismatchDismissTick((tick) => tick + 1);
        },
      }),
    ];
  })() as ComposerBannerStackItem[];

  if (
    terminalUiLaunchContext !== null &&
    (terminalUiLaunchContext.threadId !== activeThreadId ||
      !terminalUiState.terminalOpen ||
      (activeThreadWorktreePath ?? null) !== terminalUiLaunchContext.threadWorktreePath ||
      (activeProjectCwd !== null &&
        projectScriptCwd({
          project: { cwd: activeProjectCwd },
          worktreePath: activeThreadWorktreePath,
        }) === terminalUiLaunchContext.cwd &&
        (activeThreadWorktreePath ?? null) === terminalUiLaunchContext.worktreePath))
  ) {
    setTerminalUiLaunchContext(null);
  }

  const getShortcutContext = (eventTarget: EventTarget | null = document.activeElement) => ({
    terminalFocus: getTerminalFocusOwner() !== null,
    terminalOpen: Boolean(terminalUiState.terminalOpen),
    previewFocus: isPreviewFocused(),
    previewOpen: previewPanelOpen,
    rightPanelOpen,
    editableFocus: isEditableFocused(eventTarget),
    modelPickerOpen: composerRef.current?.isModelPickerOpen() ?? false,
    composerFocus:
      document.activeElement?.getAttribute("data-testid") === "composer-editor" &&
      isInSideChatPane(document.activeElement) === embedded,
    draftThreadRoute: routeKind === "draft",
    turnRunning: phase === "running" || phase === "connecting",
    composerRequiresModifier: composerRequiresModifier(settings.sendShortcut, promptRef.current),
    isWeb: !isElectron,
    isDesktop: isElectron,
  });
  const getShortcutContextStable = useStableCallback(getShortcutContext);
  const timelineSkills = activeProviderStatus
    ? resolveProviderSkillsForCwd(activeProviderStatus, gitCwd)
    : EMPTY_PROVIDER_SKILLS;
  const threadFindEnabled = !inlineSideChat && isServerThread && serverConfig?.threadFind === true;
  const isThreadFindActive = useThreadFindOpen(activeThreadRef, threadFindEnabled);
  const openThreadFindStable = useStableCallback((threadRef: ScopedThreadRef) => {
    if (threadFindEnabled && scopedThreadKey(threadRef) === activeThreadKey) {
      openThreadFind(activeThreadKey);
    }
  });

  const stepBookmark = (event: KeyboardEvent, direction: "next" | "previous") => {
    const threadKey = displayedThreadRef === null ? null : scopedThreadKey(displayedThreadRef);
    if (threadKey === null || !hasThreadBookmarks(threadKey)) return false;
    if (event.repeat) return;
    const step = stepThreadBookmark(threadKey, direction);
    if (step) void navigate(bookmarkInPlaceNavigation(step.environmentId, step.bookmark));
  };
  const relatedPaneKey = relatedWorkspace === null ? null : routeThreadKey;
  useChatShortcuts({
    enabled: activeThreadId !== null && !backgroundThread,
    embedded,
    relatedPaneKey,
    composerElement: composerOverlayElement,
    keybindings,
    scriptKeybindings,
    getShortcutContext,
    threadFindActive: isThreadFindActive,
    composerRef,
    branchToolbarRef,
    closeThreadFind: () => {
      closeThreadFind();
      focusComposerStable();
    },
    commands: {
      ...terminalShortcuts,
      ...rightPanelShortcuts,
      ...threadLifecycleShortcuts,
      "thread.copyReference": ({ event }) => {
        if (!event.repeat) copyActiveThreadReference();
      },
      "chat.nextBookmark": ({ event }) => stepBookmark(event, "next"),
      "chat.previousBookmark": ({ event }) => stepBookmark(event, "previous"),
      "chat.bookmarkSelection": ({ event }) => {
        const toggle = selectionBookmarkToggle();
        if (!toggle) return false;
        if (!event.repeat) toggle();
      },
      "chat.find": ({ event }) => {
        if (event.target instanceof Element && event.target.closest("[data-file-find-scope]"))
          return false;
        if (!isServerThread || serverConfig?.threadFind !== true || activeThreadKey === null)
          return false;
        openThreadFind(activeThreadKey);
      },
      "composer.cycleHost": ({ event }) => {
        if (!canChangeEnvironment) return false;
        if (event.repeat) return;
        const currentId = readPendingEnvironmentChange()?.environmentId ?? environmentId;
        const index = logicalProjectEnvironments.findIndex(
          (env) => env.environmentId === currentId,
        );
        const next = logicalProjectEnvironments[(index + 1) % logicalProjectEnvironments.length];
        if (next) onEnvironmentChangeStable(next.environmentId);
      },
      "thread.steerQueuedMessage": ({ event }) =>
        routeKind !== "draft" && queuedRunsControlRef.current?.steerNext(event.repeat) === true,
      "thread.editQueuedMessage": ({ event }) =>
        routeKind !== "draft" &&
        composerRef.current?.isCaretAtStart() === true &&
        queuedRunsControlRef.current?.editLatest(event.repeat) === true,
      "thread.stop": ({ event }) => {
        if (!canInterruptRunningThread) return false;
        if (!event.repeat) void onInterruptStable();
      },
    },
    fallback: (command) => {
      const scriptId = projectScriptIdFromCommand(command);
      if (!scriptId || !activeProject || !canOperateTerminal) return undefined;
      const script = activeProjectScripts.find((entry) => entry.id === scriptId);
      return script ? () => void runProjectScriptStable(script) : undefined;
    },
  });

  usePasteToFocusComposer(embedded ? null : activeThreadId, composerRef, relatedPaneKey);
  // A delegated task is a remote thread's subagent.
  const isSubagentThread =
    activeThread?.lineage.relationshipToParent === "subagent" || delegatedFrom !== null;
  // The legacy side chat command opens a top-level tab.
  const sideChatsOffered =
    !embedded &&
    canOperateThread &&
    activeThread?.lineage.sideChat !== true &&
    !isSubagentThread &&
    serverConfig?.environment.capabilities.sideChats === true;
  const canBranchAssistantText =
    isServerThread &&
    canOperateThread &&
    !isSubagentThread &&
    serverConfig?.environment.capabilities.anchoredSideChats === true;
  const stableSideChatRunIds = canBranchAssistantText
    ? new Set(serverProjection?.runs.flatMap((run) => (isStableForkRun(run) ? [run.id] : [])))
    : undefined;
  const forkHistoryPolicy = useClientSettings((settings) => settings.forkHistoryPolicy);
  const forkHistoryPolicySupported =
    serverConfig?.environment.capabilities.forkHistoryPolicy === true;
  const sideChat = useSideChat({
    threadRef: sideChatsOffered && isServerThread ? activeThreadRef : null,
    anchoredThreadRef: canBranchAssistantText ? activeThreadRef : null,
    onOpenTab: (source, id) => {
      const host =
        relatedWorkspace?.environmentId === source.environmentId ? relatedWorkspace : source;
      useRightPanelStore.getState().openSideChat(host, id, getClientSettings().linkTileDestination);
      if (relatedWorkspace && host === source) {
        void navigate({ to: "/$environmentId/$threadId", params: source });
      }
    },
    onOpenAnchored: (id) => {
      if (currentRouteThreadKeyRef.current === routeThreadKey) inlineExpansion.setOpen(id, true);
    },
    readSettings: () => ({
      runtimeMode,
      forkHistoryPolicy,
      forkHistoryPolicySupported,
      modelSelection: composerRef.current?.getSendContext().selectedModelSelection,
    }),
    onError: (message) => {
      if (activeThread) setThreadError(activeThread.id, message);
    },
  });
  // A maximized panel covers the terminal drawer the command runs in.
  const runSideChatShellCommandStable = useStableCallback((command: string) => {
    if (activeThreadRef) useRightPanelStore.getState().setMaximized(activeThreadRef, false);
    runShellCommandStable(command);
  });
  // Main-thread surfaces show this reason; `/side` sent anyway gets it as a toast.
  const sideChatDisabledReason =
    activeThread?.lineage.sideChat === true
      ? "Side chats cannot start side chats."
      : isSubagentThread
        ? "Subagent threads cannot start side chats."
        : serverConfig === null
          ? "Side chats are not ready yet. Try again in a moment."
          : serverConfig.environment.capabilities.sideChats !== true
            ? `Update this environment's ${APP_BASE_NAME} server to use side chats.`
            : sideChatsOffered && !isServerThread
              ? "Side chats start after the first message."
              : sideChat.available &&
                  orchestrationV2WorktreePending(
                    activeThread?.worktreePath ?? null,
                    serverProjection?.runs ?? [],
                  )
                ? "Available once the thread's worktree is set up."
                : null;
  const branchAssistantText = useStableCallback((anchor: SideChatAnchor) =>
    sideChat.open(undefined, anchor),
  );
  const openSideChatStable = useStableCallback(() => void sideChat.open());
  const sendSideChatStable = useStableCallback(
    (prompt: string, context?: Parameters<typeof sideChat.open>[2]) =>
      sideChat.open(prompt, undefined, context),
  );
  const {
    onConfirmRevertStable,
    onForkFromRunStable: forkFromRun,
    onRevertTimelineTurnStable,
    rewindToReply,
  } = useTimelineRewind({
    environmentId,
    routeThreadRef,
    routeThreadKey,
    workspaceThreadRef,
    currentRouteThreadKeyRef,
    serverProjection,
    activeThread,
    timelineMessages,
    phase,
    isSendBusy,
    isRevertingCheckpoint,
    supportsConversationRollback,
    supportsRewindToReply: serverConfig?.environment.capabilities.rewindToReply === true,
    supportsRewindWithSummary: serverConfig?.environment.capabilities.rewindWithSummary === true,
    activeEnvironmentUnavailable,
    activeEnvironmentUnavailableLabel,
    promptRef,
    composerRef,
    composerDraftTarget,
    setThreadError,
    ...(forkHistoryPolicy === "require_native" ? { forkHistoryPolicy } : {}),
  });
  const onForkFromRunStable = useStableCallback(
    async (input: Parameters<typeof forkFromRun>[0]) => {
      if (forkHistoryPolicy === "require_native" && !forkHistoryPolicySupported) {
        if (activeThread) {
          setThreadError(
            activeThread.id,
            "Update this environment to require native history, or choose Automatic.",
          );
        }
        return;
      }
      await forkFromRun(input);
    },
  );
  const onCompactContext = () => {
    if (compactThreadUnavailable) return;
    void sendStandaloneCommand("/compact", "Failed to compact context.");
  };

  const {
    getModelDisabledReason,
    handleRuntimeModeChangeStable,
    onEnvModeChangeStable,
    onProviderModelSelectStable,
    onStartFromOriginChange,
    openProviderSetupStable,
  } = useComposerSelection({
    environmentId,
    composerDraftTarget,
    draftThread,
    activeThread,
    activeRuntime,
    activeProjectSettings,
    settings,
    providerStatuses,
    lockedProvider,
    supportsProviderSwitchingViaHandoff,
    multipleModelSelections,
    runtimeMode,
    isLocalDraftThread,
    canOverrideServerThreadEnvMode,
    setPendingServerThreadEnvModeEntry,
    setPendingServerThreadStartFromOriginByThreadId,
    scheduleComposerFocus: scheduleComposerFocusStable,
  });
  const { onResume, isResuming } = useComposerResume({
    environmentId,
    providerSwitch,
    routeThreadKey,
    currentRouteThreadKeyRef,
    activeThread,
    resumableRunId,
    hasHeldQueuedRuns,
    canResume,
    isSendBusy,
    isRevertingCheckpoint,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    runtimeMode,
    localCheckoutBranchMismatch,
    composerRef,
    composerDraftTarget,
    contextCarry: pendingContextCarry,
    persistThreadSettingsForNextTurn,
    clearUsageLimitsFor,
    scrollToEnd,
    setThreadError,
  });
  const providerSwitchSource = pendingHandoff?.from.at(-1);
  const stayOnSourceModel =
    providerSwitchSource?.model === undefined
      ? undefined
      : () =>
          onProviderModelSelectStable(providerSwitchSource.instanceId, providerSwitchSource.model!);
  const providerSwitchConsent = useAtomValue(providerSwitchConsentAtom(routeThreadKey));
  const providerSwitchPanel = (
    <ProviderSwitchConsentPanel
      environmentId={environmentId}
      routeThreadKey={routeThreadKey}
      current={providerSwitch}
      onQueueError={setThreadError}
      onStay={stayOnSourceModel}
      onSent={(sent, { draftCleared }) => {
        // As an ordinary send finishes: clear the error, limits notice and wake, then the cursor.
        setThreadError(activeThread?.id ?? null, null);
        clearUsageLimitsFor(routeThreadKey);
        acknowledgeActiveThreadWoke();
        if (currentRouteThreadKeyRef.current !== routeThreadKey) return;
        if (draftCleared) composerRef.current?.resetCursorState();
        if (sent.kind === "resume") scrollToEnd();
      }}
    />
  );
  const { onSend, onSendLater } = useComposerSend({
    waitingCardsEnabled: settings.waitingCardsEnabled,
    interruptSubmittedTurn,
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
    freshSessionAvailable: freshSessionCommandAvailable,
    contextCarry: pendingContextCarry,
    providerSwitch,
    sideChatRefreshAvailable,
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
    optimisticBlobPreviews: {
      track: (message) => optimisticBlobPreviews.track(threadId, message),
      release: (message) => optimisticBlobPreviews.release(threadId, message),
    },
    setFeedbackSubmissionsByThreadKey,
    setThreadError,
    anchorNewTurn,
    acknowledgeActiveThreadWoke,
    onSideChat: sideChat.available ? sendSideChatStable : undefined,
    sideChatDisabledReason,
    handleNewThreadInActiveProject,
    persistThreadSettingsForNextTurn,
    linkCheckoutPullRequest,
  });

  const onWorktreeSetupWorkLocally = () => {
    if (!worktreeSetup || worktreeSetup.phase !== "running" || !draftId) {
      return;
    }
    void cancelWorktreeSetup().then((cancelled) => {
      if (cancelled) setWorkLocallyResendDraftId(draftId);
    });
  };
  const onWorktreeSetupWorkLocallyStable = useStableCallback(onWorktreeSetupWorkLocally);
  const onComposerSendStable = useStableCallback(onSend);
  const onComposerSendLaterStable = useStableCallback((runAt: string) => {
    void onSendLater(runAt);
  });
  const sendLaterAvailable =
    isServerThread && serverConfig?.environment.capabilities.scheduledMessages === true;
  const sendPreviewAnnotation = (
    annotation: PreviewAnnotationPayload,
    image: ComposerImageAttachment | null,
  ) => {
    void onSend(undefined, "auto", "foreground", { annotation, image });
  };
  const sendPreviewAnnotationStable = useStableCallback(sendPreviewAnnotation);
  const onComposerResumeStable = useStableCallback(onResume);
  const onComposerCompactContextStable = useStableCallback(onCompactContext);
  const hasServerProjection = serverProjection !== null;
  const hasPendingHandoff = pendingHandoff !== null;
  const previousPendingHandoffRef = useRef<PendingHandoffRevealState>({
    threadKey: routeThreadKey,
    ready: hasServerProjection,
    pending: hasPendingHandoff,
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- brings the pending handoff row into view when a provider switch becomes pending
  useEffect(() => {
    const current: PendingHandoffRevealState = {
      threadKey: routeThreadKey,
      ready: hasServerProjection,
      pending: hasPendingHandoff,
    };
    const previous = previousPendingHandoffRef.current;
    previousPendingHandoffRef.current = current;
    if (shouldRevealPendingHandoff(previous, current)) scrollToEnd(true);
  }, [routeThreadKey, hasServerProjection, hasPendingHandoff, scrollToEnd]);
  const onExpandTimelineImage = (preview: ExpandedImagePreview) => {
    openExpandedImagePreview(routeThreadKey, preview, true);
  };
  const onExpandTimelineImageStable = useStableCallback(onExpandTimelineImage);
  const onExpandDraftImage = useStableCallback((preview: ExpandedImagePreview) => {
    openExpandedImagePreview(routeThreadKey, preview);
  });
  const queuedRunsControl =
    isServerThread && activeThread ? (
      <QueuedRunsControl
        ref={queuedRunsControlRef}
        steerShortcutLabel={shortcutLabelForCommand(keybindings, "thread.steerQueuedMessage", {
          context: { terminalFocus: false },
        })}
        editShortcutLabel={shortcutLabelForCommand(keybindings, "thread.editQueuedMessage", {
          context: { composerFocus: true },
        })}
        environmentId={activeThread.environmentId}
        threadId={activeThread.id}
        optimisticMessages={optimisticUserMessages}
        editingRunId={queuedRunEdit.editingRunId}
        editBlockedReason={queuedRunEditBlockedReason({
          openQuestionCount: pendingUserInputs.length,
        })}
        onEditQueuedRun={queuedRunEdit.beginEdit}
        onCancelEdit={queuedRunEdit.cancelEdit}
        takeBack={{
          blockedReason: scheduledEditBlockedReason,
          target: composerDraftTarget,
          restore: takeBackQueuedMessageStable,
        }}
        timestampFormat={timestampFormat}
        onOpenThread={onOpenRelatedThreadStable}
        onImageExpand={onExpandDraftImage}
      />
    ) : null;
  const resendAfterWorkLocally = () => {
    setWorkLocallyResendDraftId(null);
    void onComposerSendStable();
  };
  const resendAfterWorkLocallyStable = useStableCallback(resendAfterWorkLocally);
  const workLocallyResendReady =
    workLocallyResendDraftId !== null &&
    workLocallyResendDraftId === draftId &&
    isLocalDraftThread &&
    !isSendBusy &&
    !isRevertingCheckpoint &&
    !threadDetailLoading &&
    clientSettingsHydrated &&
    !needsLoadBalancing &&
    !activeEnvironmentUnavailable &&
    !activePendingUserInput &&
    !feedbackUploading;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- switches the draft to local mode, then resends the waiting message once sending is idle
  useEffect(() => {
    if (
      !workLocallyResendReady ||
      sendInFlightRef.current ||
      feedbackUploadsInFlightRef.current.has(routeThreadKey)
    ) {
      return;
    }
    if (sendEnvMode !== "local") {
      setDraftThreadContext(composerDraftTarget, { envMode: "local", startFromOrigin: false });
      return;
    }
    resendAfterWorkLocallyStable();
  }, [
    composerDraftTarget,
    feedbackUploadsInFlightRef,
    resendAfterWorkLocallyStable,
    sendInFlightRef,
    routeThreadKey,
    sendEnvMode,
    setDraftThreadContext,
    workLocallyResendReady,
  ]);

  const shownThreadSyncPhase = activeEnvironmentUnavailable ? null : delayedThreadSyncPhase;
  const hasThreadNow = attentionNow !== null || workNow !== null || goalNow !== null;
  const queuedRunCount = serverProjection ? getUserQueuedThreadRuns(serverProjection).length : 0;
  // The queue control is mounted for every server thread but joins the footer only while it shows
  // something, by its own rule: an optimistic message stops counting once the server has it.
  const hasQueuedTurns =
    queuedRunCount > 0 ||
    optimisticUserMessages.some(
      (message) =>
        message.inputIntent === "queued_turn" &&
        !serverProjection?.messages.some((committed) => committed.id === message.id),
    );
  // The pending handoff's choice sits at the end; a reader scrolled away learns of it here.
  const scrollToEndSummary =
    [
      pendingHandoff === null ? null : "Context handoff pending",
      childInputNow?.waitingLabel ?? null,
      queuedRunCount === 0 ? null : `${queuedRunCount} queued`,
    ]
      .filter((part) => part !== null)
      .join(" · ") || null;
  // The end of the timeline holds the thread's present and next turns: what it is doing now,
  // its lifecycle status, then your queued messages.
  const timelineFooter =
    pendingHandoff === null &&
    providerSwitchConsent === null &&
    !hasThreadNow &&
    threadStatusLine === null &&
    !hasQueuedTurns ? null : (
      <>
        {pendingHandoff === null ? null : (
          <div className="chat-content-lane">
            <HandoffRow
              environmentId={environmentId}
              endpoints={pendingHandoff}
              providers={providerStatuses}
              pending
              caption={providerSwitchPanel}
              control={
                // A queued message's edit keeps the carry it was queued with.
                contextCarryAvailable && !queuedRunEdit.isEditing ? (
                  <ContextCarryMenu
                    carry={pendingContextCarry}
                    summaryAvailable={contextCarrySummaryAvailable}
                    onCarryChange={onContextCarryChangeStable}
                  />
                ) : null
              }
            />
          </div>
        )}
        {pendingHandoff === null && providerSwitchConsent !== null ? (
          <div className="chat-content-lane">{providerSwitchPanel}</div>
        ) : null}
        <ThreadNow key={routeThreadKey} attention={attentionNow} work={workNow} goal={goalNow} />
        {threadStatusLine}
        {hasQueuedTurns ? queuedRunsControl : null}
      </>
    );

  const pendingSidebarFileDrops = useSidebarPendingFileDropStore((state) => state.pending);
  const consumePendingFileDrop = useSidebarPendingFileDropStore(
    (state) => state.consumePendingFileDrop,
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- hands pending sidebar file drops to the composer's imperative API once it mounts
  useEffect(() => {
    if (pendingSidebarFileDrops.length === 0) return;
    if (
      typeof composerDraftTarget === "string" ||
      !pendingSidebarFileDrops.some((drop) =>
        isSameSidebarThreadRef(composerDraftTarget, drop.threadRef),
      )
    ) {
      return;
    }
    if (!activeThread) return;
    if (!composerRef.current) {
      const raf = window.requestAnimationFrame(() => {
        if (!composerRef.current || typeof composerDraftTarget === "string") return;
        const files = consumePendingFileDrop(composerDraftTarget);
        if (files !== null) composerRef.current?.addDroppedFiles(files);
      });
      return () => window.cancelAnimationFrame(raf);
    }
    const files = consumePendingFileDrop(composerDraftTarget);
    if (files !== null) composerRef.current.addDroppedFiles(files);
  }, [
    activeThread,
    composerDraftTarget,
    composerRef,
    consumePendingFileDrop,
    pendingSidebarFileDrops,
  ]);

  const addDroppedFilesToComposer = useStableCallback(
    (files: Parameters<ChatComposerHandle["addDroppedFiles"]>[0]) =>
      composerRef.current?.addDroppedFiles(files),
  );
  const addDroppedFoldersToComposer = useStableCallback(
    (folders: Parameters<ChatComposerHandle["addDroppedFolders"]>[0]) =>
      composerRef.current?.addDroppedFolders(folders),
  );
  // Above the early return, where React Compiler can cache it for the side chat pane.
  const sideChatParentPanel = {
    hostRef:
      relatedWorkspace?.environmentId === routeThreadRef.environmentId
        ? relatedWorkspace
        : routeThreadRef,
    openToolDiff: onOpenToolDiffStable,
    runShellCommand: runSideChatShellCommandStable,
  };

  const bringArchiveBack = async (parent: ScopedThreadRef, archive: ScopedThreadRef) => {
    if (!readEnvironmentScope(parent.environmentId, AuthOrchestrationOperateScope)) return;
    bringThreadToDraft(parent, archive, "Earlier conversation");
    if (parent.threadId !== routeThreadRef.threadId) {
      await navigate({ to: "/$environmentId/$threadId", params: parent });
    }
    focusThreadDraft(parent);
  };

  const inlineSideChats = new Map<MessageId, Array<(typeof sideChatShells)[number]>>();
  const unplacedSideChats: Array<(typeof sideChatShells)[number]> = [];
  const hasUnanchoredSideChats = sideChatShells.some(
    (child) => !child.lineage.sideChatAnchor && !child.lineage.contextArchive,
  );
  const assistantRepliesByRun = new Map<RunId, MessageId>();
  if (hasUnanchoredSideChats) {
    for (const message of timelineMessages) {
      if (message.role === "assistant" && message.runId && !message.streaming) {
        assistantRepliesByRun.set(message.runId, message.id);
      }
    }
  }
  for (const child of sideChatShells) {
    if (child.lineage.contextArchive !== undefined) continue;
    const source =
      child.lineage.sideChatAnchor?.messageId ??
      (child.forkedFrom?.type === "run"
        ? assistantRepliesByRun.get(child.forkedFrom.runId)
        : undefined);
    if (!source) {
      unplacedSideChats.push(child);
      continue;
    }
    const branches = inlineSideChats.get(source);
    if (branches) branches.push(child);
    else inlineSideChats.set(source, [child]);
  }
  const renderInlineBranch = (child: (typeof sideChatShells)[number]) =>
    displayedThreadRef ? (
      <InlineSideChat
        key={child.id}
        child={child}
        depth={inlineSideChatDepth + 1}
        parentRef={displayedThreadRef}
        parentPanel={parentPanel ?? sideChatParentPanel}
        expansion={inlineExpansion}
        onFocusParentComposer={scheduleComposerFocusStable}
      />
    ) : null;

  const composerRowItems = useThreadComposerRowItems({
    threadRef: !embedded && isServerThread ? activeThreadRef : null,
    chipsThreadRef: embedded ? null : activeThreadRef,
    branch: activeThreadBranch,
    gitStatus: gitStatusQuery.data,
    agents: serverProjection?.subagents,
  });

  const canAttachPreviewFile =
    canOperateThread &&
    supportsAttachmentUploads &&
    !isProviderSubagent &&
    activeThreadRef !== null;
  const onAttachPreviewFile = useStableCallback(async (readFile: () => Promise<File>) => {
    if (
      !canAttachPreviewFile ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return;
    await composerRef.current?.attachPreviewFile(readFile).catch((cause: unknown) => {
      if (currentRouteThreadKeyRef.current !== routeThreadKey) return;
      toastManager.add({
        type: "error",
        title: gt("Unable to add to chat"),
        description: cause instanceof Error ? cause.message : gt("The attachment is unavailable."),
      });
    });
  });

  if (!activeThread) {
    return embedded ? null : <NoActiveThreadState />;
  }

  const renderPanelSurface = (
    surface: RightPanelSurface | null,
    visible: boolean,
    layoutVersion?: string,
    focused = true,
  ) =>
    activeThreadRef ? (
      <RightPanelSurfaceContent
        surface={surface}
        activeSurfaceId={focused ? (surface?.id ?? null) : null}
        threadRef={activeThreadRef}
        startedThread={isServerThread}
        environmentId={activeThread.environmentId}
        visible={visible}
        layoutVersion={layoutVersion}
        composerDraftTarget={composerDraftTarget}
        keybindings={keybindings}
        configuredPreviewUrls={configuredPreviewUrls}
        workspaceMutationId={workspaceMutationId}
        getShortcutContext={getShortcutContextStable}
        onSendAnnotation={sendPreviewAnnotationStable}
        onCloseSurface={closeRightPanelSurface}
        sideChatParentPanel={sideChatParentPanel}
        terminal={{
          launchContext: activeTerminalLaunchContext ?? null,
          keybindings,
          onAddTerminalContext: addTerminalContextToDraftStable,
          onCloseTerminal: closePanelTerminalStable,
        }}
        pullRequest={{
          capabilityKnown: pullRequestsCapabilityKnown,
          supported: supportsPullRequests,
          projectId: activeThread.projectId,
          pullRequests: visiblePullRequests,
          linkedPullRequest: linkedThreadPullRequest,
          branchPullRequest: activeThreadShell?.branchPullRequest ?? activeThread.branchPullRequest,
        }}
        files={{
          projectId: activeProject?.id,
          projectName: activeProject?.title ?? null,
          workspaceRoot: activeWorkspaceRoot,
          availableEditors,
          pendingSurfaceIds: pendingFileSurfaceIds,
          onAttachFile: canAttachPreviewFile ? onAttachPreviewFile : undefined,
          onOpenFile: openFileSurfaceStable,
          onPendingChange: handleFilePendingChangeStable,
        }}
      />
    ) : null;
  const workspaceFileDropHandlers = makeWorkspaceFileDropHandlers({
    setDragActive: setIsWorkspaceFileDragActive,
    addFiles: addDroppedFilesToComposer,
    addFolders: addDroppedFoldersToComposer,
  });

  const canBringBackFork =
    canOperateThread &&
    forkParentRef !== null &&
    serverProjection?.runs.some((run) => run.userMessageId !== null) === true;
  const bringForkBack = async () => {
    if (!canBringBackFork || forkParentRef === null) return;
    bringThreadToDraft(forkParentRef, routeThreadRef, activeThread.title);
    if (!revealWorkspaceThread(workspaceThreadRef, forkParentRef)) {
      await navigate({ to: "/$environmentId/$threadId", params: forkParentRef });
    }
    focusThreadDraft(forkParentRef);
  };
  const headerRelationship = ((): ThreadHeaderRelationship | null => {
    const openParent = (
      parentRef: ScopedThreadRef,
      parent: Parameters<typeof resolveThreadOpenRoute>[1] = null,
    ) => {
      if (revealWorkspaceThread(workspaceThreadRef, parentRef)) return;
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(resolveThreadOpenRoute(parentRef, parent)),
      });
    };
    const subagentParentRef = parentSubagentThreadRef ?? delegatedFromRef;
    if (subagentParentRef !== null) {
      const provider = selectedProviderEntry
        ? {
            driverKind: selectedProviderEntry.driverKind,
            displayName: selectedProviderEntry.displayName,
            accentColor: selectedProviderEntry.accentColor,
            acpRegistryAgentId: selectedProviderEntry.acpRegistryAgentId,
            acpRegistryIconUrl: selectedProviderEntry.acpRegistryIconUrl,
          }
        : null;
      const local = parentSubagentThreadRef !== null;
      return {
        kind: "subagent",
        title:
          (local
            ? parentSubagentThread?.title
            : (delegatedFromThread?.title ?? delegatedFrom?.title)) ?? "Parent thread",
        environmentLabel: local
          ? undefined
          : (delegatedFromEnvironment?.label ?? activeThread.linkOrigin?.label),
        provider,
        open:
          local || delegatedFromEnvironment !== null
            ? () => openParent(subagentParentRef, local ? parentSubagentThread : null)
            : undefined,
      };
    }
    if (forkParentRef !== null) {
      return {
        kind: "fork",
        title: forkParentThread?.title ?? "Parent thread",
        open: () => openParent(forkParentRef, forkParentThread),
        onBringBack: canBringBackFork ? () => void bringForkBack() : undefined,
      };
    }
    if (sideChatParentRef !== null && sideChatSource !== null) {
      return {
        kind: "child",
        title: sideChatParent?.title ?? "Parent thread",
        open: sideChatSource.open,
        openLabel: sideChatSource.label,
      };
    }
    return null;
  })();
  const chatHeaderProps = {
    activeThreadEnvironmentId: activeThread.environmentId,
    activeThreadId: activeThread.id,
    isServerThread,
    activeThreadTitle: activeThread.title,
    activeThreadLinkOrigin: activeThreadShell?.linkOrigin?.label ?? null,
    activeThreadDelegateRole: activeThreadShell?.delegateRole,
    activeProject: activeProject ?? null,
    relationship: headerRelationship,
    rightPanelOpen: false,
    onOpenSideChat: sideChatsOffered && sideChat.available ? openSideChatStable : undefined,
    onOpenChanges: isServerThread && isGitRepo ? openChangesFromThreadPanelStable : undefined,
    onNewThreadInProject: handleNewThreadInActiveProjectStable,
    onOpenProjectSettings: activeDraftLogicalProjectKey
      ? handleOpenDraftProjectSettingsStable
      : undefined,
    onFindInThread: threadFindEnabled ? openThreadFindStable : undefined,
  };
  const conversationHeader = embedded ? null : (
    <ChatHeaderBar tiled={tiledWorkspace} reserveTitleBarControlInset={reserveTitleBarControlInset}>
      <ChatHeader {...chatHeaderProps} compact={!reserveTitleBarControlInset} />
    </ChatHeaderBar>
  );
  const showComposerRowAlone =
    !showComposerContextStrip && composerRowItems.some((item) => !item.hidden);
  const conversationColumn = (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col",
        inlineSideChat ? "overflow-x-clip" : "overflow-x-hidden",
      )}
      data-chat-column={tiledWorkspace ? "route" : "pane"}
      onMouseUp={preventMiddleClickPasteOutsideEditable}
    >
      {tiledWorkspace ? null : conversationHeader}

      <div
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1",
          inlineSideChat ? "[container-type:inline-size]" : "[container-type:size]",
        )}
      >
        <ThreadFindCanvas
          findOptions={{
            skills: timelineSkills,
            progressive: serverConfig?.threadFindProgressive === true,
            thread: activeThreadRef,
            enabled: threadFindEnabled,
          }}
          store={chatCanvasStore}
          threadRef={embedded || isServerThread || detailsAllInViews ? null : activeThreadRef}
          preview={canvasPreview}
          detailsCardTopInset={isThreadFindActive ? THREAD_FIND_BAR_RESERVED_HEIGHT : 0}
          composerOverlayElement={
            isDraftHeroState || inlineSideChat ? null : composerOverlayElement
          }
          data-chat-workspace-drop-target="true"
          data-inline-side-chat-canvas={inlineSideChat || undefined}
          onDragEnter={workspaceFileDropHandlers.onDragEnter}
          onDragOver={workspaceFileDropHandlers.onDragOver}
          onDragLeave={workspaceFileDropHandlers.onDragLeave}
          onDrop={workspaceFileDropHandlers.onDrop}
        >
          <ThreadFind onClose={focusComposerStable} />
          {embedded && !detailsInViews ? null : (
            <>
              <BranchRestoreConfirmHost
                threadKey={activeThreadKey}
                threadBranch={localCheckoutBranchMismatch?.threadBranch ?? ""}
                canWriteSourceControl={canWriteSourceControl}
                onConfirm={handleSwitchCheckoutToThreadStable}
              />

              <ThreadDetailsPanel
                anchor={threadPanelPopoverAnchorRef}
                handle={threadPanelPopoverHandle}
                forceNewWorktree={multipleModelSelections !== null}
                environmentId={activeThread.environmentId}
                threadId={activeThread.id}
                projectId={activeThread.projectId}
                worktreePath={activeThread.worktreePath}
                isServerThread={isServerThread}
                {...(draftId ? { draftId } : {})}
                composerDraftTarget={composerDraftTarget}
                activeProjectName={activeProject?.title}
                activeProjectScripts={activeProject ? activeProjectScripts : undefined}
                preferredScriptId={
                  activeProject ? (lastInvokedScriptByProjectId[activeProject.id] ?? null) : null
                }
                keybindings={keybindings}
                availableEditors={availableEditors}
                showOpenInPicker={showOpenInPicker}
                openInShortcutEnabled={
                  !(
                    rightPanelOpen &&
                    (activeRightPanelSurface?.kind === "files" ||
                      (activeRightPanelSurface?.kind === "file" &&
                        activeRightPanelSurface.attachment === undefined))
                  )
                }
                gitCwd={gitCwd}
                workspaceMutationId={workspaceMutationId}
                isGitRepo={isGitRepo}
                envLocked={envLocked}
                availableEnvironments={logicalProjectEnvironments}
                autoEnvironmentLabel={autoEnvironmentLabel}
                onAutoEnvironment={
                  draftId &&
                  !envLocked &&
                  canAutoBalanceEnvironments &&
                  loadBalancingSettings.loadBalancingEnabled
                    ? onAutoEnvironmentStable
                    : undefined
                }
                {...(canChangeEnvironment
                  ? { onEnvironmentChange: onEnvironmentChangeStable }
                  : {})}
                onEnvModeChange={onEnvModeChangeStable}
                envMode={envMode}
                {...(canOverrideServerThreadEnvMode
                  ? {
                      activeThreadBranchOverride: activeThreadBranch,
                      onActiveThreadBranchOverrideChange: setPendingServerThreadBranch,
                    }
                  : {})}
                startFromOrigin={startFromOrigin}
                onStartFromOriginChange={onStartFromOriginChange}
                {...(canCheckoutPullRequestIntoThread
                  ? { onCheckoutPullRequestRequest: openPullRequestDialogStable }
                  : {})}
                onComposerFocusRequest={scheduleComposerFocusStable}
                {...(isServerThread && isGitRepo
                  ? { onOpenChanges: openChangesFromThreadPanelStable }
                  : {})}
                onRunProjectScript={runProjectScriptStable}
                onAddProjectScript={saveProjectScriptStable}
                onUpdateProjectScript={updateProjectScriptStable}
                onDeleteProjectScript={deleteProjectScriptStable}
                usage={{
                  providerInstanceId: activeProviderInstanceId,
                  providers: providerStatuses,
                  sources: serverConfig?.usageLimitSources ?? EMPTY_USAGE_LIMIT_SOURCES,
                  contextWindow: activeContextWindow,
                  cost: activeThreadApiCost,
                }}
                cardless={embedded || isServerThread}
              />

              <PullRequestThreadDialogHost
                threadKey={activeThreadKey}
                environmentId={activeThread.environmentId}
                threadId={activeThread.id}
                cwd={activeProject?.workspaceRoot ?? null}
                onPrepared={handlePreparedPullRequestThreadStable}
              />
            </>
          )}
          {isWorkspaceFileDragActive ? <WorkspaceFileDropOverlay /> : null}
          <ChatBannerLane
            environmentId={activeThread.environmentId}
            providerStatus={visibleProviderStatus}
            providerStatusDismissalKey={providerStatusDismissalKey}
            onOpenProviderSetup={openProviderSetupStable}
            threadId={activeThread.id}
            threadError={timelineThreadError}
            threadErrorClass={
              threadErrorIsServerRuntimeError ? (serverRuntime?.lastErrorClass ?? null) : null
            }
            threadErrorCode={
              threadErrorIsServerRuntimeError ? (serverRuntime?.lastErrorCode ?? null) : null
            }
            threadErrorBannerKey={threadErrorBannerKey}
            setThreadError={setThreadError}
            setThreadErrorBannerDismissTick={setThreadErrorBannerDismissTick}
          />
          <div
            {...conversationArea}
            className="relative flex min-h-0 flex-1 flex-col bg-background"
          >
            {activeThreadRef &&
            activeThread.id.startsWith("import:") &&
            activeProviderThread?.driver === "claudeAgent" &&
            activeThread.latestRun === null ? (
              <ImportedSessionProgress
                key={activeThreadKey}
                threadRef={activeThreadRef}
                timestampFormat={timestampFormat}
              />
            ) : null}
            <WorkspaceMutationIdContext value={workspaceMutationId}>
              {/* Unknown until the thread loads, and a remembered timeline can show before that. */}
              <RemoteMediaConsentContext
                value={
                  isServerThread &&
                  (serverProjection == null || serverProjection.thread.looksOnly !== undefined)
                }
              >
                <ThreadTimeline
                  inFlow={inlineSideChat}
                  pendingApprovals={pendingApprovals}
                  approvalStatuses={approvalCards.statuses}
                  discussingApproval={approvalCards.discussing}
                  heldApprovalRequestIds={heldApprovalRequestIds}
                  respondingRequestIds={respondingRequestIds}
                  onRespondToApproval={onRespondToApprovalStable}
                  canOperateThread={canOperateThread}
                  threadDetailRef={routeThreadDetailRef}
                  entriesInput={timelineEntriesInput}
                  inlineArchiveRunIds={inlineArchiveRunIds}
                  contextArchives={contextArchives.length > 0 ? contextArchives : undefined}
                  archiveImportedHistory={serverProjection?.thread.historyOrigin === "v1_import"}
                  renderContextArchive={
                    displayedThreadRef === null || contextArchives.length === 0
                      ? undefined
                      : (row, onToggle) => (
                          <ContextArchiveRow
                            parent={displayedThreadRef}
                            host={(parentPanel ?? sideChatParentPanel).hostRef}
                            threadId={row.threadId}
                            expanded={row.expanded}
                            onToggle={onToggle}
                            content={
                              row.expanded && row.splitAfterRunOrdinal !== undefined ? (
                                <SideChatPane
                                  hostRef={(parentPanel ?? sideChatParentPanel).hostRef}
                                  threadId={row.threadId}
                                  inlineParentRef={displayedThreadRef}
                                  inlineDepth={inlineSideChatDepth + 1}
                                  inlineExpansion={inlineExpansion}
                                  onFocusParentComposer={scheduleComposerFocusStable}
                                  onOpenTab={() =>
                                    useRightPanelStore
                                      .getState()
                                      .openSideChat(
                                        (parentPanel ?? sideChatParentPanel).hostRef,
                                        row.threadId,
                                        getClientSettings().linkTileDestination,
                                      )
                                  }
                                  parentPanel={parentPanel ?? sideChatParentPanel}
                                />
                              ) : undefined
                            }
                            onBringBack={
                              canOperateThread
                                ? () =>
                                    void bringArchiveBack(
                                      displayedThreadRef,
                                      scopeThreadRef(
                                        displayedThreadRef.environmentId,
                                        row.threadId,
                                      ),
                                    )
                                : undefined
                            }
                          />
                        )
                  }
                  draftEntries={isServerThread ? null : draftTimelineEntries}
                  questionDismissals={questionDismissals}
                  historyComplete={!serverThreadHistory.hasMoreHistory}
                  activeThreadKey={activeThreadKey}
                  syncing={threadSyncPhase !== null}
                  detailLoading={threadDetailLoading}
                  citationRequest={citationRequest}
                  citationHistory={citationHistory}
                  onCiteAssistantText={citeAssistantTextStable}
                  onBranchAssistantText={canBranchAssistantText ? branchAssistantText : undefined}
                  stableSideChatRunIds={stableSideChatRunIds}
                  commentsEnabled={commentsEnabled}
                  inlineSideChats={
                    inlineSideChats.size > 0
                      ? (messageId) =>
                          (inlineSideChats.get(messageId) ?? []).map((child) => ({
                            id: child.id,
                            anchor: child.lineage.sideChatAnchor,
                            node: renderInlineBranch(child),
                          }))
                      : undefined
                  }
                  inlineBranchHeader={
                    unplacedSideChats.length > 0 && displayedThreadRef ? (
                      <div className="mt-1.5 flex flex-col gap-1">
                        {unplacedSideChats.map(renderInlineBranch)}
                      </div>
                    ) : null
                  }
                  branchOriginMessageIds={branchOriginMessageIds}
                  inlineSideChatMarkers={inlineSideChatMarkers}
                  onReplyToResponse={replyToResponseStable}
                  {...(isServerThread &&
                  canOperateThread &&
                  !isSubagentThread &&
                  !activeThread.lineage.sideChat
                    ? { rewindToReply }
                    : {})}
                  {...(activeProject
                    ? { onRunShellCommand: parentPanel?.runShellCommand ?? runShellCommandStable }
                    : {})}
                  isWorking={isWorking}
                  runlessWorkActive={runlessWorkStartedAt !== null}
                  isCompacting={isCompacting}
                  turnBlockedOnUser={
                    turnBlockedOnUser(serverProjection, activeActivityRun?.runId) ||
                    // A secret request has no runtime request; the shell carries it.
                    activeThreadShell?.source.pendingRuntimeRequest?.userOnly === true
                  }
                  awaitingUser={
                    activePendingApproval !== null
                      ? "approval"
                      : activePendingUserInput !== null ||
                          // A secret request has no runtime request; the shell carries it.
                          activeThreadShell?.hasPendingUserInput === true
                        ? "input"
                        : null
                  }
                  awaitingRequestId={
                    activePendingApproval?.requestId ?? activePendingUserInput?.requestId ?? null
                  }
                  activeTurnStartedAt={activeWorkStartedAt}
                  providerStartingLabel={activeActivityRun?.providerStartingLabel ?? null}
                  worktreeSetup={worktreeSetup}
                  onCancelWorktreeSetup={onCancelWorktreeSetupStable}
                  retryableWorkspacePreparationRunIds={retryableWorkspacePreparationRunIds}
                  onRetryWorkspacePreparation={onRetryWorkspacePreparationStable}
                  {...(draftId
                    ? { onWorktreeSetupWorkLocally: onWorktreeSetupWorkLocallyStable }
                    : {})}
                  {...(onOpenWorktreeSetupTerminal ? { onOpenWorktreeSetupTerminal } : {})}
                  isPreparingWorktree={isPreparingWorktree}
                  footer={timelineFooter}
                  syncStatus={
                    shownThreadSyncPhase ? <ThreadSyncLine phase={shownThreadSyncPhase} /> : null
                  }
                  listRef={legendListRef}
                  runs={serverProjection?.runs ?? []}
                  latestRun={activeActivityRun}
                  runTimes={serverProjection ? finishedRunTimes(serverProjection.runs) : undefined}
                  announcedRun={announcedRun(activeActivityRun, serverProjection?.runs ?? [])}
                  announcedRunReactionOnly={
                    activeThreadShell?.latestRunReactionOnly === true &&
                    activeActivityRun?.runId === activeThreadShell.latestRun?.runId
                  }
                  detailBehindShell={isDetailBehindShell(
                    activeLatestRun,
                    activeThreadShell?.latestRun ?? null,
                  )}
                  runningRunId={activeRunningTurnId}
                  turnDiffSummaries={turnDiffSummaries}
                  activeThreadEnvironmentId={
                    displayedThreadRef?.environmentId ?? activeThread.environmentId
                  }
                  routeThreadKey={displayedTimelineKey}
                  displayThreadKey={displayedTimelineKey}
                  scrollPositionKey={besideScrollPositionKey}
                  announceTurnStatus={!isProviderSubagent}
                  onOpenToolDiff={parentPanel?.openToolDiff ?? onOpenToolDiffStable}
                  // Side chat runs keep no checkpoints to diff, and a fork would promote the side chat.
                  {...(embedded
                    ? {}
                    : { onOpenTurnDiff: onOpenTurnDiffStable, onForkFromRun: onForkFromRunStable })}
                  onOpenThread={onOpenRelatedThreadStable}
                  parentThreadLink={parentThreadLink}
                  workflowOpening={workflowOpening}
                  supportsConversationRollback={supportsConversationRollback}
                  threadStartCheckpointAvailable={threadStartCheckpointAvailable}
                  availableRevertTurnCounts={availableRevertTurnCounts}
                  onRevertToTurnCount={onRevertTimelineTurnStable}
                  onUseArtifactTemplate={insertArtifactTemplateStable}
                  onSendAppMessage={sendAppMessageStable}
                  isRevertingCheckpoint={isRevertingCheckpoint}
                  onImageExpand={onExpandTimelineImageStable}
                  onFileOpen={openFileAttachmentStable}
                  onFileDownload={downloadFileAttachmentStable}
                  markdownCwd={gitCwd ?? undefined}
                  resolvedTheme={resolvedTheme}
                  timestampFormat={timestampFormat}
                  workspaceRoot={activeWorkspaceRoot}
                  skills={timelineSkills}
                  anchorMessageId={timelineAnchorMessageId}
                  onAnchorReady={onTimelineAnchorReadyStable}
                  onAnchorSizeChanged={onTimelineAnchorSizeChangedStable}
                  contentInsetEndAdjustment={composerTimelineInset}
                  liveFollowEnabled={timelineLiveFollowEnabled}
                  onIsAtEndChange={onIsAtEndChangeStable}
                  onViewportAttach={attachTimelineViewportStable}
                  onFooterGrow={onTimelineFooterGrowStable}
                  hideEmptyPlaceholder={isDraftHeroState || threadDetailLoading}
                  emptyPlaceholderInset={composerReservedHeight}
                  topFadeEnabled={!hasTimelineTopBanner}
                  {...(threadHistoryControls === undefined
                    ? {}
                    : { historyControls: threadHistoryControls })}
                  {...(userTurns === undefined
                    ? {}
                    : { userTurns, onRevealMessage: revealUserTurn })}
                  {...(isServerThread ? { onRevealBookmark: revealBookmark } : {})}
                />
              </RemoteMediaConsentContext>
            </WorkspaceMutationIdContext>

            {!inlineSideChat &&
              !showComposerTimelineNavigation &&
              showScrollToBottom &&
              !isThreadFindActive && (
                <ScrollToEndButton
                  bottom={scrollToEndClearance + 4}
                  summary={scrollToEndSummary}
                  onScrollToEnd={() => scrollToEnd(true)}
                />
              )}
          </div>

          <div
            {...workspaceAreaProps("composer", 2, showProviderSubagentBar ? "Subagent" : undefined)}
            ref={(overlay: HTMLDivElement) => {
              const releaseClearance = dockedToolClearanceRef(overlay);
              if (!inlineSideChat) {
                setComposerOverlayElement(overlay);
                attachFollowComposerOverlay(overlay);
              }
              return () => {
                releaseClearance?.();
                if (inlineSideChat) return;
                setComposerOverlayElement(null);
                attachFollowComposerOverlay(null);
              };
            }}
            // A rewind with a summary waits on a running turn, so Stop must stay reachable;
            // the send-disabled reason still blocks sending.
            inert={isRevertingCheckpoint && phase !== "running"}
            data-chat-composer-overlay="true"
            className={cn(
              inlineSideChat
                ? "docked-tool-clearance relative py-1"
                : isDraftHeroState
                  ? "docked-tool-composer-clearance pointer-events-none absolute inset-0 z-20 flex items-center [@media(max-height:34rem)]:items-end"
                  : "docked-tool-composer-clearance pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-1.5 sm:pt-2",
            )}
          >
            <div ref={draftHeroTransitionGroupRef} className="chat-composer-lane w-full">
              <div
                ref={threadPanelPopoverAnchorRef}
                data-chat-composer-stack="true"
                data-chat-composer-thread={routeThreadKey}
                className="pointer-events-auto relative z-10 mx-auto w-full max-w-(--chat-content-max-width)"
              >
                {isDraftHeroState ? (
                  <div className="absolute inset-x-0 bottom-full">
                    <div
                      className="pb-4"
                      style={
                        forceExpandedMobileComposer
                          ? { viewTransitionName: MOBILE_DRAFT_HEADLINE_VIEW_TRANSITION_NAME }
                          : undefined
                      }
                    >
                      <DraftHeroHeadline
                        draftId={draftId}
                        activeProjectRef={activeProjectRef}
                        activeProjectTitle={activeProject?.title ?? null}
                      />
                    </div>
                  </div>
                ) : null}
                <div
                  ref={draftHeroComposerAnchorRef}
                  className="relative z-10"
                  style={
                    forceExpandedMobileComposer
                      ? { viewTransitionName: MOBILE_COMPOSER_VIEW_TRANSITION_NAME }
                      : undefined
                  }
                >
                  <ChildThreadApprovals threadRef={activeThreadRef} titles={childApprovalTitles} />
                  {composerMounted && threadWaiting !== null && !composerRequestOpen ? (
                    <ComposerOverrideReceipts threadRef={threadWaiting.threadRef} />
                  ) : null}
                  <div ref={setComposerLocalControlsOutlet} />
                  <div className="relative">
                    <ComposerSurface.Shell contextRow={showComposerContextStrip}>
                      <ComposerSurface.Host
                        inert={queuedRunEdit.isSaving}
                        aria-busy={queuedRunEdit.isSaving}
                      >
                        <div className="relative z-10">
                          {showProviderSubagentBar ? (
                            <ProviderSubagentBar
                              provider={selectedProviderEntry ?? null}
                              showInstanceBadge={
                                selectedProviderEntry !== undefined &&
                                shouldShowInstanceBadge(
                                  selectedProviderEntry,
                                  providerInstanceEntries,
                                )
                              }
                              modelLabel={providerSubagentModelLabel}
                              effortLabel={providerSubagentEffortLabel}
                              status={providerSubagentStatus}
                              onOpenParent={parentThreadLink?.open ?? null}
                              actions={
                                selectedProviderEntry?.driverKind === "antigravity" ? (
                                  <NativeChildWorkDialog
                                    environmentId={environmentId}
                                    threadId={threadId}
                                  />
                                ) : null
                              }
                            />
                          ) : null}
                          {!composerMounted ? null : (
                            <ChatComposer
                              localControlsOutlet={composerLocalControlsOutlet}
                              renderLocalControls={
                                isServerThread && activeThreadRef
                                  ? (stash) => (
                                      <ComposerLocalControls
                                        stash={stash}
                                        scheduledEdit={{
                                          blockedReason: scheduledEditBlockedReason,
                                          restore: restoreScheduledMessageStable,
                                        }}
                                        threadRef={activeThreadRef}
                                        waiting={threadWaiting}
                                        stepAside={composerRequestOpen}
                                        commentsEnabled={commentsEnabled}
                                        navigation={
                                          showComposerTimelineNavigation ? (
                                            <TimelineNavigationControls
                                              previous={promptNavigation.previous}
                                              next={promptNavigation.next}
                                              awayFromEnd={showScrollToBottom}
                                              summary={scrollToEndSummary}
                                              onPrevious={() => promptNavigation.go("previous")}
                                              onNext={() => promptNavigation.go("next")}
                                              onEnd={scrollToEndFromComposer}
                                            />
                                          ) : undefined
                                        }
                                      />
                                    )
                                  : undefined
                              }
                              footerLeadingControls={
                                isServerThread ? (
                                  <>
                                    {sideChatRefreshAvailable &&
                                    !inlineSideChat &&
                                    (activeThread.lineage.sideChat ||
                                      serverConfig?.environment.capabilities.sideChatAutoContext !==
                                        true) ? (
                                      <SideChatContextButton threadKey={routeThreadKey} />
                                    ) : null}
                                    {(() => {
                                      const forkSource =
                                        activeThread.lineage.sideChat === true
                                          ? null
                                          : resolveLatestForkableAssistantItem({
                                              visibleTurnItems: serverVisibleTurnItems,
                                              runs: serverProjection?.runs ?? [],
                                            });
                                      return (
                                        <ComposerConversationMenu
                                          key={activeThreadKey}
                                          // A side chat pane has its own Hand off in its header.
                                          handoffSource={
                                            embedded
                                              ? null
                                              : scopeThreadRef(
                                                  activeThread.environmentId,
                                                  activeThread.id,
                                                )
                                          }
                                          locationThread={
                                            embedded
                                              ? null
                                              : scopeThreadRef(
                                                  activeThread.environmentId,
                                                  activeThread.id,
                                                )
                                          }
                                          location={
                                            showComposerContextStrip ? composerLocationRef : null
                                          }
                                          fork={
                                            forkSource
                                              ? {
                                                  environmentId: activeThread.environmentId,
                                                  source: forkSource,
                                                  disabledReason: activeEnvironmentUnavailable
                                                    ? "The environment is unavailable."
                                                    : !canOperateThread
                                                      ? "You don’t have permission to fork this thread."
                                                      : null,
                                                  onFork: onForkFromRunStable,
                                                }
                                              : null
                                          }
                                          sideChat={
                                            sideChatsOffered && sideChat.available
                                              ? {
                                                  disabledReason: sideChatDisabledReason,
                                                  onOpen: openSideChatStable,
                                                }
                                              : null
                                          }
                                        />
                                      );
                                    })()}
                                  </>
                                ) : undefined
                              }
                              cornerControls={
                                isServerThread &&
                                !embedded &&
                                activeThread.lineage.contextArchive &&
                                sideChatParentRef &&
                                canOperateThread ? (
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    onClick={() =>
                                      void bringArchiveBack(sideChatParentRef, routeThreadRef)
                                    }
                                  >
                                    Bring back
                                  </Button>
                                ) : undefined
                              }
                              canOperateThread={canOperateThread}
                              reportedModelSelection={reportedModelSelection}
                              multipleModelSelections={multipleModelSelections}
                              supportsMultipleModels={
                                serverConfig?.environment.capabilities.requiredWorktreeBootstrap ===
                                true
                              }
                              onMultipleModelSelectionsChange={setMultipleModelSelectionsStable}
                              composerRef={composerRef}
                              composerDraftTarget={composerDraftTarget}
                              environmentId={environmentId}
                              attachmentUploadsCapabilityKnown={attachmentUploadsCapabilityKnown}
                              supportsAttachmentUploads={supportsAttachmentUploads}
                              supportsQuestionAttachments={supportsQuestionAttachments}
                              maxFileAttachmentBytes={maxFileAttachmentBytes}
                              routeKind={routeKind}
                              routeThreadRef={routeThreadRef}
                              draftId={draftId}
                              activeThreadId={activeThreadId}
                              activeThread={activeThread}
                              activeThreadRuns={serverProjection?.runs ?? EMPTY_RUNS}
                              promptHistoryEntries={timelineEntries}
                              forceExpandedOnMobile={
                                forceExpandedMobileComposer && isDraftHeroState
                              }
                              projectSelectionRequired={
                                isLocalDraftThread && activeProject === null
                              }
                              phase={phase}
                              canSteer={!compactionBlocksSteer && sendWaitPlaceholder === null}
                              followUpBehavior={resolvedFollowUpBehavior}
                              waitPlaceholder={sendWaitPlaceholder}
                              canInterrupt={canInterruptRunningThread}
                              isSendBusy={
                                (isSendBusy && !sendQueuesBehindSetup) ||
                                (setupQueueSendThreadKey !== null &&
                                  setupQueueSendThreadKey === activeThreadKey) ||
                                queuedRunEdit.isSaving ||
                                isResuming
                              }
                              canResume={canResume}
                              isRevertingCheckpoint={isRevertingCheckpoint}
                              sendDisabledReason={
                                !canOperateThread
                                  ? "This connection cannot change threads."
                                  : isEnvironmentChanging
                                    ? "Preparing machine"
                                    : isRevertingCheckpoint
                                      ? "Rewinding conversation"
                                      : feedbackUploading
                                        ? "Sending feedback"
                                        : threadDetailLoading
                                          ? "Messages loading"
                                          : worktreeSetupBlocksSend
                                            ? "Preparing worktree"
                                            : projectCloneSendBlockReason
                              }
                              isPreparingWorktree={isPreparingWorktree && !sendQueuesBehindSetup}
                              bannerItems={
                                isDraftHeroState ? EMPTY_COMPOSER_BANNER_ITEMS : composerBannerItems
                              }
                              sideChatAvailable={sideChat.available}
                              sideChatDisabledReason={sideChatDisabledReason}
                              onFreshSession={
                                freshSessionCommandAvailable ? armFreshSessionStable : undefined
                              }
                              onUsageLimitsCommand={
                                usageLimitsOffered &&
                                usageLimitsKey !== null &&
                                !composerHasNonPromptContent
                                  ? openUsageLimits
                                  : undefined
                              }
                              environmentUnavailable={activeEnvironmentUnavailableState}
                              activePendingApproval={activePendingApproval}
                              pendingApprovals={pendingApprovals}
                              onHeldRequestIdsChange={onHeldRequestIdsChange}
                              pendingUserInputs={pendingUserInputs}
                              activePendingIsResponding={activePendingIsResponding}
                              respondingRequestIds={respondingRequestIds}

                              runtimeMode={runtimeMode}
                              defaultRuntimeMode={defaultRuntimeMode}
                              lockedProvider={modelPickerLockedProvider}
                              providerStatuses={providerStatuses as ServerProvider[]}
                              providerCatalogKnown={serverConfig !== null}
                              activeProjectDefaultModelSelection={
                                activeProjectDefaultModelSelection
                              }
                              activeThreadModelSelection={activeThread?.modelSelection}
                              activeProjectId={activeProject?.id ?? null}
                              projectName={activeProject?.title}

                              compactThreadUnavailable={compactThreadUnavailable}
                              compactDisabledReason={compactDisabledReason}
                              contextSwitchPending={providerSwitch.switchPending}
                              contextReading={composerContextReading(
                                activeContextWindow,
                                activeThreadLiveTokenUsage,
                                serverProjection?.providerTurns ?? [],
                                serverProjection?.providerThreads ?? [],
                                serverProjection,
                              )}
                              contextBreakdown={activeContextBreakdown}
                              threadCost={activeThreadApiCost}
                              resolvedTheme={resolvedTheme}
                              settings={settings}
                              keybindings={keybindings}
                              getShortcutContext={getShortcutContextStable}
                              terminalOpen={Boolean(terminalUiState.terminalOpen)}
                              gitCwd={gitCwd}
                              pullRequestProjectId={
                                supportsPullRequests ? (activeProject?.id ?? null) : null
                              }
                              pullRequestRepository={
                                supportsPullRequests ? activeProjectRepository : null
                              }
                              threadPullRequests={(activeThreadShell ?? activeThread)?.pullRequests}
                              onComposerOverlayHeightChange={publishComposerOverlayHeightStable}
                              permissionsShownInStrip={showComposerContextStrip && !isServerThread}
                              promptRef={promptRef}
                              composerImagesRef={composerImagesRef}
                              composerFilesRef={composerFilesRef}
                              composerTerminalContextsRef={composerTerminalContextsRef}
                              onPageScrollKeyDown={onComposerPageScrollKeyDownStable}
                              onPageScrollKeyUp={onComposerPageScrollKeyUpStable}
                              onPageScrollRelease={onComposerPageScrollReleaseStable}
                              onCompactContext={onComposerCompactContextStable}
                              waitingCardsEnabled={settings.waitingCardsEnabled}
                              trackAnswerSession={threadAnswerToolSession(serverProjection)}
                              trackAnswerDelegated={isSubagentThread}
                              onSend={onComposerSendStable}
                              {...(sendLaterAvailable
                                ? { onSendLater: onComposerSendLaterStable }
                                : {})}
                              onResume={onComposerResumeStable}
                              onInterrupt={onInterruptStable}
                              onSelectActivePendingUserInputOption={
                                onSelectActivePendingUserInputOptionStable
                              }
                              onAdvanceActivePendingUserInput={
                                onAdvanceActivePendingUserInputStable
                              }
                              onDismissActivePendingUserInput={onDismissUserInputStable}
                              onPreviousActivePendingUserInputQuestion={
                                onPreviousActivePendingUserInputQuestionStable
                              }
                              onChangeActivePendingUserInputCustomAnswer={
                                onChangeActivePendingUserInputCustomAnswer
                              }
                              onProviderModelSelect={onProviderModelSelectStable}
                              onOpenProviderSetup={openProviderSetupStable}
                              getModelDisabledReason={getModelDisabledReason}
                              handleRuntimeModeChange={handleRuntimeModeChangeStable}
                              focusComposer={focusComposerStable}
                              scheduleComposerFocus={scheduleComposerFocusStable}
                              setThreadError={setThreadError}
                              onExpandImage={onExpandDraftImage}
                              onFileOpen={openFileAttachmentStable}
                              editingQueuedAttachments={queuedRunEdit.editingAttachments}
                              onQueuedImageMarksChange={queuedRunEdit.noteImageMarks}
                              onRemoveEditingQueuedAttachment={
                                queuedRunEdit.removeEditingAttachment
                              }
                            />
                          )}
                        </div>
                      </ComposerSurface.Host>
                      <div className="min-h-0">
                        <div
                          data-terminal-open={terminalUiState.terminalOpen ? "true" : undefined}
                          className="relative z-0"
                        >
                          {showComposerContextStrip && (
                            <div className="pointer-events-auto">
                              <BranchToolbar
                                forceNewWorktree={multipleModelSelections !== null}
                                ref={branchToolbarRef}
                                environmentId={activeThread.environmentId}
                                threadId={activeThread.id}
                                projectId={activeThread.projectId}
                                worktreePath={activeThread.worktreePath}
                                isServerThread={isServerThread}
                                showGitControls={isGitRepo}
                                {...(routeKind === "draft" && draftId ? { draftId } : {})}
                                onEnvModeChange={onEnvModeChangeStable}
                                startFromOrigin={startFromOrigin}
                                onStartFromOriginChange={onStartFromOriginChange}
                                envMode={envMode}
                                {...(canOverrideServerThreadEnvMode
                                  ? {
                                      activeThreadBranchOverride: activeThreadBranch,
                                      onActiveThreadBranchOverrideChange:
                                        setPendingServerThreadBranch,
                                    }
                                  : {})}
                                envLocked={envLocked}
                                onComposerFocusRequest={scheduleComposerFocusStable}
                                {...(canCheckoutPullRequestIntoThread
                                  ? { onCheckoutPullRequestRequest: openPullRequestDialogStable }
                                  : {})}
                                {...(canChangeEnvironment
                                  ? { onEnvironmentChange: onEnvironmentChangeStable }
                                  : {})}
                                autoEnvironmentLabel={autoEnvironmentLabel}
                                onAutoEnvironment={
                                  draftId &&
                                  !envLocked &&
                                  canAutoBalanceEnvironments &&
                                  loadBalancingSettings.loadBalancingEnabled
                                    ? onAutoEnvironmentStable
                                    : undefined
                                }
                                availableEnvironments={logicalProjectEnvironments}
                                rowItems={composerRowItems}
                                whereProjectTitle={
                                  activeProjectIsScratch ? null : (activeProject?.title ?? null)
                                }
                                where={
                                  <ComposerWhereLine
                                    ref={composerLocationRef}
                                    environmentId={activeThread.environmentId}
                                    threadId={activeThread.id}
                                    projectId={activeThread.projectId}
                                    worktreePath={activeThread.worktreePath}
                                    isScratch={activeProjectIsScratch}
                                    draftId={!isServerThread ? draftId : null}
                                    onEnvironmentChange={onEnvironmentChangeStable}
                                    onComposerFocusRequest={scheduleComposerFocusStable}
                                  />
                                }
                                trailing={
                                  isServerThread ? (
                                    isGitRepo &&
                                    gitStatusAtom &&
                                    activeThreadRef &&
                                    gitStatusCwd ? (
                                      <ComposerChangesControl
                                        status={gitStatusAtom}
                                        threadRef={activeThreadRef}
                                        cwd={gitStatusCwd}
                                        workspaceMutationId={workspaceMutationId}
                                        onOpen={openChangesFromThreadPanelStable}
                                      />
                                    ) : null
                                  ) : (
                                    <ComposerContextPermissions
                                      environmentId={environmentId}
                                      runtimeMode={runtimeMode}
                                      supportedRuntimeModes={
                                        activeProviderStatus?.supportedRuntimeModes
                                      }
                                      onRuntimeModeChange={handleRuntimeModeChangeStable}
                                    />
                                  )
                                }
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    </ComposerSurface.Shell>
                    {isDraftHeroState && composerBannerItems.length > 0 ? (
                      // Out of flow, like the headline, so a notice never moves the centered composer.
                      // Short windows pin the composer to the bottom, where an out-of-flow notice
                      // would fall off-screen, so there it takes space and lifts the composer.
                      <div className="absolute inset-x-0 top-full flex flex-col gap-1 pt-4 [@media(max-height:34rem)]:static">
                        <ComposerBannerStack items={composerBannerItems} detached />
                      </div>
                    ) : null}
                  </div>
                  {!inlineSideChat && !showComposerRowAlone ? (
                    // Frosted like the context strip, so the timeline scrolling under it never reads through.
                    <div
                      aria-hidden
                      className="surface-glass h-[calc(env(safe-area-inset-bottom)+1rem)] sm:h-[calc(env(safe-area-inset-bottom)+1.25rem)]"
                    />
                  ) : null}
                </div>
              </div>
            </div>
            {showComposerRowAlone ? (
              <div className="docked-tool-clearance pointer-events-auto flex pl-(--workspace-gutter-start) pb-safe">
                <ComposerRow items={composerRowItems} />
              </div>
            ) : null}
          </div>

          {canOperatePreview && activeThreadRef && activeEnvironmentServerBrowser && !embedded ? (
            <PreviewSessionSync threadRef={activeThreadRef} />
          ) : null}
          {activeThreadRef && shownPreviewMiniPlayer && !embedded ? (
            <ThreadPreviewMiniPlayer
              key={`${activeThreadKey}:${previewMiniPlayerSourceKey(shownPreviewMiniPlayer.source)}`}
              threadRef={activeThreadRef}
              miniPlayer={shownPreviewMiniPlayer}
            />
          ) : null}
        </ThreadFindCanvas>
      </div>
    </div>
  );
  const tiledPanels = {
    keybindings,
    getShortcutContext: getShortcutContextStable,
    surfaces: rightPanelState.surfaces,
    environmentId: activeThread.environmentId,
    activeSurfaceId: activeRightPanelSurface?.id ?? null,
    pendingSurfaceIds: pendingFileSurfaceIds,
    previewSessions: activePreviewState.sessions,
    desktopByTabId: activePreviewState.desktopByTabId,
    previewRuntimeTabId: resolvePreviewRuntimeTabId,
    terminalLabelsById: activeTerminalLabelsById,
    onActivate: activateRightPanelSurfaceStable,
    onCloseSurface: closeRightPanelSurfaceStable,
    onCloseOtherSurfaces: closeOtherRightPanelSurfacesStable,
    onCloseSurfacesToRight: closeRightPanelSurfacesToRightStable,
    onCloseAllSurfaces: closeAllRightPanelSurfacesStable,
    onMoveSurface: moveRightPanelSurfaceStable,
    onCopyFilePath: copyRightPanelFilePathStable,
    onAddBrowser: () => createBrowserSurface(),
    onAddBrowserInProfile: createBrowserSurfaceStable,
    onAddTerminal: addTerminalSurfaceStable,
    onAddDiff: addDiffSurfaceStable,
    onAddFiles: addFilesSurfaceStable,
    onAddNotes:
      isServerThread && activeThreadRef && workspaceSupported
        ? () => useRightPanelStore.getState().add(activeThreadRef, "notes")
        : undefined,
    onAddPullRequest: addPullRequestSurfaceStable,
    onAddPullRequests: addPullRequestsSurfaceStable,
    onAddDevice: addDeviceSurfaceStable,
    onAddSideChat: sideChatsOffered ? openSideChatStable : undefined,
    browserAvailable: canOperatePreview && browserAvailable,
    terminalAvailable: activeProject !== null && canOperateTerminal,
    diffAvailable: isServerThread && isGitRepo,
    filesAvailable: activeProject !== null,
    pullRequestAvailable: pullRequestSurfaceAvailable,
    pullRequestsAvailable: pullRequestsSurfaceAvailable,
    deviceAvailable: activeThreadRef !== null,
    sideChatAvailable: sideChat.available,
    sideChatDisabledReason,
    terminalMoveMenu: moveTerminalToDropdown ?? undefined,
  };
  const content = (
    <div
      ref={setWorkspaceLayoutElement}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 bg-background",
        inlineSideChat ? "overflow-x-clip" : "overflow-hidden",
      )}
    >
      {embedded ? null : (
        <DeviceSetupDialogHost
          threadKey={activeThreadKey}
          threadRef={activeThreadRef}
          state={deviceState}
        />
      )}
      {tiledWorkspace && activeThreadRef ? (
        <>
          <LegacyTerminalTileBridge threadRef={activeThreadRef} />
          <ThreadTileWorkspace
            key={activeThreadKey}
            threadRef={activeThreadRef}
            projectId={activeProject?.id ?? null}
            newThread={
              draftThread !== null &&
              (!isServerThread || (serverProjection !== null && activeMessageCount === 0))
            }
            header={conversationHeader}
            sharedTitlebar={
              // The merged tile titlebar only exposes thread details through its menu.
              headerRelationship === null && desktopNamesThreadInTile() && !embedded
                ? {
                    title: activeThread.title,
                    glyphSeed: activeThreadShell?.glyphSeed,
                    details: <ChatHeader {...chatHeaderProps} compact />,
                  }
                : undefined
            }
            conversation={conversationColumn}
            panels={tiledPanels}
            runningTerminalIds={runningTerminalIds}
            onCloseTileSurfaces={closeTileSurfacesStable}
            renderSurface={renderPanelSurface}
          />
        </>
      ) : (
        conversationColumn
      )}

      <RevertConfirmHost
        threadKey={routeThreadKey}
        checkpoints={serverProjection?.checkpoints}
        worktreePath={activeThread?.worktreePath ?? null}
        onConfirm={onConfirmRevertStable}
      />
      {embedded ? null : <LinkPullRequestDialogHost />}
      <ThreadVisitWatermark threadRef={routeThreadRef} />
      <ExpandedImageDialogHost
        threadKey={routeThreadKey}
        onAttachFile={canAttachPreviewFile ? onAttachPreviewFile : undefined}
      />
    </div>
  );
  return (
    <FileMetadataThreadProvider
      threadRef={activeThreadRef}
      cwd={activeWorkspaceRoot}
      checkpoints={serverProjection?.checkpoints}
    >
      <ThreadOpenerContext value={onOpenRelatedThreadStable}>{content}</ThreadOpenerContext>
    </FileMetadataThreadProvider>
  );
}

// Chromium on Linux pastes PRIMARY into the focused editable unless the middle mouseup is cancelled.
function preventMiddleClickPasteOutsideEditable(event: ReactMouseEvent) {
  if (event.button !== 1 || isEditableFocused(event.target)) return;
  event.preventDefault();
}

function PreviewSessionSync(props: { readonly threadRef: ScopedThreadRef }) {
  usePreviewSession(props.threadRef);
  return null;
}

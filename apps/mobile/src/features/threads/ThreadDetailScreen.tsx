import { ChildThreadApprovals } from "./ChildThreadApprovals";
import { useOpenThreadInspector } from "./thread-inspector-navigation";
import { useSidebarWorkspaceTabs } from "../layout/workspace/useSystemWorkspaceTabBar";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Option from "effect/Option";
import * as Dialog from "../../components/ui/Dialog";
import {
  approvalsDeclinedBySend,
  declineQuestion,
} from "@weave/client-runtime/state/approval-guard";
import {
  pendingThreadRuntimeMode,
  resolveCommittedThreadRuntimeMode,
} from "../../state/thread-runtime-mode";
import { askBeforeDeclining } from "./askBeforeDeclining";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { mobilePreferencesAtom } from "../../state/preferences";
import { parseThreadKey, threadKey } from "@weave/client-runtime/state/entities";
import { createThreadVisitTracker } from "@weave/client-runtime/state/thread-visits";
import {
  useChildThreadInputs,
  useSideChats,
  useThreadReportedModelSelection,
} from "../../state/entities";
import { UsageLimitRecoveryCard } from "./UsageLimitRecoveryCard";
import { useFocusEffect, useIsFocused, useNavigation } from "@react-navigation/native";
import { useAppActive } from "../../lib/appState";
import {
  effectiveSnoozed,
  threadWokeAt,
  isThreadWokeUnseen,
  snoozeWakeLabel,
} from "@weave/client-runtime/state/thread-settled";
import type { WorktreeSetupCardProps } from "./worktree-setup-card";
import type { ComposerTextPaste } from "../../native/WeaveComposerEditor.types";
import { type EnvironmentConnectionPhase } from "@weave/client-runtime/connection";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@weave/client-runtime/state/shell";
import {
  shouldRevealPendingHandoff,
  type HandoffEndpoints,
  type PendingHandoffRevealState,
} from "@weave/client-runtime/handoff";
import { queuedRunEditBlockedReason } from "@weave/client-runtime/queued-run-edit";
import {
  childThreadInputsTitle,
  threadHasCaughtUpTo,
  type CodexFeedbackSubmission,
} from "@weave/client-runtime/state/threads";
import { useKeyboardScrollToEnd } from "@legendapp/list/keyboard";
import { resolveProviderSkillsForCwd } from "@weave/client-runtime/providerSkills";
import type { LegendListRef } from "@legendapp/list/react-native";
import { NativeLayoutObserver } from "../../native/NativeLayoutObserver";
import {
  deriveBottomControlInsets,
  deriveContentSideInsets,
  type NativeLayoutMetrics,
} from "../../lib/reserved-regions";
import {
  isIndefiniteThreadSnooze,
  AuthOrchestrationOperateScope,
  MessageId,
  type EnvironmentId,
  type OrchestrationV2Run,
  type RuntimeRequestId,
  type ScopedThreadRef,
  type ServerConfig as WeaveServerConfig,
  type UsageLimitsReport,
  type RunId,
} from "@weave/contracts";
import {
  appendCodexArtifactTemplateUsePrompt,
  type CodexArtifactTemplate,
} from "@weave/shared/codexArtifactTemplates";
import {
  declinePendingApprovals,
  sendApprovalFeedback,
  type ApprovalResponder,
  type ThreadUserInputQuestion,
} from "@weave/client-runtime/state/thread-requests";
import { resolveActiveThreadRun } from "@weave/client-runtime/state/thread-workflows";
import { useDeadlinePassed } from "../../lib/clock";
import {
  BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
  type BackgroundWorkStopRequest,
  finishedRunTimes,
  isBackgroundWorkStopPending,
  limitRecoveryOwnsSnooze,
  type PendingDelegatedTaskGroup,
  presentPendingBackgroundWork,
  presentProviderGoal,
} from "@weave/client-runtime/state/thread-execution";
import {
  formatModelSelectionEffort,
  type ProviderSubagentStatus,
} from "@weave/client-runtime/state/thread-execution";
import { formatModelSlugName, resolveSelectableModel } from "@weave/shared/model";
import { isProviderNativeSubagentThread } from "@weave/contracts";
import { addToComposer, getQueuedRunEdit, type QueuedRunEdit } from "../../state/queued-run-edit";
import type { ProviderFollowUpBehavior } from "../../lib/followUpBehavior";
import type { ActiveTurnComposerAction } from "@weave/client-runtime/state/composer-dispatch";
import * as Haptics from "expo-haptics";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  AccessibilityInfo,
  AppState,
  Keyboard,
  Platform,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";
import {
  KeyboardController,
  KeyboardEvents,
  KeyboardStickyView,
  useKeyboardState,
  useReanimatedKeyboardAnimation,
} from "react-native-keyboard-controller";
import Animated, {
  Easing,
  FadeInDown,
  FadeOut,
  ReduceMotion,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBarInset, useBarOverlap, useContentTopInset } from "../../components/ui/useBarInset";
import {
  useWorkspaceContentWidth,
  WorkspaceSettledContentWidthContext,
} from "../layout/workspace-content-width";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import {
  useDeviceType,
  useDuoBottomBarInset,
  useNativeColumnLayoutMetrics,
  useNativeLayoutMetrics,
} from "../../native/native-layout-metrics";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { collectProviderUsageLimits } from "@weave/shared/usageLimits";
import type { ComposerEditorHandle } from "../../components/ComposerEditor";
import type { StatusTone } from "../../components/StatusPill";
import { getComposerDraftSnapshot } from "../../state/use-composer-drafts";
import { RenderErrorBoundary, RenderFailureView } from "../../components/RenderErrorBoundary";
import {
  ANDROID_READING_MAX_WIDTH,
  CHAT_CONTENT_MAX_WIDTH,
  type LayoutVariant,
} from "../../lib/layout";
import { editPendingThreadMessage } from "../../state/edit-pending-thread-message";
import { environmentCatalog } from "../../connection/catalog";
import { deviceEnvironment } from "../../state/device";
import { useEnvironmentQuery } from "../../state/query";
import { threadDevicePreviews } from "../devices/threadDevicePreviews";
import { ThreadBrowserFloat } from "../browser/ThreadBrowserFloat";
import { useThreadServerBrowserTabs } from "../../state/preview";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";
import { draftWithReplyQuote, type SelectedPassage } from "../../lib/replyCitation";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  finishThreadMessageJump,
  pendingThreadMessageJump,
  requestThreadMessageJump,
  subscribeThreadMessageJump,
} from "./threadMessageJump";
import { useMessageJumpHistory } from "./useMessageJumpHistory";
import { useQuestionJump } from "./useQuestionJump";
import { PreviousPromptSheet } from "./previous-prompt-control";
import { usePreviousPromptNavigation } from "./usePreviousPromptNavigation";
import {
  clearThreadComposerError,
  threadComposerErrorsAtom,
} from "../../state/thread-composer-error";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { appAtomRegistry } from "../../state/atom-registry";
import { ThreadFindBar } from "./ThreadFindBar";
import { useThreadFindOpen } from "./threadFind";
import { threadStreamHaptics } from "./threadStreamHaptics";
import { composerPlaceholder } from "./composerSendPresentation";
import { useAtomCommand } from "../../state/use-atom-command";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useDelayedStatus } from "../../lib/useDelayedStatus";
import type { PendingUserInputDraftAnswer } from "@weave/client-runtime/state/pending-user-input";
import type { RunStopPresentation } from "@weave/client-runtime/state/thread-execution";
import {
  isLegacyArchivedFeedEntry,
  jumpTargetEntryId,
  threadHasUnfinishedRun,
  type PendingApproval,
  type PendingUserInput,
  type ThreadFeedEntry,
  type ThreadFeedLatestRun,
} from "../../lib/threadActivity";
import { ApprovalCardScroll, type ApprovalCardScrollHandle } from "./ApprovalCardScroll";
import { PendingApprovalCard } from "./PendingApprovalCard";
import { ComposerErrorNotice } from "./ComposerErrorNotice";
import { ProviderSwitchConsentNotice } from "./ProviderSwitchConsentNotice";
import { ManagedRuntimeModeNotice } from "./ManagedRuntimeModeNotice";
import { FreshSessionNotice } from "./FreshSessionNotice";
import { RestartHoldNotice, useNoticeReplacesQueueButton } from "./RestartHoldNotice";
import { LeftOutAnswersNotice } from "./questions/LeftOutAnswersNotice";
import { ComposerFeedback } from "./ComposerFeedback";
import { ComposerUsageLimits } from "./ComposerUsageLimits";
import { PendingUserInputCard } from "./PendingUserInputCard";
import { ThreadQuestionHistory } from "./questions/ThreadQuestionHistory";
import { ThreadQuestionPane } from "./questions/ThreadQuestionPane";
import { ThreadQuestionQueue } from "./questions/ThreadQuestionQueue";
import { ThreadQuestionsSheet } from "./questions/ThreadQuestionsSheet";
import { ThreadQuestionsSync } from "./questions/ThreadQuestionsSync";
import { useWorkspaceQuestionRows } from "./questions/useWorkspaceQuestionRows";
import { ProviderSubagentBar } from "./ProviderSubagentBar";
import { ThreadCreationFailedCard } from "./ThreadCreationFailedCard";
import {
  FLOATING_WORKING_CONTROL_COVERAGE,
  FloatingWorkingControl,
} from "./floating-working-control";
import {
  backgroundWorkFloatingStatus,
  backgroundWorkStopTargets,
  connectionFloatingStatus,
  type FloatingWorkingStatus,
} from "./floating-working-status";
import {
  derivePendingUserInputMaxHeight,
  ESTIMATED_KEYBOARD_HEIGHT,
  USER_INPUT_TOGGLE_DURATION_MS,
} from "./pendingUserInputLayout";
import {
  COMPOSER_COLLAPSED_CHROME,
  PHONE_COMPOSER_CHROME,
  THREAD_COMPOSER_BOTTOM_GUTTER,
  ThreadComposer,
  type ComposerSendHandle,
  type ThreadComposerProps,
} from "./ThreadComposer";
import { ComposerPopoverHost } from "./ComposerPopoverHost";
import { ThreadFeed, type ThreadFeedHistoryControls } from "./ThreadFeed";
import { useFloatingControlCoverage } from "./useFloatingControlCoverage";
import { WorkspaceMutationIdProvider } from "./WorkspaceMutationIdProvider";
import { useThreadAgents } from "./ThreadAgentsSheet";
import { ComposerQueuedEditBanner, SetAsideEditRow } from "./ComposerQueuedEdit";
import { useThreadQueuedCount } from "./ThreadQueueControl";
import { ThreadWakesRow } from "./ThreadWakesRow";
import { ThreadContextArchivesRow, ThreadSideChatsRow } from "./ThreadSideChatsRow";
import { collectInlineSideChatSourceMessages, placeInlineSideChats } from "./inlineSideChat.logic";
import { CollaborationShortcuts } from "./waiting/CollaborationShortcuts";
import { ThreadWaitingStrip } from "./waiting/ThreadWaitingStrip";
import { ChatFormsProvider } from "./chatFormField";
import { ThreadOverrideReceipts } from "./instructions/OverrideReceipts";
import type { ThreadContentPresentation } from "./threadContentPresentation";
import { usePairAgain } from "../connection/usePairAgain";
import {
  resolveThreadFeedSubmissionAnchor,
  threadFeedFollowsSubmission,
} from "./thread-feed-scroll-position";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { canCompactThreadContext, compactThreadContext } from "./manual-compaction";
import { threadSubmissionAtom } from "../../state/thread-submission";
import { isModelSelectionUnavailable, serverConfigForCwd } from "../../lib/modelOptions";
import { acknowledgedThreadMessagesAtom } from "../../state/acknowledged-thread-messages";
import { threadOutboxManager } from "../../state/thread-outbox";
import { environmentConnectedAtom } from "../../state/use-remote-environment-registry";
import { readEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { uuidv4 } from "../../lib/uuid";
import type { OrchestrationV2ProviderSession } from "@weave/contracts";

export interface ThreadDetailScreenProps {
  readonly header?: React.ReactNode;
  readonly composerContext?: string;
  readonly composerLocation?: React.ReactNode;
  readonly draftMode?: {
    /** viewportHeight excludes the composer so draft chrome can resize it without feedback. */
    readonly content: (
      headerInset: number,
      bottomInset: number,
      viewportHeight: number,
    ) => React.ReactNode;
    /** composerHeight is the message box and all below it, without these controls. */
    readonly controls: (viewportHeight: number, composerHeight: number | null) => React.ReactNode;
    readonly editorRef: React.RefObject<ComposerEditorHandle | null>;
    readonly sendBlockedReason: string | null;
    readonly interactionLocked: boolean;
  };
  readonly worktreeSetup?: WorktreeSetupCardProps | null;
  readonly setupWorkingStartedAt?: string | null;
  readonly canOperateThread: boolean;
  readonly selectedThread: EnvironmentThreadShell;
  /** Use this for detail reads; it stays null until queued creation reaches the server. */
  readonly selectedThreadDetailRef: ScopedThreadRef | null;
  /** The thread's Collaboration sheet, opened from below the composer or the header. */
  readonly waitingSheetOpen?: boolean;
  readonly waitingSheetTaskId?: string | null;
  readonly onWaitingSheetOpenChange?: (open: boolean) => void;
  /** The thread's "Questions" sheet, opened from the header. */
  readonly questionsSheetOpen?: boolean;
  /** The question the Questions sheet's queue opens on; its first open question otherwise. */
  readonly questionsSheetStartId?: string | null;
  /** Opens the Questions sheet's queue at a question shown in the chat. */
  readonly onOpenQuestion?: (questionId: string) => void;
  readonly onQuestionsSheetClose?: () => void;
  /** Closes the Questions sheet to show something in the chat behind it. */
  readonly onQuestionsSheetShowChat?: () => void;
  readonly contentPresentation: ThreadContentPresentation;
  readonly screenTone: StatusTone;
  readonly connectionError: string | null;
  readonly environmentLabel: string | null;
  readonly feedbackSubmissions: ReadonlyArray<CodexFeedbackSubmission>;
  readonly onDismissFeedback: (id: MessageId) => void;
  readonly selectedThreadFeed: ReadonlyArray<ThreadFeedEntry>;
  readonly threadRuns?:
    | ReadonlyArray<
        Pick<
          OrchestrationV2Run,
          "id" | "ordinal" | "threadId" | "status" | "startedAt" | "completedAt"
        >
      >
    | undefined;
  readonly archiveImportedHistory?: boolean;
  readonly pendingHandoff?: HandoffEndpoints | null;
  readonly activityRun: ThreadFeedLatestRun | null;
  readonly activeWorkStartedAt: string | null;
  readonly runlessWorkActive?: boolean;
  readonly providerSubagentStatus?: ProviderSubagentStatus | null;
  readonly extensionStatuses?: NonNullable<OrchestrationV2ProviderSession["extensionStatuses"]>;
  readonly isCompacting: boolean;
  /** Set while the next send compacts the thread first. */
  readonly compactBeforeSend?: ThreadComposerProps["compactBeforeSend"];
  readonly creationState:
    | {
        readonly kind: "preparing";
        readonly preparingWorktree: boolean;
        readonly serverOwned: boolean;
      }
    | { readonly kind: "failed"; readonly reason: string; readonly onEditTask: () => void }
    | null;
  readonly activePendingApproval: PendingApproval | null;
  readonly activePendingApprovals: ReadonlyArray<PendingApproval>;
  readonly respondingApprovalId: RuntimeRequestId | null;
  readonly activePendingUserInput: PendingUserInput | null;
  readonly activePendingUserInputDrafts: Record<string, PendingUserInputDraftAnswer>;
  readonly activePendingUserInputAnswers: Record<string, string | ReadonlyArray<string>> | null;
  readonly respondingUserInputId: RuntimeRequestId | null;
  readonly connectionStateLabel: EnvironmentConnectionPhase;
  readonly historyControls?: ThreadFeedHistoryControls;
  readonly activeThreadBusy: boolean;
  readonly canStopThread: boolean;
  readonly queuedRunEdit: QueuedRunEdit | null;
  readonly composerDraftKey: string | null;
  readonly omittedAnswerCount?: number;
  readonly onAddOmittedAnswers?: () => Promise<void>;
  readonly followUpBehavior: ProviderFollowUpBehavior;
  readonly canSteerActiveTurn: boolean;
  /** Replaces the prompt when a send would wait for the run to switch providers. */
  readonly sendWaitPlaceholder: string | null;
  readonly isSavingQueuedEdit: boolean;
  readonly onCancelQueuedRunEdit: () => void;
  readonly onRemoveQueuedEditAttachment: (attachmentId: string) => void;
  readonly environmentId: EnvironmentId;
  readonly projectWorkspaceRoot: string | null;
  readonly threadCwd: string | null;
  readonly selectedThreadQueueCount: number;
  /** Follow-ups on their way into the queue, which the server does not list yet. */
  readonly joiningQueueCount?: number;
  readonly queuedMessages: ReadonlyArray<QueuedThreadMessage>;
  readonly dispatchingMessageId: MessageId | null;
  readonly serverConfig: WeaveServerConfig | null;
  readonly layoutVariant?: LayoutVariant;
  readonly usesAutomaticContentInsets?: boolean;
  readonly onHeaderMaterialVisibilityChange?: (visible: boolean) => void;
  readonly onOpenConnectionEditor: () => void;
  readonly onChangeDraftMessage: (value: string) => void;
  readonly onPickDraftMedia: () => Promise<void>;
  readonly onPickDraftFiles: () => Promise<void>;
  readonly onNativePasteImages: (uris: ReadonlyArray<string>) => Promise<void>;
  readonly onNativePasteText: (paste: ComposerTextPaste) => Promise<void>;
  readonly onRemoveDraftImage: (imageId: string) => void;
  readonly onStopThread: () => void;
  /** Present while the thread's queue is held. */
  readonly onResumeQueue: (() => Promise<void>) | null;
  readonly offersSideChat: boolean;
  readonly onFreshSession?: () => void;
  readonly onSendMessage: (
    followUp?: ActiveTurnComposerAction,
    beforeDispatch?: (
      text: string,
      hasAttachmentsOrContext: boolean,
    ) => Promise<boolean | "responded" | "queue">,
    onWillEnqueue?: (send: { readonly joinsQueue: boolean }) => void,
  ) => Promise<MessageId | null>;
  readonly onReconnectEnvironment: () => void;
  readonly canSwitchThreadProvider: boolean;
  readonly onRespondToApproval: ApprovalResponder;
  readonly onSelectUserInputOption: (
    requestId: RuntimeRequestId,
    question: ThreadUserInputQuestion,
    value: string,
  ) => void;
  readonly onChangeUserInputCustomAnswer: (
    requestId: RuntimeRequestId,
    questionId: string,
    customAnswer: string,
  ) => void;
  readonly onSubmitUserInput: () => Promise<unknown>;
  readonly onDismissUserInput: () => Promise<unknown>;
  /** A message that a restart held was sent or removed. */
  readonly onAnswerHeldMessage?: (runId: RunId) => void;
  readonly showContent?: boolean;
}

/** Farther than any screen is wide. */
const OFFSCREEN = 10_000;
// iOS questions overlay the controls; Android questions stack with child approvals.
const ComposerPanels = Platform.OS === "android" ? Animated.ScrollView : Animated.View;

function ThreadStreamHaptics({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const focused = useIsFocused();
  const active = useAppActive();
  useAtomMount(threadStreamHaptics(focused && active ? threadRef : null));
  return null;
}

/** Hands the feed the screen width measured for a native column; elsewhere keeps the inherited one. */
function ColumnWidth(props: { readonly width: number | null; readonly children: React.ReactNode }) {
  return props.width === null ? (
    props.children
  ) : (
    <WorkspaceSettledContentWidthContext value={props.width}>
      {props.children}
    </WorkspaceSettledContentWidthContext>
  );
}
const USAGE_LIMITS_PANEL_GAP = 12;
const USAGE_LIMITS_PANEL_MIN_HEIGHT = 44;

const USER_INPUT_TOGGLE_TIMING = {
  duration: USER_INPUT_TOGGLE_DURATION_MS,
  easing: Easing.out(Easing.cubic),
};

// A scheduled wake can happen without a newer server update, so the tracker
// is told when one takes effect. The shell's updatedAt ticks while a run
// streams; the tracker follows it outside React.
const wakeAwareVisitShell = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get) => {
    const shell = get(environmentThreadShells.threadShellAtom(ref));
    if (shell === null) return null;
    const nowMs = Date.now();
    const wokeAt = threadWokeAt(shell, { now: new Date(nowMs).toISOString() });
    const wakeAtMs = shell.snoozedUntil == null ? NaN : Date.parse(shell.snoozedUntil);
    if (wokeAt === null && wakeAtMs > nowMs && !isIndefiniteThreadSnooze(shell.snoozedUntil)) {
      const timer = setTimeout(
        () => get.refreshSelf(),
        Math.min(wakeAtMs - nowMs + 50, 2_147_483_647),
      );
      get.addFinalizer(() => clearTimeout(timer));
    }
    return { ...shell, wokeAt };
  }).pipe(Atom.withLabel(`mobile-thread-visit-shell:${key}`));
});

const threadVisitTracker = createThreadVisitTracker({
  threadShellAtom: (ref) => wakeAwareVisitShell(threadKey(ref)),
  sessionGenerationAtom: environmentCatalog.sessionGenerationAtom,
  visit: threadEnvironment.visit,
});

// Past the composer's 180 ms height animation.
const COMPOSER_HEIGHT_SETTLE_MS = 220;
const NO_RUN_STOP_ATOM = Atom.make<RunStopPresentation | null>(null).pipe(
  Atom.withLabel("mobile-thread-run-stop:empty"),
);
const NO_DELEGATED_TASK_GROUPS_ATOM = Atom.make<ReadonlyArray<PendingDelegatedTaskGroup>>([]).pipe(
  Atom.withLabel("mobile-thread-delegated-task-groups:empty"),
);
const NO_COMPACTION_QUEUE_ATOM = Atom.make(null);
const NO_COMPACTION_THREAD_STATUS_ATOM = Atom.make("empty" as const);

// Connection failures survive retries and app suspension.
const RECONNECT_ERROR_DELAY_MS = 5_000;

// Anchors, the submitted message, follow state and pending scrolls belong to
// one thread, so the body remounts when the thread changes.
export function ThreadDetailScreen(props: ThreadDetailScreenProps) {
  const [statusRequests, setStatusRequests] = useState<
    Record<string, BackgroundWorkStopRequest | undefined>
  >({});
  return (
    <ThreadDetailBody
      key={scopedThreadKey(props.environmentId, props.selectedThread.id)}
      {...props}
      statusRequests={statusRequests}
      setStatusRequests={setStatusRequests}
    />
  );
}

function ThreadDetailBody(
  props: ThreadDetailScreenProps & {
    statusRequests: Record<string, BackgroundWorkStopRequest | undefined>;
    setStatusRequests: React.Dispatch<
      React.SetStateAction<Record<string, BackgroundWorkStopRequest | undefined>>
    >;
  },
) {
  const usesNativeWorkspaceColumns = useNativeWorkspaceColumnsSupported();
  const { layout } = useAdaptiveWorkspaceLayout();
  const deviceType = useDeviceType();
  const usesPhoneComposer = deviceType === "phone" && !layout.usesSplitView;
  const workspace = useWorkspaceTabs();
  const sidebarSearchActive =
    deviceType === "duo-unfolded" &&
    workspace?.state.tabs[workspace.state.selectedTab].searchMode === "active";
  // Keep the last input owner through keyboard dismissal, so closing sidebar
  // search cannot briefly lift the composer into the keyboard's closing frame.
  const [composerOwnsKeyboard, setComposerOwnsKeyboard] = useState(false);
  const questionThreadRef = {
    environmentId: props.environmentId,
    threadId: props.selectedThread.id,
  };
  const questionRows = useWorkspaceQuestionRows(questionThreadRef);
  if (sidebarSearchActive && composerOwnsKeyboard) setComposerOwnsKeyboard(false);
  const navigation = useNavigation();
  const openLinkedThread = useOpenLinkedThread();
  const openInspector = useOpenThreadInspector();
  const reportedModelSelection = useThreadReportedModelSelection(props.selectedThreadDetailRef);
  const deviceState = useEnvironmentQuery(
    deviceEnvironment.state({ environmentId: props.environmentId, input: {} }),
  );
  const devicePreviews = threadDevicePreviews(deviceState.data, props.selectedThread.id);
  const openDevicePreview = () => {
    Keyboard.dismiss();
    if (
      openInspector(
        { environmentId: props.environmentId, threadId: props.selectedThread.id },
        { type: "device", environmentId: props.environmentId, threadId: props.selectedThread.id },
      )
    )
      return;
    navigation.navigate("ThreadDevicePreview", {
      environmentId: props.environmentId,
      threadId: props.selectedThread.id,
    });
  };
  const browserTabs = useThreadServerBrowserTabs({
    environmentId: props.environmentId,
    threadId: props.selectedThread.id,
    enabled:
      !props.draftMode && props.serverConfig?.environment.capabilities.serverBrowser === true,
  });
  const openBrowserPreview = (tabId?: string) => {
    Keyboard.dismiss();
    navigation.navigate("ThreadBrowserPreview", {
      environmentId: props.environmentId,
      threadId: props.selectedThread.id,
      ...(tabId === undefined ? {} : { tabId }),
    });
  };
  const insets = useSafeAreaInsets();
  const isKeyboardVisible = useKeyboardState((state) => state.isVisible);
  const liveKeyboardHeight = useKeyboardState((state) => state.height);
  // Android can lose IME hide callbacks on backgrounding. Quarantine translation on resume unless focused input retained its keyboard.
  const [keyboardStateSuspect, setKeyboardStateSuspect] = useState(false);
  const ownedInputFocusedRef = useRef(false);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- subscribes to AppState on Android to mark keyboard state suspect when the app resumes
  useEffect(() => {
    if (Platform.OS !== "android") {
      return;
    }
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        setKeyboardStateSuspect(!ownedInputFocusedRef.current);
      }
    });
    return () => {
      subscription.remove();
    };
  }, []);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- clears the suspect flag whenever the native keyboard reports a visibility or height change
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Any native keyboard report clears the suspect flag set when the app resumed.
    setKeyboardStateSuspect(false);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Any keyboard visibility or height report clears the suspect flag set when the app resumed.
  }, [isKeyboardVisible, liveKeyboardHeight]);
  const handleOwnedInputFocusChange = (focused: boolean) => {
    ownedInputFocusedRef.current = focused;
    if (focused) {
      if (deviceType === "duo-folded" || deviceType === "duo-unfolded")
        setComposerOwnsKeyboard(true);
      setKeyboardStateSuspect(false);
    }
  };
  const windowHeight = useWindowDimensions().height;
  const navigationHeaderHeight = useBarOverlap();
  const [screenMetrics, setScreenMetrics] = useState<NativeLayoutMetrics | null>(null);
  const columnMetrics = useNativeColumnLayoutMetrics();
  const windowMetrics = useNativeLayoutMetrics();
  const nativeMetrics = usesNativeWorkspaceColumns ? columnMetrics : screenMetrics;
  const controlInsets = deriveBottomControlInsets(nativeMetrics);
  const selectedThreadKey = scopedThreadKey(props.environmentId, props.selectedThread.id);
  const findOpen = useThreadFindOpen(selectedThreadKey);
  const childThreadInputs = useChildThreadInputs({
    environmentId: props.environmentId,
    threadId: props.selectedThread.id,
  });
  const composerError = useAtomValue(threadComposerErrorsAtom)[selectedThreadKey]?.message ?? null;
  const preferences = useAtomValue(mobilePreferencesAtom);
  const toolCallVisibility = AsyncResult.isSuccess(preferences)
    ? (preferences.value.toolCallVisibility ?? "showAll")
    : "showAll";
  const waitingCount =
    useThreadQueuedCount(props.selectedThreadDetailRef) + (props.joiningQueueCount ?? 0);
  const restartHoldThreadRef =
    props.draftMode || !props.canOperateThread ? null : props.selectedThreadDetailRef;
  const queuedCount = useNoticeReplacesQueueButton({
    threadRef: restartHoldThreadRef,
    queuedCount: waitingCount,
    keyboardVisible: isKeyboardVisible,
  })
    ? 0
    : waitingCount;
  const { segment: agentsSegment, liveCount: activeAgentCount } = useThreadAgents(
    props.selectedThreadDetailRef,
  );
  const defaultComposerEditorRef = useRef<ComposerEditorHandle>(null);
  const composerEditorRef = props.draftMode?.editorRef ?? defaultComposerEditorRef;
  const composerSendRef = useRef<ComposerSendHandle>(null);
  const sendQuestionAnswers = async () => {
    const composer = composerSendRef.current;
    if (composer === null) return "The message box is not ready.";
    if ((await composer.send()) !== null) return null;
    return composerSendRef.current?.blockedReason ?? "The message did not send.";
  };
  const isProviderSubagent = isProviderNativeSubagentThread(props.selectedThread.source);
  const openAgents = () => {
    Keyboard.dismiss();
    navigation.navigate("ThreadAgents", {
      environmentId: props.environmentId,
      threadId: props.selectedThread.id,
    });
  };
  const editingRunId = props.queuedRunEdit?.runId ?? null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- focuses the composer editor on the next animation frame when a queued run edit starts
  useEffect(() => {
    if (editingRunId === null) return;
    const frame = requestAnimationFrame(() => composerEditorRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [editingRunId, composerEditorRef]);
  const listRef = useRef<LegendListRef>(null);
  // A form on a card in the chat has the keyboard, so the message box makes way for its buttons.
  const [chatFormFocused, setChatFormFocused] = useState(false);
  const feedTouchStartRef = useRef<{ pageX: number; pageY: number } | null>(null);
  // Aborted when this thread's body unmounts, so async work started for it
  // stops touching a list or composer that now shows another thread.
  // Aborted when the screen hides or unmounts; a hidden Activity pane keeps its state but re-runs
  // effects when shown, so each show arms a fresh scope.
  const threadScope = useRef(new AbortController());
  const [composerHeight, setComposerHeight] = useState<number | null>(null);
  // The composer animates its height and reports a layout every frame. The feed follows those
  // frames on the UI thread through onComposerLayout; this is only an estimate, so committing
  // each frame would re-render the whole screen for the length of the animation.
  const composerHeightSettle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleComposerHeightChange = (height: number) => {
    setComposerHeight((current) => current ?? height);
    if (composerHeightSettle.current !== null) clearTimeout(composerHeightSettle.current);
    composerHeightSettle.current = setTimeout(() => {
      composerHeightSettle.current = null;
      setComposerHeight(height);
    }, COMPOSER_HEIGHT_SETTLE_MS);
  };
  const [anchorMessageId, setAnchorMessageId] = useState<MessageId | null>(null);
  const [isAtEnd, setIsAtEnd] = useState(true);
  const [sendingWithKeyboard, setSendingWithKeyboard] = useState(false);
  if (sendingWithKeyboard && !isKeyboardVisible) setSendingWithKeyboard(false);
  // Keep the bottom padding fixed while the keyboard animates. Changing it at
  // keyboardDidHide makes the composer land low, then jump back above the safe area.
  const bottomBarInset = useDuoBottomBarInset();
  const hasSidebarTabBar = useSidebarWorkspaceTabs() === "picker";
  // A pushed screen temporarily inherits the outgoing tab bar's safe area.
  // Use the window edge so hiding that bar cannot move the composer mid-push.
  const bottomSafeArea =
    Platform.OS === "ios" ? (windowMetrics?.safeArea.bottom ?? insets.bottom) : insets.bottom;
  // The pill already adds its own gutter; iPad and Duo align its edge with the native bar.
  const alignedBottomInset =
    bottomBarInset ??
    (Platform.OS === "ios" && Platform.isPad
      ? Math.max(bottomSafeArea, 12) - (layout.usesSplitView ? 5 : 0)
      : undefined);
  // The Duo's floating sidebar pill ends three points below the composer's usual gutter.
  const composerBottomInset = Math.max(
    0,
    (alignedBottomInset !== undefined
      ? alignedBottomInset - THREAD_COMPOSER_BOTTOM_GUTTER
      : Math.max(bottomSafeArea, 12)) - (hasSidebarTabBar ? 3 : 0),
  );
  const composerKeyboardOffset = composerBottomInset;
  const contentPresentationKind = props.contentPresentation.kind;
  const connectionRetrying =
    props.connectionStateLabel === "connecting" || props.connectionStateLabel === "reconnecting";
  const retryError = connectionRetrying ? props.connectionError : null;
  const retryConnectionError = useDelayedStatus(
    `${props.environmentId}:${retryError !== null}`,
    retryError,
    RECONNECT_ERROR_DELAY_MS,
  );
  const interruptThreadTurn = useAtomCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const unsnoozeThread = useAtomCommand(threadEnvironment.unsnooze, { reportFailure: false });
  const unsettleThread = useAtomCommand(threadEnvironment.unsettle, { reportFailure: false });
  const updateMetadata = useAtomCommand(threadEnvironment.updateMetadata, { reportFailure: false });
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const anyRunStop = useAtomValue(
    props.selectedThreadDetailRef === null
      ? NO_RUN_STOP_ATOM
      : environmentThreadDetails.runStopAtom(props.selectedThreadDetailRef),
  );
  const pendingDelegatedTaskGroups = useAtomValue(
    props.selectedThreadDetailRef === null
      ? NO_DELEGATED_TASK_GROUPS_ATOM
      : environmentThreadDetails.pendingDelegatedTaskGroupsAtom(props.selectedThreadDetailRef),
  );
  const backgroundStopTargets = backgroundWorkStopTargets(
    props.selectedThread.pendingBackgroundTasks,
    pendingDelegatedTaskGroups,
    props.serverConfig?.environment.capabilities.threadStop === true,
  );
  // A background Stop matters only while that work is still pending.
  const runStop =
    anyRunStop?.background && props.selectedThread.pendingBackgroundTasks.length === 0
      ? null
      : anyRunStop;
  const forceStopThread = useAtomCommand(orchestrationEnvironment.forceStopThread, {
    reportFailure: false,
  });
  const canForceStop =
    useAtomValue(orchestrationEnvironment.forceStopThread.permissionAtom(props.environmentId)) &&
    props.serverConfig?.environment.capabilities.threadForceStop === true;
  const [forceStoppingKey, setForceStoppingKey] = useState<string | null>(null);
  // The run that ignored Stop, so a confirmation left open cannot hit a newer run.
  const forceStop = async (runId: RunId | undefined) => {
    const threadKey = selectedThreadKey;
    setForceStoppingKey(threadKey);
    const result = await forceStopThread({
      environmentId: props.environmentId,
      input:
        runId === undefined
          ? { threadId: props.selectedThread.id }
          : { threadId: props.selectedThread.id, runId },
    });
    setForceStoppingKey((current) => (current === threadKey ? null : current));
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) Dialog.alert("Could not force stop the agent");
      return;
    }
    const others = result.value.sharedWithThreadIds.length;
    if (result.value.outcome === "releasing") {
      Dialog.alert("Turn stopped; the agent is still shutting down");
    }
    if (result.value.outcome === "shared") {
      Dialog.alert(
        "Turn stopped; the agent process kept running",
        `It is shared with ${others === 0 ? "other" : others} working ${others === 1 ? "thread" : "threads"}. Stop those to free it.`,
      );
    }
  };
  const statusRequest = props.statusRequests[selectedThreadKey] ?? null;
  const statusPending = isBackgroundWorkStopPending(
    statusRequest,
    selectedThreadKey,
    backgroundStopTargets,
    useDeadlinePassed(statusRequest?.retryAt ?? null),
  );
  const [lifecycleNow, setLifecycleNow] = useState(() => new Date().toISOString());
  useFocusEffect(
    useCallback(() => {
      setLifecycleNow(new Date().toISOString());
      const timer = setInterval(() => setLifecycleNow(new Date().toISOString()), 60_000);
      return () => clearInterval(timer);
    }, []),
  );
  const configLoaded = props.serverConfig !== null;
  const snoozed = configLoaded && effectiveSnoozed(props.selectedThread, { now: lifecycleNow });
  const snoozedUntil = props.selectedThread.snoozedUntil;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- arms a timer that refreshes the lifecycle clock when the thread's snooze expires
  useEffect(() => {
    if (!snoozed || snoozedUntil === null || isIndefiniteThreadSnooze(snoozedUntil)) return;
    const timer = setTimeout(
      () => setLifecycleNow(new Date().toISOString()),
      Math.min(Math.max(0, Date.parse(snoozedUntil) - Date.now()) + 50, 2_147_483_647),
    );
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Re-arm if timer clamping fires before the wake time.
  }, [snoozed, snoozedUntil, lifecycleNow]);
  // The usage-limit recovery card shows this snooze and its Wake now.
  const lifecycleSnoozed =
    snoozed &&
    !limitRecoveryOwnsSnooze({
      runId:
        props.selectedThread.runtime?.status === "failed" &&
        props.selectedThread.runtime.lastErrorClass === "usage_limit"
          ? props.selectedThread.latestRun?.runId
          : null,
      resetAt: props.selectedThread.runtime?.usageLimitResetAt,
      recovery: props.selectedThread.limitRecovery,
      snoozedUntil,
    });
  const settled = configLoaded && props.selectedThread.settledOverride === "settled";
  const wokeAt = configLoaded ? threadWokeAt(props.selectedThread, { now: lifecycleNow }) : null;
  const woke = isThreadWokeUnseen({
    wokeAt,
    settled,
    lastVisitedAt: props.selectedThread.lastVisitedAt,
    latestRunCompletedAt: props.selectedThread.latestRun?.completedAt ?? null,
  });
  const runStatusAction = async (action: "stop" | "wake" | "unsettle" | "dismiss") => {
    if (statusPending || !props.canOperateThread) return;
    if (action === "stop" && backgroundStopTargets.length === 0) return;
    const request: BackgroundWorkStopRequest = {
      threadKey: selectedThreadKey,
      taskIds: action === "stop" ? backgroundStopTargets.map((task) => task.taskId) : [],
      retryAt: null,
    };
    props.setStatusRequests((current) => ({ ...current, [request.threadKey]: request }));
    const target = {
      environmentId: props.environmentId,
      input: { threadId: props.selectedThread.id },
    };
    const recovery = props.selectedThread.limitRecovery;
    const recoveryOwnsSnooze =
      recovery?.snooze === true &&
      recovery.runId === props.selectedThread.latestRun?.runId &&
      snoozedUntil !== null &&
      Date.parse(snoozedUntil) === Date.parse(recovery.resetAt);
    const result =
      action === "stop"
        ? await interruptThreadTurn(target)
        : action === "wake"
          ? recoveryOwnsSnooze
            ? await updateMetadata({
                ...target,
                input: {
                  ...target.input,
                  limitRecovery: {
                    runId: recovery.runId,
                    resetAt: recovery.resetAt,
                    snooze: false,
                  },
                },
              })
            : await unsnoozeThread({ ...target, input: { ...target.input, reason: "user" } })
          : action === "unsettle"
            ? await unsettleThread({ ...target, input: { ...target.input, reason: "user" } })
            : await visitThread({
                ...target,
                input: { ...target.input, visitedAt: wokeAt ?? lifecycleNow },
              });
    props.setStatusRequests((current) =>
      current[request.threadKey] !== request
        ? current
        : {
            ...current,
            [request.threadKey]:
              action === "stop" && result._tag !== "Failure"
                ? { ...request, retryAt: Date.now() + BACKGROUND_WORK_STOP_RETRY_AFTER_MS }
                : undefined,
          },
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        "Could not update thread",
        error instanceof Error ? error.message : "Try again.",
      );
    }
  };
  const pendingBackgroundWork = presentPendingBackgroundWork(
    props.selectedThread.pendingBackgroundTasks,
    pendingDelegatedTaskGroups,
  );
  const extensionStatus = props.extensionStatuses?.length
    ? {
        label: `Pi · ${props.extensionStatuses.map((status) => status.text).join(" · ")}`,
        onPress: () =>
          Dialog.alert("Pi", props.extensionStatuses?.map((status) => status.text).join("\n\n")),
      }
    : null;
  // A palette message result opens the thread at that message: earlier
  // history loads until the message is in the feed, which then scrolls to it.
  const askedJumpId = useSyncExternalStore(subscribeThreadMessageJump, () =>
    pendingThreadMessageJump(selectedThreadKey),
  );
  const jumpsToQuestion = useQuestionJump({
    threadKey: selectedThreadKey,
    messageId: askedJumpId,
    ready: contentPresentationKind === "ready",
    onOpenQuestion: props.onOpenQuestion,
  });
  const jumpMessageId = jumpsToQuestion ? null : askedJumpId;
  const jumpEntryId =
    jumpMessageId === null ? null : jumpTargetEntryId(props.selectedThreadFeed, jumpMessageId);
  const jumpMessageLoaded = jumpEntryId !== null;
  const pairAgain = usePairAgain(props.environmentId);
  const floatingStatus = ((): FloatingWorkingStatus | null => {
    const connectionStatus = connectionFloatingStatus({
      connectionError: connectionRetrying ? retryConnectionError : props.connectionError,
      connectionState: props.connectionStateLabel,
      environmentLabel: props.environmentLabel,
      onReconnect: props.onReconnectEnvironment,
      onPairAgain: pairAgain,
    });
    if (connectionStatus !== null && !props.draftMode) {
      return connectionStatus;
    }
    // Without a delay: laying out a long history can hold up any later update.
    if (jumpMessageId !== null && !jumpMessageLoaded && props.historyControls?.error == null) {
      const turns = props.historyControls?.jump?.turnsAway ?? null;
      return {
        kind: "jump",
        label:
          turns === null || turns < 2
            ? "Going to the message…"
            : `Going ${turns.toLocaleString()} turns back…`,
        action: {
          label: "Stop",
          accessibilityLabel: "Stop going to the message",
          disabled: false,
          onPress: () => finishThreadMessageJump(selectedThreadKey),
        },
      };
    }
    // Before the request check: an agent stuck on an approval may also ignore Stop.
    if (runStop !== null && contentPresentationKind === "ready") {
      const unresponsive = runStop.state === "unresponsive";
      return {
        kind: "stop",
        unresponsive,
        label: unresponsive ? "Not responding to Stop" : "Stopping…",
        action:
          unresponsive && canForceStop
            ? {
                label: forceStoppingKey === selectedThreadKey ? "Force stopping..." : "Force stop",
                accessibilityLabel: "Force stop the agent",
                disabled: forceStoppingKey === selectedThreadKey,
                onPress: () =>
                  Dialog.confirm({
                    title: "Force stop the agent?",
                    message:
                      "It has not answered Stop. Force stop ends the turn and kills the agent's processes, unless other working threads share them.",
                    confirmText: "Force stop",
                    destructive: true,
                    onConfirm: () => void forceStop(runStop.runId),
                  }),
              }
            : null,
      };
    }
    if (props.activePendingApproval !== null || props.activePendingUserInput !== null) {
      return null;
    }
    if (props.creationState?.kind === "preparing") {
      // The feed shows worktree setup in place, so only a plain start needs the pill.
      if (props.worktreeSetup || props.creationState.preparingWorktree) return null;
      return { kind: "preparing", label: "Starting…" };
    }
    if (props.creationState?.kind === "failed") {
      return null;
    }
    const childInput = childThreadInputs[0];
    if (childInput && contentPresentationKind === "ready") {
      return {
        kind: "child-input",
        label: childThreadInputsTitle(childThreadInputs),
        accessibilityLabel: `Open ${childInput.hasPendingApprovals ? "approval" : "question"} from ${childInput.title}`,
        onPress: () => {
          Keyboard.dismiss();
          openLinkedThread({ environmentId: childInput.environmentId, threadId: childInput.id });
        },
      };
    }
    if (props.isCompacting && contentPresentationKind === "ready") {
      return { kind: "compacting" };
    }
    if (props.activeWorkStartedAt !== null && contentPresentationKind === "ready") {
      return {
        kind: "working",
        environmentId: props.environmentId,
        startedAt: props.activeWorkStartedAt,
      };
    }
    const backgroundStatus = backgroundWorkFloatingStatus({
      presentation: pendingBackgroundWork,
      onPress: () => {
        Keyboard.dismiss();
        navigation.navigate("ThreadBackgroundWork", {
          environmentId: props.environmentId,
          threadId: props.selectedThread.id,
        });
      },
      stop:
        backgroundStopTargets.length === 0
          ? null
          : {
              label: statusPending
                ? "Stopping..."
                : pendingDelegatedTaskGroups.length > 0
                  ? "Stop thread"
                  : "Stop",
              accessibilityLabel:
                pendingDelegatedTaskGroups.length > 0 ? "Stop thread" : "Stop background work",
              disabled: !props.canOperateThread || statusPending,
              onPress: () => void runStatusAction("stop"),
            },
    });
    if (backgroundStatus !== null && contentPresentationKind === "ready") {
      return backgroundStatus;
    }
    if (contentPresentationKind === "ready" && (lifecycleSnoozed || settled || woke)) {
      const state = lifecycleSnoozed ? "snoozed" : settled ? "settled" : "woke";
      const label =
        lifecycleSnoozed && snoozedUntil !== null
          ? isIndefiniteThreadSnooze(snoozedUntil)
            ? "Snoozed until you wake it"
            : `Snoozed, wakes in ${snoozeWakeLabel(snoozedUntil, { now: lifecycleNow })}`
          : settled
            ? "Settled"
            : "Woke from snooze";
      const actionLabel = lifecycleSnoozed ? "Wake now" : settled ? "Un-settle" : "Dismiss";
      return {
        kind: "lifecycle",
        state,
        label,
        action: {
          label: statusPending
            ? lifecycleSnoozed
              ? "Waking..."
              : settled
                ? "Un-settling..."
                : "Dismissing..."
            : actionLabel,
          accessibilityLabel: actionLabel,
          disabled: !props.canOperateThread || statusPending,
          onPress: () =>
            void runStatusAction(lifecycleSnoozed ? "wake" : settled ? "unsettle" : "dismiss"),
        },
      };
    }
    if (props.selectedThread.goal !== null && contentPresentationKind === "ready") {
      const goal = presentProviderGoal(props.selectedThread.goal, false);
      return {
        kind: "goal",
        label: goal.title,
        accessibilityLabel: `${goal.title}: ${goal.objective}`,
      };
    }
    if (extensionStatus !== null && contentPresentationKind === "ready") {
      return { kind: "extension", ...extensionStatus };
    }
    return null;
  })();
  const showWorkingControl = floatingStatus !== null;
  // A pending message holds the pill's row for its Starting/Working pill. Worktree setup reports
  // progress in the feed instead, so holding the row there only leaves a gap that later closes.
  const worktreeSetupInFeed =
    props.worktreeSetup?.snapshot.phase === "running" ||
    (props.creationState?.kind === "preparing" && props.creationState.preparingWorktree);
  const agentsInComposer =
    !isProviderSubagent &&
    props.activePendingUserInput === null &&
    props.creationState?.kind !== "failed" &&
    props.compactBeforeSend == null;
  const floatingAgents = agentsInComposer ? null : agentsSegment;
  const collaborationRef = props.draftMode ? null : props.selectedThreadDetailRef;
  const showFloatingStatus =
    showWorkingControl ||
    queuedCount > 0 ||
    floatingAgents !== null ||
    devicePreviews.length > 0 ||
    browserTabs.tabs.length > 0 ||
    props.connectionStateLabel !== "connected" ||
    (!worktreeSetupInFeed &&
      (props.queuedMessages.length > 0 ||
        props.selectedThreadFeed.some(
          (entry) => "acknowledged" in entry && entry.acknowledged === true,
        )));
  const selectedThreadFeed = props.selectedThreadFeed;
  const rewind = props.selectedThread.source.contextRewind;
  const sideChats = useSideChats({
    environmentId: props.environmentId,
    threadId: props.selectedThread.id,
  });
  const archiveRanges = sideChats.flatMap((chat) =>
    chat.lineage.contextArchive ? [chat.lineage.contextArchive] : [],
  );
  const isArchived = isLegacyArchivedFeedEntry({
    threadId: props.selectedThread.id,
    runs: props.threadRuns,
    ranges: archiveRanges,
    rewindCreatedAt: rewind?.createdAt,
    archiveImportedHistory: props.archiveImportedHistory,
  });
  const [revealedArchiveFor, setRevealedArchiveFor] = useState<string | null>(null);
  const archiveKey = rewind === undefined ? null : `${selectedThreadKey}:${rewind.runId}`;
  if (
    archiveKey !== null &&
    revealedArchiveFor !== archiveKey &&
    jumpMessageLoaded &&
    selectedThreadFeed.some((entry) => entry.id === jumpEntryId && isArchived(entry))
  ) {
    setRevealedArchiveFor(archiveKey);
  }
  const displayedThreadFeed =
    archiveKey === null || archiveKey === revealedArchiveFor
      ? selectedThreadFeed
      : selectedThreadFeed.filter((entry) => entry.id === jumpEntryId || !isArchived(entry));
  const sideChatPlacement = placeInlineSideChats(
    sideChats,
    collectInlineSideChatSourceMessages(displayedThreadFeed),
  );
  const barInset = useBarInset();
  const contentTopInset = useContentTopInset();
  const promptOverlayHeight = useRef<number | null>(null);
  const composerOverlapHeight =
    composerHeight ??
    (!isProviderSubagent && usesPhoneComposer
      ? PHONE_COMPOSER_CHROME + (props.composerLocation ? 44 : 0)
      : COMPOSER_COLLAPSED_CHROME +
        (!isProviderSubagent && (deviceType === "pad" || hasSidebarTabBar) ? 14 : 0)) +
      composerBottomInset;
  const keyboardCover = Math.max(0, liveKeyboardHeight - composerKeyboardOffset);
  const listCoveredBottom = () =>
    (promptOverlayHeight.current ?? composerOverlapHeight) +
    FLOATING_WORKING_CONTROL_COVERAGE +
    keyboardCover;
  const listCoveredTop =
    props.usesAutomaticContentInsets === true && Platform.OS === "ios" ? barInset : contentTopInset;
  const previousPrompt = usePreviousPromptNavigation({
    threadKey: selectedThreadKey,
    feed: displayedThreadFeed,
    listRef,
    history: props.historyControls,
    pendingJumpId: jumpMessageId,
    coveredBottom: listCoveredBottom,
    coveredTop: listCoveredTop,
    requestJump: (messageId) => {
      void Haptics.selectionAsync();
      requestThreadMessageJump(selectedThreadKey, messageId);
    },
    announce: (message) => AccessibilityInfo.announceForAccessibility(message),
  });
  const updatePromptViewport = previousPrompt.updateViewport;
  const historyForJump = props.historyControls;
  const historyWithJumpRetry = useMessageJumpHistory({
    threadKey: selectedThreadKey,
    messageId: jumpMessageId,
    messageLoaded: jumpMessageLoaded,
    ready: contentPresentationKind === "ready",
    history: historyForJump,
    onMissing: () => Dialog.alert("Could not open the message", "It may have been removed."),
  });
  // A queued-run edit, question or approval owns the composer, and its send carries no fresh session.
  const freshSessionAvailable =
    !props.draftMode &&
    props.onFreshSession !== undefined &&
    props.canOperateThread &&
    props.queuedRunEdit === null &&
    props.activePendingApproval === null &&
    props.activePendingUserInput === null &&
    props.selectedThread.latestRun != null &&
    props.serverConfig?.environment.capabilities.freshContext === true;
  const sideChatRefreshAvailable =
    !props.draftMode &&
    props.canOperateThread &&
    props.queuedRunEdit === null &&
    props.activePendingApproval === null &&
    props.activePendingUserInput === null &&
    props.selectedThread.lineage.sideChat === true;
  const hasCompactableConversation =
    selectedThreadFeed.some(
      (entry) =>
        entry.type === "message" &&
        entry.message.role === "user" &&
        ((entry.message.attachments?.length ?? 0) > 0 ||
          entry.message.text.trim().toLowerCase() !== "/compact"),
    ) ||
    (props.historyControls?.hasMoreHistory === true &&
      props.selectedThread.latestUserMessageAt !== null);
  const compactProjectCwd = props.threadCwd ?? props.projectWorkspaceRoot;
  const compactThreadRef = props.selectedThreadDetailRef;
  const compactionQueue = useAtomValue(
    compactThreadRef === null
      ? NO_COMPACTION_QUEUE_ATOM
      : environmentThreadDetails.queueWorkflowAtom(compactThreadRef),
  );
  const compactionThreadStatus = useAtomValue(
    compactThreadRef === null
      ? NO_COMPACTION_THREAD_STATUS_ATOM
      : environmentThreadDetails.statusAtom(compactThreadRef),
  );
  const startCompaction = useAtomCommand(threadEnvironment.startTurn, {
    label: "compact thread context",
    reportFailure: false,
  });
  const compactProviderEligibility = (
    config: WeaveServerConfig | null,
    selection: EnvironmentThreadShell["modelSelection"],
    projectCwd: string | null,
  ) => ({
    provider: serverConfigForCwd(config, projectCwd)?.providers.find(
      (provider) => provider.instanceId === selection.instanceId,
    ),
    projectCwd,
    modelUnavailable: isModelSelectionUnavailable(
      config,
      selection,
      props.selectedThread.projectId,
    ),
  });
  const threadSubmission = useAtomValue(threadSubmissionAtom(selectedThreadKey));
  const handoffProgress = useAtomValue(threadEnvironment.handoffProgressAtom(selectedThreadKey));
  const compactionEligibility = {
    connected: props.connectionStateLabel === "connected",
    threadStatus: compactionThreadStatus,
    hasCompactableConversation,
    ...compactProviderEligibility(
      props.serverConfig,
      props.selectedThread.modelSelection,
      compactProjectCwd,
    ),
    working:
      props.activeThreadBusy ||
      props.isCompacting ||
      props.activeWorkStartedAt !== null ||
      props.runlessWorkActive === true,
    awaitingUser: props.activePendingApprovals.length > 0 || props.activePendingUserInput !== null,
    queuedMessageCount: props.selectedThreadQueueCount,
    serverQueue: compactionQueue,
    editingQueuedMessage: props.queuedRunEdit !== null,
    pendingHandoff: props.pendingHandoff != null,
    startingThread: props.creationState !== null,
  };
  const compactContext =
    compactThreadRef !== null && !props.draftMode && props.canOperateThread
      ? {
          disabled:
            threadSubmission !== undefined || !canCompactThreadContext(compactionEligibility),
          onCompact: () => {
            const { environmentId, threadId } = compactThreadRef;
            const scope = threadScope.current.signal;
            const thread = appAtomRegistry.get(
              environmentThreadShells.threadShellAtom(compactThreadRef),
            );
            if (!thread) return;
            const modelSelection =
              getComposerDraftSnapshot(selectedThreadKey).modelSelection ?? thread.modelSelection;
            if (modelSelection.instanceId !== props.selectedThread.modelSelection.instanceId)
              return;
            void compactThreadContext({
              thread,
              modelSelection,
              messageId: MessageId.make(uuidv4()),
              createdAt: new Date().toISOString(),
              startTurn: startCompaction,
              appliedThreadAtom: environmentThreadDetails.stateAtom(compactThreadRef),
              onFailureWithComposerError: (message) => {
                if (!scope.aborted) Dialog.alert("Could not compact context", message);
              },
              canStart: () => {
                if (
                  scope.aborted ||
                  !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
                )
                  return false;
                const queue = appAtomRegistry.get(
                  environmentThreadDetails.queueWorkflowAtom(compactThreadRef),
                );
                const pending = appAtomRegistry.get(
                  environmentThreadDetails.pendingRequestsAtom(compactThreadRef),
                );
                const detail = appAtomRegistry.get(
                  environmentThreadDetails.stateAtom(compactThreadRef),
                );
                const unreflectedSend = appAtomRegistry.get(acknowledgedThreadMessagesAtom).some(
                  (message) =>
                    message.environmentId === environmentId &&
                    message.threadId === threadId &&
                    !threadHasCaughtUpTo(message, {
                      sequence: detail.sequence,
                      messages: Option.getOrUndefined(detail.data)?.messages,
                    }),
                );
                return canCompactThreadContext({
                  ...compactionEligibility,
                  ...compactProviderEligibility(
                    appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId)),
                    modelSelection,
                    thread.worktreePath ?? compactProjectCwd,
                  ),
                  connected: appAtomRegistry.get(environmentConnectedAtom(environmentId)),
                  threadStatus: detail.status,
                  working:
                    compactionEligibility.working ||
                    queue?.activeRun != null ||
                    threadRuntimeIsActive(thread.runtime ?? null) ||
                    unreflectedSend,
                  awaitingUser:
                    compactionEligibility.awaitingUser ||
                    thread.source.pendingRuntimeRequest != null ||
                    (pending?.approvals.length ?? 0) > 0 ||
                    (pending?.userInputs.length ?? 0) > 0,
                  queuedMessageCount:
                    appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom)[
                      selectedThreadKey
                    ]?.length ?? 0,
                  serverQueue: queue,
                  editingQueuedMessage: getQueuedRunEdit(selectedThreadKey) !== null,
                });
              },
            });
          },
        }
      : null;
  const conversationLinks = (
    <>
      <ThreadContextArchivesRow
        compact={usesPhoneComposer}
        environmentId={props.environmentId}
        archives={sideChatPlacement.contextArchives}
      />
      <ThreadSideChatsRow
        compact={usesPhoneComposer}
        environmentId={props.environmentId}
        sideChats={usesPhoneComposer ? sideChats : sideChatPlacement.unplaced}
      />
    </>
  );
  const composerContext = props.composerContext ? (
    <AppText className="pt-1 text-center text-xs text-foreground-muted" numberOfLines={1}>
      {props.composerContext}
    </AppText>
  ) : null;
  // The last collapse toggle; it only applies to the request it was made on.
  const [userInputToggle, setUserInputToggle] = useState<{
    readonly requestId: RuntimeRequestId;
    readonly collapsed: boolean;
  } | null>(null);
  const activeUserInputRequestId = props.activePendingUserInput?.requestId ?? null;
  const questionInFlow = Platform.OS === "android" && activeUserInputRequestId !== null;
  const composerSlotHidden =
    activeUserInputRequestId !== null || props.creationState?.kind === "failed";
  const pendingMessageEditBlocked =
    queuedRunEditBlockedReason({ openQuestionCount: activeUserInputRequestId === null ? 0 : 1 }) !==
    null;
  const [usageLimitsPanel, setUsageLimitsPanel] = useState<{
    readonly key: string;
    readonly threadKey: string;
    readonly now: number;
  } | null>(null);
  // Approval/question identity invalidates quota: answering on any client resumes spending.
  const usageLimitsKey = [
    selectedThreadKey,
    props.selectedThread.modelSelection.instanceId,
    props.selectedThread.latestRun?.runId ?? "",
    props.activePendingApproval?.requestId ?? props.activePendingUserInput?.requestId ?? "",
  ].join(":");
  if (usageLimitsPanel !== null && usageLimitsPanel.key !== usageLimitsKey) {
    setUsageLimitsPanel(null);
  }
  const usageLimitsReport =
    usageLimitsPanel !== null && usageLimitsPanel.key === usageLimitsKey
      ? collectProviderUsageLimits(
          props.selectedThread.modelSelection.instanceId,
          props.serverConfig?.providers ?? [],
          props.serverConfig?.usageLimitSources ?? [],
          usageLimitsPanel.now,
        )
      : null;
  const showUsageLimits = (report: UsageLimitsReport | null) =>
    setUsageLimitsPanel(
      report === null
        ? null
        : {
            key: usageLimitsKey,
            threadKey: selectedThreadKey,
            now: Date.parse(report.createdAt),
          },
    );
  const dismissUsageLimits = () => setUsageLimitsPanel(null);
  // Late sends clear only their originating thread's limits panel.
  const clearUsageLimitsFor = (threadKey: string) =>
    setUsageLimitsPanel((current) =>
      current !== null && current.threadKey === threadKey ? null : current,
    );
  const userInputToggled =
    userInputToggle !== null && userInputToggle.requestId === activeUserInputRequestId;
  const userInputCollapsed = userInputToggled && userInputToggle.collapsed;
  // A height React sets from keyboard state lags the sticky translation by a Yoga pass and
  // flashes over the nav header on the way up, so the usage panel reserves the keyboard instead.
  const [lastKnownKeyboardHeight, setLastKnownKeyboardHeight] = useState(0);
  if (liveKeyboardHeight > 0 && liveKeyboardHeight !== lastKnownKeyboardHeight) {
    setLastKnownKeyboardHeight(liveKeyboardHeight);
  }
  const reservedKeyboardHeight =
    lastKnownKeyboardHeight > 0 ? lastKnownKeyboardHeight : ESTIMATED_KEYBOARD_HEIGHT;
  // Waiting for a visibility render misses the first keyboard frames.
  const keyboardStickyEnabled =
    Platform.OS === "ios"
      ? deviceType !== "duo-unfolded" || (composerOwnsKeyboard && !sidebarSearchActive)
      : !keyboardStateSuspect;
  const estimatedOverlayHeight = composerOverlapHeight;
  const contentInsetEndAdjustment = useSharedValue(estimatedOverlayHeight);
  const onComposerLayout = useCallback(
    (event: LayoutChangeEvent) => {
      // The composer already animates its measured height on each layout.
      contentInsetEndAdjustment.set(event.nativeEvent.layout.height);
    },
    [contentInsetEndAdjustment],
  );
  // Android lays the screen out below its opaque header and reports a zero
  // header height, so the window height overstates the room by the header.
  const [screenHeight, setScreenHeight] = useState<number | null>(null);
  const [screenWidth, setScreenWidth] = useState<number | null>(null);
  const handleScreenLayout = (event: LayoutChangeEvent) => {
    setScreenHeight(event.nativeEvent.layout.height);
    const width = Math.round(event.nativeEvent.layout.width);
    setScreenWidth((current) =>
      current !== null && Math.abs(current - width) <= 1 ? current : width,
    );
  };
  const screenAreaHeight = screenHeight ?? windowHeight;
  const draftViewportHeight = screenAreaHeight - navigationHeaderHeight - liveKeyboardHeight;
  // The question card reads the keyboard frame on the UI thread, in the same frame the sticky
  // view translates, so it gets the full height while the keyboard is closed and never crosses
  // the header while the keyboard moves.
  const { height: keyboardTranslation } = useReanimatedKeyboardAnimation();
  const pendingUserInputMaxHeight = useDerivedValue(() =>
    derivePendingUserInputMaxHeight({
      windowHeight: screenAreaHeight,
      keyboardHeight: keyboardStickyEnabled ? -keyboardTranslation.value : 0,
      navigationHeaderHeight,
      // An in-flow question shares the room above it with the floating control.
      composerOverlapHeight:
        composerBottomInset +
        (questionInFlow && showFloatingStatus ? FLOATING_WORKING_CONTROL_COVERAGE : 0),
    }),
  );
  // A question pads itself clear of the bottom inset, below the card's own height limit.
  const questionBottomInset = activeUserInputRequestId !== null ? composerBottomInset : 0;
  const composerPanelsHeightStyle = useAnimatedStyle(() => ({
    maxHeight: pendingUserInputMaxHeight.value + questionBottomInset,
    flexGrow: 0,
  }));
  // Questions overlay the composer on iOS; an approval sits above it, so it gives up its height.
  const approvalHeightStyle = useAnimatedStyle(() => ({
    maxHeight: derivePendingUserInputMaxHeight({
      windowHeight: screenAreaHeight,
      keyboardHeight: keyboardStickyEnabled ? -keyboardTranslation.value : 0,
      navigationHeaderHeight,
      composerOverlapHeight,
    }),
    flexGrow: 0,
  }));
  const { activePendingApproval } = props;
  const approvalScrollRef = useRef<ApprovalCardScrollHandle>(null);
  // By request, since a card that goes away sends no blur and the next one starts at its command.
  const approvalQuestionFocused = useRef<RuntimeRequestId | null>(null);
  // The keyboard takes height from the card, whose question is at its end, below a long command.
  const showApprovalQuestion = () => {
    const requestId = props.activePendingApproval?.requestId;
    if (requestId !== undefined && approvalQuestionFocused.current === requestId)
      approvalScrollRef.current?.showAnswers();
  };
  const keyboardShown = useEffectEvent(showApprovalQuestion);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- scrolls the native card once the keyboard is up, because its height shrinks on the UI thread without a layout event
  useEffect(() => {
    const shown = KeyboardEvents.addListener("keyboardDidShow", () => keyboardShown());
    return () => shown.remove();
  }, []);
  // The usage panel stacks with the composer and any approval card, so it gets
  // whatever room they leave below the header. Measured only while it is open
  // so typing in the composer does not re-render the screen.
  const usageLimitsOpen = usageLimitsReport !== null && activeUserInputRequestId === null;
  const [usageLimitsLayout, setUsageLimitsLayout] = useState({ overlay: 0, panel: 0 });
  const handleComposerOverlayLayout = (event: LayoutChangeEvent) => {
    promptOverlayHeight.current = questionInFlow ? 0 : event.nativeEvent.layout.height;
    updatePromptViewport(isAtEnd);
    if (!questionInFlow) onComposerLayout(event);
    if (!usageLimitsOpen) return;
    const overlay = event.nativeEvent.layout.height;
    setUsageLimitsLayout((current) =>
      current.overlay === overlay ? current : { ...current, overlay },
    );
  };
  const handleUsageLimitsLayout = (event: LayoutChangeEvent) => {
    const panel = event.nativeEvent.layout.height;
    setUsageLimitsLayout((current) => (current.panel === panel ? current : { ...current, panel }));
  };
  const overlayBesideUsageLimits =
    usageLimitsLayout.overlay > 0
      ? usageLimitsLayout.overlay - usageLimitsLayout.panel
      : composerOverlapHeight;
  // The floor keeps the close row on screen when the stack below leaves no room at all.
  const usageLimitsMaxHeight = Math.max(
    USAGE_LIMITS_PANEL_MIN_HEIGHT,
    Math.min(
      Math.round(screenAreaHeight * 0.4),
      screenAreaHeight -
        navigationHeaderHeight -
        reservedKeyboardHeight -
        overlayBesideUsageLimits -
        USAGE_LIMITS_PANEL_GAP * 2,
    ),
  );
  // A toggle animates the card; a new request starts expanded at once.
  const userInputMotion = !userInputToggled
    ? "fresh"
    : userInputCollapsed
      ? "collapsed"
      : "expanded";
  const userInputCardProgress = useDerivedValue<number>(
    () =>
      userInputMotion === "fresh"
        ? 1
        : withTiming(userInputMotion === "collapsed" ? 0 : 1, USER_INPUT_TOGGLE_TIMING),
    [userInputMotion],
  );
  // Collapsing the inset is instant: the sinking card still covers the strip
  // being revealed, and animating the inset downward drifted the short-content
  // end anchor.
  const userInputInsetProgress = useDerivedValue<number>(() => {
    if (userInputMotion === "collapsed") return 0;
    return userInputMotion === "fresh" ? 1 : withTiming(1, USER_INPUT_TOGGLE_TIMING);
  }, [userInputMotion]);
  const userInputCardCoverage = useSharedValue(0);
  const composerPopoverHeight = useSharedValue(0);
  const { freeze, scrollMessageToEnd } = useKeyboardScrollToEnd({ listRef });
  const reduceMotion = useReducedMotion();
  const floatingControlCoverage = useFloatingControlCoverage(showFloatingStatus);
  const userInputCoverageApplies = Platform.OS === "ios" && activeUserInputRequestId !== null;
  const questionStatusSpace = useAnimatedStyle(() => ({ height: floatingControlCoverage.value }));
  const combinedContentInsetEndAdjustment = useSharedValue(estimatedOverlayHeight);
  useAnimatedReaction(
    () =>
      questionInFlow
        ? 0
        : contentInsetEndAdjustment.value +
          floatingControlCoverage.value +
          (userInputCoverageApplies
            ? userInputInsetProgress.value * userInputCardCoverage.value
            : 0),
    (value) => {
      combinedContentInsetEndAdjustment.set(value);
    },
    [questionInFlow, userInputCoverageApplies],
  );
  const composerPopoverLift = useDerivedValue(() =>
    withTiming(
      !composerSlotHidden && composerPopoverHeight.value > 0 ? composerPopoverHeight.value + 8 : 0,
      { duration: 180, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System },
    ),
  );
  const floatingControlLift = useDerivedValue(
    () =>
      Math.max(
        userInputCoverageApplies ? userInputCardProgress.value * userInputCardCoverage.value : 0,
        composerPopoverLift.value,
      ),
    [userInputCoverageApplies],
  );
  // With the keyboard open, a tall question card leaves no room for the control below the header.
  const [floatingControlHasRoom, setFloatingControlHasRoom] = useState(true);
  useAnimatedReaction(
    () => {
      const keyboardLift = keyboardStickyEnabled
        ? Math.max(0, -keyboardTranslation.value - composerKeyboardOffset)
        : 0;
      const spaceAboveCard =
        screenAreaHeight -
        navigationHeaderHeight -
        keyboardLift -
        contentInsetEndAdjustment.value -
        floatingControlLift.value;
      return !userInputCoverageApplies || spaceAboveCard >= FLOATING_WORKING_CONTROL_COVERAGE;
    },
    (hasRoom, previous) => {
      if (hasRoom !== previous) runOnJS(setFloatingControlHasRoom)(hasRoom);
    },
    [
      composerKeyboardOffset,
      keyboardStickyEnabled,
      navigationHeaderHeight,
      screenAreaHeight,
      userInputCoverageApplies,
    ],
  );
  // A jump this thread never reached lets go when it closes.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- aborts the thread scope, clears its timers and ends a pending message jump when the thread changes
  useEffect(() => {
    if (threadScope.current.signal.aborted) threadScope.current = new AbortController();
    const scope = threadScope.current;
    return () => {
      scope.abort();
      if (composerHeightSettle.current !== null) clearTimeout(composerHeightSettle.current);
      finishThreadMessageJump(selectedThreadKey);
    };
  }, [selectedThreadKey]);
  const handleToggleUserInputCollapsed = () => {
    if (activeUserInputRequestId === null) {
      return;
    }
    if (userInputCollapsed) {
      setUserInputToggle({ requestId: activeUserInputRequestId, collapsed: false });
    } else {
      Keyboard.dismiss();
      setUserInputToggle({ requestId: activeUserInputRequestId, collapsed: true });
    }
  };
  const showContent = props.showContent ?? true;
  // Showing the thread counts as viewing it, before its live shell arrives too.
  useAtomMount(
    threadVisitTracker(
      showContent && !props.draftMode
        ? { environmentId: props.environmentId, threadId: props.selectedThread.id }
        : null,
    ),
  );
  const layoutVariant = props.layoutVariant ?? "compact";
  const isSplitLayout = layoutVariant !== "compact";
  const contentMaxWidth =
    Platform.OS === "android"
      ? ANDROID_READING_MAX_WIDTH
      : isSplitLayout
        ? CHAT_CONTENT_MAX_WIDTH
        : undefined;
  const providerSubagentProvider = props.serverConfig?.providers.find(
    (provider) => provider.instanceId === props.selectedThread.modelSelection.instanceId,
  );
  const providerSubagentModelSlug = providerSubagentProvider
    ? resolveSelectableModel(
        providerSubagentProvider.driver,
        props.selectedThread.modelSelection.model,
        providerSubagentProvider.models,
      )
    : null;
  const providerSubagentCatalogModel = providerSubagentProvider?.models.find(
    (model) => model.slug === providerSubagentModelSlug,
  );
  const workspaceContentWidth = useWorkspaceContentWidth();
  // Clearing animated width can retain the unfolded width after Android resumes folded.
  const composerWidthStyle = useAnimatedStyle(() =>
    isSplitLayout && workspaceContentWidth !== null
      ? {
          width: Math.max(
            0,
            workspaceContentWidth.value - controlInsets.left - controlInsets.right,
          ),
          right: undefined,
        }
      : { width: "auto", right: controlInsets.right },
  );
  // A native column resizes the screen before JS hears of it. The feed and the composer take the
  // measured width in one render, so they change size together rather than the composer first.
  const columnWidth = usesNativeWorkspaceColumns && isSplitLayout ? screenWidth : null;
  const columnComposerWidthStyle =
    columnWidth === null
      ? null
      : { width: Math.max(0, columnWidth - controlInsets.left - controlInsets.right) };
  const selectedInstanceId = props.selectedThread.modelSelection.instanceId;
  const selectedProviderSkills = (() => {
    const provider = props.serverConfig?.providers.find(
      (candidate) => candidate.instanceId === selectedInstanceId,
    );
    return provider
      ? resolveProviderSkillsForCwd(provider, props.threadCwd ?? props.projectWorkspaceRoot)
      : [];
  })();

  const currentPendingApprovals = () =>
    props.selectedThreadDetailRef === null
      ? []
      : (appAtomRegistry.get(
          environmentThreadDetails.pendingRequestsAtom(props.selectedThreadDetailRef),
        )?.approvals ?? []);
  const handleSendMessage = async (
    followUp?: ActiveTurnComposerAction,
    stillSendable?: () => boolean,
  ) => {
    const scope = threadScope.current.signal;
    const targetThreadKey = selectedThreadKey;
    const hasUserMessage = selectedThreadFeed.some(
      (entry) => entry.type === "message" && entry.message.role === "user",
    );
    // Runs only once the send path has validated the draft and is about to deliver it, so an
    // empty submit, a queued-message edit, or `/feedback` leaves approvals alone.
    const detail =
      props.selectedThreadDetailRef === null
        ? undefined
        : appAtomRegistry.get(
            environmentThreadDetails.quietThreadAtom(props.selectedThreadDetailRef),
          )?.projection;
    const draft = getComposerDraftSnapshot(targetThreadKey);
    const changesAccessLevel =
      props.selectedThreadDetailRef !== null &&
      pendingThreadRuntimeMode(
        draft.runtimeMode,
        resolveCommittedThreadRuntimeMode(
          props.selectedThreadDetailRef,
          props.selectedThread.runtimeMode,
        ),
      ) !== undefined;
    const approvalsToDecline = approvalsDeclinedBySend({
      approvals: props.activePendingApprovals,
      activeRun: detail === undefined ? null : resolveActiveThreadRun(detail),
      selection: draft.modelSelection ?? props.selectedThread.modelSelection,
      dispatchMode: followUp ?? "steer",
      changesAccessLevel,
    });
    const declineBeforeDispatch =
      approvalsToDecline.length > 0 && props.activePendingUserInput === null
        ? async (text: string, hasAttachmentsOrContext: boolean) => {
            if (scope.aborted || stillSendable?.() === false || props.respondingApprovalId !== null)
              return false;
            const feedbackTarget = approvalsToDecline[0];
            if (feedbackTarget?.supportsFeedback) {
              if (hasAttachmentsOrContext) {
                Dialog.alert(
                  "Approval feedback",
                  "Send approval feedback without attachments or added context.",
                );
                return false;
              }
            }
            const answer = await askBeforeDeclining(
              declineQuestion(approvalsToDecline, { canQueue: !changesAccessLevel }),
            );
            if (scope.aborted || stillSendable?.() === false) return false;
            if (answer !== "decline") return answer === "queue" ? answer : false;
            // An approval answered elsewhere while this asked needs no decline.
            const stillWaiting = approvalsToDecline.filter((approval) =>
              currentPendingApprovals().some((pending) => pending.requestId === approval.requestId),
            );
            if (feedbackTarget?.supportsFeedback && stillWaiting.length > 0) {
              return (await sendApprovalFeedback(feedbackTarget, text, props.onRespondToApproval))
                ? ("responded" as const)
                : false;
            }
            return (
              (await declinePendingApprovals(stillWaiting, props.onRespondToApproval)) &&
              !scope.aborted &&
              // A draft edited or pasted into during the decline isn't what the user sent.
              stillSendable?.() !== false &&
              // An approval that arrived during the decline would block the redirect; the draft
              // stays so the next send declines it too.
              !currentPendingApprovals().some(
                (approval) =>
                  !approvalsToDecline.some((declined) => declined.requestId === approval.requestId),
              )
            );
          }
        : undefined;
    const keyboardDismissal = { started: false };
    const submission = { joinsQueue: false };
    const onWillEnqueue = ({ joinsQueue }: { readonly joinsQueue: boolean }) => {
      submission.joinsQueue = joinsQueue;
      if (
        scope.aborted ||
        Platform.OS !== "ios" ||
        !hasUserMessage ||
        !KeyboardController.isVisible()
      )
        return;
      setSendingWithKeyboard(true);
      keyboardDismissal.started = true;
    };
    const messageId = await props.onSendMessage(followUp, declineBeforeDispatch, onWillEnqueue);
    if (messageId === null || scope.aborted) {
      return messageId;
    }

    clearUsageLimitsFor(targetThreadKey);

    const nextAnchorMessageId = resolveThreadFeedSubmissionAnchor({
      currentAnchorMessageId: anchorMessageId,
      submittedMessageId: messageId,
      hasStartedTurn: props.selectedThread.latestRun !== null,
      hasUserMessage,
      queuedMessageCount: props.selectedThreadQueueCount,
      deliveryDeferred: props.connectionStateLabel !== "connected",
    });
    setAnchorMessageId(nextAnchorMessageId);
    if (!keyboardDismissal.started) composerEditorRef.current?.blur();
    const followSubmission =
      contentPresentationKind === "ready" &&
      threadFeedFollowsSubmission({
        closedKeyboard: keyboardDismissal.started,
        anchored: nextAnchorMessageId === messageId,
        hasUserMessage,
        joinsQueue: submission.joinsQueue,
      });
    if (keyboardDismissal.started || followSubmission) {
      // Commit the optimistic row before UIKit chooses the closing scroll offset.
      requestAnimationFrame(() => {
        if (scope.aborted) return;
        // Scrolling freezes the keyboard inset, so wait until dismissal has removed it.
        void KeyboardController.dismiss()
          .then(() => {
            if (!followSubmission || scope.aborted) return;
            return scrollMessageToEnd({ animated: !reduceMotion, closeKeyboard: false });
          })
          .catch(() => {
            if (!scope.aborted) freeze.set(false);
          });
      });
    }
    return messageId;
  };

  const handleEditPendingMessage = async (message: QueuedThreadMessage) => {
    if (pendingMessageEditBlocked) return;
    const scope = threadScope.current.signal;
    const edited = await settlePromise(() => editPendingThreadMessage(message));
    if (AsyncResult.isFailure(edited)) {
      const error = squashAtomCommandFailure(edited);
      Dialog.alert(
        "Could not edit message",
        error instanceof Error ? error.message : "Please try again.",
      );
      return;
    }
    if (
      edited.value &&
      !scope.aborted &&
      selectedThreadKey === scopedThreadKey(message.environmentId, message.threadId)
    ) {
      composerEditorRef.current?.focus();
    }
  };

  const collapseComposer = () => {
    composerEditorRef.current?.blur();
  };

  const handleFeedScrollBeginDrag = () => {
    previousPrompt.resetPosition();
    if (jumpMessageId !== null && !jumpMessageLoaded) finishThreadMessageJump(selectedThreadKey);
    if (Platform.OS === "android" && ownedInputFocusedRef.current) {
      collapseComposer();
    }
  };

  const addToDraft = (refusedTitle: string, add: Parameters<typeof addToComposer>[1]) => {
    const added = addToComposer(
      { environmentId: props.environmentId, threadId: props.selectedThread.id },
      add,
    );
    if ("refusal" in added) {
      Dialog.alert(refusedTitle, added.refusal);
      return;
    }
    const end = added.draft.length;
    requestAnimationFrame(() => {
      composerEditorRef.current?.focus();
      composerEditorRef.current?.setSelection({ start: end, end });
    });
  };

  const handleUseArtifactTemplate = (template: CodexArtifactTemplate) =>
    addToDraft("Template not added", (draft) => ({
      draft: appendCodexArtifactTemplateUsePrompt(draft, template),
    }));

  const handleCiteReply = (messageId: MessageId, passage: SelectedPassage) =>
    addToDraft("Not quoted", (draft) =>
      draftWithReplyQuote(
        draft,
        { environmentId: props.environmentId, threadId: props.selectedThread.id, messageId },
        passage,
      ),
    );

  const handleScrollToEnd = () => {
    previousPrompt.resetPosition();
    void Haptics.selectionAsync();
    void scrollMessageToEnd({ animated: !reduceMotion, closeKeyboard: false }).catch(() => {
      freeze.set(false);
    });
  };

  const revealPendingHandoff = useEffectEvent(() => {
    const scope = threadScope.current.signal;
    // Commit the pending handoff footer before scrolling so the chooser lands in view.
    requestAnimationFrame(() => {
      if (scope.aborted) return;
      void scrollMessageToEnd({ animated: !reduceMotion, closeKeyboard: false }).catch(() => {
        if (!scope.aborted) freeze.set(false);
      });
    });
  });
  const pendingHandoffReady = !props.draftMode && contentPresentationKind === "ready";
  const hasPendingHandoff = props.pendingHandoff != null;
  const previousPendingHandoffRef = useRef<PendingHandoffRevealState>({
    threadKey: selectedThreadKey,
    ready: pendingHandoffReady,
    pending: hasPendingHandoff,
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- brings the pending handoff row into view when a provider switch becomes pending
  useEffect(() => {
    const current: PendingHandoffRevealState = {
      threadKey: selectedThreadKey,
      ready: pendingHandoffReady,
      pending: hasPendingHandoff,
    };
    const previous = previousPendingHandoffRef.current;
    previousPendingHandoffRef.current = current;
    if (shouldRevealPendingHandoff(previous, current)) revealPendingHandoff();
  }, [selectedThreadKey, pendingHandoffReady, hasPendingHandoff]);

  const showScrollToEndButton = !props.draftMode && contentPresentationKind === "ready" && !isAtEnd;
  const { themeAppearance } = useAppearancePreferences();
  const isDarkMode = themeAppearance === "dark";

  const handleFeedTouchStart = (event: GestureResponderEvent) => {
    feedTouchStartRef.current = {
      pageX: event.nativeEvent.pageX,
      pageY: event.nativeEvent.pageY,
    };
  };

  const handleFeedTouchMove = (event: GestureResponderEvent) => {
    const start = feedTouchStartRef.current;
    if (!start) {
      return;
    }
    const deltaX = event.nativeEvent.pageX - start.pageX;
    const deltaY = event.nativeEvent.pageY - start.pageY;
    if (Math.hypot(deltaX, deltaY) > 8) {
      feedTouchStartRef.current = null;
    }
  };

  const handleFeedTouchEnd = () => {
    if (feedTouchStartRef.current) {
      collapseComposer();
    }
    feedTouchStartRef.current = null;
  };

  const handleFeedTouchCancel = () => {
    feedTouchStartRef.current = null;
  };

  return (
    <View className="flex-1" onLayout={handleScreenLayout}>
      <ThreadStreamHaptics threadRef={props.selectedThreadDetailRef} />
      {!usesNativeWorkspaceColumns ? <NativeLayoutObserver onChange={setScreenMetrics} /> : null}
      {props.draftMode ? (
        props.draftMode.content(
          navigationHeaderHeight,
          liveKeyboardHeight + estimatedOverlayHeight + 24,
          draftViewportHeight,
        )
      ) : showContent ? (
        <View
          style={{ flex: 1 }}
          onTouchStart={handleFeedTouchStart}
          onTouchMove={handleFeedTouchMove}
          onTouchEnd={handleFeedTouchEnd}
          onTouchCancel={handleFeedTouchCancel}
        >
          <View
            pointerEvents="none"
            className={
              Platform.OS === "android"
                ? "absolute inset-0 bg-thread-canvas"
                : "absolute inset-0 bg-screen"
            }
          />
          <RenderErrorBoundary
            key={selectedThreadKey}
            resetKeys={[props.threadCwd]}
            renderFallback={(fallback) => (
              <RenderFailureView
                {...fallback}
                title="The conversation couldn't be displayed"
                bottomInset={estimatedOverlayHeight}
              />
            )}
          >
            <WorkspaceMutationIdProvider threadRef={props.selectedThreadDetailRef}>
              <ColumnWidth width={columnWidth}>
                <ChatFormsProvider listRef={listRef} onFocusChange={setChatFormFocused}>
                  <ThreadFeed
                    toolCallVisibility={toolCallVisibility}
                    environmentId={props.environmentId}
                    threadId={props.selectedThread.id}
                    detailRef={props.selectedThreadDetailRef}
                    workspaceRoot={props.threadCwd}
                    feed={displayedThreadFeed}
                    runTimes={props.threadRuns && finishedRunTimes(props.threadRuns)}
                    inlineSideChats={sideChatPlacement.byMessageId}
                    pendingHandoff={props.pendingHandoff}
                    worktreeSetup={props.worktreeSetup}
                    setupWorkingStartedAt={props.setupWorkingStartedAt}
                    preparingWorktree={
                      props.creationState?.kind === "preparing" &&
                      props.creationState.preparingWorktree &&
                      !props.worktreeSetup
                    }
                    queuedMessages={props.queuedMessages}
                    dispatchingMessageId={props.dispatchingMessageId}
                    // A native subagent has no composer to edit a pending message in;
                    // Cancel on the edit banner would discard it.
                    onEditPendingMessage={
                      isProviderSubagent || pendingMessageEditBlocked
                        ? null
                        : handleEditPendingMessage
                    }
                    contentPresentation={props.contentPresentation}
                    threadTitle={props.selectedThread.title}
                    latestRun={props.activityRun}
                    activeWorkStartedAt={props.activeWorkStartedAt}
                    runlessWorkActive={props.runlessWorkActive ?? false}
                    hasUnfinishedRun={threadHasUnfinishedRun(props.threadRuns)}
                    listRef={listRef}
                    freeze={freeze}
                    anchorMessageId={anchorMessageId}
                    jumpToEntryId={jumpEntryId}
                    onJumpedToMessage={() =>
                      finishThreadMessageJump(selectedThreadKey, jumpMessageId)
                    }
                    contentInsetEndAdjustment={combinedContentInsetEndAdjustment}
                    keyboardOffset={composerKeyboardOffset}
                    sendingWithKeyboard={sendingWithKeyboard}
                    onScrollBeginDrag={handleFeedScrollBeginDrag}
                    fitShortFeedToViewport={questionInFlow && !isKeyboardVisible}
                    contentBottomInset={
                      questionInFlow
                        ? 0
                        : estimatedOverlayHeight +
                          (showFloatingStatus ? FLOATING_WORKING_CONTROL_COVERAGE : 0)
                    }
                    contentMaxWidth={contentMaxWidth}
                    historyControls={historyWithJumpRetry}
                    suspendHistoryPrefetch={jumpMessageId !== null || previousPrompt.searching}
                    contentSideInsets={deriveContentSideInsets(nativeMetrics)}
                    layoutVariant={layoutVariant}
                    usesAutomaticContentInsets={props.usesAutomaticContentInsets}
                    onHeaderMaterialVisibilityChange={props.onHeaderMaterialVisibilityChange}
                    onIsAtEndChange={(atEnd) => {
                      setIsAtEnd(atEnd);
                      updatePromptViewport(atEnd);
                    }}
                    skills={selectedProviderSkills}
                    onUseArtifactTemplate={handleUseArtifactTemplate}
                    {...(isProviderSubagent || !props.canOperateThread
                      ? {}
                      : { onCiteReply: handleCiteReply })}
                    {...(props.onOpenQuestion === undefined
                      ? {}
                      : { onOpenQuestion: props.onOpenQuestion })}
                  />
                </ChatFormsProvider>
              </ColumnWidth>
            </WorkspaceMutationIdProvider>
          </RenderErrorBoundary>
        </View>
      ) : (
        <View className="flex-1" />
      )}

      {showContent ? (
        <ThreadBrowserFloat
          key={selectedThreadKey}
          environmentId={props.environmentId}
          threadId={props.selectedThread.id}
          tabs={browserTabs.tabs}
          loaded={browserTabs.loaded}
          top={navigationHeaderHeight + 8}
          onOpen={openBrowserPreview}
        />
      ) : null}

      {showContent ? (
        <KeyboardStickyView
          enabled={keyboardStickyEnabled}
          pointerEvents="box-none"
          style={
            questionInFlow
              ? {
                  marginLeft: controlInsets.left,
                  marginRight: controlInsets.right,
                  marginBottom: controlInsets.bottom,
                }
              : chatFormFocused
                ? // Moved aside, not hidden: the chat keeps the room it leaves for the message box.
                  { position: "absolute", bottom: 0, left: OFFSCREEN, right: -OFFSCREEN, top: 0 }
                : { position: "absolute", bottom: 0, left: 0, right: 0, top: 0 }
          }
          accessibilityElementsHidden={chatFormFocused && !questionInFlow}
          importantForAccessibility={
            chatFormFocused && !questionInFlow ? "no-hide-descendants" : "auto"
          }
          offset={{ closed: 0, opened: composerKeyboardOffset }}
        >
          {questionInFlow ? (
            <Animated.View pointerEvents="none" style={questionStatusSpace} />
          ) : null}
          <ComposerPopoverHost
            hidden={composerSlotHidden}
            popoverHeight={composerPopoverHeight}
            inFlow={questionInFlow}
          >
            {/* The fixed sticky host gives this bottom-anchored child a stable
              coordinate space. Its top and height can then animate together
              instead of the auto-sized host jumping to Yoga's destination. */}
            <Animated.View
              pointerEvents="box-none"
              style={
                questionInFlow
                  ? (columnComposerWidthStyle ?? (isSplitLayout ? composerWidthStyle : undefined))
                  : columnComposerWidthStyle
                    ? [
                        {
                          position: "absolute",
                          bottom: controlInsets.bottom,
                          left: controlInsets.left,
                        },
                        columnComposerWidthStyle,
                      ]
                    : [
                        {
                          position: "absolute",
                          bottom: controlInsets.bottom,
                          left: controlInsets.left,
                          right: controlInsets.right,
                        },
                        composerWidthStyle,
                      ]
              }
            >
              {/* No paddingTop here: the overlay's measured height becomes the
                list's bottom inset, so any padding above the pill/composer
                pushes the resting content floor up by the same amount. */}
              <View onLayout={handleComposerOverlayLayout} className="w-full">
                <View className="w-full self-center" style={{ maxWidth: contentMaxWidth }}>
                  {floatingControlHasRoom ? (
                    <FloatingWorkingControl
                      colorScheme={isDarkMode ? "dark" : "light"}
                      status={floatingStatus}
                      extensionStatus={
                        floatingStatus !== null &&
                        (floatingStatus.kind === "working" ||
                          floatingStatus.kind === "compacting" ||
                          floatingStatus.kind === "background" ||
                          floatingStatus.kind === "goal" ||
                          floatingStatus.kind === "lifecycle")
                          ? extensionStatus
                          : null
                      }
                      lift={floatingControlLift}
                      devicePreview={
                        devicePreviews.length > 0
                          ? { count: devicePreviews.length, onPress: openDevicePreview }
                          : null
                      }
                      browserPreview={
                        browserTabs.tabs.length > 0
                          ? { count: browserTabs.tabs.length, onPress: () => openBrowserPreview() }
                          : null
                      }
                      showScrollToEnd={showScrollToEndButton && !findOpen}
                      onScrollToEnd={handleScrollToEnd}
                      onNextPrompt={previousPrompt.hasNext ? previousPrompt.goToNext : null}
                      previousPrompt={
                        previousPrompt.available
                          ? {
                              mode: previousPrompt.mode,
                              onPress: previousPrompt.goToPrevious,
                              onShowList: previousPrompt.openList,
                            }
                          : null
                      }
                      agents={floatingAgents}
                      onOpenAgents={openAgents}
                      queuedCount={queuedCount}
                      onOpenQueue={() => {
                        Keyboard.dismiss();
                        navigation.navigate("ThreadQueue", {
                          environmentId: props.environmentId,
                          threadId: props.selectedThread.id,
                        });
                      }}
                    />
                  ) : null}
                  <ComposerPanels
                    className="w-full"
                    style={Platform.OS === "android" ? composerPanelsHeightStyle : undefined}
                    keyboardShouldPersistTaps="handled"
                    nestedScrollEnabled
                  >
                    {props.queuedRunEdit !== null ? (
                      <Animated.View
                        className="shrink-0"
                        entering={FadeInDown.duration(180)}
                        exiting={FadeOut.duration(120)}
                      >
                        <ComposerQueuedEditBanner
                          saving={props.isSavingQueuedEdit}
                          onCancel={props.onCancelQueuedRunEdit}
                        />
                      </Animated.View>
                    ) : null}
                    <UsageLimitRecoveryCard
                      key={props.selectedThread.latestRun?.runId}
                      thread={props.selectedThread}
                      environmentId={props.environmentId}
                    />
                    <ChildThreadApprovals
                      threadRef={props.selectedThreadDetailRef}
                      maxHeight={pendingUserInputMaxHeight}
                    />
                    {props.draftMode || props.selectedThreadDetailRef === null ? null : (
                      <ThreadOverrideReceipts threadRef={props.selectedThreadDetailRef} />
                    )}
                    {props.draftMode || props.selectedThreadDetailRef === null ? null : (
                      <ThreadWaitingStrip
                        threadRef={props.selectedThreadDetailRef}
                        open={props.waitingSheetOpen === true}
                        openTaskId={props.waitingSheetTaskId ?? null}
                        onOpenChange={(open) => props.onWaitingSheetOpenChange?.(open)}
                        questionRows={questionRows}
                        workspaceRoot={props.threadCwd}
                        renderQuestion={(questionId, onDone) => (
                          <ThreadQuestionPane
                            threadRef={questionThreadRef}
                            questionId={questionId}
                            workspaceRoot={props.threadCwd}
                            composerActionsDisabled={props.queuedRunEdit !== null}
                            onDone={onDone}
                          />
                        )}
                        renderQuestionQueue={(questionId, controls) => (
                          <ThreadQuestionQueue
                            threadRef={questionThreadRef}
                            workspaceRoot={props.threadCwd}
                            composerActionsDisabled={props.queuedRunEdit !== null}
                            startQuestionId={questionId}
                            onSend={sendQuestionAnswers}
                            onSent={controls.onDone}
                            onRevealCorrectionSource={controls.onDone}
                          />
                        )}
                        questionHistory={
                          <ThreadQuestionHistory
                            threadRef={props.selectedThreadDetailRef}
                            workspaceRoot={props.threadCwd}
                            onRevealCorrectionSource={() => props.onWaitingSheetOpenChange?.(false)}
                          />
                        }
                      />
                    )}
                    {props.draftMode ||
                    props.selectedThreadDetailRef === null ||
                    props.questionsSheetOpen !== true ? null : (
                      <ThreadQuestionsSheet
                        threadRef={props.selectedThreadDetailRef}
                        threadTitle={props.selectedThread.title}
                        waiting={props.selectedThread.waiting}
                        workspaceRoot={props.threadCwd}
                        composerActionsDisabled={props.queuedRunEdit !== null}
                        {...(props.questionsSheetStartId == null
                          ? {}
                          : { startQuestionId: props.questionsSheetStartId })}
                        onSend={sendQuestionAnswers}
                        onClose={() => props.onQuestionsSheetClose?.()}
                        onShowChat={() => props.onQuestionsSheetShowChat?.()}
                      />
                    )}
                    {props.draftMode || !previousPrompt.listOpen ? null : (
                      <PreviousPromptSheet
                        prompts={previousPrompt.prompts}
                        onSelect={previousPrompt.jumpTo}
                        onLoadEarlier={previousPrompt.loadEarlierPrompts}
                        loadStatus={previousPrompt.listStatus}
                        onClose={previousPrompt.closeList}
                      />
                    )}
                    {props.draftMode ? null : (
                      <ThreadQuestionsSync
                        environmentId={props.environmentId}
                        threadId={props.selectedThread.id}
                        latestRun={props.selectedThread.latestRun}
                        waiting={props.selectedThread.waiting}
                        waitingCounts={props.selectedThread.waitingCounts}
                      />
                    )}
                    {props.draftMode ? null : (
                      <>
                        {usesPhoneComposer ? null : conversationLinks}
                        {props.selectedThreadDetailRef === null ? null : (
                          <ThreadWakesRow threadRef={props.selectedThreadDetailRef} />
                        )}
                      </>
                    )}
                    {props.feedbackSubmissions.map((submission) => (
                      <ComposerFeedback
                        key={submission.id}
                        submission={submission}
                        onDismiss={() => props.onDismissFeedback(submission.id)}
                      />
                    ))}
                    {restartHoldThreadRef === null ? null : (
                      <RestartHoldNotice
                        threadRef={restartHoldThreadRef}
                        onAnswered={props.onAnswerHeldMessage}
                        keyboardVisible={isKeyboardVisible}
                        threadKey={selectedThreadKey}
                        composerBlockedReason={
                          activeUserInputRequestId !== null
                            ? "Answer or dismiss the question first."
                            : props.queuedRunEdit !== null
                              ? "Finish editing the queued message first."
                              : null
                        }
                      />
                    )}
                    {freshSessionAvailable ? (
                      <FreshSessionNotice threadKey={selectedThreadKey} />
                    ) : null}
                    {props.canOperateThread &&
                    props.queuedRunEdit === null &&
                    props.onAddOmittedAnswers &&
                    props.omittedAnswerCount !== undefined &&
                    props.omittedAnswerCount > 0 ? (
                      <LeftOutAnswersNotice
                        key={selectedThreadKey}
                        count={props.omittedAnswerCount}
                        onAdd={props.onAddOmittedAnswers}
                      />
                    ) : null}
                    {props.canOperateThread ? (
                      <ManagedRuntimeModeNotice
                        threadKey={selectedThreadKey}
                        threadRuntimeMode={props.selectedThread.runtimeMode}
                        supportedRuntimeModes={
                          props.serverConfig?.providers.find(
                            (provider) =>
                              provider.instanceId ===
                              props.selectedThread.modelSelection.instanceId,
                          )?.supportedRuntimeModes
                        }
                        policy={props.serverConfig?.managedPolicy}
                      />
                    ) : null}
                    {handoffProgress !== null ? (
                      <View
                        className="flex-row items-center gap-2 px-3 py-2"
                        accessibilityLiveRegion="polite"
                      >
                        <AppActivityIndicator size="small" />
                        <AppText textRole="footnote" className="text-foreground">
                          {handoffProgress}
                        </AppText>
                      </View>
                    ) : null}
                    <ProviderSwitchConsentNotice
                      environmentId={props.environmentId}
                      providers={props.serverConfig?.providers ?? []}
                      threadKey={selectedThreadKey}
                      threadBusy={props.activeThreadBusy}
                      onReview={() => void composerSendRef.current?.send()}
                    />
                    {props.draftMode || props.selectedThreadDetailRef === null ? null : (
                      <SetAsideEditRow
                        threadRef={props.selectedThreadDetailRef}
                        threadKey={selectedThreadKey}
                        composerBusy={props.queuedRunEdit !== null}
                        connected={props.connectionStateLabel === "connected"}
                      />
                    )}
                    {composerError !== null ? (
                      <Animated.View
                        className="shrink-0"
                        entering={FadeInDown.duration(180)}
                        exiting={FadeOut.duration(120)}
                      >
                        <ComposerErrorNotice
                          message={composerError}
                          onDismiss={() => clearThreadComposerError(selectedThreadKey)}
                        />
                      </Animated.View>
                    ) : null}
                    {usageLimitsReport && activeUserInputRequestId === null ? (
                      <Animated.View
                        className="shrink-0 px-4"
                        style={{ paddingBottom: USAGE_LIMITS_PANEL_GAP }}
                        onLayout={handleUsageLimitsLayout}
                        entering={FadeInDown.duration(220)}
                        exiting={FadeOut.duration(140)}
                      >
                        <ComposerUsageLimits
                          report={usageLimitsReport}
                          environmentId={props.environmentId}
                          maxHeight={usageLimitsMaxHeight}
                          onClose={dismissUsageLimits}
                        />
                      </Animated.View>
                    ) : null}
                    {props.creationState?.kind === "failed" ? (
                      <Animated.View
                        className="shrink-0 px-4"
                        style={{ paddingBottom: composerBottomInset }}
                        entering={FadeInDown.duration(220)}
                        exiting={FadeOut.duration(140)}
                      >
                        <ThreadCreationFailedCard
                          reason={props.creationState.reason}
                          onEditTask={props.creationState.onEditTask}
                        />
                        {activeUserInputRequestId === null ? composerContext : null}
                      </Animated.View>
                    ) : null}
                    {props.activePendingApproval || props.activePendingUserInput ? (
                      <Animated.View
                        className="shrink-0 gap-3 px-4 pb-3"
                        style={
                          activeUserInputRequestId !== null
                            ? { paddingBottom: composerBottomInset }
                            : undefined
                        }
                        entering={FadeInDown.duration(220)}
                        exiting={FadeOut.duration(140)}
                      >
                        {activePendingApproval ? (
                          <ApprovalCardScroll
                            key={activePendingApproval.requestId}
                            ref={approvalScrollRef}
                            style={approvalHeightStyle}
                            onSizeChange={showApprovalQuestion}
                          >
                            {(onAnswersLayout) => (
                              <PendingApprovalCard
                                onAnswersLayout={onAnswersLayout}
                                canOperateThread={props.canOperateThread}
                                approval={activePendingApproval}
                                status="waiting"
                                respondingApprovalId={props.respondingApprovalId}
                                onRespond={props.onRespondToApproval}
                                onInputFocusChange={(focused) => {
                                  approvalQuestionFocused.current = focused
                                    ? (activePendingApproval?.requestId ?? null)
                                    : null;
                                  handleOwnedInputFocusChange(focused);
                                }}
                              />
                            )}
                          </ApprovalCardScroll>
                        ) : null}
                        {props.activePendingUserInput ? (
                          <PendingUserInputCard
                            environmentId={props.environmentId}
                            threadId={props.selectedThread.id}
                            workspaceRoot={props.threadCwd}
                            canOperateThread={props.canOperateThread}
                            pendingUserInput={props.activePendingUserInput}
                            maxHeight={pendingUserInputMaxHeight}
                            collapsed={userInputCollapsed}
                            onToggleCollapsed={handleToggleUserInputCollapsed}
                            onStopThread={props.onStopThread}
                            cardProgress={userInputCardProgress}
                            cardCoverage={userInputCardCoverage}
                            onInputFocusChange={handleOwnedInputFocusChange}
                            drafts={props.activePendingUserInputDrafts}
                            answers={props.activePendingUserInputAnswers}
                            respondingUserInputId={props.respondingUserInputId}
                            onSelectOption={props.onSelectUserInputOption}
                            onChangeCustomAnswer={props.onChangeUserInputCustomAnswer}
                            onSubmit={props.onSubmitUserInput}
                            onDismiss={props.onDismissUserInput}
                          />
                        ) : null}
                        {activeUserInputRequestId !== null ? composerContext : null}
                      </Animated.View>
                    ) : null}
                  </ComposerPanels>
                </View>

                <View style={composerSlotHidden ? { display: "none" } : undefined}>
                  {isProviderSubagent ? (
                    <View
                      className="self-center px-3 pt-1.5"
                      style={{
                        width: "100%",
                        maxWidth: contentMaxWidth,
                        paddingBottom: composerBottomInset + 6,
                      }}
                    >
                      <ProviderSubagentBar
                        provider={providerSubagentProvider ?? null}
                        modelLabel={
                          providerSubagentCatalogModel?.name ??
                          formatModelSlugName(props.selectedThread.modelSelection.model)
                        }
                        effortLabel={formatModelSelectionEffort(
                          props.selectedThread.modelSelection,
                          providerSubagentProvider?.models,
                          reportedModelSelection,
                        )}
                        status={props.providerSubagentStatus ?? null}
                        inspect={
                          providerSubagentProvider?.driver === "antigravity"
                            ? {
                                environmentId: props.environmentId,
                                threadId: props.selectedThread.id,
                              }
                            : null
                        }
                        onOpenParent={
                          props.selectedThread.lineage.parentThreadId === null
                            ? null
                            : () =>
                                openLinkedThread({
                                  environmentId: String(props.environmentId),
                                  threadId: String(props.selectedThread.lineage.parentThreadId),
                                })
                        }
                      />
                      {composerContext}
                    </View>
                  ) : (
                    <>
                      <ThreadComposer
                        stacked={usesPhoneComposer}
                        isDraft={Boolean(props.draftMode)}
                        {...(props.draftMode || props.onOpenQuestion === undefined
                          ? {}
                          : { onOpenQuestion: props.onOpenQuestion })}
                        canOperateThread={props.canOperateThread}
                        reportedModelSelection={reportedModelSelection}
                        contextThreadRef={props.selectedThreadDetailRef}
                        contextSwitchPending={hasPendingHandoff}
                        agents={
                          agentsInComposer && agentsSegment
                            ? { ...agentsSegment, liveCount: activeAgentCount }
                            : null
                        }
                        onOpenAgents={openAgents}
                        renderCollaboration={
                          collaborationRef === null
                            ? null
                            : (size) => (
                                <CollaborationShortcuts
                                  key={selectedThreadKey}
                                  size={size}
                                  onOpenCollaboration={() => props.onWaitingSheetOpenChange?.(true)}
                                />
                              )
                        }
                        editorRef={composerEditorRef}
                        sendRef={composerSendRef}
                        placeholder={composerPlaceholder({
                          waitPlaceholder: props.sendWaitPlaceholder,
                          approval: props.activePendingApproval,
                        })}
                        contentMaxWidth={contentMaxWidth}
                        {...(props.draftMode
                          ? {
                              draftControls: (composerHeight: number | null) =>
                                props.draftMode?.controls(draftViewportHeight, composerHeight),
                            }
                          : {})}
                        connectionState={props.connectionStateLabel}
                        environmentLabel={props.environmentLabel}
                        selectedThread={props.selectedThread}
                        compactBeforeSend={props.compactBeforeSend ?? null}
                        compactContext={compactContext}
                        hasCompactableConversation={
                          hasCompactableConversation && !props.isCompacting
                        }
                        {...(freshSessionAvailable
                          ? {
                              onFreshSession: props.onFreshSession,
                            }
                          : {})}
                        sideChatRefreshKey={sideChatRefreshAvailable ? selectedThreadKey : null}
                        offersSideChat={
                          props.offersSideChat &&
                          !props.draftMode &&
                          props.canOperateThread &&
                          props.queuedRunEdit === null &&
                          props.activePendingApproval === null &&
                          props.activePendingUserInput === null
                        }
                        serverConfig={props.serverConfig}
                        queueCount={props.selectedThreadQueueCount}
                        activeThreadBusy={props.activeThreadBusy}
                        redirectsApproval={
                          props.activePendingApprovals.length > 0 &&
                          props.activePendingUserInput === null
                        }
                        canStopThread={props.canStopThread}
                        environmentId={props.environmentId}
                        projectCwd={props.threadCwd ?? props.projectWorkspaceRoot}
                        // Keep follow-ups in the draft until server creation succeeds, or rejection strands them in the outbox.
                        sendBlockedReason={
                          handoffProgress ??
                          (props.draftMode
                            ? props.draftMode.sendBlockedReason
                            : props.creationState?.kind === "preparing" &&
                                !props.creationState.serverOwned
                              ? "Starting the task…"
                              : null)
                        }
                        interactionLocked={props.draftMode?.interactionLocked}
                        draftKey={props.composerDraftKey ?? undefined}
                        followUpBehavior={
                          props.activePendingApprovals.length > 0 &&
                          props.activePendingUserInput === null
                            ? "steer"
                            : props.followUpBehavior
                        }
                        canSteerActiveTurn={
                          props.canSteerActiveTurn && props.sendWaitPlaceholder === null
                        }
                        hidden={composerSlotHidden}
                        queuedEdit={
                          props.queuedRunEdit === null
                            ? null
                            : {
                                existingAttachments: props.queuedRunEdit.existingAttachments,
                                saving: props.isSavingQueuedEdit,
                                onRemoveExistingAttachment: props.onRemoveQueuedEditAttachment,
                              }
                        }
                        bottomInset={composerBottomInset}
                        footer={
                          !usesPhoneComposer ? (
                            composerContext
                          ) : (
                            <View className="flex-row items-center">
                              <View className="min-w-0 flex-1">
                                {props.composerLocation ?? composerContext}
                              </View>
                              {props.draftMode ? null : conversationLinks}
                            </View>
                          )
                        }
                        onChangeDraftMessage={props.onChangeDraftMessage}
                        onPickDraftMedia={props.onPickDraftMedia}
                        onPickDraftFiles={props.onPickDraftFiles}
                        onNativePasteImages={props.onNativePasteImages}
                        onNativePasteText={props.onNativePasteText}
                        onRemoveDraftImage={props.onRemoveDraftImage}
                        onStopThread={props.onStopThread}
                        onResumeQueue={props.onResumeQueue}
                        onSendMessage={handleSendMessage}
                        onShowUsageLimits={showUsageLimits}
                        canSwitchProvider={props.canSwitchThreadProvider}
                        onHeightChange={handleComposerHeightChange}
                        onEditorFocusChange={handleOwnedInputFocusChange}
                      />
                    </>
                  )}
                </View>
              </View>
            </Animated.View>
          </ComposerPopoverHost>
        </KeyboardStickyView>
      ) : null}
      {props.draftMode || !showContent ? null : (
        <ThreadFindBar
          environmentId={props.environmentId}
          threadId={props.selectedThread.id}
          feed={displayedThreadFeed}
          skills={selectedProviderSkills}
          listRef={listRef}
          top={barInset}
          coveredTop={listCoveredTop}
          coveredBottom={listCoveredBottom}
          keyboardCover={keyboardCover}
        />
      )}
    </View>
  );
}

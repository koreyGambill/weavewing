import * as Dialog from "../../components/ui/Dialog";
import { useRememberThreadProject } from "./useRememberThreadProject";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { makeTurnCommandMetadata } from "../../lib/commandMetadata";
import { buildProjectThreadStartTurnInput } from "../../lib/projectThreadStartTurn";
import { useWorktreeSetup } from "./use-worktree-setup";
import { worktreeSetupAgentStarted } from "@weave/client-runtime/worktree-setup";
import { AppBar } from "../../components/ui/AppBar";
import {
  useIsFocused,
  StackActions,
  useNavigation,
  useNavigationState,
  useRoute,
  type StaticScreenProps,
} from "@react-navigation/native";
import { View } from "react-native";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import * as Option from "effect/Option";
import {
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  DEFAULT_SERVER_SETTINGS,
  resolveEnvironmentMachineKind,
  EnvironmentId,
  isProviderNativeSubagentThread,
  isStableForkRun,
  MessageId,
  ThreadId,
  type ProjectScript,
  type RunId,
  type RuntimeRequestId,
} from "@weave/contracts";
import {
  projectScriptCwd,
  projectScriptRuntimeEnv,
  projectScriptTerminalInput,
  resolveProjectScripts,
} from "@weave/shared/projectScripts";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useConnectionsReady } from "../../state/workspace";
import { useEnvironmentShellReadiness } from "../../state/shell";
import { restoredNewTaskDraftKey } from "../../state/new-task-draft-key";
import { clearPendingThreadCreationOutcome } from "../../state/pending-thread-creation";
import { recoverFailedThreadDraft } from "../../state/recover-failed-thread-draft";
import { useEnvironmentQuery } from "../../state/query";
import { dismissGitActionResult, useGitActionProgress } from "../../state/use-vcs-action-state";
import { vcsEnvironment } from "../../state/vcs";
import { EmptyState } from "../../components/ui/EmptyState";
import { LoadingScreen } from "../../components/LoadingScreen";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  leavesOnceAnswered,
  clearRequestedThreadAsk,
  requestedApproval,
  useRequestedThreadAsk,
  useRequestReturn,
} from "./requestedThreadAsk";
import { questionAnswersInComposer } from "./questions/questionComposer";
import { beginThreadSubmission } from "../../state/thread-submission";
import { PhoneTimings } from "../../lib/phoneTimings";
import { useDelayedStatus } from "../../lib/useDelayedStatus";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { useThreadShell } from "../../state/entities";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { connectionTone } from "../connection/connectionTone";
import {
  useRemoteConnections,
  useRemoteConnectionStatus,
  useRemoteEnvironmentRuntime,
} from "../../state/use-remote-environment-registry";
import { useKnownTerminalSessions } from "../../state/use-terminal-session";
import { uuidv4 } from "../../lib/uuid";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useSelectedThreadDetailState } from "../../state/use-thread-detail";
import { useThreadSelection } from "../../state/use-thread-selection";
import { Toast } from "../../components/ui/Toast";
import { useBarInset } from "../../components/ui/useBarInset";
import { GitActionProgressOverlay } from "./GitActionProgressOverlay";
import {
  buildTerminalMenuSessions,
  nextOpenTerminalId,
  resolveProjectScriptTerminalId,
} from "../terminal/terminalMenu";
import {
  resolvePreferredThreadWorktreePath,
  stagePendingTerminalLaunch,
} from "../terminal/terminalLaunchContext";
import type { ThreadDetailScreenProps } from "./ThreadDetailScreen";
import { ComposerLocationControl } from "./ComposerLocationControl";
import { ThreadScreenBinding, ThreadScreenFallback, ThreadScreenHost } from "./ThreadScreenHost";
import { draftRouteIdentity } from "./thread-route-state";
import { NewTaskDraftRouteScreen, type NewTaskDraftRouteParams } from "./NewTaskDraftRouteScreen";
import { GitOverviewSheet } from "./git/GitOverviewSheet";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectedThreadGitActions } from "../../state/use-selected-thread-git-actions";
import { useSelectedThreadGitState } from "../../state/use-selected-thread-git-state";
import { useSelectedThreadRequests } from "../../state/use-selected-thread-requests";
import { useSelectedThreadWorktree } from "../../state/use-selected-thread-worktree";
import {
  getComposerDraftSnapshot,
  stageThreadContextInDraft,
  updateComposerDraftSettings,
} from "../../state/use-composer-drafts";
import { useThreadComposerState } from "../../state/use-thread-composer-state";
import { resolveMergeBackTargetThreadId } from "@weave/client-runtime/state/thread-relationships";
import { resolveLatestMergeBackRun } from "@weave/client-runtime/state/thread-workflows";
import { threadEnvironment } from "../../state/threads";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type ThreadHistoryLoadEarlierResult,
} from "@weave/client-runtime/state/threads";
import { useProjectPresentation, useProjects } from "../../state/entities";
import {
  projectThreadContentPresentation,
  threadSyncStatusLabel,
} from "./threadContentPresentation";
import {
  Inspector,
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import { ThreadFileNavigatorPane } from "../files/thread-file-navigator-pane";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import type { InspectorContent } from "../layout/inspector-panes";
import {
  threadDetailErrorIsCurrent,
  threadRouteIsHydrating,
  threadRouteOpensDraft,
} from "./thread-route-hydration";
import { ThreadHeader } from "./ThreadHeader";
import { resumeThread } from "./resume-thread";
import {
  clearProviderSwitch,
  previewProviderSwitchSend,
  resumeAfterPreview,
  switchSendStep,
} from "./provider-switch-consent";
import { withImplicitFastModeSelection } from "../../lib/providerOptions";
import {
  useAndroidWorkspaceBack,
  useWorkspaceBackNavigation,
} from "../layout/workspace/useAndroidWorkspaceNavigation";
import { openSettings } from "../settings/settings-navigation";
import {
  InspectorContentScope,
  ThreadInspectorHeader,
  ThreadInspectorPreview,
  type ThreadInspectorPresentation,
} from "./thread-inspector-preview";
import { useStartSideChat } from "./useStartSideChat";
import { useThreadStatusAnnouncements } from "./useThreadStatusAnnouncements";
import type { ThreadInspectorMode, ThreadInspectorTarget } from "./thread-inspector-navigation";
import type { ThreadHistoryJumpOutcome, ThreadHistoryLoadOutcome } from "./threadHistoryPrefetch";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";

const HISTORY_OUTCOMES = {
  loaded: "loaded",
  noop: "skipped",
  busy: "busy",
  error: "failed",
  notFound: "missing",
  stopped: "stopped",
} as const satisfies Record<ThreadHistoryLoadEarlierResult["_tag"], ThreadHistoryJumpOutcome>;

function firstRouteParam(value: string | string[] | undefined): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.trim().length === 0 ? null : first;
}

// The inspector pane's bar belongs to ThreadInspectorHeader; the fallback must not draw its own.
const InspectorHeaderShownContext = createContext(false);

function ThreadRouteFallbackLayout(props: { readonly children: ReactNode }) {
  const goBack = useWorkspaceBackNavigation();
  const inspectorHeaderShown = use(InspectorHeaderShownContext);
  return (
    <ThreadScreenFallback
      header={
        inspectorHeaderShown ? undefined : (
          <AppBar title="Thread" onBackToList={goBack} hideBottomBorder />
        )
      }
    >
      {props.children}
    </ThreadScreenFallback>
  );
}

function OpeningThreadLoadingScreen() {
  return (
    <ThreadRouteFallbackLayout>
      <LoadingScreen message="Opening thread…" messagePlacement="above-spinner" embedded />
    </ThreadRouteFallbackLayout>
  );
}

type ThreadRouteScreenRouteProps = StaticScreenProps<{
  readonly environmentId?: string;
  readonly threadId?: string;
  readonly draft?: NewTaskDraftRouteParams;
  readonly inspector?: ThreadInspectorTarget;
  readonly prompt?: string | string[];
}>;

interface ThreadRouteScreenProps extends ThreadRouteScreenRouteProps {
  readonly inspectorPresentation?: ThreadInspectorPresentation;
  readonly onReturnToThread?: () => void;
  readonly renderInspector?: () => ReactNode;
}

function ThreadUnavailableScreen(props: {
  readonly actionLabel: string;
  readonly onAction: () => void;
}) {
  return (
    <ThreadRouteFallbackLayout>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          paddingHorizontal: 24,
          paddingVertical: 32,
        }}
        className="bg-screen flex-1 android:bg-transparent"
      >
        <EmptyState
          title="Thread unavailable"
          detail="This thread is not available in the current mobile snapshot."
          actionLabel={props.actionLabel}
          onAction={props.onAction}
        />
      </ScrollView>
    </ThreadRouteFallbackLayout>
  );
}

/** A thread that can't load opens a new task in its environment instead of a dead end. */
function UnavailableThreadDraftRedirect(props: { readonly environmentId: EnvironmentId }) {
  const navigation = useNavigation();
  const projects = useProjects();
  const openDraft = useEffectEvent(() => {
    const project = projects.find((candidate) => candidate.environmentId === props.environmentId);
    navigation.dispatch(
      StackActions.replace("Thread", {
        draft: project
          ? {
              requestId: uuidv4(),
              environmentId: String(project.environmentId),
              projectId: String(project.id),
            }
          : { requestId: uuidv4() },
      }),
    );
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- replaces this route with a new draft thread route for the environment's project on mount
  useEffect(() => {
    openDraft();
  }, []);
  return <OpeningThreadLoadingScreen />;
}

export function ThreadRouteScreen(props: ThreadRouteScreenProps) {
  return (
    <ThreadScreenHost>
      {props.route.params?.draft ? (
        <NewTaskDraftRouteScreen
          key={draftRouteIdentity(props.route.params.draft)}
          route={{ ...props.route, params: props.route.params.draft }}
        />
      ) : (
        <LiveThreadRouteController {...props} />
      )}
    </ThreadScreenHost>
  );
}

function LiveThreadRouteController(props: ThreadRouteScreenProps) {
  useAndroidWorkspaceBack();
  const connectionsReady = useConnectionsReady();
  const { connectionState } = useRemoteConnectionStatus();
  const { selectedThread } = useThreadSelection();
  const params = props.route.params ?? {};
  const environmentIdRaw = firstRouteParam(params.environmentId);
  const threadIdRaw = firstRouteParam(params.threadId);
  const environmentId = environmentIdRaw ? EnvironmentId.make(environmentIdRaw) : null;
  const routeEnvironmentRuntime = useRemoteEnvironmentRuntime(environmentId);
  const routeEnvironmentShellState = useEnvironmentShellReadiness(environmentId);
  const { onReconnectEnvironment } = useRemoteConnections();
  const navigation = useNavigation();
  const routeName = useRoute().name;
  const routeConnectionState =
    routeEnvironmentRuntime?.connectionState ?? (environmentId ? "available" : connectionState);
  const routeThreadKey =
    environmentId !== null && threadIdRaw !== null
      ? scopedThreadKey(environmentId, ThreadId.make(threadIdRaw))
      : null;
  const selectedThreadKey =
    selectedThread === null
      ? null
      : scopedThreadKey(selectedThread.environmentId, selectedThread.id);
  const selectedThreadDetailState = useSelectedThreadDetailState();
  const detailError = selectedThreadDetailState.error;
  const [errorBeforeConnected, setErrorBeforeConnected] = useState(() =>
    routeConnectionState === "connected" ? Option.none<string>() : detailError,
  );
  if (routeConnectionState !== "connected" && errorBeforeConnected !== detailError) {
    setErrorBeforeConnected(detailError);
  }
  const withInspectorHeader = (content: ReactNode) =>
    props.inspectorPresentation ? (
      <InspectorHeaderShownContext value>
        <ThreadInspectorHeader
          thread={selectedThread}
          title={selectedThread?.title ?? "Thread"}
          {...props.inspectorPresentation}
        />
        {content}
      </InspectorHeaderShownContext>
    ) : (
      content
    );

  if (environmentId === null || threadIdRaw === null) {
    return withInspectorHeader(<OpeningThreadLoadingScreen />);
  }

  if (selectedThread !== null && selectedThreadKey === routeThreadKey) {
    // ThreadRouteContent draws its own inspector header so it can show the sync status.
    return (
      <InspectorHeaderShownContext value={props.inspectorPresentation !== undefined}>
        <PhoneTimings
          environmentId={environmentId}
          threadKey={scopedThreadKey(environmentId, selectedThread.id)}
          connected={routeConnectionState === "connected"}
          loaded={selectedThreadDetailState.loaded}
          empty={Option.exists(
            selectedThreadDetailState.data,
            ({ visibleTurnItems }) => visibleTurnItems.length === 0,
          )}
        />
        <ThreadRouteContent {...props} selectedThreadDetailState={selectedThreadDetailState} />
      </InspectorHeaderShownContext>
    );
  }

  const stillHydrating = threadRouteIsHydrating({
    isLoadingConnections: !connectionsReady,
    environmentRegistered: routeEnvironmentRuntime !== null,
    localCacheRead:
      routeEnvironmentShellState.cacheRead &&
      selectedThreadDetailState !== EMPTY_ENVIRONMENT_THREAD_STATE,
    connectionState: routeConnectionState,
    shellStatus: routeEnvironmentShellState.status,
    shellHasError: routeEnvironmentShellState.hasError,
    detailStatus: selectedThreadDetailState.status,
    detailHasError: threadDetailErrorIsCurrent({
      connectionState: routeConnectionState,
      error: detailError,
      errorBeforeConnected,
    }),
  });

  if (stillHydrating) {
    return withInspectorHeader(<OpeningThreadLoadingScreen />);
  }

  if (
    routeName === "Thread" &&
    !props.inspectorPresentation &&
    threadRouteOpensDraft({
      connectionState: routeConnectionState,
      detailStatus: selectedThreadDetailState.status,
    })
  ) {
    return <UnavailableThreadDraftRedirect environmentId={environmentId} />;
  }

  return withInspectorHeader(
    <ThreadUnavailableScreen
      actionLabel={
        routeEnvironmentRuntime === null ? "Manage environments" : "Reconnect environment"
      }
      onAction={() => {
        if (routeEnvironmentRuntime !== null) {
          onReconnectEnvironment(environmentId);
          return;
        }
        openSettings(navigation, "SettingsEnvironments");
      }}
    />,
  );
}

function ThreadRouteContent(
  props: ThreadRouteScreenProps & {
    readonly selectedThreadDetailState: ReturnType<typeof useSelectedThreadDetailState>;
  },
) {
  const { layout, showInspector, toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const goBack = useWorkspaceBackNavigation();
  // Home is outside the native detail stack, so its first chat needs a back gesture.
  const atFirstDetail = useNavigationState((state) => state.index <= 1);
  const { connectionState } = useRemoteConnectionStatus();
  const { onReconnectEnvironment } = useRemoteConnections();
  const {
    selectedThread,
    selectedThreadCreation,
    selectedThreadDetailRef,
    selectedThreadProject,
    selectedEnvironmentConnection,
  } = useThreadSelection();
  useRememberThreadProject(selectedThreadProject);
  const canOperateThread = useEnvironmentScope(
    selectedThread?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const canReadTerminal = useEnvironmentScope(
    selectedThread?.environmentId ?? null,
    AuthTerminalReadScope,
  );
  const canOperateTerminal = useEnvironmentScope(
    selectedThread?.environmentId ?? null,
    AuthTerminalOperateScope,
  );
  const routeEnvironmentRuntime = useRemoteEnvironmentRuntime(
    selectedThread?.environmentId ?? null,
  );
  const selectedThreadDetailState = props.selectedThreadDetailState;
  const selectedThreadDetail = Option.getOrNull(selectedThreadDetailState.data);
  const { selectedThreadCwd } = useSelectedThreadWorktree();
  const startSideChat = useStartSideChat();
  const composer = useThreadComposerState({ startSideChat });
  const gitState = useSelectedThreadGitState();
  const gitActions = useSelectedThreadGitActions();
  const requests = useSelectedThreadRequests();
  useThreadStatusAnnouncements({
    threadKey:
      selectedThread === null || isProviderNativeSubagentThread(selectedThread.source)
        ? null
        : scopedThreadKey(selectedThread.environmentId, selectedThread.id),
    // A preview beside its host names its thread, so the two threads' statuses can't be confused.
    subject:
      props.inspectorPresentation !== undefined && "onMaximize" in props.inspectorPresentation
        ? (selectedThread?.title ?? null)
        : null,
    approvalRequestId: requests.activePendingApproval?.requestId ?? null,
    userInputRequestId: requests.activePendingUserInput?.requestId ?? null,
    shellRequestId: selectedThread?.source.pendingRuntimeRequest?.id ?? null,
    shellPendingUserInput: selectedThread?.hasPendingUserInput === true,
    working: composer.activeWorkStartedAt !== null || composer.isCompacting,
    run: composer.selectedThreadAnnouncedRun,
    detailBehind: composer.selectedThreadDetailBehindShell,
  });
  const interruptThreadTurn = useAtomCommand(threadEnvironment.interruptTurn, "thread interrupt");
  const resumeThreadQueue = useAtomCommand(threadEnvironment.resumeThreadQueue, {
    label: "resume queue",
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
  const continueThreadRun = useAtomCommand(threadEnvironment.startTurn, {
    label: "continue thread",
    reportFailure: false,
  });
  const setThreadRuntimeMode = useAtomCommand(threadEnvironment.setRuntimeMode, {
    label: "set thread runtime mode",
    reportFailure: false,
  });
  const setThreadInteractionMode = useAtomCommand(threadEnvironment.setInteractionMode, {
    label: "set thread interaction mode",
    reportFailure: false,
  });
  const stopHistoryJump = useAtomCommand(threadEnvironment.stopHistoryJump, {
    reportFailure: false,
  });
  const loadEarlierHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  const historyControls = (() => {
    const history = selectedThreadDetailState.history;
    if (!selectedThread) {
      return undefined;
    }
    if (!history.hasMoreHistory && history.error === null) {
      return undefined;
    }
    const loadHistory = async (throughEntryId?: string): Promise<ThreadHistoryJumpOutcome> => {
      const result = await loadEarlierHistory({
        environmentId: selectedThread.environmentId,
        input: {
          threadId: selectedThread.id,
          ...(throughEntryId === undefined ? {} : { throughEntryId }),
        },
      });
      if (result._tag === "Failure") return "failed";
      return HISTORY_OUTCOMES[result.value._tag];
    };
    return {
      hasMoreHistory: history.hasMoreHistory,
      historyCursor: history.historyCursor,
      loading: history.loading,
      error: history.error,
      connected: routeEnvironmentRuntime?.connectionState === "connected",
      jump: history.jump,
      onLoadEarlier: async (throughEntryId?: string): Promise<ThreadHistoryLoadOutcome> => {
        const outcome = await loadHistory(throughEntryId);
        return outcome === "missing" || outcome === "stopped" ? "skipped" : outcome;
      },
      onLoadThrough: loadHistory,
      onStopLoad: (throughEntryId: string) => {
        void stopHistoryJump({
          environmentId: selectedThread.environmentId,
          input: { threadId: selectedThread.id, throughEntryId },
        });
      },
    };
  })();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const openPullRequest = useOpenPullRequest();
  const isSideChat = selectedThread?.lineage.sideChat === true;
  const sideChatParentId = isSideChat ? selectedThread.lineage.parentThreadId : null;
  const rewindContext = useAtomCommand(threadEnvironment.rewindContext, { reportFailure: false });
  const [rewindingContext, setRewindingContext] = useState(false);
  // Keyed by thread, so moving to another thread never opens its sheet.
  const [waitingSheetFor, setWaitingSheetFor] = useState<string | null>(null);
  const [questionsSheetFor, setQuestionsSheetFor] = useState<{
    readonly threadKey: string;
    readonly startQuestionId: string | null;
  } | null>(null);
  const barInset = useBarInset();
  const focused = useIsFocused();
  const requestedAsk = useRequestedThreadAsk(
    selectedThread ? scopedThreadKey(selectedThread.environmentId, selectedThread.id) : null,
  );
  const requestReturn = useRequestReturn(
    selectedThread
      ? { environmentId: selectedThread.environmentId, threadId: selectedThread.id }
      : null,
  );
  const rewindRun =
    selectedThread &&
    !isSideChat &&
    selectedThread.lineage.relationshipToParent !== "subagent" &&
    selectedThread.source.delegatedFrom == null &&
    canOperateThread &&
    routeEnvironmentRuntime?.serverConfig?.environment.capabilities.conversationContextRewind ===
      true
      ? selectedThreadDetail?.runs.findLast(
          (run) =>
            run.threadId === selectedThread.id &&
            run.ordinal > (selectedThreadDetail.thread.contextRewind?.runOrdinal ?? 0) &&
            isStableForkRun(run),
        )
      : undefined;
  const confirmRewind = () => {
    if (!selectedThread || !rewindRun || rewindingContext) return;
    Dialog.confirm({
      title: "Rewind conversation context?",
      message:
        "Earlier messages will move into Earlier conversation, where you can reopen them or bring them back. Your files and draft stay here. After the rewind, you can restore only checkpoints made in the new session.",
      confirmText: "Rewind context",
      onConfirm: () => {
        if (!readEnvironmentScope(selectedThread.environmentId, AuthOrchestrationOperateScope))
          return;
        setRewindingContext(true);
        void rewindContext({
          environmentId: selectedThread.environmentId,
          input: {
            sourceThreadId: selectedThread.id,
            targetThreadId: ThreadId.make(uuidv4()),
            runId: rewindRun.id,
            creationSource: "mobile",
          },
        })
          .then((result) => {
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              Dialog.alert(
                "Could not rewind conversation context",
                error instanceof Error ? error.message : undefined,
              );
            }
          })
          .finally(() => setRewindingContext(false));
      },
    });
  };
  const contextArchive = selectedThread?.lineage.contextArchive;
  const handleBringBack = async () => {
    if (
      !selectedThread ||
      sideChatParentId === null ||
      (selectedThread.latestUserMessageAt === null && contextArchive == null) ||
      !readEnvironmentScope(selectedThread.environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    const parent = scopeThreadRef(selectedThread.environmentId, sideChatParentId);
    const child = scopeThreadRef(selectedThread.environmentId, selectedThread.id);
    try {
      if (!(await stageThreadContextInDraft(parent, child, selectedThread.title))) {
        Dialog.alert("Too many context items", "Remove some context from the draft and try again.");
        return;
      }
    } catch (error) {
      Dialog.alert(
        "Could not load the parent draft",
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    selectDetail({ name: "Thread", params: parent });
  };
  const mergeBack = useAtomCommand(threadEnvironment.mergeBack, "merge thread back");
  const mergeBackTargetThreadId = isSideChat
    ? null
    : resolveMergeBackTargetThreadId(selectedThreadDetail);
  const mergeBackRun =
    selectedThreadDetail === null ? null : resolveLatestMergeBackRun(selectedThreadDetail);
  const mergeBackBusyRef = useRef(false);
  const handleMergeBack = async () => {
    if (
      mergeBackBusyRef.current ||
      !selectedThread ||
      mergeBackTargetThreadId === null ||
      mergeBackRun === null
    ) {
      return;
    }
    mergeBackBusyRef.current = true;
    const result = await mergeBack({
      environmentId: selectedThread.environmentId,
      input: {
        sourceThreadId: selectedThread.id,
        targetThreadId: mergeBackTargetThreadId,
        runId: mergeBackRun.id,
        creationSource: "mobile",
      },
    });
    mergeBackBusyRef.current = false;
    if (result._tag !== "Success") return;
    selectDetail({
      name: "Thread",
      params: { environmentId: selectedThread.environmentId, threadId: mergeBackTargetThreadId },
    });
  };
  const params = props.route.params ?? {};
  const environmentIdRaw = firstRouteParam(params.environmentId);
  const environmentId = environmentIdRaw ? EnvironmentId.make(environmentIdRaw) : null;
  const threadId = firstRouteParam(params.threadId);
  const routeThreadIdentity =
    environmentIdRaw !== null && threadId !== null ? `${environmentIdRaw}:${threadId}` : null;
  // The chosen mode survives thread switches; "route" only applies while the route
  // supplies an inspector, which is also the default whenever it does.
  const [chosenInspectorMode, setChosenInspectorMode] = useState<ThreadInspectorMode | null>(null);
  const previewTarget = props.inspectorPresentation ? undefined : params.inspector;
  const inspectorMode = (() => {
    if (previewTarget) return "preview";
    const mode =
      props.renderInspector === undefined
        ? chosenInspectorMode === "route"
          ? null
          : chosenInspectorMode
        : chosenInspectorMode === null || chosenInspectorMode === "route"
          ? "route"
          : chosenInspectorMode;
    return mode === "files" && selectedThreadCwd === null ? null : mode;
  })();
  const revealPreview = useEffectEvent(() => showInspector());
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- opens the workspace navigator's inspector pane when route params bring a preview target
  useEffect(() => {
    if (previewTarget) revealPreview();
  }, [previewTarget]);
  const routeConnectionState =
    routeEnvironmentRuntime?.connectionState ?? (environmentId ? "available" : connectionState);
  const routeConnectionError = routeEnvironmentRuntime?.connectionError ?? null;
  const selectedThreadWithDraftSettings = selectedThread
    ? {
        ...selectedThread,
        modelSelection: composer.modelSelection ?? selectedThread.modelSelection,
        runtimeMode: composer.runtimeMode ?? selectedThread.runtimeMode,
        interactionMode: composer.interactionMode ?? selectedThread.interactionMode,
      }
    : null;

  const usesNativeHeaderGlass = NATIVE_LIQUID_GLASS_SUPPORTED;
  const delegatedFrom = selectedThread?.delegatedFrom ?? null;
  const parentRef = delegatedFrom
    ? scopeThreadRef(delegatedFrom.environmentId, delegatedFrom.threadId)
    : selectedThread?.lineage.parentThreadId
      ? scopeThreadRef(selectedThread.environmentId, selectedThread.lineage.parentThreadId)
      : null;
  const parentThread = useThreadShell(parentRef);
  const parentTitle = parentThread?.title ?? delegatedFrom?.title;
  const selectedProjectPresentation = useProjectPresentation(
    selectedThreadProject
      ? { environmentId: selectedThreadProject.environmentId, projectId: selectedThreadProject.id }
      : null,
  );
  const selectedProjectDisplayName =
    selectedProjectPresentation?.label ?? selectedThreadProject?.title;
  const threadOrigin =
    delegatedFrom !== null
      ? `Subagent of ${parentThread?.title ?? delegatedFrom.title}`
      : selectedThread?.linkOrigin
        ? `From ${selectedThread.linkOrigin.label}`
        : null;
  const threadContext = [
    selectedProjectDisplayName,
    selectedEnvironmentConnection?.environmentLabel,
    threadOrigin,
  ]
    .filter(Boolean)
    .join(" · ");
  const gitStatus = useEnvironmentQuery(
    selectedThread !== null && selectedThreadCwd !== null
      ? vcsEnvironment.status({
          environmentId: selectedThread.environmentId,
          input: { cwd: selectedThreadCwd },
        })
      : null,
  );
  const { sessions: knownTerminalSessions } = useKnownTerminalSessions({
    environmentId: selectedThread?.environmentId ?? null,
    threadId: selectedThread?.id ?? null,
  });
  const terminalMenuSessions = buildTerminalMenuSessions({
    knownSessions: knownTerminalSessions ?? [],
    workspaceRoot: selectedThreadProject?.workspaceRoot ?? null,
  });
  const selectedThreadDetailWorktreePath = selectedThreadDetail?.thread.worktreePath ?? null;
  const handleReconnectEnvironment = () => {
    if (!environmentId) {
      return;
    }
    onReconnectEnvironment(environmentId);
  };

  const gitActionProgressTarget = {
    environmentId: selectedThread?.environmentId ?? null,
    cwd: selectedThreadCwd,
  };
  const gitActionProgress = useGitActionProgress(gitActionProgressTarget);

  const handleOpenGitInspector = () => {
    navigation.setParams({ inspector: undefined });
    setChosenInspectorMode("git");
    showInspector();
  };
  const handleOpenFilesInspector = () => {
    if (selectedThread === null || selectedThreadCwd === null) {
      return;
    }
    if (props.inspectorPresentation) {
      navigation.navigate("ThreadFiles", {
        environmentId: selectedThread.environmentId,
        threadId: selectedThread.id,
      });
      return;
    }
    navigation.setParams({ inspector: undefined });
    setChosenInspectorMode(props.renderInspector === undefined ? "files" : "route");
    showInspector();
  };
  const handleSelectInspectorFile = (path: string) => {
    if (selectedThread === null) {
      return;
    }
    const params = {
      environmentId: String(selectedThread.environmentId),
      threadId: String(selectedThread.id),
      path: path.split("/").filter((segment) => segment.length > 0),
    };
    navigation.navigate("ThreadFile", params);
  };
  const renderGitInspector = () => (
    <GitOverviewSheet
      presentation="inspector"
      route={{ params: { environmentId: environmentId!, threadId: threadId! } }}
    />
  );
  const renderFilesInspector = () =>
    selectedThread !== null && selectedThreadCwd !== null ? (
      <InspectorSheetContext.Consumer>
        {(closeInspectorSheet) => (
          <ThreadFileNavigatorPane
            cwd={selectedThreadCwd}
            environmentId={selectedThread.environmentId}
            projectName={selectedProjectDisplayName ?? "Files"}
            selectedPath={null}
            onSelectFile={(path) =>
              closeInspectorSheet
                ? closeInspectorSheet(() => handleSelectInspectorFile(path))
                : handleSelectInspectorFile(path)
            }
          />
        )}
      </InspectorSheetContext.Consumer>
    ) : null;
  const renderPreviewInspector = () =>
    previewTarget ? (
      <ThreadInspectorPreviewWhileVisible
        target={previewTarget}
        renderThread={(screen) => <ThreadRouteScreen {...screen} />}
        onClose={toggleAuxiliaryPane}
        onOpen={(inspector) => {
          if (
            inspector.type === "thread" &&
            inspector.environmentId === environmentId &&
            inspector.threadId === threadId
          ) {
            toggleAuxiliaryPane();
            return;
          }
          navigation.setParams({ inspector });
        }}
      />
    ) : null;
  const inspectorContent: InspectorContent | null =
    inspectorMode === null
      ? null
      : {
          active: inspectorMode,
          resetKeys: [routeThreadIdentity, selectedThreadCwd],
          panes: [
            ...(inspectorMode === "preview"
              ? [
                  {
                    key: "preview",
                    render: renderPreviewInspector,
                  },
                ]
              : []),
            { key: "files", render: renderFilesInspector, prewarm: true },
            { key: "git", render: renderGitInspector, prewarm: true },
            ...(props.renderInspector ? [{ key: "route", render: props.renderInspector }] : []),
          ],
        };

  const handleOpenConnectionEditor = () => {
    void navigation.navigate("Connections");
  };
  const handleStopThread = () => {
    if (
      !selectedThread ||
      !readEnvironmentScope(selectedThread.environmentId, AuthOrchestrationOperateScope) ||
      composer.interruptibleRunId === null
    ) {
      return;
    }
    return interruptThreadTurn({
      environmentId: selectedThread.environmentId,
      input: {
        threadId: selectedThread.id,
        runId: composer.interruptibleRunId,
      },
    });
  };

  const handleResumeQueue = async () => {
    if (!selectedThread) return;
    const threadKey = scopedThreadKey(selectedThread.environmentId, selectedThread.id);
    const release = beginThreadSubmission(threadKey, { kind: "send" });
    if (release === null) return;
    await resumeQueueOrRun(threadKey).finally(release);
  };

  const resumeQueueOrRun = async (threadKey: ReturnType<typeof scopedThreadKey>) => {
    if (!selectedThread) return;
    const contextCarry = composer.pendingContextCarry;
    const resumeRuntimeMode = composer.runtimeMode ?? selectedThread.runtimeMode;
    // Continuing a stopped run on another provider waits for the user's choice of history too.
    if (
      composer.resumableRunId !== null &&
      composer.modelSelection !== null &&
      switchSendStep({
        serverPreviewsSwitches:
          routeEnvironmentRuntime?.serverConfig?.environment.capabilities.providerSwitchConsent ===
          true,
        threadHasRun: true,
        pendingHandoff: composer.switchPending,
        threadProviderInstanceId: selectedThread.providerInstanceId,
        selectedProviderInstanceId: composer.modelSelection.instanceId,
        threadBusy: false,
      }) === "preview"
    ) {
      const draft = getComposerDraftSnapshot(threadKey);
      const outcome = await previewProviderSwitchSend({
        environmentId: selectedThread.environmentId,
        turn: {
          creationSource: "mobile",
          threadId: selectedThread.id,
          manualContinuationOfRunId: composer.resumableRunId,
          modelSelection: withImplicitFastModeSelection(
            composer.modelSelection,
            routeEnvironmentRuntime?.serverConfig?.providers ?? [],
          ),
          ...(contextCarry ? { contextCarry } : {}),
          message: {
            messageId: MessageId.make(uuidv4()),
            origin: { kind: "system" as const, event: "manual continuation" },
            role: "user",
            text: "",
            attachments: [],
          },
          runtimeMode: resumeRuntimeMode,
          ...(resumeRuntimeMode === selectedThread.runtimeMode
            ? {}
            : {
                runtimeModeChange: resumeRuntimeMode,
                expectedRuntimeMode: selectedThread.runtimeMode,
              }),
          interactionMode: composer.interactionMode ?? selectedThread.interactionMode,
          dispatchMode: "start",
        },
        planId: uuidv4(),
        draft,
        afterSend: composer.queueHeld ? "resume_queue" : "continue",
        prepareTurnCommand,
        previewProviderSwitch,
      });
      if (
        !resumeAfterPreview(
          threadKey,
          outcome,
          draft,
          getComposerDraftSnapshot(threadKey),
          cancelProviderSwitch,
        )
      )
        return;
    } else {
      clearProviderSwitch(threadKey, cancelProviderSwitch);
    }
    const result = await resumeThread({
      thread: selectedThread,
      resumableRunId: composer.resumableRunId,
      queueHeld: composer.queueHeld,
      runtimeMode: resumeRuntimeMode,
      interactionMode: composer.interactionMode ?? selectedThread.interactionMode,
      modelSelection: composer.modelSelection,
      contextCarry,
      messageId: MessageId.make(uuidv4()),
      createdAt: new Date().toISOString(),
      setRuntimeMode: setThreadRuntimeMode,
      setInteractionMode: setThreadInteractionMode,
      startTurn: continueThreadRun,
      resumeQueue: resumeThreadQueue,
    });
    if (result._tag === "Success" && contextCarry !== undefined) {
      updateComposerDraftSettings(
        scopedThreadKey(selectedThread.environmentId, selectedThread.id),
        {
          contextCarry: undefined,
        },
      );
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        "Could not resume thread",
        error instanceof Error ? error.message : "Try again.",
      );
    }
  };

  const handleOpenTerminal = (nextTerminalId?: string | null) => {
    if (
      !selectedThread ||
      !selectedThreadProject?.workspaceRoot ||
      (!readEnvironmentScope(selectedThread.environmentId, AuthTerminalReadScope) &&
        !readEnvironmentScope(selectedThread.environmentId, AuthTerminalOperateScope))
    ) {
      return;
    }

    void navigation.navigate("ThreadTerminal", {
      environmentId: String(selectedThread.environmentId),
      threadId: String(selectedThread.id),
      ...(nextTerminalId ? { terminalId: nextTerminalId } : {}),
    });
  };

  const handleOpenNewTerminal = () => {
    if (
      !selectedThread ||
      !selectedThreadProject?.workspaceRoot ||
      !readEnvironmentScope(selectedThread.environmentId, AuthTerminalOperateScope)
    ) {
      return;
    }

    const nextId = nextOpenTerminalId({
      listedTerminalIds: terminalMenuSessions.map((session) => session.terminalId),
      ...(knownTerminalSessions === null ||
      !readEnvironmentScope(selectedThread.environmentId, AuthTerminalReadScope)
        ? { uniqueSuffix: uuidv4() }
        : {}),
    });
    void navigation.navigate("ThreadTerminal", {
      environmentId: String(selectedThread.environmentId),
      threadId: String(selectedThread.id),
      terminalId: nextId,
    });
  };

  const handleRunProjectScript = async (script: ProjectScript) => {
    if (
      !selectedThread ||
      !selectedThreadProject?.workspaceRoot ||
      !readEnvironmentScope(selectedThread.environmentId, AuthTerminalOperateScope)
    ) {
      return;
    }

    const targetTerminalId = resolveProjectScriptTerminalId({
      existingTerminalIds: terminalMenuSessions.map((session) => session.terminalId),
      ...(knownTerminalSessions === null ||
      !readEnvironmentScope(selectedThread.environmentId, AuthTerminalReadScope)
        ? { uniqueSuffix: uuidv4() }
        : {}),
      hasRunningTerminal: terminalMenuSessions.some(
        (session) => session.status === "running" || session.status === "starting",
      ),
    });
    const preferredWorktreePath = resolvePreferredThreadWorktreePath({
      threadShellWorktreePath: selectedThread.worktreePath ?? null,
      threadDetailWorktreePath: selectedThreadDetailWorktreePath,
    });
    const cwd = projectScriptCwd({
      project: { cwd: selectedThreadProject.workspaceRoot },
      worktreePath: preferredWorktreePath,
    });
    const env = projectScriptRuntimeEnv({
      project: { cwd: selectedThreadProject.workspaceRoot },
      worktreePath: preferredWorktreePath,
    });
    stagePendingTerminalLaunch({
      target: {
        environmentId: selectedThread.environmentId,
        threadId: selectedThread.id,
        terminalId: targetTerminalId,
      },
      launch: {
        cwd,
        worktreePath: preferredWorktreePath,
        env,
        initialInput: projectScriptTerminalInput(script.command),
        stopOnSettle: script.stopOnSettle ?? false,
      },
    });

    void navigation.navigate("ThreadTerminal", {
      environmentId: String(selectedThread.environmentId),
      threadId: String(selectedThread.id),
      terminalId: targetTerminalId,
    });
  };
  const threadGitControlProps = {
    environmentId: environmentIdRaw ?? "",
    threadId: threadId ?? "",
    onOpenFilesInspector: selectedThreadCwd !== null ? handleOpenFilesInspector : undefined,
    onOpenGitInspector: props.inspectorPresentation ? undefined : handleOpenGitInspector,
    onRewindContext: rewindRun !== undefined ? confirmRewind : undefined,
    rewindContextDisabled:
      rewindingContext || composer.activeThreadBusy || composer.runlessWorkActive,
    onBringBack:
      sideChatParentId !== null &&
      (selectedThread?.latestUserMessageAt != null || contextArchive != null) &&
      canOperateThread
        ? () => void handleBringBack()
        : undefined,
    onMergeBack:
      mergeBackTargetThreadId !== null && mergeBackRun !== null
        ? () => void handleMergeBack()
        : undefined,
    currentBranch: selectedThread?.branch ?? null,
    gitStatus: gitStatus.data,
    gitOperationLabel: gitState.gitOperationLabel,
    canOpenTerminal:
      Boolean(selectedThreadProject?.workspaceRoot) && (canReadTerminal || canOperateTerminal),
    canOperateTerminal,
    canOpenFiles: Boolean(selectedThreadProject?.workspaceRoot),
    projectScripts: selectedThreadProject
      ? resolveProjectScripts(
          routeEnvironmentRuntime?.serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
          selectedThreadProject,
        )
      : [],
    terminalSessions: terminalMenuSessions,
    onOpenTerminal: handleOpenTerminal,
    onOpenNewTerminal: handleOpenNewTerminal,
    onRunProjectScript: handleRunProjectScript,
    onPull: gitActions.onPullSelectedThreadBranch,
    onRunAction: gitActions.onRunSelectedThreadGitAction,
  };
  const handleEditFailedCreation = async () => {
    const creation = selectedThreadCreation?.message;
    if (!creation?.creation || routeThreadIdentity === null) {
      return;
    }
    // Open recovery by draft id or the sheet creates an empty draft and strands restored content.
    try {
      await recoverFailedThreadDraft(creation);
    } catch (error) {
      Dialog.alert(
        "Could not restore draft",
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    clearPendingThreadCreationOutcome(routeThreadIdentity);
    navigation.dispatch(
      StackActions.replace("Thread", {
        draft: {
          draftId: restoredNewTaskDraftKey(creation.messageId),
          environmentId: String(creation.environmentId),
          projectId: String(creation.creation.projectId),
          ...(selectedProjectDisplayName ? { title: selectedProjectDisplayName } : {}),
        },
      }),
    );
  };
  const setupTurnStartedAt = composer.selectedThreadActivityRun?.startedAt ?? null;
  const { snapshot: worktreeSetupSnapshot, visible: worktreeSetup } = useWorktreeSetup({
    environmentId: selectedThread?.environmentId ?? null,
    threadId: selectedThread?.id ?? null,
    preparing:
      composer.selectedThreadActivityRun?.status === "preparing" ||
      selectedThread?.runtime?.status === "preparing" ||
      selectedThread?.worktreePath != null ||
      (selectedThreadCreation?.message.creation?.workspaceMode === "worktree" &&
        selectedThreadCreation.outcome == null),
    runs: selectedThreadDetail?.runs ?? [],
    followUpSent:
      composer.selectedThreadFeed.filter(
        (entry) => entry.type === "message" && entry.message.role === "user",
      ).length +
        composer.selectedThreadQueueCount >
      1,
  });
  const awaitingBootstrapTurn =
    worktreeSetup !== null
      ? worktreeSetup.phase === "running" && !worktreeSetupAgentStarted(worktreeSetup)
      : (selectedThreadDetail?.runs.some((run) => run.status === "preparing") ?? false);
  const cancelWorktreeSetup = useAtomCommand(vcsEnvironment.cancelWorktreeSetup);
  const handleCancelWorktreeSetup = () => {
    if (!selectedThread) return;
    void cancelWorktreeSetup({
      environmentId: selectedThread.environmentId,
      input: { threadId: selectedThread.id },
    });
  };
  const startLocalThread = useAtomCommand(threadEnvironment.startTurn, "work locally");
  const localResendBusy = useRef(false);
  const setupMessage = selectedThreadDetail?.messages.find((message) => message.role === "user");
  const handleWorkLocally = async () => {
    if (!selectedThread || !selectedThreadProject || !setupMessage || localResendBusy.current)
      return;
    localResendBusy.current = true;
    const result = await cancelWorktreeSetup({
      environmentId: selectedThread.environmentId,
      input: { threadId: selectedThread.id },
    });
    if (result._tag !== "Success" || !result.value.cancelled) {
      localResendBusy.current = false;
      return;
    }
    // V2 accepts launch before setup; cancellation cannot reject that delivery, so reuse server-owned prompt and uploads.
    const metadata = makeTurnCommandMetadata();
    const launched = await startLocalThread({
      environmentId: selectedThread.environmentId,
      input: buildProjectThreadStartTurnInput({
        ...metadata,
        projectId: selectedThread.projectId,
        projectCwd: selectedThreadProject.workspaceRoot,
        text: setupMessage.text,
        titleText: selectedThread.title,
        ...(setupMessage.context ? { context: setupMessage.context } : {}),
        uploadedAttachments: setupMessage.attachments,
        modelSelection: selectedThread.modelSelection,
        runtimeMode: selectedThread.runtimeMode,
        interactionMode: selectedThread.interactionMode,
        workspaceMode: "local",
        branch: null,
        worktreePath: null,
        startFromOrigin: false,
        worktreeBranchName: "",
      }),
    });
    localResendBusy.current = false;
    if (launched._tag !== "Success") return;
    navigation.dispatch(
      StackActions.replace("Thread", {
        environmentId: String(selectedThread.environmentId),
        threadId: metadata.threadId,
      }),
    );
  };
  const creationState = ((): ThreadDetailScreenProps["creationState"] => {
    if (selectedThreadCreation === null) {
      return awaitingBootstrapTurn
        ? { kind: "preparing", preparingWorktree: true, serverOwned: true }
        : null;
    }
    if (selectedThreadCreation.outcome?.kind === "failed") {
      return {
        kind: "failed",
        reason: selectedThreadCreation.outcome.reason,
        onEditTask: handleEditFailedCreation,
      };
    }
    return {
      kind: "preparing",
      preparingWorktree: selectedThreadCreation.message.creation?.workspaceMode === "worktree",
      serverOwned: false,
    };
  })();
  // Queued creation displays its prompt before server creation; temporary not-found is expected.
  const contentPresentation =
    creationState !== null
      ? { kind: "ready" as const }
      : projectThreadContentPresentation({
          hasDetail: selectedThreadDetail !== null,
          detailError: Option.getOrNull(selectedThreadDetailState.error),
          detailDeleted: selectedThreadDetailState.status === "deleted",
          connectionState: routeConnectionState,
        });
  // Replaces the context line below the composer while history syncs.
  const threadSyncLabel = useDelayedStatus(
    selectedThread === null ? "" : scopedThreadKey(selectedThread.environmentId, selectedThread.id),
    // A thread this client is creating has nothing older to sync.
    creationState === null
      ? threadSyncStatusLabel(
          selectedThreadDetailState.status,
          contentPresentation.kind,
          routeConnectionState,
        )
      : null,
  );
  const { inspectorPresentation } = props;
  const inspectorHeader = inspectorPresentation ? (
    <ThreadInspectorHeader
      thread={selectedThread}
      title={selectedThread?.title ?? "Thread"}
      subtitle={threadSyncLabel ?? undefined}
      {...inspectorPresentation}
    />
  ) : null;
  if (!environmentId || !threadId || !selectedThread) {
    return (
      <>
        {inspectorHeader}
        <OpeningThreadLoadingScreen />
      </>
    );
  }

  const serverConfig = routeEnvironmentRuntime?.serverConfig ?? null;
  const waitingThreadKey = scopedThreadKey(selectedThread.environmentId, selectedThread.id);
  // Only the screen in front answers a request, so a thread open twice shows one sheet.
  const questionsAsk =
    focused && (requestedAsk?.kind === "question" || requestedAsk?.kind === "questions")
      ? requestedAsk
      : null;
  const questionsSheet =
    questionsAsk === null
      ? questionsSheetFor
      : {
          threadKey: waitingThreadKey,
          startQuestionId: questionsAsk.kind === "question" ? questionsAsk.id : null,
        };
  const closeQuestions = () => {
    if (questionsAsk !== null) clearRequestedThreadAsk();
    setQuestionsSheetFor(null);
  };
  const requestedTask = focused && requestedAsk?.kind === "task" ? requestedAsk.id : null;
  const chosenApproval = requestedApproval({
    approvals: requests.activePendingApprovals,
    requested: focused ? requestedAsk : null,
    summaryRequestId: selectedThread.source.pendingRuntimeRequest?.id ?? null,
    loaded: selectedThreadDetail !== null,
  });
  /** Leaves a thread opened from a list of waiting ones for that list again. */
  const returnToWaiting = (returnTo: "screen" | null) => {
    const state = navigation.getState();
    if (state && leavesOnceAnswered(state, returnTo, layout.usesSplitView)) navigation.goBack();
  };
  const leaveOnceAnswered = <Result extends { readonly _tag: string }>(
    result: Result | undefined,
    answeredId: RuntimeRequestId | RunId | undefined,
  ) => {
    if (result?._tag === "Success" && answeredId !== undefined && navigation.isFocused())
      returnToWaiting(requestReturn(answeredId));
    return result;
  };
  const respondToApproval: typeof requests.onRespondToApproval = async (requestId, ...answer) => {
    const result = await requests.onRespondToApproval(requestId, ...answer);
    // The agent answers a discussed approval in this chat.
    if (answer[0] !== "discuss") leaveOnceAnswered(result, requestId);
    if (
      requestedAsk?.kind === "approval" &&
      requestedAsk.id === requestId &&
      result?._tag === "Success"
    )
      clearRequestedThreadAsk();
    return result;
  };
  const renderThreadRouteBody = () => (
    <>
      {chosenApproval.gone &&
      requestedAsk?.kind === "approval" &&
      requests.respondingApprovalId !== requestedAsk.id ? (
        <View className="absolute inset-x-3 z-[100]" style={{ top: barInset + 8 }}>
          <Toast message="This approval is no longer waiting" onDismiss={clearRequestedThreadAsk} />
        </View>
      ) : null}
      <GitActionProgressOverlay
        progress={gitActionProgress}
        onDismiss={dismissGitActionResult}
        onOpenPullRequest={openPullRequest}
      />

      <>
        <ThreadScreenBinding
          header={
            <ThreadHeader
              thread={selectedThread}
              title={selectedThread.title}
              hasSavedThread={selectedThreadDetailRef !== null}
              projectName={selectedProjectDisplayName}
              computerName={selectedEnvironmentConnection?.environmentLabel}
              parentChat={
                parentTitle
                  ? {
                      title: parentTitle,
                      onOpen:
                        parentThread && parentRef
                          ? () => selectDetail({ name: "Thread", params: parentRef })
                          : undefined,
                    }
                  : undefined
              }
              gitControls={threadGitControlProps}
              hasThreadCwd={selectedThreadCwd !== null}
              threadCwd={selectedThreadCwd}
              inspectorMode={inspectorMode}
              onOpenFilesInspector={handleOpenFilesInspector}
              onReturnToThread={props.onReturnToThread}
              renderInspectorHeader={
                inspectorPresentation
                  ? (menu) => (
                      <ThreadInspectorHeader
                        thread={selectedThread}
                        title={selectedThread.title}
                        subtitle={threadSyncLabel ?? undefined}
                        menu={menu}
                        {...inspectorPresentation}
                      />
                    )
                  : undefined
              }
              // The sheet reads the thread's detail, which a thread being created lacks.
              {...(selectedThreadDetailRef === null
                ? {}
                : {
                    onOpenWaiting: () => setWaitingSheetFor(waitingThreadKey),
                    onOpenQuestions: () =>
                      setQuestionsSheetFor({ threadKey: waitingThreadKey, startQuestionId: null }),
                    onOpenAgents: () =>
                      navigation.navigate("ThreadAgents", selectedThreadDetailRef),
                  })}
            />
          }
          onBackSwipe={
            atFirstDetail && !layout.usesSplitView && !props.inspectorPresentation
              ? goBack
              : undefined
          }
          canOperateThread={canOperateThread}
          composerContext={threadSyncLabel ?? threadContext}
          composerLocation={
            !threadSyncLabel && selectedProjectDisplayName ? (
              <ComposerLocationControl
                key={routeThreadIdentity}
                project={selectedProjectDisplayName}
                machineKind={resolveEnvironmentMachineKind(serverConfig)}
                machine={selectedEnvironmentConnection?.environmentLabel ?? null}
                path={selectedThreadCwd ?? selectedThreadProject?.workspaceRoot ?? null}
                branch={selectedThread.branch}
                origin={threadOrigin}
              />
            ) : null
          }
          selectedThread={selectedThreadWithDraftSettings ?? selectedThread}
          selectedThreadDetailRef={selectedThreadDetailRef}
          waitingSheetOpen={waitingSheetFor === waitingThreadKey || requestedTask !== null}
          waitingSheetTaskId={requestedTask}
          onWaitingSheetOpenChange={(open) => {
            if (!open && requestedTask !== null) clearRequestedThreadAsk();
            setWaitingSheetFor(open ? waitingThreadKey : null);
          }}
          questionsSheetOpen={questionsSheet?.threadKey === waitingThreadKey}
          questionsSheetStartId={questionsSheet?.startQuestionId ?? null}
          {...(selectedThreadDetailRef === null
            ? {}
            : {
                onOpenQuestion: (questionId: string) =>
                  setQuestionsSheetFor({
                    threadKey: waitingThreadKey,
                    startQuestionId: questionId,
                  }),
              })}
          onQuestionsSheetClose={() => {
            closeQuestions();
            // Answers still in the message box need this thread's Send, so the user stays with them.
            if (
              questionsAsk?.kind === "questions" &&
              questionAnswersInComposer({
                environmentId: selectedThread.environmentId,
                threadId: selectedThread.id,
              }).size === 0
            )
              returnToWaiting(questionsAsk.returnTo);
          }}
          onQuestionsSheetShowChat={closeQuestions}
          contentPresentation={contentPresentation}
          screenTone={connectionTone(routeConnectionState)}
          connectionError={routeConnectionError}
          environmentLabel={selectedEnvironmentConnection?.environmentLabel ?? null}
          feedbackSubmissions={composer.feedbackSubmissions}
          onDismissFeedback={composer.dismissFeedback}
          selectedThreadFeed={composer.selectedThreadFeed}
          threadRuns={selectedThreadDetail?.runs}
          archiveImportedHistory={selectedThreadDetail?.thread.historyOrigin === "v1_import"}
          pendingHandoff={composer.pendingHandoff}
          activityRun={composer.selectedThreadActivityRun}
          activeWorkStartedAt={
            creationState?.kind === "preparing" ||
            (worktreeSetup !== null && setupTurnStartedAt === null)
              ? null
              : composer.activeWorkStartedAt
          }
          isCompacting={composer.isCompacting}
          runlessWorkActive={composer.runlessWorkActive}
          extensionStatuses={composer.extensionStatuses}
          providerSubagentStatus={composer.providerSubagentStatus}
          creationState={creationState}
          setupWorkingStartedAt={
            composer.activeWorkStartedAt !== null &&
            worktreeSetupSnapshot !== null &&
            composer.selectedThreadFeed.filter(
              (entry) => entry.type === "message" && entry.message.role === "user",
            ).length <= 1
              ? composer.activeWorkStartedAt
              : null
          }
          worktreeSetup={
            worktreeSetup
              ? {
                  snapshot: worktreeSetup,
                  turnStartedAt: setupTurnStartedAt,
                  working: composer.activeWorkStartedAt !== null,
                  turnStarted: setupTurnStartedAt !== null,
                  onCancel: handleCancelWorktreeSetup,
                  onWorkLocally: setupMessage && selectedThreadProject ? handleWorkLocally : null,
                }
              : null
          }
          activePendingApproval={chosenApproval.approval}
          activePendingApprovals={requests.activePendingApprovals}
          respondingApprovalId={requests.respondingApprovalId}
          activePendingUserInput={requests.activePendingUserInput}
          activePendingUserInputDrafts={requests.activePendingUserInputDrafts}
          activePendingUserInputAnswers={requests.activePendingUserInputAnswers}
          respondingUserInputId={requests.respondingUserInputId}
          connectionStateLabel={routeConnectionState}
          historyControls={historyControls}
          activeThreadBusy={composer.activeThreadBusy}
          canStopThread={awaitingBootstrapTurn || composer.interruptibleRunId !== null}
          queuedRunEdit={composer.queuedRunEdit}
          composerDraftKey={composer.composerDraftKey}
          followUpBehavior={composer.followUpBehavior}
          canSteerActiveTurn={composer.canSteerActiveTurn}
          sendWaitPlaceholder={composer.sendWaitPlaceholder}
          isSavingQueuedEdit={composer.isSavingQueuedEdit}
          onCancelQueuedRunEdit={composer.cancelQueuedRunEdit}
          onRemoveQueuedEditAttachment={composer.onRemoveQueuedEditAttachment}
          environmentId={selectedThread.environmentId}
          projectWorkspaceRoot={selectedThreadProject?.workspaceRoot ?? null}
          threadCwd={selectedThreadCwd}
          selectedThreadQueueCount={composer.selectedThreadQueueCount}
          joiningQueueCount={composer.joiningQueueCount}
          queuedMessages={
            selectedThreadCreation && selectedThreadCreation.outcome?.kind !== "delivered"
              ? [selectedThreadCreation.message, ...composer.chatPendingMessages]
              : composer.chatPendingMessages
          }
          dispatchingMessageId={composer.dispatchingQueuedMessageId}
          layoutVariant={layout.variant}
          usesAutomaticContentInsets={usesNativeHeaderGlass}
          onOpenConnectionEditor={handleOpenConnectionEditor}
          onChangeDraftMessage={composer.onChangeDraftMessage}
          onPickDraftMedia={composer.onPickDraftMedia}
          onPickDraftFiles={composer.onPickDraftFiles}
          onNativePasteImages={composer.onNativePasteImages}
          onNativePasteText={composer.onNativePasteText}
          onRemoveDraftImage={composer.onRemoveDraftImage}
          serverConfig={serverConfig}
          onStopThread={awaitingBootstrapTurn ? handleCancelWorktreeSetup : handleStopThread}
          onResumeQueue={composer.canResume ? handleResumeQueue : null}
          onFreshSession={composer.onFreshSession}
          onSendMessage={composer.onSendMessage}
          omittedAnswerCount={composer.omittedAnswerCount}
          onAddOmittedAnswers={composer.addOmittedAnswers}
          offersSideChat={composer.sideChatUnavailableReason === null}
          onReconnectEnvironment={handleReconnectEnvironment}
          canSwitchThreadProvider={composer.canSwitchThreadProvider}
          onRespondToApproval={respondToApproval}
          onSelectUserInputOption={requests.onSelectUserInputOption}
          onChangeUserInputCustomAnswer={requests.onChangeUserInputCustomAnswer}
          onSubmitUserInput={async () =>
            leaveOnceAnswered(
              await requests.onSubmitUserInput(),
              requests.activePendingUserInput?.requestId,
            )
          }
          onAnswerHeldMessage={(runId) => leaveOnceAnswered({ _tag: "Success" }, runId)}
          onDismissUserInput={async () =>
            leaveOnceAnswered(
              await requests.onDismissUserInput(),
              requests.activePendingUserInput?.requestId,
            )
          }
        />
      </>
    </>
  );

  return (
    <>
      {!props.inspectorPresentation && inspectorContent ? (
        <Inspector
          // A route's own inspector (files) opens once per thread; going back keeps the user's choice.
          revealKey={
            props.renderInspector !== undefined && selectedThreadCwd !== null
              ? (routeThreadIdentity ?? undefined)
              : undefined
          }
          content={inspectorContent}
        />
      ) : null}

      {renderThreadRouteBody()}
    </>
  );
}

export function FullscreenThreadRouteScreen(
  props: StaticScreenProps<{
    readonly environmentId: string;
    readonly threadId: string;
  }>,
) {
  const navigation = useNavigation();
  return (
    <InspectorContentScope>
      <ThreadRouteScreen
        route={props.route}
        inspectorPresentation={{ onClose: () => navigation.goBack() }}
      />
    </InspectorContentScope>
  );
}

/** Reads the pane state itself, so a sidebar toggle doesn't re-render the whole thread screen. */
function ThreadInspectorPreviewWhileVisible(props: Parameters<typeof ThreadInspectorPreview>[0]) {
  const { panes } = useWorkspacePaneState();
  return panes.auxiliaryPaneVisible ? <ThreadInspectorPreview {...props} /> : null;
}

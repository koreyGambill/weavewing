import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  resolveComposerDispatchMode,
  resolveFollowUpBehavior,
} from "@weave/client-runtime/state/composer-dispatch";
import {
  isPendingUserInputOptionSelected,
  type PendingUserInputDraftAnswer,
} from "@weave/client-runtime/state/pending-user-input";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@weave/client-runtime/state/shell";
import type { ThreadUserInputQuestion } from "@weave/client-runtime/state/thread-requests";
import {
  resolveActiveThreadRun,
  threadSupportsActiveSteering,
} from "@weave/client-runtime/state/thread-workflows";
import { resolveUserMessagePresentation } from "@weave/client-runtime/user-message";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  MessageId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type ChatAttachment,
  type EnvironmentId,
  type RuntimeRequestId,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import { renderAssistantCitationsAsText } from "@weave/shared/assistantCitations";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ThreadHistoryStatusRow } from "./ThreadHistoryStatusRow";
import * as Dialog from "../../components/ui/Dialog";
import { cn } from "../../lib/cn";
import { makeQueuedMessageMetadata } from "../../lib/commandMetadata";
import { composerAttachmentUploadKey } from "../../lib/composerAttachmentUploadQueue";
import { composerContextSendBlockReason } from "../../lib/composerContext";
import type { DraftComposerAttachment } from "../../lib/composerImages";
import { DEFAULT_FOLLOW_UP_BEHAVIOR } from "../../lib/followUpBehavior";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  buildThreadFeed,
  type PendingApproval,
  type PendingUserInput,
  type ThreadFeedEntry,
} from "../../lib/threadActivity";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  composerAttachmentUploadBlockReason,
  composerAttachmentUploadsAtom,
  retryComposerAttachmentUpload,
} from "../../state/composer-attachment-uploads";
import { useEnvironmentServerConfig, useSideChats } from "../../state/entities";
import { mobilePreferencesAtom } from "../../state/preferences";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import {
  clearRenderedThreadComposerError,
  setThreadComposerError,
  threadComposerErrorsAtom,
} from "../../state/thread-composer-error";
import { enqueueThreadOutboxMessage, threadOutboxManager } from "../../state/thread-outbox";
import { threadSubmissionAtom } from "../../state/thread-submission";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
  useEnvironmentThread,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useThreadRequests } from "../../state/use-selected-thread-requests";
import {
  appendComposerDraftAttachments,
  clearComposerDraftContent,
  composerContextImportsAtom,
  getComposerDraftSnapshot,
  mergeComposerDraftContent,
  scheduleUnusedComposerAttachmentCleanup,
  setComposerDraftText,
  setSideChatRefreshArmed,
  stageThreadContextInDraft,
  useComposerDraft,
  useComposerDraftSettings,
} from "../../state/use-composer-drafts";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { loadPendingRemoteMedia, useRemoteMediaImageSource } from "./remoteMediaConsent";
import { useThreadMediaEnvironment } from "./useThreadMediaEnvironment";
import {
  canRefreshSideChatContext,
  collectInlineSideChatSourceMessages,
  hasVisibleMessageContent,
  inlineSideChatRailColor,
  isNonArchiveSideChat,
  placeInlineSideChats,
  resolveSideChatAttention,
} from "./inlineSideChat.logic";
import { useChatFormField } from "./chatFormField";
import { PendingApprovalCard } from "./PendingApprovalCard";
import { resolveThreadListV2Status } from "./threadListV2";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

export interface InlineSideChatGroupProps {
  readonly environmentId: EnvironmentId;
  readonly parentThreadId: ThreadId;
  readonly sideChats: ReadonlyArray<EnvironmentThreadShell>;
  readonly depth?: number;
  readonly expandedSideChatIds: ReadonlySet<ThreadId>;
  readonly onToggleSideChat: (sideChatId: ThreadId, anchorKey?: string) => void;
  readonly renderAttachments?: (attachments: ReadonlyArray<ChatAttachment>) => ReactNode;
  readonly anchorKey?: string;
  readonly ancestorIds?: ReadonlySet<ThreadId>;
}

export function InlineSideChatGroup(props: InlineSideChatGroupProps) {
  if (props.sideChats.length === 0) return null;
  const depth = props.depth ?? 1;
  return (
    <View className="mt-2 gap-1.5">
      {props.sideChats.map((child) => (
        <InlineSideChat
          key={child.id}
          environmentId={props.environmentId}
          parentThreadId={props.parentThreadId}
          child={child}
          depth={depth}
          expandedSideChatIds={props.expandedSideChatIds}
          onToggleSideChat={props.onToggleSideChat}
          renderAttachments={props.renderAttachments}
          anchorKey={props.anchorKey}
          ancestorIds={props.ancestorIds}
        />
      ))}
    </View>
  );
}

export interface InlineSideChatProps {
  readonly environmentId: EnvironmentId;
  readonly parentThreadId: ThreadId;
  readonly child: EnvironmentThreadShell;
  readonly depth: number;
  readonly expandedSideChatIds: ReadonlySet<ThreadId>;
  readonly onToggleSideChat: (sideChatId: ThreadId, anchorKey?: string) => void;
  readonly renderAttachments?: (attachments: ReadonlyArray<ChatAttachment>) => ReactNode;
  readonly anchorKey?: string;
  readonly ancestorIds?: ReadonlySet<ThreadId>;
}

export function InlineSideChat(props: InlineSideChatProps) {
  const { child, depth, environmentId, parentThreadId, expandedSideChatIds, onToggleSideChat } =
    props;
  const childRef = scopeThreadRef(environmentId, child.id);
  const allChildSideChats = useSideChats(childRef);
  const visitedAncestors = new Set(props.ancestorIds);
  visitedAncestors.add(parentThreadId);
  visitedAncestors.add(child.id);
  const nestedSideChats = allChildSideChats.filter(
    (branch) => isNonArchiveSideChat(branch) && !visitedAncestors.has(branch.id),
  );

  const expanded = expandedSideChatIds.has(child.id);
  const quote = child.lineage.sideChatAnchor?.text?.trim() || undefined;
  const attention = resolveSideChatAttention(child);
  const working = resolveThreadListV2Status(child) === "working";
  const railColor = inlineSideChatRailColor(depth);
  const accessibilityLabel = [
    `Toggle side chat ${child.title}`,
    quote ? `quoted: ${quote}` : null,
    attention === null ? null : `needs ${attention}`,
    working ? "working" : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <View className={cn("min-w-0 border-l-2 pl-2.5", railColor)}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ expanded }}
        onPress={() => onToggleSideChat(child.id, props.anchorKey)}
        className="min-h-10 flex-row items-center gap-2 rounded-xl px-2 py-1.5 active:bg-subtle"
      >
        <SymbolView
          name="arrow.triangle.branch"
          size={13}
          tintColorClassName="accent-foreground-muted"
        />
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-1.5">
            <Text className="shrink font-weave-medium text-xs text-foreground" numberOfLines={1}>
              {child.title}
            </Text>
            {attention !== null ? (
              <View className="shrink-0 rounded-full bg-adaptive-amber-500-a12-a16 px-2 py-0.5">
                <Text className="font-weave-bold text-3xs text-adaptive-amber-700-300">
                  {attention === "approval" ? "Approval" : "Input"}
                </Text>
              </View>
            ) : working ? (
              <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-adaptive-sky-500-a12-a16 px-2 py-0.5">
                <AppActivityIndicator size="small" />
                <Text className="font-weave-bold text-3xs text-adaptive-sky-700-300">Working</Text>
              </View>
            ) : null}
          </View>
          {!expanded && quote !== undefined ? (
            <Text className="font-sans text-xs text-foreground-muted" numberOfLines={1}>
              “{quote}”
            </Text>
          ) : null}
        </View>
        <SymbolView
          name={expanded ? "chevron.down" : "chevron.right"}
          size={12}
          tintColorClassName="accent-icon-subtle"
          type="monochrome"
        />
      </Pressable>

      {expanded ? (
        <InlineSideChatConversation
          environmentId={environmentId}
          parentRef={scopeThreadRef(environmentId, parentThreadId)}
          child={child}
          quote={quote}
          depth={depth}
          nestedSideChats={nestedSideChats}
          expandedSideChatIds={expandedSideChatIds}
          onToggleSideChat={onToggleSideChat}
          renderAttachments={props.renderAttachments}
          anchorKey={props.anchorKey}
          ancestorIds={visitedAncestors}
        />
      ) : nestedSideChats.length > 0 ? (
        <InlineSideChatGroup
          environmentId={environmentId}
          parentThreadId={child.id}
          sideChats={nestedSideChats}
          depth={depth + 1}
          expandedSideChatIds={expandedSideChatIds}
          onToggleSideChat={onToggleSideChat}
          renderAttachments={props.renderAttachments}
          anchorKey={props.anchorKey}
          ancestorIds={visitedAncestors}
        />
      ) : null}
    </View>
  );
}

function InlineAttachmentFallback(props: { readonly attachments: ReadonlyArray<ChatAttachment> }) {
  return (
    <View className="gap-1 pt-1">
      {props.attachments.map((attachment) => (
        <View
          key={attachment.id}
          className="self-start rounded-xl border border-border bg-subtle px-2.5 py-1"
        >
          <Text className="font-sans text-xs text-foreground-secondary" numberOfLines={1}>
            {attachment.name}
          </Text>
        </View>
      ))}
    </View>
  );
}

function InlineSideChatConversation(props: {
  readonly environmentId: EnvironmentId;
  readonly parentRef: ScopedThreadRef;
  readonly child: EnvironmentThreadShell;
  readonly quote: string | undefined;
  readonly depth: number;
  readonly nestedSideChats: ReadonlyArray<EnvironmentThreadShell>;
  readonly expandedSideChatIds: ReadonlySet<ThreadId>;
  readonly onToggleSideChat: (sideChatId: ThreadId, anchorKey?: string) => void;
  readonly renderAttachments?: (attachments: ReadonlyArray<ChatAttachment>) => ReactNode;
  readonly anchorKey?: string;
  readonly ancestorIds: ReadonlySet<ThreadId>;
}) {
  const { environmentId, parentRef, child, depth } = props;
  const childRef = scopeThreadRef(environmentId, child.id);
  const childThreadKey = scopedThreadKey(environmentId, child.id);
  const openLinkedThread = useOpenLinkedThread();
  const markdownStyles = useMarkdownPreviewStyles();
  const resolveImageSource = useRemoteMediaImageSource(
    useThreadMediaEnvironment(environmentId, childRef),
  );

  const threadState = useEnvironmentThread(environmentId, child.id);
  const replyForm = useChatFormField(true);
  const detail = Option.getOrNull(threadState.data);
  const requests = useThreadRequests(childRef);
  const approvalCards = useAtomValue(environmentThreadDetails.approvalCardsAtom(childRef));
  const queueWorkflow = useAtomValue(environmentThreadDetails.queueWorkflowAtom(childRef));
  const outboxByThreadKey = useAtomValue(threadOutboxManager.queuedMessagesByThreadKeyAtom);
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const followUpDefaultBehavior = AsyncResult.isSuccess(preferencesResult)
    ? (preferencesResult.value.followUpBehavior ?? DEFAULT_FOLLOW_UP_BEHAVIOR)
    : DEFAULT_FOLLOW_UP_BEHAVIOR;
  const followUpBehaviorByProvider = AsyncResult.isSuccess(preferencesResult)
    ? preferencesResult.value.followUpBehaviorByProvider
    : undefined;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const serverConfig = useEnvironmentServerConfig(environmentId);

  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const loadEarlierHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    reportFailure: false,
  });

  const draft = useComposerDraft(childThreadKey);
  const draftSettings = useComposerDraftSettings(childThreadKey);
  const sideChatRefreshArmed = draftSettings.sideChatRefresh === true;
  const supportsSideChatRefresh =
    serverConfig?.environment.capabilities.sideChatContextRefresh === true;
  const showRefreshControl = canRefreshSideChatContext({
    canOperate,
    supportsRefresh: supportsSideChatRefresh,
    armed: sideChatRefreshArmed,
  });

  const [sending, setSending] = useState(false);
  // A command failure can leave no error in history state; keyed so it never follows another chat.
  const [historyLoadFailedFor, setHistoryLoadFailedFor] = useState<ThreadId | null>(null);
  const historyFailed = threadState.history.error !== null || historyLoadFailedFor === child.id;
  const loadEarlierSideChatHistory = async () => {
    setHistoryLoadFailedFor(null);
    const result = await loadEarlierHistory({ environmentId, input: { threadId: child.id } });
    if (result._tag === "Failure" || result.value._tag === "error") {
      setHistoryLoadFailedFor(child.id);
    }
  };
  const composerErrorEntry = useAtomValue(threadComposerErrorsAtom)[childThreadKey] ?? null;
  const composerError = composerErrorEntry?.message ?? null;

  const localItems =
    detail === null ? [] : detail.visibleTurnItems.filter((row) => row.visibility !== "inherited");
  const feedEntries: ReadonlyArray<ThreadFeedEntry> =
    detail === null
      ? []
      : buildThreadFeed(localItems, {
          attempts: detail.attempts,
          nodes: detail.nodes,
        });
  const nestedPlacement = placeInlineSideChats(
    props.nestedSideChats,
    collectInlineSideChatSourceMessages(feedEntries),
  );

  const activeRun = detail === null ? null : resolveActiveThreadRun(detail);
  const activeThreadBusy =
    threadRuntimeIsActive(child.runtime ?? null) ||
    activeRun !== null ||
    queueWorkflow?.activeRun != null;
  const canSteerActiveTurn = queueWorkflow?.canPromoteToSteer === true;
  const activeFollowUpProviderInstanceId =
    activeRun?.modelSelection.instanceId ?? child.modelSelection.instanceId;
  const followUpBehavior = resolveFollowUpBehavior({
    defaultBehavior: followUpDefaultBehavior,
    byProvider: followUpBehaviorByProvider,
    providerInstanceId: activeFollowUpProviderInstanceId,
    supportsActiveSteering:
      threadSupportsActiveSteering(detail) ??
      serverConfig?.providers?.find(
        (provider) => provider.instanceId === activeFollowUpProviderInstanceId,
      )?.supportsActiveSteering,
  });
  const working =
    resolveThreadListV2Status(child) === "working" ||
    (activeRun !== null &&
      (activeRun.status === "preparing" ||
        activeRun.status === "starting" ||
        activeRun.status === "running"));
  const serverQueuedRuns = queueWorkflow?.queuedRuns ?? [];
  const serverQueuedMessageIds = new Set(serverQueuedRuns.map((entry) => entry.messageId));
  const localQueuedMessages = (outboxByThreadKey[childThreadKey] ?? []).filter(
    (entry) => !serverQueuedMessageIds.has(entry.messageId),
  );
  const queuedItems = [
    ...serverQueuedRuns.map((entry) => ({
      id: `server:${entry.run.id}`,
      statusLabel: entry.run.queueHeld === true ? "Paused" : "Queued",
      text: entry.text.trim(),
      attachmentCount: entry.attachments.length,
      refreshContext: entry.context?.sideChatRefresh !== undefined,
    })),
    ...localQueuedMessages.map((entry) => ({
      id: `outbox:${entry.messageId}`,
      statusLabel: "Queued",
      text: entry.text.trim(),
      attachmentCount: entry.attachments.length,
      refreshContext: entry.refreshSideChatContext === true,
    })),
  ];
  const interruptibleRunId =
    activeRun !== null &&
    (activeRun.status === "preparing" ||
      activeRun.status === "starting" ||
      activeRun.status === "running" ||
      activeRun.status === "waiting")
      ? activeRun.id
      : null;

  const waitingApprovals = requests.activePendingApprovals;
  const displayedApprovals: ReadonlyArray<PendingApproval> =
    approvalCards.discussing !== null &&
    !waitingApprovals.some((entry) => entry.requestId === approvalCards.discussing?.requestId)
      ? [...waitingApprovals, approvalCards.discussing]
      : waitingApprovals;
  const activePendingUserInput = requests.activePendingUserInput;

  const handleOpenFullScreen = () => {
    openLinkedThread({ environmentId, threadId: child.id });
  };

  const handleBringBack = async () => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    try {
      if (!(await stageThreadContextInDraft(parentRef, childRef, child.title))) {
        Dialog.alert("Too many context items", "Remove some context from the draft and try again.");
      }
    } catch (error) {
      Dialog.alert(
        "Could not load the parent draft",
        error instanceof Error ? error.message : String(error),
      );
    }
  };

  const handleStop = async () => {
    if (
      interruptibleRunId === null ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    const result = await interruptTurn({
      environmentId,
      input: { threadId: child.id, runId: interruptibleRunId },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        "Could not stop the side chat",
        error instanceof Error ? error.message : "Try again.",
      );
    }
  };

  const handleSendReply = () => {
    if (
      sending ||
      threadState.status === "deleted" ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    if (appAtomRegistry.get(threadSubmissionAtom(childThreadKey))?.kind === "rewind") return;
    if (appAtomRegistry.get(composerContextImportsAtom)[childThreadKey]) return;

    const snapshot = getComposerDraftSnapshot(childThreadKey);
    const trimmed = snapshot.text.trim();
    const attachments = snapshot.attachments;
    const context = snapshot.context;
    if (
      composerAttachmentUploadBlockReason({
        environmentId,
        attachments,
        connected: true,
        serverConfig,
        states: appAtomRegistry.get(composerAttachmentUploadsAtom),
      }) !== null
    ) {
      return;
    }
    if (trimmed.length === 0 && attachments.length === 0) return;
    if (attachments.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
      Dialog.alert(
        "Too many attachments",
        `Remove attachments until there are at most ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS}.`,
      );
      return;
    }
    const contextBlockReason = composerContextSendBlockReason(context);
    if (contextBlockReason) {
      Dialog.alert("Too much context", contextBlockReason);
      return;
    }

    const refreshSideChatContext = !trimmed.startsWith("/") && sideChatRefreshArmed;
    if (refreshSideChatContext && serverConfig !== null && !supportsSideChatRefresh) {
      Dialog.alert(
        "Newest context unavailable",
        "Turn off Get newest context to send this message with the current context.",
      );
      return;
    }

    const followUpAction = resolveComposerDispatchMode({
      running: activeThreadBusy && canSteerActiveTurn,
      alternateModifier: false,
      activeTurnDefault: followUpBehavior,
    });
    const setupRunning = [activeRun?.status, child.runtime?.status].some(
      (status) => status === "preparing" || status === "starting",
    );
    const followUpDispatchMode =
      setupRunning || (refreshSideChatContext && activeThreadBusy)
        ? "queue"
        : followUpAction === "auto"
          ? null
          : followUpAction === "queue"
            ? "queue"
            : "auto";

    const liveChild =
      appAtomRegistry.get(environmentThreadShells.threadShellAtom(childRef)) ?? child;
    const metadata = makeQueuedMessageMetadata();
    setSending(true);
    clearRenderedThreadComposerError(childThreadKey, composerErrorEntry);
    const enqueuePromise = enqueueThreadOutboxMessage({
      environmentId,
      threadId: child.id,
      messageId: MessageId.make(metadata.messageId),
      commandId: CommandId.make(metadata.commandId),
      text: trimmed,
      attachments,
      ...(context === undefined ? {} : { context }),
      modelSelection:
        snapshot.modelSelection ?? draftSettings.modelSelection ?? liveChild.modelSelection,
      runtimeMode: snapshot.runtimeMode ?? draftSettings.runtimeMode ?? liveChild.runtimeMode,
      interactionMode:
        snapshot.interactionMode ?? draftSettings.interactionMode ?? liveChild.interactionMode,
      ...(followUpDispatchMode === null ? {} : { dispatchMode: followUpDispatchMode }),
      ...(refreshSideChatContext ? { refreshSideChatContext: true } : {}),
      createdAt: metadata.createdAt,
    });
    clearComposerDraftContent(childThreadKey, { deferAttachmentCleanup: true });
    if (refreshSideChatContext) setSideChatRefreshArmed(childThreadKey, false);
    void enqueuePromise.then(
      () => {
        setSending(false);
        scheduleUnusedComposerAttachmentCleanup(attachments);
      },
      (error: unknown) => {
        setSending(false);
        void mergeComposerDraftContent(childThreadKey, {
          text: trimmed,
          context,
          attachments: [],
        });
        appendComposerDraftAttachments(childThreadKey, attachments, { restore: true });
        if (refreshSideChatContext) setSideChatRefreshArmed(childThreadKey, true);
        setThreadComposerError(
          childThreadKey,
          error instanceof Error ? error.message : "Failed to save the queued message.",
        );
      },
    );
  };

  const detailError = Option.getOrNull(threadState.error);
  const canBringBack =
    canOperate &&
    (child.latestUserMessageAt !== null || child.lineage.contextArchive !== undefined);
  const trimmedDraft = draft.text.trim();
  const stagedAttachmentCount = draft.attachments.length;
  const stagedContextCount = draft.context?.records.length ?? 0;
  const canSendDraft = trimmedDraft.length > 0 || stagedAttachmentCount > 0;

  return (
    <View className="mt-1 gap-2.5 pb-1 pl-1">
      {props.quote !== undefined ? (
        <View className="rounded-r-lg border-l-2 border-border-subtle bg-subtle px-2.5 py-1.5">
          <Text selectable className="font-sans text-xs leading-relaxed text-foreground-secondary">
            “{props.quote}”
          </Text>
        </View>
      ) : null}

      <View className="flex-row flex-wrap items-center gap-1.5">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open side chat ${child.title} full screen`}
          onPress={handleOpenFullScreen}
          className="min-h-9 flex-row items-center gap-1.5 rounded-full bg-subtle px-3 py-1.5 active:opacity-70"
        >
          <SymbolView
            name="arrow.up.right"
            size={12}
            tintColorClassName="accent-foreground-secondary"
          />
          <Text className="font-weave-medium text-xs text-foreground-secondary">
            Open full chat
          </Text>
        </Pressable>
        {canBringBack ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Bring back ${child.title} to parent draft`}
            onPress={() => void handleBringBack()}
            className="min-h-9 flex-row items-center gap-1.5 rounded-full bg-subtle px-3 py-1.5 active:opacity-70"
          >
            <SymbolView
              name="arrow.uturn.backward"
              size={12}
              tintColorClassName="accent-foreground-secondary"
            />
            <Text className="font-weave-medium text-xs text-foreground-secondary">Bring back</Text>
          </Pressable>
        ) : null}
        {canOperate && interruptibleRunId !== null ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Stop side chat ${child.title}`}
            onPress={handleStop}
            className="min-h-9 flex-row items-center gap-1.5 rounded-full bg-danger px-3 py-1.5 active:opacity-70"
          >
            <SymbolView name="stop.fill" size={11} tintColorClassName="accent-danger-foreground" />
            <Text className="font-weave-medium text-xs text-danger-foreground">Stop</Text>
          </Pressable>
        ) : null}
      </View>

      {threadState.status === "deleted" ? (
        <Text className="font-sans text-xs text-foreground-muted">This side chat was deleted.</Text>
      ) : detail === null ? (
        detailError !== null ? (
          <Text accessibilityRole="alert" className="font-sans text-xs text-danger-foreground">
            {detailError}
          </Text>
        ) : (
          <View className="flex-row items-center gap-2 py-1">
            <AppActivityIndicator size="small" />
            <Text className="font-sans text-xs text-foreground-muted">Loading side chat…</Text>
          </View>
        )
      ) : (
        <View className="gap-2">
          {threadState.history.hasMoreHistory || historyFailed ? (
            <ThreadHistoryStatusRow
              align="start"
              subject={child.title}
              status={threadState.history.loading ? "loading" : historyFailed ? "failed" : "paused"}
              onLoad={() => void loadEarlierSideChatHistory()}
            />
          ) : null}

          {feedEntries.length === 0 &&
          queuedItems.length === 0 &&
          !working &&
          displayedApprovals.length === 0 &&
          activePendingUserInput === null ? (
            <Text className="font-sans text-xs text-foreground-muted">No messages yet.</Text>
          ) : null}

          {feedEntries.map((entry) => {
            if (entry.type === "message") {
              const { message } = entry;
              const presentation = resolveUserMessagePresentation(message);
              const renderedText = renderAssistantCitationsAsText(presentation.text).trim();
              const attachments = message.attachments ?? [];
              if (!hasVisibleMessageContent(renderedText, attachments)) return null;
              const renderedAttachments =
                attachments.length > 0 ? (
                  props.renderAttachments ? (
                    props.renderAttachments(attachments)
                  ) : (
                    <InlineAttachmentFallback attachments={attachments} />
                  )
                ) : null;
              if (message.role === "user") {
                return (
                  <View
                    key={entry.id}
                    className="max-w-[90%] self-end gap-1.5 rounded-2xl bg-user-bubble px-3 py-2"
                  >
                    {renderedText.length > 0 ? (
                      <Text selectable className="font-sans text-sm text-user-bubble-foreground">
                        {renderedText}
                      </Text>
                    ) : null}
                    {renderedAttachments}
                  </View>
                );
              }
              const nestedForMessage = nestedPlacement.byMessageId.get(message.id) ?? [];
              return (
                <View key={entry.id} className="min-w-0 gap-1">
                  {renderedText.length > 0 ? (
                    <SelectableMarkdownText
                      markdown={renderedText}
                      textStyle={markdownStyles.nativeTextStyle}
                      resolveImageSource={resolveImageSource}
                      onImagePress={loadPendingRemoteMedia}
                    />
                  ) : null}
                  {renderedAttachments}
                  {nestedForMessage.length > 0 ? (
                    <InlineSideChatGroup
                      environmentId={environmentId}
                      parentThreadId={child.id}
                      sideChats={nestedForMessage}
                      depth={depth + 1}
                      expandedSideChatIds={props.expandedSideChatIds}
                      onToggleSideChat={props.onToggleSideChat}
                      renderAttachments={props.renderAttachments}
                      anchorKey={props.anchorKey}
                      ancestorIds={props.ancestorIds}
                    />
                  ) : null}
                </View>
              );
            }
            if (entry.type === "sent-message") {
              const text = entry.text.trim();
              if (text.length === 0) return null;
              return (
                <View key={entry.id} className="min-w-0">
                  <SelectableMarkdownText
                    markdown={text}
                    textStyle={markdownStyles.nativeTextStyle}
                    resolveImageSource={resolveImageSource}
                    onImagePress={loadPendingRemoteMedia}
                  />
                </View>
              );
            }
            if (entry.type === "activity-group" && entry.activities.length > 0) {
              const label =
                entry.activities.length === 1
                  ? entry.activities[0]!.summary
                  : `${entry.activities.length} steps · ${entry.activities.at(-1)!.summary}`;
              return (
                <Text
                  key={entry.id}
                  numberOfLines={1}
                  className="font-sans text-xs text-foreground-muted"
                >
                  {label}
                </Text>
              );
            }
            return null;
          })}

          {queuedItems.length > 0 ? (
            <View className="gap-1.5 pt-1">
              {queuedItems.map((item) => (
                <View
                  key={item.id}
                  className="max-w-[90%] self-end gap-1 rounded-2xl border border-border bg-subtle px-3 py-2"
                >
                  <View className="flex-row items-center gap-1.5">
                    <Text className="font-weave-bold text-3xs uppercase tracking-[0.8px] text-foreground-secondary">
                      {item.statusLabel}
                    </Text>
                    {item.refreshContext ? (
                      <Text className="font-sans text-3xs text-primary-text">· Newest context</Text>
                    ) : null}
                  </View>
                  {item.text.length > 0 ? (
                    <Text className="font-sans text-sm text-foreground">{item.text}</Text>
                  ) : item.attachmentCount > 0 ? (
                    <Text className="font-sans text-xs text-foreground-muted">
                      {item.attachmentCount} attachment{item.attachmentCount === 1 ? "" : "s"}
                    </Text>
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}

          {working ? (
            <View className="flex-row items-center gap-2 py-0.5">
              <AppActivityIndicator size="small" />
              <Text className="font-sans text-xs text-foreground-muted">Working…</Text>
            </View>
          ) : null}
        </View>
      )}

      {displayedApprovals.map((approval) => (
        <PendingApprovalCard
          key={approval.requestId}
          canOperateThread={canOperate}
          approval={approval}
          status={approvalCards.statuses.get(approval.requestId) ?? "waiting"}
          respondingApprovalId={requests.respondingApprovalId}
          onRespond={requests.onRespondToApproval}
        />
      ))}

      {activePendingUserInput !== null ? (
        <InlinePendingUserInputCard
          key={activePendingUserInput.requestId}
          environmentId={environmentId}
          canOperateThread={canOperate}
          pendingUserInput={activePendingUserInput}
          attachmentsByQuestionId={requests.activePendingUserInputAttachments}
          drafts={requests.activePendingUserInputDrafts}
          answers={requests.activePendingUserInputAnswers}
          respondingUserInputId={requests.respondingUserInputId}
          onSelectOption={requests.onSelectUserInputOption}
          onChangeCustomAnswer={requests.onChangeUserInputCustomAnswer}
          onRemoveAttachment={requests.onRemoveUserInputAttachment}
          onSubmit={requests.onSubmitUserInput}
          onDismiss={requests.onDismissUserInput}
        />
      ) : null}

      {nestedPlacement.unplaced.length > 0 ? (
        <InlineSideChatGroup
          environmentId={environmentId}
          parentThreadId={child.id}
          sideChats={nestedPlacement.unplaced}
          depth={depth + 1}
          expandedSideChatIds={props.expandedSideChatIds}
          onToggleSideChat={props.onToggleSideChat}
          renderAttachments={props.renderAttachments}
          anchorKey={props.anchorKey}
          ancestorIds={props.ancestorIds}
        />
      ) : null}

      {threadState.status === "deleted" ? null : canOperate ? (
        <View className="gap-2 pt-1">
          {stagedAttachmentCount > 0 || stagedContextCount > 0 ? (
            <Text className="font-sans text-xs text-foreground-muted">
              {[
                stagedAttachmentCount > 0
                  ? `${stagedAttachmentCount} attachment${stagedAttachmentCount === 1 ? "" : "s"}`
                  : null,
                stagedContextCount > 0
                  ? `${stagedContextCount} context item${stagedContextCount === 1 ? "" : "s"}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}{" "}
              staged in draft
            </Text>
          ) : null}
          <TextInput
            accessibilityLabel={`Reply in side chat ${child.title}`}
            placeholder="Reply in side chat…"
            value={draft.text}
            editable={!sending}
            multiline
            className="min-h-11 rounded-2xl border border-input-border bg-input px-3 py-2 font-sans text-sm text-foreground"
            onChangeText={(value) => setComposerDraftText(childThreadKey, value)}
            {...replyForm.field}
          />
          <View
            className="flex-row flex-wrap items-center justify-between gap-2"
            {...replyForm.actions}
          >
            {showRefreshControl ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Get newest context"
                accessibilityHint={
                  sideChatRefreshArmed
                    ? "Newest context will accompany your next message. Tap to cancel."
                    : "Sends the parent chat's newest context with your next message"
                }
                accessibilityState={{ selected: sideChatRefreshArmed }}
                disabled={sending}
                onPress={() => setSideChatRefreshArmed(childThreadKey, !sideChatRefreshArmed)}
                className={cn(
                  "min-h-9 flex-row items-center gap-1.5 rounded-full border px-3 py-1.5 active:opacity-70",
                  sideChatRefreshArmed ? "border-primary bg-primary/15" : "border-border bg-subtle",
                )}
              >
                <SymbolView
                  name="arrow.clockwise"
                  size={12}
                  tintColorClassName={
                    sideChatRefreshArmed ? "accent-primary-text" : "accent-icon-muted"
                  }
                  type="monochrome"
                />
                <Text
                  className={cn(
                    "font-weave-medium text-xs",
                    sideChatRefreshArmed ? "text-primary-text" : "text-foreground-secondary",
                  )}
                >
                  Get newest context
                </Text>
              </Pressable>
            ) : (
              <View />
            )}
            <Button
              label="Send"
              accessibilityLabel={`Send reply in ${child.title}`}
              tone="primary"
              size="compact"
              loading={sending}
              disabled={!canSendDraft || sending}
              onPress={() => handleSendReply()}
            />
          </View>
          {composerError !== null ? (
            <View className="flex-row items-start gap-2 rounded-xl border border-danger-border bg-danger px-2.5 py-2">
              <Text
                selectable
                accessibilityRole="alert"
                className="min-w-0 flex-1 font-sans text-xs text-danger-foreground"
              >
                {composerError}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Dismiss error in ${child.title}`}
                onPress={() => clearRenderedThreadComposerError(childThreadKey, composerErrorEntry)}
                hitSlop={10}
                className="min-h-6 min-w-6 items-center justify-center active:opacity-60"
              >
                <SymbolView name="xmark" size={12} tintColorClassName="accent-danger-foreground" />
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : (
        <Text className="font-sans text-xs text-foreground-muted">
          This connection is read-only and cannot reply in this side chat.
        </Text>
      )}
    </View>
  );
}

function InlinePendingUserInputCard(props: {
  readonly environmentId: EnvironmentId;
  readonly canOperateThread: boolean;
  readonly pendingUserInput: PendingUserInput;
  readonly attachmentsByQuestionId: Record<string, ReadonlyArray<DraftComposerAttachment>>;
  readonly drafts: Record<string, PendingUserInputDraftAnswer>;
  readonly answers: Record<string, string | ReadonlyArray<string>> | null;
  readonly respondingUserInputId: RuntimeRequestId | null;
  readonly onSelectOption: (
    requestId: RuntimeRequestId,
    question: ThreadUserInputQuestion,
    value: string,
  ) => void;
  readonly onChangeCustomAnswer: (
    requestId: RuntimeRequestId,
    questionId: string,
    customAnswer: string,
  ) => void;
  readonly onRemoveAttachment: (
    requestId: RuntimeRequestId,
    questionId: string,
    attachmentId: string,
  ) => void;
  readonly onSubmit: () => Promise<unknown>;
  readonly onDismiss: () => Promise<unknown>;
}) {
  const form = useChatFormField(true);

  const { pendingUserInput, canOperateThread } = props;
  const uploadStates = useAtomValue(composerAttachmentUploadsAtom);
  const canRespond = pendingUserInput.responseCapability !== "not_resumable";
  const isResponding = props.respondingUserInputId === pendingUserInput.requestId;
  const interactionDisabled = !canOperateThread || !canRespond || isResponding;
  const questionCount = pendingUserInput.questions.length;

  return (
    <View className="gap-2.5 rounded-[20px] border border-border bg-card-alt p-3.5">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="font-weave-bold text-2xs uppercase tracking-[1px] text-foreground-secondary">
          Waiting for your answer
        </Text>
        <Text className="font-sans text-xs text-foreground-muted">
          {questionCount} question{questionCount === 1 ? "" : "s"}
        </Text>
      </View>

      {!canRespond ? (
        <Text className="font-sans text-xs leading-5 text-warning-foreground">
          The provider process for this request is no longer available. Interrupt or restart the run
          to continue.
        </Text>
      ) : null}

      {pendingUserInput.questions.map((question) => {
        const draft = props.drafts[question.id];
        const stagedAttachments = props.attachmentsByQuestionId[question.id] ?? [];
        return (
          <View key={question.id} className="gap-2">
            <Text className="font-weave-bold text-xs uppercase tracking-[0.8px] text-foreground-muted">
              {question.header}
            </Text>
            <Text selectable className="font-sans text-sm text-foreground">
              {question.question}
            </Text>
            <View className="gap-1.5">
              {question.options.map((option) => {
                const optionValue = option.value ?? option.label.trim();
                const selected = isPendingUserInputOptionSelected(question, draft, optionValue);
                const description =
                  option.description !== option.label ? option.description : undefined;
                return (
                  <Pressable
                    key={optionValue}
                    accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                    accessibilityLabel={option.label}
                    accessibilityState={{ checked: selected, disabled: interactionDisabled }}
                    disabled={interactionDisabled}
                    onPress={() =>
                      props.onSelectOption(pendingUserInput.requestId, question, optionValue)
                    }
                    className={cn(
                      "min-h-11 rounded-2xl border px-3 py-2.5",
                      selected ? "border-primary bg-primary/10" : "border-border bg-input",
                    )}
                  >
                    <Text
                      className={cn(
                        "font-weave-bold text-sm",
                        selected ? "text-foreground" : "text-foreground-secondary",
                      )}
                    >
                      {option.label}
                    </Text>
                    {description ? (
                      <Text className="mt-0.5 font-sans text-xs text-foreground-muted">
                        {description}
                      </Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
            {stagedAttachments.length > 0 ? (
              <View className="gap-1.5">
                <Text className="font-weave-medium text-xs text-foreground-muted">
                  Staged attachments
                </Text>
                <View className="flex-row flex-wrap gap-1.5">
                  {stagedAttachments.map((attachment) => {
                    const uploadState =
                      uploadStates[composerAttachmentUploadKey(props.environmentId, attachment.id)];
                    const uploadFailed = uploadState?.status === "failed";
                    const uploading =
                      uploadState !== undefined &&
                      uploadState.status !== "ready" &&
                      uploadState.status !== "failed";
                    return (
                      <View
                        key={attachment.id}
                        className="max-w-full flex-row items-center gap-1.5 rounded-full border border-border bg-subtle px-2.5 py-1"
                      >
                        <Text
                          className="shrink font-sans text-xs text-foreground"
                          numberOfLines={1}
                        >
                          {attachment.name}
                        </Text>
                        {uploading ? (
                          <Text className="shrink-0 font-sans text-3xs text-foreground-muted">
                            Uploading…
                          </Text>
                        ) : uploadFailed ? (
                          !interactionDisabled ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={`Retry uploading ${attachment.name}`}
                              onPress={() =>
                                retryComposerAttachmentUpload(props.environmentId, attachment.id)
                              }
                              className="shrink-0 rounded-full px-1 py-0.5 active:opacity-70"
                            >
                              <Text className="font-weave-medium text-3xs text-danger-foreground">
                                Retry
                              </Text>
                            </Pressable>
                          ) : (
                            <Text className="shrink-0 font-sans text-3xs text-danger-foreground">
                              Upload failed
                            </Text>
                          )
                        ) : null}
                        {!interactionDisabled ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Remove ${attachment.name}`}
                            onPress={() =>
                              props.onRemoveAttachment(
                                pendingUserInput.requestId,
                                question.id,
                                attachment.id,
                              )
                            }
                            className="min-h-6 min-w-6 shrink-0 items-center justify-center rounded-full active:opacity-70"
                          >
                            <SymbolView
                              name="xmark"
                              size={11}
                              tintColorClassName="accent-icon-muted"
                              type="monochrome"
                            />
                          </Pressable>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}
            {question.allowCustomAnswer !== false ? (
              <TextInput
                accessibilityLabel={`Custom answer for ${question.header}`}
                placeholder="Type an answer…"
                value={draft?.customAnswer ?? ""}
                editable={!interactionDisabled}
                multiline
                className="min-h-11 rounded-2xl border border-input-border bg-input px-3 py-2 font-sans text-sm text-foreground"
                onChangeText={(value) =>
                  props.onChangeCustomAnswer(pendingUserInput.requestId, question.id, value)
                }
                {...form.field}
              />
            ) : null}
          </View>
        );
      })}

      <View className="flex-row flex-wrap items-center gap-2" {...form.actions}>
        <Button
          label="Submit answers"
          tone={props.answers ? "primary" : "secondary"}
          size="compact"
          disabled={interactionDisabled || props.answers === null}
          onPress={() => void props.onSubmit()}
        />
        {pendingUserInput.dismissible ? (
          <Button
            label="Dismiss without answering"
            tone="text"
            size="compact"
            disabled={!canOperateThread || isResponding}
            onPress={() => void props.onDismiss()}
          />
        ) : null}
      </View>

      {!canOperateThread ? (
        <Text className="font-sans text-xs text-foreground-muted">
          This connection cannot submit answers.
        </Text>
      ) : null}
    </View>
  );
}

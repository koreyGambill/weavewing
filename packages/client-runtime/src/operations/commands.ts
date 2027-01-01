import { remapComposerContextAttachments } from "@weave/shared/composerContextReferences";
import {
  type ThreadLinkedPullRequest,
  type OrchestrationV2MessageDispatchCommand,
  type TurnOrigin,
  type XwingEnvironmentId,
  CommandId,
  CheckpointId,
  CheckpointScopeId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2CheckpointUnavailableError,
  WS_METHODS,
  type ChatAttachment,
  type EnvironmentId,
  type GroupId,
  type GroupThreadSource,
  MessageId,
  type ModelSelection,
  type NodeId,
  type OrchestrationV2Command,
  type OrchestrationV2ContextCarry,
  type OrchestrationV2CreationSource,
  type OrchestrationV2ForkHistoryPolicy,
  type OrchestrationV2MergeBackScope,
  type PlanId,
  type ProfileId,
  type ProjectId,
  type ProjectIconOverride,
  type ProjectScript,
  type ProviderApprovalDecision,
  type ProviderInteractionMode,
  type ProviderUserInputAnswers,
  type RunId,
  type SideChatAnchor,
  type RuntimeMode,
  type RuntimeRequestId,
  type ThreadId,
  type ThreadEnvMode,
  type UploadChatAttachment,
} from "@weave/contracts";
import { derivePendingBackgroundWork } from "@weave/shared/orchestrationV2PendingBackgroundWork";
import { visibleThreadPullRequests } from "@weave/shared/threadPullRequests";
import type * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import {
  EnvironmentRpcUnavailableError,
  getInitialServerConfig,
  isRpcClientError,
  request,
  requestGuarded,
} from "../rpc/client.ts";
import { ConnectionBlockedError } from "../connection/model.ts";

interface CommandMetadata {
  readonly commandId?: CommandId;
  readonly createdAt?: string;
  readonly creationSource?: OrchestrationV2CreationSource;
}

export interface CreateProjectInput extends CommandMetadata {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly createWorkspaceRootIfMissing?: boolean;
  readonly defaultModelSelection?: ModelSelection | null;
  readonly scripts?: ReadonlyArray<ProjectScript>;
}

export interface UpdateProjectInput extends CommandMetadata {
  readonly projectId: ProjectId;
  readonly title?: string;
  readonly workspaceRoot?: string;
  readonly defaultModelSelection?: ModelSelection | null;
  readonly autoPull?: boolean;
  readonly projectIcon?: ProjectIconOverride | null;
  readonly faviconPath?: string | null;
  readonly defaultThreadEnvMode?: ThreadEnvMode | null;
  readonly scripts?: ReadonlyArray<ProjectScript>;
  readonly pinned?: boolean;
  readonly archived?: boolean;
}

export interface DeleteProjectInput extends CommandMetadata {
  readonly projectId: ProjectId;
  readonly force?: boolean;
  /** Erase the messages too. Only after a question that said so, with what its preview returned. */
  readonly erase?: { readonly confirmed: string };
}

export interface ThreadCommandInput extends CommandMetadata {
  readonly threadId: ThreadId;
}

export interface DeleteThreadInput extends ThreadCommandInput {
  /** The server deletes only a thread with no runs and no messages. */
  readonly onlyIfUnused?: boolean;
  /** Erase the messages too. Only after a question that said so. */
  readonly erase?: { readonly confirmed: string };
}
export type ArchiveThreadInput = ThreadCommandInput;
export type UnarchiveThreadInput = ThreadCommandInput;
export type SettleThreadInput = ThreadCommandInput;

export interface UnsettleThreadInput extends ThreadCommandInput {
  readonly reason: "user";
  readonly restoreUnsettledAt?: string | null;
}

export interface PinThreadInput extends ThreadCommandInput {
  readonly orderKey?: string;
}
export type UnpinThreadInput = ThreadCommandInput;

export interface ReorderPinnedThreadInput extends ThreadCommandInput {
  readonly orderKey: string;
}

export interface ReorderActiveThreadInput extends ThreadCommandInput {
  readonly orderKey: string;
}

export interface SetThreadTagInput extends ThreadCommandInput {
  readonly tag: string;
  readonly tagged: boolean;
}

export interface SetThreadSidebarGroupInput extends ThreadCommandInput {
  readonly group: string | null;
}

export interface SnoozeThreadInput extends ThreadCommandInput {
  readonly snoozedUntil: string;
}

export interface UnsnoozeThreadInput extends ThreadCommandInput {
  readonly reason: "user";
}

export interface VisitThreadInput extends ThreadCommandInput {
  readonly visitedAt: string;
  /** Counts toward search frecency; `searchQuery` is the palette query that picked it. */
  readonly opened?: boolean;
  readonly searchQuery?: string;
}

export type MarkThreadUnreadInput = ThreadCommandInput;

export interface SetThreadCompactionOverrideInput extends ThreadCommandInput {
  readonly compactionOverride: import("@weave/contracts").ThreadCompactionOverrideUpdate;
}

export interface UpdateThreadMetadataInput extends ThreadCommandInput {
  readonly limitRecovery?: import("@weave/contracts").OrchestrationV2LimitRecoveryUpdate | null;
  readonly title?: string;
  readonly glyphSeed?: number;
  readonly modelSelection?: ModelSelection;
  readonly branch?: string | null;
  readonly worktreePath?: string | null;
  readonly regenerateTitle?: boolean;
  readonly linkedPullRequest?: ThreadLinkedPullRequest | null;
  readonly expectedEmpty?: boolean;
}

export interface SetThreadRuntimeModeInput extends ThreadCommandInput {
  readonly runtimeMode: RuntimeMode;
  readonly onlyIfUnused?: boolean;
}

export interface SetThreadInteractionModeInput extends ThreadCommandInput {
  readonly interactionMode: ProviderInteractionMode;
}

interface StartThreadBootstrap {
  readonly createThread?: {
    readonly projectId: ProjectId;
    /** The profile open in the client. Absent means the first one. */
    readonly homeProfileId?: ProfileId;
    readonly groupSource?: GroupThreadSource;
    readonly title: string;
    readonly modelSelection: ModelSelection;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
    readonly branch: string | null;
    readonly worktreePath: string | null;
    /** Launch in this Xwing environment's checkout, which the server resolves. */
    readonly xwingEnvironmentId?: XwingEnvironmentId;
    readonly createdAt: string;
  };
  readonly prepareWorktree?: {
    readonly requireWorktree?: boolean;
    readonly projectCwd: string;
    readonly baseBranch: string;
    readonly branch?: string;
    readonly startFromOrigin?: boolean;
  };
  readonly runSetupScript?: boolean;
}

export interface StartThreadTurnInput extends ThreadCommandInput {
  readonly expectedEnvironmentId?: EnvironmentId;
  readonly manualContinuationOfRunId?: RunId;
  readonly message: {
    readonly origin: TurnOrigin;
    readonly messageId: MessageId;
    readonly role: "user";
    readonly text: string;
    readonly attachments: ReadonlyArray<ChatAttachment | UploadChatAttachment>;
    readonly context?: import("@weave/contracts").OrchestrationMessageContext;
    readonly idleCompaction?: import("@weave/contracts").OrchestrationV2IdleCompaction;
  };
  readonly modelSelection?: ModelSelection;
  readonly titleSeed?: string;
  readonly runtimeMode: RuntimeMode;
  /** An access level the user changed for an existing thread; the send applies it first. */
  readonly runtimeModeChange?: RuntimeMode;
  /** When set alongside `runtimeModeChange`, refuses if another client already changed the thread from this mode. */
  readonly expectedRuntimeMode?: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly bootstrap?: StartThreadBootstrap;
  readonly sourceProposedPlan?: { readonly threadId: ThreadId; readonly planId: PlanId };
  readonly dispatchMode?: "auto" | "queue" | "steer" | "restart" | "start";
  /** Start a new provider session; needs the server's `freshContext` capability. */
  readonly freshContext?: boolean;
  /**
   * What a provider switch carries, the whole conversation when absent; sent only when the server
   * can honor it. Servers carry messages first for a send without one.
   */
  readonly contextCarry?: OrchestrationV2ContextCarry;
  /** Include a server snapshot from the side-chat tree on this send only. */
  readonly refreshSideChatContext?: boolean;
  /** Defaults to true. Callers with their own retry queue opt out so a dead socket fails fast. */
  readonly resendAfterSocketLoss?: boolean;
}

export interface InterruptThreadTurnInput extends ThreadCommandInput {
  readonly runId?: RunId;
  readonly subagentId?: NodeId;
  readonly turnId?: string;
}

export interface RespondToThreadApprovalInput extends ThreadCommandInput {
  readonly requestId: RuntimeRequestId;
  readonly decision: ProviderApprovalDecision;
  readonly feedback?: string;
  readonly repeat?: boolean;
}

export interface RespondToThreadUserInputInput extends ThreadCommandInput {
  readonly requestId: RuntimeRequestId;
  readonly answers: ProviderUserInputAnswers;
  readonly attachmentsByQuestionId?: import("@weave/contracts").UserInputAttachments;
}

export interface DismissThreadUserInputInput extends ThreadCommandInput {
  readonly requestId: RuntimeRequestId;
}

export interface RevertThreadCheckpointInput extends ThreadCommandInput {
  readonly restoreFiles?: boolean;
  readonly checkpointId?: string;
  readonly scopeId?: string;
  readonly turnCount?: number;
}

export type StopThreadSessionInput = ThreadCommandInput;

export interface ForkThreadFromRunInput extends CommandMetadata {
  readonly sourceThreadId: ThreadId;
  readonly targetThreadId: ThreadId;
  readonly runId: RunId;
  /** The initiative the user is working in, which the fork joins. */
  readonly initiativeId?: GroupId;
  readonly title?: string;
  readonly forkHistoryPolicy?: OrchestrationV2ForkHistoryPolicy;
}

export interface ForkSideChatInput extends CommandMetadata {
  readonly sourceThreadId: ThreadId;
  readonly targetThreadId: ThreadId;
  readonly title?: string;
  readonly anchor?: SideChatAnchor;
  readonly forkHistoryPolicy?: OrchestrationV2ForkHistoryPolicy;
}

export interface MergeThreadBackInput extends CommandMetadata {
  readonly sourceThreadId: ThreadId;
  readonly targetThreadId: ThreadId;
  /** The source's newest finished turn when the user asked; later turns stay out. */
  readonly runId: RunId;
  readonly scope?: OrchestrationV2MergeBackScope;
}

interface QueuedMessageVersionInput {
  /** When the message shown to the user was last edited; the server refuses a newer edit. */
  readonly expectedMessageUpdatedAt?: DateTime.Utc | undefined;
}

export interface ResumeThreadQueueInput extends ThreadCommandInput, QueuedMessageVersionInput {
  readonly runId?: RunId;
}

export interface PromoteQueuedRunInput extends ThreadCommandInput, QueuedMessageVersionInput {
  readonly queuedRunId: RunId;
  readonly targetRunId: RunId;
}

export interface CancelQueuedRunInput extends ThreadCommandInput, QueuedMessageVersionInput {
  readonly runId: RunId;
}

export interface RetryWorkspacePreparationInput extends ThreadCommandInput {
  readonly runId: RunId;
}

export interface EditQueuedRunInput extends ThreadCommandInput {
  readonly runId: RunId;
  readonly text: string;
  /**
   * Full replacement attachment list for the queued message. Omitted =
   * text-only edit that leaves attachments untouched.
   */
  readonly edit?: {
    readonly messageId: MessageId;
    readonly attachments: ReadonlyArray<ChatAttachment | UploadChatAttachment>;
    readonly context?: import("@weave/contracts").OrchestrationMessageContext;
  };
}

const allocateCommandId = Effect.fn("EnvironmentCommands.allocateCommandId")(function* (
  input: CommandMetadata,
) {
  if (input.commandId !== undefined) return input.commandId;
  const random = yield* SecureRandom.SecureRandom;
  return CommandId.make(yield* random.uuidV4());
});

const dispatch = (command: OrchestrationV2Command) =>
  request(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, command);

// The socket can close after the server accepted the frame but before it answered.
// The server replays an accepted commandId from its receipt, so the same command
// waits out reconnect backoff until the supervisor stops trying. The resend cap
// stops a frame that kills the socket from looping.
const MAX_LOST_TRANSPORT_RESENDS = 2;

// A live socket can still carry a command the host never answers; the heartbeat
// alone would leave the send pending forever.
const MESSAGE_DISPATCH_TIMEOUT = "60 seconds";

const dispatchMessage = Effect.fn("EnvironmentCommands.dispatchMessage")(function* (
  command: Extract<OrchestrationV2Command, { type: "message.dispatch" }>,
  resendAfterSocketLoss: boolean,
) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const attempt = dispatch(command).pipe(
    Effect.timeoutOrElse({
      duration: MESSAGE_DISPATCH_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new EnvironmentRpcUnavailableError({
            environmentId: supervisor.target.environmentId,
            message: `${supervisor.target.label} did not confirm the message within 60 seconds.`,
          }),
        ),
    }),
  );
  if (!resendAfterSocketLoss) return yield* attempt;
  for (let resends = 0; ; resends += 1) {
    const attemptSession = yield* SubscriptionRef.get(supervisor.session);
    const exit = yield* Effect.exit(attempt);
    if (Exit.isSuccess(exit)) return exit.value;
    // Closing the session interrupts the request, which can beat the protocol error.
    const lostTransport =
      Cause.hasInterruptsOnly(exit.cause) ||
      exit.cause.reasons.some((reason) => reason._tag === "Fail" && isRpcClientError(reason.error));
    if (!lostTransport || resends >= MAX_LOST_TRANSPORT_RESENDS) return yield* exit;
    const replacement = yield* Effect.raceFirst(
      SubscriptionRef.changes(supervisor.session).pipe(
        Stream.filter(
          (session) =>
            Option.isSome(session) &&
            !(Option.isSome(attemptSession) && session.value === attemptSession.value),
        ),
        Stream.runHead,
      ),
      SubscriptionRef.changes(supervisor.state).pipe(
        Stream.filter((state) => state.phase === "available" || state.phase === "blocked"),
        Stream.runHead,
        Effect.as(Option.none()),
      ),
    );
    if (Option.isNone(replacement)) return yield* exit;
  }
});

const getProjection = (threadId: ThreadId) =>
  request(ORCHESTRATION_V2_WS_METHODS.getThreadProjection, { threadId });

const persistAttachments = Effect.fn("EnvironmentCommands.persistAttachments")(function* (
  threadId: ThreadId,
  messageId: MessageId,
  attachments: ReadonlyArray<ChatAttachment | UploadChatAttachment>,
) {
  const stored = attachments.filter(
    (attachment): attachment is ChatAttachment => !("dataUrl" in attachment),
  );
  const uploads = attachments.filter(
    (attachment): attachment is UploadChatAttachment => "dataUrl" in attachment,
  );
  if (uploads.length === 0) return stored;
  const result = yield* request(WS_METHODS.assetsPersistChatAttachments, {
    threadId,
    messageId,
    attachments: uploads,
  });
  if (stored.length === 0) return result.attachments;
  const byUpload = new Map(
    uploads.map((attachment, index) => [attachment, result.attachments[index]]),
  );
  return attachments.flatMap((attachment) => {
    if (!("dataUrl" in attachment)) return [attachment];
    const persisted = byUpload.get(attachment);
    return persisted === undefined ? [] : [persisted];
  });
});

const mutateProject = Effect.fn("EnvironmentCommands.mutateProject")(function* (
  mutation:
    | {
        readonly type: "project.create";
        readonly commandId: CommandId;
        readonly projectId: ProjectId;
        readonly title: string;
        readonly workspaceRoot: string;
        readonly createWorkspaceRootIfMissing?: boolean;
        readonly defaultModelSelection?: ModelSelection | null;
        readonly scripts?: ReadonlyArray<ProjectScript>;
      }
    | {
        readonly type: "project.update";
        readonly commandId: CommandId;
        readonly projectId: ProjectId;
        readonly title?: string;
        readonly workspaceRoot?: string;
        readonly defaultModelSelection?: ModelSelection | null;
        readonly scripts?: ReadonlyArray<ProjectScript>;
      }
    | {
        readonly type: "project.delete";
        readonly commandId: CommandId;
        readonly projectId: ProjectId;
        readonly force?: boolean;
        readonly erase?: { readonly confirmed: string };
      },
) {
  return yield* request(WS_METHODS.projectsMutate, mutation);
});

export const createProject = Effect.fn("EnvironmentCommands.createProject")(function* (
  input: CreateProjectInput,
) {
  return yield* mutateProject({
    type: "project.create",
    commandId: yield* allocateCommandId(input),
    projectId: input.projectId,
    title: input.title,
    workspaceRoot: input.workspaceRoot,
    ...(input.createWorkspaceRootIfMissing === undefined
      ? {}
      : { createWorkspaceRootIfMissing: input.createWorkspaceRootIfMissing }),
    ...(input.defaultModelSelection === undefined
      ? {}
      : { defaultModelSelection: input.defaultModelSelection }),
    ...(input.scripts === undefined ? {} : { scripts: input.scripts }),
  });
});

export const updateProject = Effect.fn("EnvironmentCommands.updateProject")(function* (
  input: UpdateProjectInput,
) {
  return yield* mutateProject({
    type: "project.update",
    commandId: yield* allocateCommandId(input),
    projectId: input.projectId,
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.workspaceRoot === undefined ? {} : { workspaceRoot: input.workspaceRoot }),
    ...(input.defaultModelSelection === undefined
      ? {}
      : { defaultModelSelection: input.defaultModelSelection }),
    ...(input.autoPull === undefined ? {} : { autoPull: input.autoPull }),
    ...(input.projectIcon === undefined ? {} : { projectIcon: input.projectIcon }),
    ...(input.faviconPath === undefined ? {} : { faviconPath: input.faviconPath }),
    ...(input.defaultThreadEnvMode === undefined
      ? {}
      : { defaultThreadEnvMode: input.defaultThreadEnvMode }),
    ...(input.scripts === undefined ? {} : { scripts: input.scripts }),
    ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
    ...(input.archived === undefined ? {} : { archived: input.archived }),
  });
});

export const deleteProject = Effect.fn("EnvironmentCommands.deleteProject")(function* (
  input: DeleteProjectInput,
) {
  return yield* mutateProject({
    type: "project.delete",
    commandId: yield* allocateCommandId(input),
    projectId: input.projectId,
    ...(input.force === undefined ? {} : { force: input.force }),
    ...(input.erase === undefined ? {} : { erase: input.erase }),
  });
});

function simpleThreadCommand(
  type: "thread.archive" | "thread.unarchive" | "thread.settle" | "thread.pin" | "thread.unpin",
  input: ThreadCommandInput,
) {
  return allocateCommandId(input).pipe(
    Effect.flatMap((commandId) => dispatch({ type, commandId, threadId: input.threadId })),
  );
}

export const deleteThread = Effect.fn("EnvironmentCommands.deleteThread")(function* (
  input: DeleteThreadInput,
) {
  return yield* dispatch({
    type: "thread.delete",
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    ...(input.onlyIfUnused === undefined ? {} : { onlyIfUnused: input.onlyIfUnused }),
    ...(input.erase === undefined ? {} : { erase: input.erase }),
  });
});

/**
 * Every client send names its carry, so a send that shows no chooser still carries what the chooser
 * shows by default. Servers ignore it when the send switches nothing.
 */
function sentContextCarry(
  config: {
    readonly environment: {
      readonly capabilities: {
        readonly contextCarry?: boolean;
        readonly contextCarryMoves?: boolean;
        readonly contextCarrySummary?: boolean;
      };
    };
  },
  chosen: OrchestrationV2ContextCarry | undefined,
): {
  readonly contextCarry?: OrchestrationV2ContextCarry;
  readonly contextCarryExplicit?: true;
} {
  if (config.environment.capabilities.contextCarry !== true) return {};
  const contextCarry: OrchestrationV2ContextCarry =
    chosen?.mode === "summary" && config.environment.capabilities.contextCarrySummary !== true
      ? { mode: "whole" }
      : (chosen ?? { mode: "whole" });
  return {
    contextCarry,
    ...(config.environment.capabilities.contextCarryMoves === true && chosen !== undefined
      ? { contextCarryExplicit: true as const }
      : {}),
  };
}
export const archiveThread = Effect.fn("EnvironmentCommands.archiveThread")(function* (
  input: ArchiveThreadInput,
) {
  return yield* simpleThreadCommand("thread.archive", input);
});

export const unarchiveThread = Effect.fn("EnvironmentCommands.unarchiveThread")(function* (
  input: UnarchiveThreadInput,
) {
  return yield* simpleThreadCommand("thread.unarchive", input);
});

export const settleThread = Effect.fn("EnvironmentCommands.settleThread")(function* (
  input: SettleThreadInput,
) {
  return yield* simpleThreadCommand("thread.settle", input);
});

export const pinThread = Effect.fn("EnvironmentCommands.pinThread")(function* (
  input: PinThreadInput,
) {
  const commandId = yield* allocateCommandId(input);
  return yield* dispatch({
    type: "thread.pin",
    commandId,
    threadId: input.threadId,
    ...(input.orderKey === undefined ? {} : { orderKey: input.orderKey }),
  });
});

export interface SetThreadAutoSettleInput extends ThreadCommandInput {
  readonly enabled: boolean;
}
export const setThreadAutoSettle = Effect.fn("EnvironmentCommands.setThreadAutoSettle")(function* (
  input: SetThreadAutoSettleInput,
) {
  return yield* dispatch({
    type: "thread.auto-settle.set",
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    enabled: input.enabled,
  });
});

export const reorderPinnedThread = Effect.fn("EnvironmentCommands.reorderPinnedThread")(function* (
  input: ReorderPinnedThreadInput,
) {
  const commandId = yield* allocateCommandId(input);
  return yield* dispatch({
    type: "thread.pin.reorder",
    commandId,
    threadId: input.threadId,
    orderKey: input.orderKey,
  });
});

export const reorderActiveThread = Effect.fn("EnvironmentCommands.reorderActiveThread")(function* (
  input: ReorderActiveThreadInput,
) {
  return yield* dispatch({
    type: "thread.active.reorder",
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    orderKey: input.orderKey,
  });
});

export const setThreadTag = Effect.fn("EnvironmentCommands.setThreadTag")(function* (
  input: SetThreadTagInput,
) {
  return yield* dispatch({
    type: "thread.tag.set",
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    tag: input.tag,
    tagged: input.tagged,
  });
});

export const setThreadSidebarGroup = Effect.fn("EnvironmentCommands.setThreadSidebarGroup")(
  function* (input: SetThreadSidebarGroupInput) {
    return yield* dispatch({
      type: "thread.sidebar-group.set",
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      group: input.group,
    });
  },
);

export const unpinThread = Effect.fn("EnvironmentCommands.unpinThread")(function* (
  input: UnpinThreadInput,
) {
  return yield* simpleThreadCommand("thread.unpin", input);
});

export const unsettleThread = Effect.fn("EnvironmentCommands.unsettleThread")(function* (
  input: UnsettleThreadInput,
) {
  return yield* dispatch({
    type: "thread.unsettle",
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    reason: input.reason,
    ...(input.restoreUnsettledAt === undefined
      ? {}
      : { restoreUnsettledAt: input.restoreUnsettledAt }),
  });
});

export const snoozeThread = Effect.fn("EnvironmentCommands.snoozeThread")(function* (
  input: SnoozeThreadInput,
) {
  return yield* dispatch({
    type: "thread.snooze",
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    snoozedUntil: input.snoozedUntil,
  });
});

export const unsnoozeThread = Effect.fn("EnvironmentCommands.unsnoozeThread")(function* (
  input: UnsnoozeThreadInput,
) {
  return yield* dispatch({
    type: "thread.unsnooze",
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    reason: input.reason,
  });
});

export const visitThread = Effect.fn("EnvironmentCommands.visitThread")(function* (
  input: VisitThreadInput,
) {
  return yield* dispatch({
    type: "thread.visit",
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    visitedAt: input.visitedAt,
    ...(input.opened ? { opened: true } : {}),
    ...(input.searchQuery ? { searchQuery: input.searchQuery } : {}),
  });
});

export const markThreadUnread = Effect.fn("EnvironmentCommands.markThreadUnread")(function* (
  input: MarkThreadUnreadInput,
) {
  return yield* dispatch({
    type: "thread.mark-unread",
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
  });
});

export const setThreadCompactionOverride = Effect.fn(
  "EnvironmentCommands.setThreadCompactionOverride",
)(function* (input: SetThreadCompactionOverrideInput) {
  return yield* requestGuarded(WS_METHODS.threadSetCompactionOverride, {
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    compactionOverride: input.compactionOverride,
  });
});

export const updateThreadMetadata = Effect.fn("EnvironmentCommands.updateThreadMetadata")(
  function* (input: UpdateThreadMetadataInput) {
    const commandId = yield* allocateCommandId(input);
    let result = null;
    if (
      input.title !== undefined ||
      input.glyphSeed !== undefined ||
      input.branch !== undefined ||
      input.worktreePath !== undefined ||
      input.regenerateTitle !== undefined ||
      input.linkedPullRequest !== undefined ||
      input.limitRecovery !== undefined
    ) {
      result = yield* dispatch({
        type: "thread.metadata.update",
        ...(input.limitRecovery === undefined ? {} : { limitRecovery: input.limitRecovery }),
        commandId,
        threadId: input.threadId,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.glyphSeed === undefined ? {} : { glyphSeed: input.glyphSeed }),
        ...(input.branch === undefined ? {} : { branch: input.branch }),
        ...(input.worktreePath === undefined ? {} : { worktreePath: input.worktreePath }),
        ...(input.expectedEmpty === true ? { expectedEmpty: true } : {}),
        ...(input.regenerateTitle === undefined ? {} : { regenerateTitle: input.regenerateTitle }),
        ...(input.linkedPullRequest === undefined
          ? {}
          : { linkedPullRequest: input.linkedPullRequest }),
      });
    }
    if (input.modelSelection !== undefined) {
      result = yield* dispatch({
        type: "thread.model-selection.set",
        commandId: result === null ? commandId : CommandId.make(`${commandId}:model-selection`),
        threadId: input.threadId,
        modelSelection: input.modelSelection,
      });
    }
    return result ?? { sequence: 0 };
  },
);

export const setThreadRuntimeMode = Effect.fn("EnvironmentCommands.setThreadRuntimeMode")(
  function* (input: SetThreadRuntimeModeInput) {
    return yield* dispatch({
      type: "thread.runtime-mode.set",
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      runtimeMode: input.runtimeMode,
      ...(input.onlyIfUnused === undefined ? {} : { onlyIfUnused: input.onlyIfUnused }),
    });
  },
);

/** Sets the runtime mode, restarting a running turn under it. */
export const applyThreadRuntimeMode = Effect.fn("EnvironmentCommands.applyThreadRuntimeMode")(
  function* (input: SetThreadRuntimeModeInput) {
    const config = yield* getInitialServerConfig();
    if (config.environment.capabilities.runtimeModeApply !== true) {
      return yield* new ConnectionBlockedError({
        reason: "configuration",
        detail:
          "This server does not support applying access-level changes yet. Update the server or keep the current access level.",
      });
    }
    return yield* dispatch({
      type: "thread.runtime-mode.apply",
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      runtimeMode: input.runtimeMode,
    });
  },
);

export const setThreadInteractionMode = Effect.fn("EnvironmentCommands.setThreadInteractionMode")(
  function* (input: SetThreadInteractionModeInput) {
    return yield* dispatch({
      type: "thread.interaction-mode.set",
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      interactionMode: input.interactionMode,
    });
  },
);

/** Checks a send against the server and stores its uploads, as a dispatch or preview sends it. */
const prepareTurnSend = Effect.fn("EnvironmentCommands.prepareTurnSend")(function* (
  input: StartThreadTurnInput,
) {
  if (input.refreshSideChatContext && input.bootstrap?.createThread !== undefined) {
    return yield* new ConnectionBlockedError({
      reason: "configuration",
      detail: "Send from an existing chat to include its newest context.",
    });
  }
  const config = yield* getInitialServerConfig();
  if (
    input.expectedEnvironmentId !== undefined &&
    config.environment.environmentId !== input.expectedEnvironmentId
  ) {
    return yield* new ConnectionBlockedError({
      reason: "configuration",
      detail: "Connected to a different environment. Message was not sent.",
    });
  }
  if (
    input.refreshSideChatContext &&
    config.environment.capabilities.sideChatContextRefresh !== true
  ) {
    return yield* new ConnectionBlockedError({
      reason: "configuration",
      detail: "This server does not support refreshing side-chat context.",
    });
  }
  if (
    input.runtimeModeChange !== undefined &&
    config.environment.capabilities.runtimeModeApply !== true
  ) {
    return yield* new ConnectionBlockedError({
      reason: "configuration",
      detail:
        "This server does not support changing the access level with a message. Update the server or keep the current access level.",
    });
  }
  const carryFields = sentContextCarry(config, input.contextCarry);
  const commandId = yield* allocateCommandId(input);
  const attachments = yield* persistAttachments(
    input.threadId,
    input.message.messageId,
    input.message.attachments,
  );
  const context = remapComposerContextAttachments(
    input.message.context,
    input.message.attachments,
    attachments,
  );
  const origin = (
    input.manualContinuationOfRunId !== undefined
      ? { kind: "system", event: "manual continuation" }
      : input.message.idleCompaction !== undefined
        ? { kind: "system", event: "idle compaction" }
        : input.message.origin
  ) satisfies TurnOrigin;
  return { config, commandId, attachments, context, origin, carryFields };
});

/**
 * The message.dispatch a send on an existing thread would make, built exactly as
 * `startThreadTurn` builds it, so a provider-switch preview and its approved send name the same
 * text, uploads, carry and target.
 */
export const prepareThreadTurnCommand = Effect.fn("EnvironmentCommands.prepareThreadTurnCommand")(
  function* (input: StartThreadTurnInput) {
    if (input.bootstrap !== undefined) {
      return yield* new ConnectionBlockedError({
        reason: "configuration",
        detail: "Only a send on an existing thread can switch providers.",
      });
    }
    return messageDispatchCommand(input, yield* prepareTurnSend(input));
  },
);

export const startThreadTurn = Effect.fn("EnvironmentCommands.startThreadTurn")(function* (
  input: StartThreadTurnInput,
) {
  const { commandId, attachments, context, origin, carryFields } = yield* prepareTurnSend(input);
  const bootstrap = input.bootstrap?.createThread;
  const prepareWorktree = input.bootstrap?.prepareWorktree;
  if (bootstrap !== undefined || prepareWorktree !== undefined) {
    const existingProjection =
      bootstrap === undefined ? yield* getProjection(input.threadId) : null;
    const thread = bootstrap ?? existingProjection!.thread;
    const workspaceStrategy =
      prepareWorktree !== undefined
        ? {
            type: "worktree" as const,
            baseRef: prepareWorktree.baseBranch,
            ...(prepareWorktree.branch === undefined ? {} : { branch: prepareWorktree.branch }),
            ...(prepareWorktree.startFromOrigin === undefined
              ? {}
              : { startFromOrigin: prepareWorktree.startFromOrigin }),
          }
        : bootstrap?.xwingEnvironmentId !== undefined
          ? {
              type: "xwing_environment" as const,
              xwingEnvironmentId: bootstrap.xwingEnvironmentId,
            }
          : bootstrap?.worktreePath
            ? {
                type: "existing_worktree" as const,
                worktreePath: bootstrap.worktreePath,
                ...(bootstrap.branch === null ? {} : { branch: bootstrap.branch }),
              }
            : {
                type: "root" as const,
                ...(bootstrap?.branch === null || bootstrap?.branch === undefined
                  ? {}
                  : { branch: bootstrap.branch }),
              };
    return yield* request(ORCHESTRATION_V2_WS_METHODS.launchThread, {
      commandId,
      creationSource: input.creationSource ?? "web",
      threadId: input.threadId,
      ...(bootstrap === undefined ? { reuseExistingThread: true } : {}),
      projectId: thread.projectId,
      ...(bootstrap?.homeProfileId === undefined ? {} : { homeProfileId: bootstrap.homeProfileId }),
      ...(bootstrap?.groupSource === undefined ? {} : { groupSource: bootstrap.groupSource }),
      title: input.titleSeed ?? thread.title,
      generateTitle: input.titleSeed !== undefined,
      modelSelection: input.modelSelection ?? thread.modelSelection,
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      workspaceStrategy,
      initialMessage: {
        origin,
        messageId: input.message.messageId,
        text: input.message.text,
        ...(context ? { context } : {}),
        ...(input.refreshSideChatContext ? { refreshSideChatContext: true } : {}),
        attachments,
      },
    });
  }

  return yield* dispatchMessage(
    messageDispatchCommand(input, { commandId, attachments, context, origin, carryFields }),
    input.resendAfterSocketLoss ?? true,
  );
});

/** The message.dispatch a send on an existing thread makes, for its dispatch or its preview. */
function messageDispatchCommand(
  input: StartThreadTurnInput,
  prepared: {
    readonly commandId: CommandId;
    readonly attachments: ReadonlyArray<ChatAttachment>;
    readonly context: import("@weave/contracts").OrchestrationMessageContext | undefined;
    readonly origin: TurnOrigin;
    readonly carryFields: ReturnType<typeof sentContextCarry>;
  },
): OrchestrationV2MessageDispatchCommand {
  const { commandId, attachments, context, origin, carryFields } = prepared;
  const requestedMode = input.dispatchMode ?? "auto";
  if (requestedMode === "start") {
    return {
      type: "message.dispatch",
      origin,
      commandId,
      createdBy: "user",
      creationSource: input.creationSource ?? "web",
      threadId: input.threadId,
      messageId: input.message.messageId,
      ...(input.manualContinuationOfRunId === undefined
        ? {}
        : { manualContinuationOfRunId: input.manualContinuationOfRunId }),
      text: input.message.text,
      ...(context ? { context } : {}),
      ...(input.message.idleCompaction === undefined
        ? {}
        : { idleCompaction: input.message.idleCompaction }),
      attachments,
      ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
      ...(input.sourceProposedPlan === undefined
        ? {}
        : { sourcePlanRef: input.sourceProposedPlan }),
      ...(input.freshContext ? { freshContext: true } : {}),
      ...carryFields,
      ...(input.refreshSideChatContext ? { refreshSideChatContext: true } : {}),
      ...(input.runtimeModeChange === undefined ? {} : { runtimeMode: input.runtimeModeChange }),
      ...(input.expectedRuntimeMode === undefined
        ? {}
        : { expectedRuntimeMode: input.expectedRuntimeMode }),
      dispatchMode: { type: "start_immediately" },
    };
  }

  const dispatchMode =
    requestedMode === "queue"
      ? ({ type: "queue_after_active" } as const)
      : ({ type: "start_immediately" } as const);
  return {
    type: "message.dispatch",
    origin,
    commandId,
    createdBy: "user",
    creationSource: input.creationSource ?? "web",
    threadId: input.threadId,
    messageId: input.message.messageId,
    text: input.message.text,
    ...(context ? { context } : {}),
    ...(input.message.idleCompaction === undefined
      ? {}
      : { idleCompaction: input.message.idleCompaction }),
    attachments,
    ...(input.titleSeed === undefined ? {} : { titleSeed: input.titleSeed }),
    ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
    ...(input.sourceProposedPlan === undefined ? {} : { sourcePlanRef: input.sourceProposedPlan }),
    ...(input.freshContext ? { freshContext: true } : {}),
    ...carryFields,
    ...(input.refreshSideChatContext ? { refreshSideChatContext: true } : {}),
    ...(requestedMode !== "queue" ? { deliveryIntent: requestedMode } : {}),
    ...(input.runtimeModeChange === undefined ? {} : { runtimeMode: input.runtimeModeChange }),
    ...(input.expectedRuntimeMode === undefined
      ? {}
      : { expectedRuntimeMode: input.expectedRuntimeMode }),
    dispatchMode,
  };
}

export const interruptThreadTurn = Effect.fn("EnvironmentCommands.interruptThreadTurn")(function* (
  input: InterruptThreadTurnInput,
) {
  let threadId = input.threadId;
  if (input.subagentId !== undefined) {
    const projection = yield* getProjection(input.threadId);
    const subagent = projection.subagents.find((agent) => agent.id === input.subagentId);
    if (subagent?.origin === "app_owned" && subagent.childThreadId !== null) {
      // The parent ends the task even when its child lost track of it. Older
      // servers reject this for app-owned tasks, so the child stop below still runs.
      if (subagent.runId !== null) {
        yield* dispatch({
          type: "subagent.stop",
          commandId: yield* allocateCommandId({}),
          threadId: input.threadId,
          runId: subagent.runId,
          subagentId: subagent.id,
        }).pipe(Effect.ignore);
      }
      threadId = subagent.childThreadId;
    } else {
      if (subagent?.runId == null) return { sequence: 0 };
      return yield* dispatch({
        type: "subagent.stop",
        commandId: yield* allocateCommandId(input),
        threadId: input.threadId,
        runId: subagent.runId,
        subagentId: subagent.id,
      });
    }
  }
  // A run named by the caller belongs to the parent, not the rerouted child.
  let runId =
    threadId === input.threadId ? (input.runId ?? (input.turnId as RunId | undefined)) : undefined;
  if (runId === undefined) {
    const config = yield* getInitialServerConfig();
    if (config.environment.capabilities.threadStop === true) {
      // A paginated projection can omit commands still running from earlier turns.
      return yield* dispatch({
        type: "thread.stop",
        commandId: yield* allocateCommandId(input),
        threadId,
      });
    }
  }
  if (runId === undefined) {
    const projection = yield* getProjection(threadId);
    runId = projection.runs.findLast(
      (run) =>
        run.status === "preparing" ||
        run.status === "starting" ||
        run.status === "running" ||
        run.status === "waiting",
    )?.id;
    if (runId === undefined) {
      const latestRun = projection.runs.at(-1);
      if (
        derivePendingBackgroundWork({
          latestRun,
          providerThreads: projection.providerThreads,
          turnItems: projection.turnItems,
          activeProviderThreadId: projection.thread.activeProviderThreadId,
          runs: projection.runs,
        }).length > 0
      ) {
        runId = latestRun?.id;
      }
    }
    if (runId === undefined) {
      let result = { sequence: 0 };
      for (const link of visibleThreadPullRequests(projection.thread.pullRequests ?? [])) {
        if (link.watch === undefined) continue;
        result = yield* dispatch({
          type: "thread.pull-request.watch",
          commandId: yield* allocateCommandId(result.sequence === 0 ? input : {}),
          threadId,
          host: link.host,
          repository: link.repository,
          number: link.number,
          watching: false,
        });
      }
      return result;
    }
  }
  if (runId === undefined) return { sequence: 0 };
  return yield* dispatch({
    type: "run.interrupt",
    commandId: yield* allocateCommandId(input),
    threadId,
    runId,
    holdQueue: true,
  });
});

export const respondToThreadApproval = Effect.fn("EnvironmentCommands.respondToThreadApproval")(
  function* (input: RespondToThreadApprovalInput) {
    return yield* dispatch({
      type: "runtime-request.respond",
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      requestId: input.requestId,
      decision: input.decision,
      ...(input.feedback === undefined ? {} : { feedback: input.feedback }),
      ...(input.repeat ? { repeat: true } : {}),
    });
  },
);

export const respondToThreadUserInput = Effect.fn("EnvironmentCommands.respondToThreadUserInput")(
  function* (input: RespondToThreadUserInputInput) {
    return yield* dispatch({
      type: "runtime-request.respond",
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      requestId: input.requestId,
      answers: input.answers,
      ...(input.attachmentsByQuestionId === undefined
        ? {}
        : { attachmentsByQuestionId: input.attachmentsByQuestionId }),
    });
  },
);

export const dismissThreadUserInput = Effect.fn("EnvironmentCommands.dismissThreadUserInput")(
  function* (input: DismissThreadUserInputInput) {
    return yield* dispatch({
      type: "thread.user-input.dismiss",
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      requestId: input.requestId,
    });
  },
);

export const revertThreadCheckpoint = Effect.fn("EnvironmentCommands.revertThreadCheckpoint")(
  function* (input: RevertThreadCheckpointInput) {
    if (input.checkpointId !== undefined && input.scopeId !== undefined) {
      return yield* dispatch({
        type: "checkpoint.rollback",
        ...(input.restoreFiles === undefined ? {} : { restoreFiles: input.restoreFiles }),
        commandId: yield* allocateCommandId(input),
        threadId: input.threadId,
        scopeId: CheckpointScopeId.make(input.scopeId),
        checkpointId: CheckpointId.make(input.checkpointId),
      });
    }
    const projection = yield* getProjection(input.threadId);
    const checkpoint =
      projection.checkpoints.find(
        (candidate) => candidate.id === input.checkpointId && candidate.scopeId === input.scopeId,
      ) ??
      projection.checkpoints.findLast((candidate) =>
        input.turnCount === 0
          ? candidate.ordinalWithinScope === 0 && candidate.appRunOrdinal === null
          : candidate.appRunOrdinal === input.turnCount,
      );
    if (
      checkpoint === undefined ||
      // Missing snapshots support conversation rewind only.
      (checkpoint.status !== "ready" &&
        !(input.restoreFiles === false && checkpoint.status === "missing"))
    ) {
      const target =
        input.checkpointId === undefined
          ? `run ordinal ${input.turnCount ?? "unknown"}`
          : `checkpoint ${input.checkpointId}`;
      return yield* new OrchestrationV2CheckpointUnavailableError({
        threadId: input.threadId,
        target,
      });
    }
    return yield* dispatch({
      type: "checkpoint.rollback",
      ...(input.restoreFiles === undefined ? {} : { restoreFiles: input.restoreFiles }),
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      scopeId: checkpoint.scopeId,
      checkpointId: checkpoint.id,
    });
  },
);

export const stopThreadSession = Effect.fn("EnvironmentCommands.stopThreadSession")(function* (
  input: StopThreadSessionInput,
) {
  const projection = yield* getProjection(input.threadId);
  const commandId = yield* allocateCommandId(input);
  let result = { sequence: 0 };
  for (const session of projection.providerSessions) {
    result = yield* dispatch({
      type: "provider-session.detach",
      commandId: CommandId.make(`${commandId}:detach:${session.id}`),
      threadId: input.threadId,
      providerSessionId: session.id,
      reason: "client-requested",
    });
  }
  return result;
});

export const forkThreadFromRun = Effect.fn("EnvironmentCommands.forkThreadFromRun")(function* (
  input: ForkThreadFromRunInput,
) {
  return yield* dispatch({
    type: "thread.fork",
    commandId: yield* allocateCommandId(input),
    createdBy: "user",
    creationSource: input.creationSource ?? "web",
    sourceThreadId: input.sourceThreadId,
    targetThreadId: input.targetThreadId,
    sourcePoint: { type: "run", runId: input.runId },
    ...(input.initiativeId === undefined ? {} : { initiativeId: input.initiativeId }),
    ...(input.forkHistoryPolicy === undefined
      ? {}
      : { forkHistoryPolicy: input.forkHistoryPolicy }),
    ...(input.title === undefined ? {} : { title: input.title }),
  });
});

/** Forks a hidden side chat from the selected reply, or the latest stable point. */
export const forkSideChat = Effect.fn("EnvironmentCommands.forkSideChat")(function* (
  input: ForkSideChatInput,
) {
  return yield* dispatch({
    type: "thread.fork",
    commandId: yield* allocateCommandId(input),
    createdBy: "user",
    creationSource: input.creationSource ?? "web",
    sourceThreadId: input.sourceThreadId,
    targetThreadId: input.targetThreadId,
    sourcePoint:
      input.anchor === undefined
        ? { type: "latest_stable" }
        : { type: "assistant_selection", anchor: input.anchor },
    sideChat: true,
    ...(input.forkHistoryPolicy === undefined
      ? {}
      : { forkHistoryPolicy: input.forkHistoryPolicy }),
    ...(input.title === undefined ? {} : { title: input.title }),
  });
});

/** Archives the finished conversation, or splits it after a selected reply. */
export const rewindThreadContext = Effect.fn("EnvironmentCommands.rewindThreadContext")(function* (
  input: Omit<ForkThreadFromRunInput, "initiativeId"> & { readonly replyMessageId?: MessageId },
) {
  return yield* dispatch({
    type: "thread.fork",
    commandId: yield* allocateCommandId(input),
    createdBy: "user",
    creationSource: input.creationSource ?? "web",
    sourceThreadId: input.sourceThreadId,
    targetThreadId: input.targetThreadId,
    sourcePoint:
      input.replyMessageId === undefined
        ? { type: "rewind", runId: input.runId }
        : { type: "rewind_to_reply", runId: input.runId, messageId: input.replyMessageId },
    sideChat: true,
    ...(input.title === undefined ? {} : { title: input.title }),
  });
});

export const mergeThreadBack = Effect.fn("EnvironmentCommands.mergeThreadBack")(function* (
  input: MergeThreadBackInput,
) {
  return yield* dispatch({
    type: "thread.merge_back",
    commandId: yield* allocateCommandId(input),
    createdBy: "user",
    creationSource: input.creationSource ?? "web",
    sourceThreadId: input.sourceThreadId,
    targetThreadId: input.targetThreadId,
    sourcePoint: { type: "run", runId: input.runId },
    ...(input.scope === undefined ? {} : { scope: input.scope }),
  });
});

export const resumeThreadQueue = Effect.fn("EnvironmentCommands.resumeThreadQueue")(function* (
  input: ResumeThreadQueueInput,
) {
  return yield* dispatch({
    ...(input.runId === undefined
      ? { type: "queue.resume" as const }
      : {
          type: "queued-run.start" as const,
          runId: input.runId,
          expectedMessageUpdatedAt: input.expectedMessageUpdatedAt,
        }),
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
  });
});

export const promoteQueuedRun = Effect.fn("EnvironmentCommands.promoteQueuedRun")(function* (
  input: PromoteQueuedRunInput,
) {
  return yield* dispatch({
    type: "queued-message.promote-to-steer",
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    queuedRunId: input.queuedRunId,
    targetRunId: input.targetRunId,
    expectedMessageUpdatedAt: input.expectedMessageUpdatedAt,
  });
});

export const cancelQueuedRun = Effect.fn("EnvironmentCommands.cancelQueuedRun")(function* (
  input: CancelQueuedRunInput,
) {
  return yield* dispatch({
    type: "queued-run.cancel",
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    runId: input.runId,
    expectedMessageUpdatedAt: input.expectedMessageUpdatedAt,
  });
});

export const retryWorkspacePreparation = Effect.fn("EnvironmentCommands.retryWorkspacePreparation")(
  function* (input: RetryWorkspacePreparationInput) {
    return yield* dispatch({
      type: "prepared-run.retry",
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      runId: input.runId,
    });
  },
);

export const editQueuedRun = Effect.fn("EnvironmentCommands.editQueuedRun")(function* (
  input: EditQueuedRunInput,
) {
  const attachments =
    input.edit === undefined
      ? undefined
      : yield* persistAttachments(input.threadId, input.edit.messageId, input.edit.attachments);
  return yield* dispatch({
    type: "queued-run.edit",
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    runId: input.runId,
    text: input.text,
    ...(attachments === undefined ? {} : { attachments }),
    ...(input.edit?.context && attachments
      ? {
          context: remapComposerContextAttachments(
            input.edit.context,
            input.edit.attachments,
            attachments,
          ),
        }
      : {}),
  });
});

export type LinkThreadPullRequestInput = Omit<
  Extract<OrchestrationV2Command, { type: "thread.pull-request.link" }>,
  "type" | "commandId"
> &
  CommandMetadata;
export type UnlinkThreadPullRequestInput = Omit<
  Extract<OrchestrationV2Command, { type: "thread.pull-request.unlink" }>,
  "type" | "commandId"
> &
  CommandMetadata;
export const linkThreadPullRequest = Effect.fn("EnvironmentCommands.linkThreadPullRequest")(
  function* (input: LinkThreadPullRequestInput) {
    return yield* dispatch({
      ...input,
      type: "thread.pull-request.link",
      commandId: yield* allocateCommandId(input),
    });
  },
);
export type WatchThreadPullRequestInput = Omit<
  Extract<OrchestrationV2Command, { type: "thread.pull-request.watch" }>,
  "type" | "commandId"
> &
  CommandMetadata;
export const watchThreadPullRequest = Effect.fn("EnvironmentCommands.watchThreadPullRequest")(
  function* (input: WatchThreadPullRequestInput) {
    return yield* dispatch({
      ...input,
      type: "thread.pull-request.watch",
      commandId: yield* allocateCommandId(input),
    });
  },
);
export const unlinkThreadPullRequest = Effect.fn("EnvironmentCommands.unlinkThreadPullRequest")(
  function* (input: UnlinkThreadPullRequestInput) {
    return yield* dispatch({
      ...input,
      type: "thread.pull-request.unlink",
      commandId: yield* allocateCommandId(input),
    });
  },
);

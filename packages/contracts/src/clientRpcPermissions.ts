import * as Schema from "effect/Schema";
import { GitPreparePullRequestThreadInput, GitRunStackedActionInput } from "./git.ts";
import {
  AuthAccessWriteScope,
  AuthAccessReadScope,
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type AuthEnvironmentScope,
} from "./auth.ts";
import { ORCHESTRATION_V2_WS_METHODS, type OrchestrationV2Command } from "./orchestrationV2.ts";
import { WS_METHODS } from "./rpc.ts";

/** Incremental client enforcement; the server still authorizes every request. */
export const CLIENT_GUARDED_RPC_SCOPES = {
  [ORCHESTRATION_V2_WS_METHODS.prepareSummaryHandoff]: AuthOrchestrationOperateScope,
  // A preview reserves the thread's next switch, and an approved send starts a turn.
  [ORCHESTRATION_V2_WS_METHODS.previewProviderSwitch]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.sendApprovedProviderSwitch]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.cancelProviderSwitch]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverPreviewCompactionReplacement]: AuthProvidersManageScope,
  [WS_METHODS.serverRereadSettings]: AuthSettingsWriteScope,
  [WS_METHODS.threadSetCompactionOverride]: AuthOrchestrationOperateScope,
  [WS_METHODS.channelsSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.linksSearch]: AuthOrchestrationReadScope,
  [WS_METHODS.linksOccurrences]: AuthOrchestrationReadScope,
  [WS_METHODS.librarySearch]: AuthOrchestrationReadScope,
  [WS_METHODS.libraryCounts]: AuthOrchestrationReadScope,
  [WS_METHODS.approvalHistory]: AuthOrchestrationReadScope,
  [WS_METHODS.libraryPinsList]: AuthOrchestrationReadScope,
  [WS_METHODS.libraryPinsUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.channelsPosts]: AuthOrchestrationReadScope,
  [WS_METHODS.channelsPost]: AuthOrchestrationOperateScope,
  [WS_METHODS.channelsDispatch]: AuthOrchestrationOperateScope,
  [WS_METHODS.groupsCreateDesignDocument]: AuthFilesystemWriteScope,
  [WS_METHODS.groupsAttachExternalDocument]: AuthOrchestrationOperateScope,
  [WS_METHODS.groupsDispatch]: AuthOrchestrationOperateScope,
  [WS_METHODS.groupsImport]: AuthOrchestrationOperateScope,
  [WS_METHODS.groupsSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.groupsHistory]: AuthOrchestrationReadScope,
  [WS_METHODS.groupsSearch]: AuthOrchestrationReadScope,
  [WS_METHODS.groupsOpenGoals]: AuthOrchestrationReadScope,
  [WS_METHODS.groupsTicketStates]: AuthOrchestrationReadScope,
  [WS_METHODS.groupsMissingDocuments]: AuthFilesystemReadScope,
  [WS_METHODS.groupsGoalPhases]: AuthOrchestrationReadScope,
  [WS_METHODS.groupsGoalDecisionSources]: AuthOrchestrationReadScope,
  [WS_METHODS.groupsGoalLanes]: AuthOrchestrationReadScope,
  [WS_METHODS.groupsGoalReviews]: AuthOrchestrationReadScope,
  [WS_METHODS.threadBriefUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadListUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadArtifactWrite]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadArtifactAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadArtifactSubmit]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadQuestionUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadTrackMessage]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadUpdateAsk]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadUpdateFlag]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadQuestionDraft]: AuthOrchestrationOperateScope,

  [WS_METHODS.threadNotesSave]: AuthOrchestrationOperateScope,
  [WS_METHODS.profilesUpdate]: AuthSettingsWriteScope,
  // Starts a paid model session.
  [WS_METHODS.commentsWarm]: AuthOrchestrationOperateScope,

  [WS_METHODS.threadRecordAdd]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadRecordRevise]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadRecordRetire]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadRecordRestore]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadRecordRescope]: AuthOrchestrationOperateScope,
  [WS_METHODS.decisionsConfirm]: AuthOrchestrationOperateScope,
  [WS_METHODS.decisionsCorrect]: AuthOrchestrationOperateScope,
  [WS_METHODS.decisionsDiscard]: AuthOrchestrationOperateScope,
  [WS_METHODS.decisionsWithdraw]: AuthOrchestrationOperateScope,
  [WS_METHODS.decisionsRestore]: AuthOrchestrationOperateScope,
  [WS_METHODS.decisionsAuthor]: AuthOrchestrationOperateScope,
  [WS_METHODS.decisionsRescope]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadNotesSaveImage]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadNotesUpdateSettings]: AuthEnvironmentMaintainScope,
  // Moving a thread closes its idle terminals and provider sessions in the old checkout.
  [WS_METHODS.developmentEnvironmentsSelectCheckout]: AuthOrchestrationOperateScope,
  [WS_METHODS.developmentEnvironmentsUnlink]: AuthOrchestrationOperateScope,
  // A grant can make ~/.bashrc or ~/.gitconfig writable, which runs code like a terminal does.
  // Callers also need filesystem:write; see clientRpcRequiredScopes.
  [WS_METHODS.projectsAllowOutsideEdits]: AuthTerminalOperateScope,
  [WS_METHODS.projectsRevokeOutsideEdits]: AuthTerminalOperateScope,
  // Instruction files and skills steer every agent here, which then runs commands.
  // Callers also need filesystem:write; see clientRpcRequiredScopes.
  [WS_METHODS.agentContextSave]: AuthTerminalOperateScope,
  // Creating and repairing make worktrees and branches and run the repository's installs.
  [WS_METHODS.developmentEnvironmentsCreate]: AuthSourceControlWriteScope,
  [WS_METHODS.developmentEnvironmentsAttach]: AuthSourceControlWriteScope,
  [WS_METHODS.developmentEnvironmentsRepair]: AuthSourceControlWriteScope,
  [WS_METHODS.developmentEnvironmentsStartApp]: AuthTerminalOperateScope,
  [WS_METHODS.developmentEnvironmentsStopApp]: AuthTerminalOperateScope,
  [WS_METHODS.terminalMove]: AuthTerminalOperateScope,
  // Running the user's files, and choosing which ones can be run, is what a terminal does too.
  [WS_METHODS.scriptsUpdate]: AuthTerminalOperateScope,
  [WS_METHODS.scriptsRun]: AuthTerminalOperateScope,
  [WS_METHODS.scriptsStop]: AuthTerminalOperateScope,
  [WS_METHODS.scriptsOutput]: AuthTerminalReadScope,
  [WS_METHODS.developmentEnvironmentsRestore]: AuthEnvironmentMaintainScope,
  [WS_METHODS.developmentEnvironmentsCleanUp]: AuthEnvironmentMaintainScope,
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  // Stopping a server signals its processes, as closing a terminal does.
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.serverRunStorageCleanup]: AuthSettingsWriteScope,
  [WS_METHODS.serverRetryThreadErasure]: AuthSettingsWriteScope,
  [WS_METHODS.serverGetWingTools]: AuthOrchestrationReadScope,
  [WS_METHODS.serverRefreshWingTools]: AuthOrchestrationReadScope,
  // Installing builds and runs an executable on that machine, as provider installs do.
  [WS_METHODS.serverInstallWingTool]: AuthProvidersManageScope,
  [WS_METHODS.serverRemoveWingTool]: AuthProvidersManageScope,
  // Letting Weavewing's copy open, and possibly upgrade, the machine's ledger is the same authority.
  [WS_METHODS.serverApproveWingToolLedger]: AuthProvidersManageScope,
  [WS_METHODS.serverResetKeybindings]: AuthSettingsWriteScope,
  // Restarts the server, as an update does.
  [WS_METHODS.serverReclaimDatabaseSpace]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCheckOtlpEndpoint]: AuthSettingsWriteScope,
  [WS_METHODS.serverRecordPhoneTiming]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverCheckSecretSource]: AuthSettingsWriteScope,
  // Listing models spends the stored API key, so only those who can choose a model may.
  [WS_METHODS.serverListTextGeneratorModels]: AuthSettingsWriteScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  // Host load, scheduler and controller measurements, like the server's usage and telemetry reads.
  [WS_METHODS.throughputSummary]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverListConnectionAttempts]: AuthDiagnosticsReadScope,
  [WS_METHODS.workMapSnapshot]: AuthOrchestrationReadScope,
  // Reads run the server's bitwing CLI against its ledger.
  [WS_METHODS.bitwingTickets]: AuthOrchestrationReadScope,
  [WS_METHODS.bitwingTicket]: AuthOrchestrationReadScope,
  [WS_METHODS.bitwingGroups]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRunAction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdateComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSubmitReview]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsReplyToThread]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetThreadResolution]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetReaction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetFilesViewed]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsRequestReviewers]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetLabels]: AuthSourceControlWriteScope,
  // Writing a guide runs a model on this environment's providers, which reading one does not.
  [WS_METHODS.reviewGenerateDiffGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsGenerateReviewGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadsChangeFolder]: AuthOrchestrationOperateScope,
  // Makes a worktree and a branch, as creating a worktree does, then moves the thread there.
  // Callers also need orchestration:operate; see clientRpcRequiredScopes.
  [WS_METHODS.threadsHandoffToWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlPublishRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlStar]: AuthSourceControlWriteScope,
  // Signing in replaces the server's GitHub credential, as saving a token in Settings does.
  [WS_METHODS.sourceControlSignInStart]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInWait]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInCancel]: AuthSettingsWriteScope,
  [WS_METHODS.projectCloneStart]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneCancel]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneRetry]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsPull]: AuthSourceControlWriteScope,
  [WS_METHODS.gitRunStackedAction]: AuthSourceControlWriteScope,
  [WS_METHODS.gitPreparePullRequestThread]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsRemoveWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsSwitchRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsInit]: AuthSourceControlWriteScope,

  // Starts an agent session on this environment that can read its logs and database.
  [WS_METHODS.serverPrepareTriage]: AuthOrchestrationOperateScope,
  // The app keeps this open for every thread view's automation chip; same grant as the full list.
  [WS_METHODS.scheduledTasksSubscribeSummaries]: AuthOrchestrationReadScope,
  [WS_METHODS.scheduledTasksUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.notificationsUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.notificationsMarkAllRead]: AuthOrchestrationOperateScope,
  [WS_METHODS.messageFollowUpsUpdate]: AuthOrchestrationOperateScope,
  // A feed link is a credential the server stores and fetches with.
  [WS_METHODS.calendarUpsert]: AuthSettingsWriteScope,
  [WS_METHODS.calendarDelete]: AuthSettingsWriteScope,
  // A sign-in is a credential the server stores and gives to every agent it starts.
  [WS_METHODS.mcpSignInBegin]: AuthProvidersManageScope,
  [WS_METHODS.mcpSignInSignOut]: AuthProvidersManageScope,
  // Testing a command server runs that command on the environment.
  [WS_METHODS.mcpServerTest]: AuthProvidersManageScope,
  [WS_METHODS.calendarRefresh]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksSetThreadEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRotateWebhookToken]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  // Force stop kills agent processes, as Stop on a terminal does.
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.askThreads]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.settleFinishedDelegates]: AuthOrchestrationOperateScope,
  // Starts an agent turn, then rewinds the conversation, as sending and Rewind to here do.
  [ORCHESTRATION_V2_WS_METHODS.rewindWithSummary]: AuthOrchestrationOperateScope,
  // Reloading ends the thread's provider process, as a model or mode change does.
  [ORCHESTRATION_V2_WS_METHODS.setThreadToolOverrides]: AuthOrchestrationOperateScope,
  // Listing starts the thread's configured MCP servers in a probe when no session is live.
  [ORCHESTRATION_V2_WS_METHODS.listThreadMcpServers]: AuthOrchestrationReadScope,
  [WS_METHODS.peerLinksLink]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksUnlink]: AuthAccessWriteScope,
  // A link lets every agent here reach the other environment: Settings' bar.
  [WS_METHODS.peerLinksAnswerRequest]: AuthAccessWriteScope,
} as const;
export type ClientGuardedRpcTag = keyof typeof CLIENT_GUARDED_RPC_SCOPES;

const decodePrepareThread = Schema.decodeUnknownSync(GitPreparePullRequestThreadInput);
const decodeStackedAction = Schema.decodeUnknownSync(GitRunStackedActionInput);

// Attempts name client addresses and sessions, like the paired-clients list, so reading them
// needs access read as well as diagnostics read.
const CONNECTION_ATTEMPTS_READ_SCOPES = [AuthDiagnosticsReadScope, AuthAccessReadScope] as const;

const COMMENT_COMMAND_TYPES: ReadonlySet<string> = new Set([
  "comment.create",
  "comment.reply",
  "comment.resolve",
  "comment.reopen",
  "comment.check.retry",
  "comment.pop-out",
  "comment-base.rebuild.retry",
] satisfies ReadonlyArray<
  Extract<OrchestrationV2Command["type"], `comment.${string}` | `comment-base.${string}`>
>);

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (method === ORCHESTRATION_V2_WS_METHODS.prepareSummaryHandoff) {
    return [AuthOrchestrationOperateScope, AuthOrchestrationReadScope];
  }
  if (method === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
    const type = (input as { type?: unknown } | undefined)?.type;
    if (type === "thread.transfer")
      return [AuthAccessWriteScope, AuthOrchestrationOperateScope, AuthOrchestrationReadScope];
    // The server authorizes with this list too, so it must never ask less than the server's
    // rule for every dispatch. Listed so the start page can tell a reader before sending.
    if (type === "thread.create") return [AuthOrchestrationOperateScope];
    // Each comment command can start an agent turn, so a reader sees comments without controls.
    if (typeof type === "string" && COMMENT_COMMAND_TYPES.has(type))
      return [AuthOrchestrationOperateScope];
  }
  if (
    method === WS_METHODS.reviewGenerateDiffGuide ||
    method === WS_METHODS.groupsAttachExternalDocument
  ) {
    return [AuthFilesystemReadScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.serverListConnectionAttempts) return CONNECTION_ATTEMPTS_READ_SCOPES;
  if (method === WS_METHODS.threadsHandoffToWorktree) {
    return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.gitPreparePullRequestThread && input !== undefined) {
    const payload = decodePrepareThread(input);
    if (payload.mode === "worktree" && payload.threadId !== undefined)
      return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.gitRunStackedAction && input !== undefined) {
    const payload = decodeStackedAction(input);
    if (
      payload.threadId !== undefined &&
      (payload.action === "create_pr" || payload.action === "commit_push_pr")
    )
      return [AuthSourceControlWriteScope, AuthOrchestrationReadScope];
  }
  if (
    method === WS_METHODS.projectsAllowOutsideEdits ||
    method === WS_METHODS.projectsRevokeOutsideEdits ||
    method === WS_METHODS.groupsCreateDesignDocument ||
    method === WS_METHODS.agentContextSave
  )
    return [AuthFilesystemWriteScope, AuthTerminalOperateScope];
  // Lets people outside this machine start turns in a thread, or agents of another profile read along.
  if (
    method === WS_METHODS.channelsDispatch &&
    [
      "channel.set-listener-outside",
      "channel.set-profiles",
      "channel.set-other-profiles-wake",
    ].includes(String((input as { type?: unknown } | undefined)?.type))
  )
    return [AuthOrchestrationOperateScope, AuthAccessWriteScope];
  return Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)
    ? [CLIENT_GUARDED_RPC_SCOPES[method as ClientGuardedRpcTag]]
    : [];
}

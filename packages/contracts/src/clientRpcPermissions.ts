import * as Schema from "effect/Schema";
import { GitPreparePullRequestThreadInput, GitRunStackedActionInput } from "./git.ts";
import {
  AuthAccessWriteScope,
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
} from "./auth.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS } from "./rpc.ts";

/** Incremental client enforcement; the server still authorizes every request. */
export const CLIENT_GUARDED_RPC_SCOPES = {
  [ORCHESTRATION_V2_WS_METHODS.prepareSummaryHandoff]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadListUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadListRewrite]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadArtifactWrite]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadArtifactAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadArtifactSubmit]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadQuestionUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadTrackMessage]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadUpdateAsk]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadQuestionDraft]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadMarksAnnotate]: AuthOrchestrationOperateScope,

  [WS_METHODS.threadNotesSave]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadNotesSendSelection]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadNotesSaveImage]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadNotesUpdateSettings]: AuthEnvironmentMaintainScope,
  [WS_METHODS.reviewsCreate]: AuthOrchestrationOperateScope,
  [WS_METHODS.reviewsSave]: AuthOrchestrationOperateScope,
  [WS_METHODS.reviewsSubmit]: AuthOrchestrationOperateScope,
  // Moving a thread closes its idle terminals and provider sessions in the old checkout.
  [WS_METHODS.developmentEnvironmentsSelectCheckout]: AuthOrchestrationOperateScope,
  [WS_METHODS.developmentEnvironmentsUnlink]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsCreateFromThread]: AuthOrchestrationOperateScope,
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
  [WS_METHODS.developmentEnvironmentsRestore]: AuthEnvironmentMaintainScope,
  [WS_METHODS.developmentEnvironmentsCleanUp]: AuthEnvironmentMaintainScope,
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  // Stopping a server signals its processes, as closing a terminal does.
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.serverRunStorageCleanup]: AuthSettingsWriteScope,
  [WS_METHODS.serverResetKeybindings]: AuthSettingsWriteScope,
  // Restarts the server, as an update does.
  [WS_METHODS.serverReclaimDatabaseSpace]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCheckOtlpEndpoint]: AuthSettingsWriteScope,
  [WS_METHODS.serverCheckSecretSource]: AuthSettingsWriteScope,
  // Listing models spends the stored API key, so only those who can choose a model may.
  [WS_METHODS.serverListTextGeneratorModels]: AuthSettingsWriteScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  // Host load, scheduler and controller measurements, like the server's usage and telemetry reads.
  [WS_METHODS.throughputSummary]: AuthDiagnosticsReadScope,
  [WS_METHODS.workMapSnapshot]: AuthOrchestrationReadScope,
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
  [WS_METHODS.pullRequestsGenerateReviewGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadsChangeFolder]: AuthOrchestrationOperateScope,
  // Makes a worktree and a branch, as creating a worktree does, then moves the thread there.
  // Callers also need orchestration:operate; see clientRpcRequiredScopes.
  [WS_METHODS.threadsHandoffToWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlCloneRepository]: AuthSourceControlWriteScope,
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
  [WS_METHODS.evidenceSetQa]: AuthOrchestrationOperateScope,
  [WS_METHODS.evidenceBulkSetQa]: AuthOrchestrationOperateScope,
  [WS_METHODS.messageFollowUpsUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.statusSourcesUpsert]: AuthSettingsWriteScope,
  [WS_METHODS.statusSourcesDelete]: AuthSettingsWriteScope,
  [WS_METHODS.statusSourcesReorder]: AuthSettingsWriteScope,
  [WS_METHODS.statusSourcesSnooze]: AuthOrchestrationOperateScope,
  [WS_METHODS.statusSourcesRotateWebhookSecret]: AuthSettingsWriteScope,
  [WS_METHODS.scheduledTasksSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksSetThreadEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRotateWebhookToken]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  // Force stop kills agent processes, as Stop on a terminal does.
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  // Starts an agent turn, then rewinds the conversation, as sending and Rewind to here do.
  [ORCHESTRATION_V2_WS_METHODS.rewindWithSummary]: AuthOrchestrationOperateScope,
  // Reloading ends the thread's provider process, as a model or mode change does.
  [ORCHESTRATION_V2_WS_METHODS.setThreadToolOverrides]: AuthOrchestrationOperateScope,
  // Listing starts the thread's configured MCP servers in a probe when no session is live.
  [ORCHESTRATION_V2_WS_METHODS.listThreadMcpServers]: AuthOrchestrationReadScope,
  // A guest link hands thread access to someone outside, like a pairing link.
  [WS_METHODS.guestShareCreate]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksLink]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksUnlink]: AuthAccessWriteScope,
  // A link lets every agent here reach the other environment: Settings' bar.
  [WS_METHODS.peerLinksAnswerRequest]: AuthAccessWriteScope,
} as const;
export type ClientGuardedRpcTag = keyof typeof CLIENT_GUARDED_RPC_SCOPES;

const decodePrepareThread = Schema.decodeUnknownSync(GitPreparePullRequestThreadInput);
const decodeStackedAction = Schema.decodeUnknownSync(GitRunStackedActionInput);

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (method === ORCHESTRATION_V2_WS_METHODS.prepareSummaryHandoff) {
    return [AuthOrchestrationOperateScope, AuthOrchestrationReadScope];
  }
  if (
    method === ORCHESTRATION_V2_WS_METHODS.dispatchCommand &&
    (input as { type?: unknown } | undefined)?.type === "thread.transfer"
  ) {
    return [AuthAccessWriteScope, AuthOrchestrationOperateScope, AuthOrchestrationReadScope];
  }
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
    method === WS_METHODS.agentContextSave
  )
    return [AuthFilesystemWriteScope, AuthTerminalOperateScope];
  // A command source runs a shell command on the server, like a terminal.
  if (
    method === WS_METHODS.statusSourcesUpsert &&
    (input as { kind?: unknown } | undefined)?.kind === "command"
  )
    return [AuthSettingsWriteScope, AuthTerminalOperateScope];
  return Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)
    ? [CLIENT_GUARDED_RPC_SCOPES[method as ClientGuardedRpcTag]]
    : [];
}

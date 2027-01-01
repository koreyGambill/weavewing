import {
  ChannelDispatchInput,
  ChannelError,
  ChannelList,
  ChannelPost,
  ChannelPublishInput,
  ChannelPostsInput,
  ChannelPostsPage,
} from "./channels.ts";
import {
  GroupCommandResult,
  GroupDispatchInput,
  GroupAttachExternalDocumentInput,
  GroupError,
  GroupHistoryInput,
  GroupHistoryPage,
  GroupSearchInput,
  GroupSearchResult,
  GroupOpenGoalsInput,
  GroupTicketStates,
  GoalPhases,
  GoalPhasesInput,
  GoalReviews,
  GoalReviewsInput,
  GroupTicketStatesInput,
  GroupDocumentLinkId,
  GroupId,
  GroupOpenGoals,
  GroupImportInput,
  GroupStreamItem,
  GroupSubscribeInput,
} from "./groups.ts";
import { GoalDecisionSources, GoalDecisionSourcesInput } from "./goalDecisionSources.ts";
import { GoalLanes } from "./goalLanes.ts";
import { XwingRestoreResult } from "./xwingOperations.ts";
import {
  ThreadWorktreeHandoffInput,
  WorktreeMcpFailure,
  WorktreeMcpHandoffResult,
} from "./worktreeMcp.ts";
import {
  ThreadChangeFolderInput,
  ThreadChangeFolderError,
  ThreadFolderChangePreview,
} from "./developmentEnvironments.ts";
import {
  NotificationError,
  NotificationMarkAllReadResult,
  NotificationStreamEvent,
  NotificationUpdateInput,
  NotificationUpdateResult,
} from "./notification.ts";
import {
  MessageFollowUp,
  MessageFollowUpError,
  MessageFollowUpListInput,
  MessageFollowUpUpdateInput,
} from "./messageFollowUp.ts";
import { ThreadMark, ThreadMarksGetInput, ThreadMarksError } from "./threadMarks.ts";
import {
  LinksError,
  LinksOccurrencesInput,
  LinksOccurrencesResult,
  LinksSearchInput,
  LinksSearchResult,
} from "./links.ts";
import {
  ApprovalHistoryError,
  ApprovalHistoryInput,
  ApprovalHistoryPage,
} from "./approvalHistory.ts";
import {
  LibraryCounts,
  LibraryCountsInput,
  LibraryError,
  LibrarySearchInput,
  LibrarySearchResult,
} from "./library.ts";
import {
  LibraryPin,
  LibraryPinError,
  LibraryPinsListInput,
  LibraryPinsUpdateInput,
} from "./libraryPins.ts";
import {
  ScriptError,
  ScriptInput,
  ScriptOutputEvent,
  ScriptsSnapshot,
  ScriptsSubscribeInput,
  ScriptsUpdateInput,
} from "./scripts.ts";
import {
  ThreadInsights,
  ThreadInsightsGetInput,
  ThreadInsightsError,
  ThreadTimeline,
  ThreadTimelineGetInput,
  ThreadUserTurns,
  ThreadUserTurnsGetInput,
  ThreadChatReplayGetInput,
  ThreadChatReplayPreview,
  ThreadContextGetInput,
  ThreadContextResult,
  DefaultContextGetInput,
  DefaultContextPreview,
  DefaultContextItemInput,
  DefaultContextItemText,
} from "./threadInsights.ts";
import {
  AgentContextError,
  AgentContextGetInput,
  AgentContextOverview,
  AgentContextReadInput,
  AgentContextSaveInput,
  AgentContextSaveResult,
  AgentContextSourceText,
} from "./agentContext.ts";
import {
  ThreadNote,
  ThreadNotesSettings,
  ThreadNotesGetInput,
  ThreadNotesSaveInput,
  ThreadNotesSettingsInput,
  ThreadNotesUpdateSettingsInput,
  ThreadNotesSaveImageInput,
  ThreadNotesSavedImage,
  ThreadNotesError,
} from "./threadNotes.ts";
import {
  ThreadRecordActivityInput,
  ThreadRecordActivityPage,
  ThreadRecordAddRequest,
  ThreadRecordAppliedEntry,
  ThreadRecordEntry,
  ThreadRecordError,
  ThreadRecordPage,
  ThreadRecordPreview,
  ThreadRecordReadInput,
  ThreadRecordRetireInput,
  ThreadRecordReviseInput,
  ThreadRecordRescopeInput,
  ThreadRecordRestoreInput,
  ThreadRecordTarget,
} from "./threadRecord.ts";
import {
  Decision,
  DecisionAuthorInput,
  DecisionConfirmInput,
  DecisionCorrectInput,
  DecisionDiscardInput,
  DecisionError,
  DecisionList,
  DecisionListInput,
  DecisionHistoryInput,
  DecisionHistoryPage,
  DecisionOverview,
  DecisionOverviewInput,
  DecisionRescopeInput,
  DecisionRestoreInput,
  DecisionWithdrawInput,
} from "./decisions.ts";
import {
  ThreadWorkspace,
  ThreadWorkspaceError,
  ThreadWorkspaceGetInput,
  ThreadListReadInput,
  ThreadListEntry,
  ThreadArtifactReadInput,
  ThreadArtifactVersion,
  ThreadArtifactMetadata,
  ThreadListUpdateInput,
  ThreadBriefUpdateInput,
  ThreadBrief,
  ThreadArtifactWriteInput,
  ThreadArtifactAnswerInput,
  ThreadArtifactSubmitInput,
  ThreadQuestionDraftInput,
  ThreadQuestionUpdateInput,
} from "./threadWorkspace.ts";
import {
  ThreadFlag,
  ThreadFlagSourceInput,
  ThreadFlagSourceResult,
  ThreadUpdateFlagInput,
} from "./threadFlags.ts";
import {
  ThreadTrackMessageInput,
  ThreadUpdateAskInput,
  TrackedAsk,
  TrackedAnswersPage,
  TrackedAnswersReadInput,
} from "./trackedAnswers.ts";
import { ThreadUserTurnAges, ThreadUserTurnAgesInput } from "./userTurnAges.ts";
import {
  OrchestrationV2SearchThreadError,
  OrchestrationV2SearchThreadInput,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2SearchThreadsInput,
  OrchestrationV2SearchThreadsResult,
} from "./orchestrationV2.ts";
import { OrchestrationDispatchCommandError } from "./orchestrationDispatch.ts";
import {
  McpAppCallToolInput,
  McpAppCallToolResult,
  McpAppReadResourceInput,
  McpAppReadResourceResult,
  McpAppRequestError,
  McpAppToolInfo,
  McpAppToolInfoInput,
  McpAppUpdateModelContextInput,
} from "./mcpApps.ts";
import {
  PeerLink,
  PeerLinkCreateInput,
  PeerLinkError,
  PeerLinkRemoveInput,
  PeerLinkRemoveResult,
  PeerLinkRequestAnswerInput,
  PeerLinkRequestError,
  PeerLinkSummary,
} from "./peerLink.ts";
import {
  ChatGptReconnectProfileInput,
  ChatGptReconnectProfile,
  ChatGptImportProfileInput,
  ChatGptHandoffInput,
  ChatGptHandoffState,
} from "./providerSetup.ts";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import {
  CommandId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { SecretSourceCheckResult } from "./settingsSecretValue.ts";
import { SecretReference } from "./secretReference.ts";
import {
  ProviderAuthCancelInput,
  ProviderAuthCompleteInput,
  ProviderAuthState,
  ProviderAuthStartInput,
  ProviderAuthRemoveMethodInput,
  ProviderAuthRespondInput,
  ProviderInstallCancelInput,
  ProviderInstallState,
  ProviderSetupError,
  ProviderSetupInput,
} from "./providerSetup.ts";

import {
  AcpRegistryAcceptUrlAuthInput,
  AcpRegistryAcceptUrlAuthResult,
  AcpRegistryDeleteSessionInput,
  AcpRegistryDeleteSessionResult,
  AcpRegistryDisableProviderInput,
  AcpRegistryDisableProviderResult,
  AcpRegistryImportSessionInput,
  AcpRegistryImportSessionResult,
  AcpRegistryListSessionsInput,
  AcpRegistryListSessionsResult,
  AcpRegistryListProvidersInput,
  AcpRegistryListProvidersResult,
  AcpRegistryLogoutInput,
  AcpRegistryLogoutResult,
  AcpRegistryManagedBinaryUninstallInput,
  AcpRegistryManagedBinaryUninstallResult,
  AcpRegistryOperationError,
  AcpRegistryPrepareInput,
  AcpRegistryPrepareResult,
  AcpRegistrySearchInput,
  AcpRegistrySearchResult,
  AcpRegistrySetProviderInput,
  AcpRegistrySetProviderResult,
} from "./acpRegistry.ts";
import { ExternalLauncherError, LaunchEditorInput } from "./editor.ts";
import {
  AuthAccessStreamError,
  AuthAccessStreamEvent,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import { ClientActivityReportInput } from "./background.ts";
import {
  FilesystemGetMetadataInput,
  FilesystemGetMetadataResult,
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemBrowseError,
} from "./filesystem.ts";
import {
  AgentSessionProgressInput,
  AgentSessionProgressResult,
  AgentSessionImportInput,
  AgentSessionImportProjectChangedError,
  AgentSessionImportProjectNotFoundError,
  AgentSessionImportResult,
  AgentSessionScanInput,
  AgentSessionScanResult,
  AgentSessionScanError,
} from "./agentSessions.ts";
import {
  AssetAccessError,
  AssetCreateUrlInput,
  AssetCreateUrlResult,
  AttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
  AttachmentUploadSigningKeyError,
} from "./assets.ts";
import {
  PersistChatAttachmentsError,
  PersistChatAttachmentsInput,
  PersistChatAttachmentsResult,
} from "./chatAttachment.ts";
import {
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetTurnDiffError,
} from "./checkpointDiff.ts";
import {
  WorktreeSetupCancelInput,
  WorktreeSetupCancelResult,
  WorktreeSetupStreamEvent,
  WorktreeSetupSubscribeInput,
} from "./worktreeSetup.ts";
import {
  GitActionProgressEvent,
  VcsSwitchRefInput,
  VcsSwitchRefResult,
  GitCommandError,
  VcsCreateRefInput,
  VcsCreateRefResult,
  VcsCreateWorktreeInput,
  VcsCreateWorktreeResult,
  VcsInitInput,
  VcsListRefsInput,
  VcsListRefsResult,
  GitManagerServiceError,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  VcsPullInput,
  GitPullRequestRefInput,
  VcsPullResult,
  VcsRemoveWorktreeInput,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  VcsStatusInput,
  VcsBranchStatus,
  VcsStatusSubscriptionInput,
  VcsStatusResult,
  VcsStatusStreamEvent,
} from "./git.ts";
import {
  ReviewBranchCommitsInput,
  ReviewBranchCommitsResult,
  ReviewDiffFileContentsInput,
  ReviewDiffFileContentsResult,
  ReviewDiffPreviewError,
  ReviewDiffPreviewInput,
  ReviewDiffPreviewResult,
} from "./review.ts";
import { KeybindingsConfigError } from "./keybindings.ts";
import { OrchestrationSearchThreadsError } from "./threadSearch.ts";
import {
  ProviderUploadFeedbackError,
  ProviderUploadFeedbackInput,
  ProviderUploadFeedbackResult,
} from "./provider.ts";
import {
  ProviderCompactionReplacement,
  ProviderCompactionReplacementPreview,
  ProviderInstanceId,
  ProviderInstanceMutation,
} from "./providerInstance.ts";
import {
  PullRequestGenerateReviewGuideInput,
  DiffReviewGuide,
  GenerateDiffReviewGuideInput,
  PullRequestReviewGuideResult,
} from "./pullRequestReviewGuide.ts";
import {
  PullRequestActionInput,
  PullRequestActivity,
  PullRequestChangeBreakdown,
  PullRequestCommentInput,
  PullRequestCommentUpdateInput,
  PullRequestDetail,
  PullRequestPreview,
  PullRequestChecks,
  PullRequestDiffFileContentsInput,
  PullRequestDiffFileContentsResult,
  PullRequestFilesViewedResult,
  PullRequestInvalidateInput,
  PullRequestReportStateInput,
  PullRequestListInput,
  PullRequestListResult,
  PullRequestListStatsInput,
  PullRequestListStatsResult,
  PullRequestFilterOptions,
  PullRequestFilterOptionsInput,
  PullRequestOperationError,
  PullRequestReactionInput,
  PullRequestRef,
  PullRequestRoutingResult,
  PullRequestRoutingIdentityInput,
  PullRequestRoutingIdentityResult,
  PullRequestStack,
  PullRequestLinkedThreadsResult,
  PullRequestSummary,
  PullRequestReviewerCandidateList,
  PullRequestReviewerCandidatesInput,
  PullRequestReviewerRequestInput,
  PullRequestLabelCandidateList,
  PullRequestLabelChangeInput,
  PullRequestSetFilesViewedInput,
  PullRequestSubmitReviewInput,
  PullRequestThreadCommentsInput,
  PullRequestThreadCommentsResult,
  PullRequestThreadReplyInput,
  PullRequestThreadResolutionInput,
  PullRequestUnavailableError,
  PullRequestUpdateInput,
} from "./pullRequest.ts";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationGetWorkflowScriptError,
  OrchestrationV2GetNativeChildWorkError,
  OrchestrationV2StopWorkflowError,
  OrchestrationV2AskThreadsError,
  OrchestrationV2SettleFinishedDelegatesError,
  OrchestrationV2ForceStopThreadError,
  OrchestrationV2RewindWithSummaryError,
  OrchestrationV2SetThreadToolOverridesError,
  OrchestrationV2ListThreadMcpServersError,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2CommandOutputError,
  OrchestrationV2GetThreadProjectionError,
  OrchestrationV2PrepareSummaryHandoffError,
  OrchestrationV2ProviderSwitchError,
  OrchestrationV2RpcSchemas,
  OrchestrationV2ThreadLaunchError,
  ThreadCompactionOverrideUpdate,
} from "./orchestrationV2.ts";
import {
  ProjectCreateNewInput,
  ProjectCreateNewResult,
  ProjectEnsureScratchResult,
  ProjectListEntriesError,
  ProjectListEntriesInput,
  ProjectListEntriesResult,
  ProjectListIgnoredFilesInput,
  ProjectListIgnoredFilesResult,
  ProjectReadFileError,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectSearchContentsError,
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
  ProjectSearchEntriesError,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectWriteFileError,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
  ProjectAllowOutsideEditsInput,
  ProjectRevokeOutsideEditsInput,
  OutsideWorkspaceEditGrant,
} from "./project.ts";
import {
  TerminalAttachInput,
  TerminalObserveInput,
  TerminalAttachStreamEvent,
  TerminalClearInput,
  TerminalCloseInput,
  TerminalError,
  TerminalMetadataStreamEvent,
  TerminalOpenInput,
  TerminalMoveInput,
  TerminalMoveRefusedError,
  TerminalResizeInput,
  TerminalSessionExistsError,
  TerminalSessionSnapshot,
  TerminalWriteInput,
} from "./terminal.ts";
import {
  DiscoveredLocalServerList,
  ConfiguredLocalServerUrls,
  PreviewCloseInput,
  PreviewError,
  PreviewEvent,
  PreviewListInput,
  PreviewListResult,
  PreviewClearProfileError,
  PreviewClearProfileInput,
  PreviewReportProfilesInput,
  PreviewStopLocalServerError,
  PreviewStopLocalServerInput,
  PreviewOpenInput,
  PreviewReportStatusInput,
  PreviewResizeInput,
  PreviewAdjustInput,
  PreviewSessionSnapshot,
} from "./preview.ts";
import {
  DeviceActionInput,
  DeviceCloseInput,
  DeviceConfigureInput,
  DeviceDetail,
  DeviceDetailInput,
  DeviceError,
  DeviceListInput,
  SshDeviceHostConfig,
  DeviceEasAccount,
  DeviceEasAccountError,
  DeviceEasAccountInput,
  DeviceSimlockIdentity,
  DeviceSimlockIdentityError,
  DeviceSimlockIdentityInput,
  DeviceHostSummary,
  DeviceOpenInput,
  DeviceServiceState,
  DeviceSession,
  DeviceShutdownInput,
} from "./device.ts";
import {
  ServerConfigStreamEvent,
  DesktopUpdateCommitInput,
  OtlpEndpointCheckInput,
  ServerPrepareTriageError,
  ServerPrepareTriageInput,
  ServerPrepareTriageResult,
  OtlpEndpointCheckResult,
  ServerConfig,
  ServerProviderUpdateError,
  ServerProviderUpdateInput,
  ServerLifecycleStreamEvent,
  ServerRemoveKeybindingInput,
  ServerRemoveKeybindingResult,
  ServerProviderUpdatedPayload,
  ServerSelfUpdateError,
  ServerNpmRelease,
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  ServerSelfUpdateInput,
  ServerSelfUpdateProgressEvent,
  ServerSelfUpdateResult,
  ServerTraceDiagnosticsResult,
  ServerProcessDiagnosticsResult,
  ServerProcessResourceHistoryInput,
  ServerProcessResourceHistoryResult,
  ServerSignalProcessInput,
  ServerSignalProcessResult,
  ServerUpsertKeybindingInput,
  ServerUpsertKeybindingResult,
} from "./server.ts";
import { PhoneTiming } from "./phoneTimings.ts";
import {
  HostResourcesSnapshot,
  ResourceTelemetryHistory,
  ResourceTelemetryHistoryInput,
  ResourceTelemetryRetryResult,
  ResourceTelemetrySnapshot,
} from "./resourceTelemetry.ts";
import { ThroughputSummary, ThroughputSummaryInput } from "./throughput.ts";
import {
  ServerListConnectionAttemptsInput,
  ServerListConnectionAttemptsResult,
} from "./connectionAttempts.ts";
import { WorkMapEnvironmentSnapshot, WorkMapSnapshotInput } from "./workMap.ts";
import {
  UsageLimitSourceError,
  ProviderConsumeResetCreditInput,
  ProviderConsumeResetCreditResult,
} from "./providerUsageLimits.ts";
import {
  AppSpend,
  AppSpendInput,
  ThreadCost,
  ThreadCostInput,
  UsagePricing,
  UsageReadError,
  UsageSummary,
  UsageSummaryInput,
} from "./usage.ts";
import {
  StorageCleanupRemoval,
  StorageCleanupReport,
  DatabaseReclaimError,
  DatabaseStorageStatus,
  ServerSettings,
  ServerSettingsError,
  ClientServerSettingsPatch,
  ListTextGeneratorModelsInput,
  ListTextGeneratorModelsResult,
  TextGeneratorError,
} from "./settings.ts";
import {
  ScheduledTaskDeleteInput,
  ScheduledTaskDeleteResult,
  ScheduledTaskError,
  ScheduledTaskListInput,
  ScheduledTaskListResult,
  ScheduledTaskSummaryListResult,
  ScheduledTaskRunNowInput,
  ScheduledTaskRotateWebhookTokenInput,
  ScheduledTaskListWebhookDeliveriesInput,
  ScheduledTaskListWebhookDeliveriesResult,
  ScheduledTaskGetWebhookDeliveryInput,
  ScheduledTaskGetWebhookDeliveryResult,
  ScheduledTaskListRunsInput,
  ScheduledTaskSetThreadEnabledInput,
  ScheduledTaskListRunsResult,
  ScheduledTaskRunNowResult,
  ScheduledTaskSetEnabledInput,
  ScheduledTaskUpsertInput,
  ScheduledTaskMutationResult,
} from "./scheduledTask.ts";
import { SecretRequestAnswerInput, SecretRequestError } from "./secretRequest.ts";
import {
  CalendarAgenda,
  CalendarAgendaInput,
  CalendarError,
  CalendarRefreshInput,
  CalendarSubscription,
  CalendarSubscriptionDeleteInput,
  CalendarSubscriptionList,
  CalendarSubscriptionUpsertInput,
} from "./calendar.ts";
import {
  ProfileList,
  ProfilesError,
  ProfilesRefusedError,
  ProfilesUpdateInput,
} from "./profiles.ts";
import {
  McpSignInBeginInput,
  McpSignInBeginResult,
  McpSignInError,
  McpSignInServer,
  McpSignInStatus,
} from "./mcpSignIn.ts";
import { McpServerTestError, McpServerTestInput, McpServerTestResult } from "./mcpServerTest.ts";
import {
  BitwingError,
  BitwingGroupList,
  BitwingGroupListInput,
  BitwingTicketDetail,
  BitwingTicketInput,
  BitwingTicketList,
  BitwingTicketListInput,
} from "./bitwing.ts";
import {
  ProjectCloneActionInput,
  ProjectCloneActionResult,
  ProjectCloneListEvent,
  ProjectCloneStartInput,
  ProjectCloneStartResult,
  ProjectCloneSubscribeInput,
} from "./projectClone.ts";
import {
  SourceControlDiscoveryResult,
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
  SourceControlRepositoryError,
  SourceControlRepositoryInfo,
  SourceControlRepositoryLookupInput,
  SourceControlAppAccess,
  SourceControlAppAccessInput,
  SourceControlStarredInput,
  SourceControlFileLinkInput,
  SourceControlFileLink,
  SourceControlSignInError,
  SourceControlSignInInput,
  SourceControlSignInPrompt,
  SourceControlSignInResult,
} from "./sourceControl.ts";
import { VcsError } from "./vcs.ts";
import { Project, ProjectMutation, ProjectMutationError } from "./project.ts";
import {
  XwingApplicationRun,
  XwingEnvironmentDetail,
  XwingEnvironmentSummary,
  XwingEnvironmentsInspectInput,
  XwingInspectError,
  XwingListError,
} from "./xwingEnvironments.ts";
import {
  DevelopmentEnvironmentCheckoutChoice,
  DevelopmentEnvironmentListCheckoutsError,
  DevelopmentEnvironmentListCheckoutsInput,
  DevelopmentEnvironmentListUsageInput,
  DevelopmentEnvironmentPersistenceError,
  DevelopmentEnvironmentSelectCheckoutInput,
  DevelopmentEnvironmentUnlinkInput,
  DevelopmentEnvironmentSelectCheckoutResult,
  DevelopmentEnvironmentSelectError,
  DevelopmentEnvironmentUsageList,
} from "./developmentEnvironments.ts";
import {
  DevelopmentEnvironmentAppCommands,
  DevelopmentEnvironmentAppCommandsInput,
  DevelopmentEnvironmentAppLogs,
  DevelopmentEnvironmentAppLogsInput,
  DevelopmentEnvironmentAppRuns,
  DevelopmentEnvironmentAttachInput,
  DevelopmentEnvironmentCleanUpInput,
  DevelopmentEnvironmentCleanUpResult,
  DevelopmentEnvironmentCleanupAssessment,
  DevelopmentEnvironmentCreateInput,
  DevelopmentEnvironmentLifecycleError,
  DevelopmentEnvironmentRef,
  DevelopmentEnvironmentRepairResult,
  DevelopmentEnvironmentSetupResult,
  DevelopmentEnvironmentStartAppInput,
  DevelopmentEnvironmentStopAppInput,
} from "./developmentEnvironmentLifecycle.ts";
import {
  WingToolLedgerApprovalInput,
  WingToolLifecycleError,
  WingToolLifecycleInput,
  WingToolsStatus,
} from "./wingTools.ts";

export const WS_METHODS = {
  projectsListEntries: "projects.listEntries",
  projectsListIgnoredFiles: "projects.listIgnoredFiles",
  projectsReadFile: "projects.readFile",
  projectsSearchContents: "projects.searchContents",
  projectsSearchEntries: "projects.searchEntries",
  projectsWriteFile: "projects.writeFile",
  projectsAllowOutsideEdits: "projects.allowOutsideEdits",
  projectsRevokeOutsideEdits: "projects.revokeOutsideEdits",
  projectsPreviewDeletion: "projects.previewDeletion",
  projectsMutate: "projects.mutate",
  projectsEnsureScratch: "projects.ensureScratch",
  projectsCreateNew: "projects.createNew",
  threadsChangeFolder: "threads.changeFolder",
  threadsPreviewFolderChange: "threads.previewFolderChange",
  threadsHandoffToWorktree: "threads.handoffToWorktree",

  shellOpenInEditor: "shell.openInEditor",

  filesystemBrowse: "filesystem.browse",
  filesystemGetMetadata: "filesystem.getMetadata",
  threadMarksGet: "threadMarks.get",
  linksSearch: "links.search",
  linksOccurrences: "links.occurrences",
  librarySearch: "library.search",
  libraryCounts: "library.counts",
  approvalHistory: "approvals.history",
  libraryPinsList: "libraryPins.list",
  libraryPinsUpdate: "libraryPins.update",
  scriptsSubscribe: "scripts.subscribe",
  scriptsUpdate: "scripts.update",
  scriptsRun: "scripts.run",
  scriptsStop: "scripts.stop",
  scriptsOutput: "scripts.output",
  threadInsightsGet: "threadInsights.get",
  threadContextGet: "threadInsights.context",
  threadDefaultContextGet: "threadInsights.defaultContext",
  threadDefaultContextItem: "threadInsights.defaultContextItem",
  threadTimelineGet: "threadInsights.timeline",
  threadUserTurnsGet: "threadInsights.userTurns",
  threadChatReplayGet: "threadInsights.chatReplay",
  agentContextGet: "agentContext.get",
  agentContextRead: "agentContext.read",
  agentContextSave: "agentContext.save",
  threadNotesGet: "threadNotes.get",
  threadNotesSave: "threadNotes.save",
  // Registered with the orchestration handlers, whose group has type headroom.
  commentsWarm: "orchestration.warmComments",
  threadNotesSettings: "threadNotes.settings",
  threadNotesUpdateSettings: "threadNotes.updateSettings",
  threadNotesSaveImage: "threadNotes.saveImage",
  threadRecordRead: "threadRecord.read",
  threadRecordAdd: "threadRecord.add",
  threadRecordRevise: "threadRecord.revise",
  threadRecordRetire: "threadRecord.retire",
  threadRecordPreview: "threadRecord.preview",
  threadRecordRestore: "threadRecord.restore",
  threadRecordRescope: "threadRecord.rescope",
  threadRecordActivity: "threadRecord.activity",
  decisionsList: "decisions.list",
  decisionsConfirm: "decisions.confirm",
  decisionsCorrect: "decisions.correct",
  decisionsDiscard: "decisions.discard",
  decisionsWithdraw: "decisions.withdraw",
  decisionsRestore: "decisions.restore",
  decisionsAuthor: "decisions.author",
  decisionsRescope: "decisions.rescope",
  decisionsOverview: "decisions.overview",
  decisionsHistory: "decisions.history",
  threadWorkspaceGet: "threadWorkspace.get",
  threadTrackMessage: "threadWorkspace.trackMessage",
  threadUpdateAsk: "threadWorkspace.updateAsk",
  threadAsksRead: "threadWorkspace.asksRead",
  threadUpdateFlag: "threadWorkspace.updateFlag",
  threadFlagSource: "threadWorkspace.flagSource",
  threadUserTurnAges: "threadWorkspace.userTurnAges",
  threadListRead: "threadWorkspace.listRead",
  threadArtifactRead: "threadWorkspace.artifactRead",
  threadArtifactList: "threadWorkspace.artifactList",
  threadListUpdate: "threadWorkspace.update",
  threadBriefUpdate: "threadWorkspace.briefUpdate",
  channelsSubscribe: "channels.subscribe",
  channelsPosts: "channels.posts",
  channelsPost: "channels.post",
  channelsDispatch: "channels.dispatch",
  groupsCreateDesignDocument: "groups.createDesignDocument",
  groupsAttachExternalDocument: "groups.attachExternalDocument",
  groupsDispatch: "groups.dispatch",
  groupsImport: "groups.import",
  groupsSubscribe: "groups.subscribe",
  groupsHistory: "groups.history",
  groupsSearch: "groups.search",
  groupsOpenGoals: "groups.openGoals",
  groupsTicketStates: "groups.ticketStates",
  groupsMissingDocuments: "groups.missingDocuments",
  groupsGoalPhases: "groups.goalPhases",
  groupsGoalDecisionSources: "groups.goalDecisionSources",
  groupsGoalLanes: "groups.goalLanes",
  groupsGoalReviews: "groups.goalReviews",
  threadArtifactWrite: "threadWorkspace.artifactWrite",
  threadArtifactAnswer: "threadWorkspace.artifactAnswer",
  threadArtifactSubmit: "threadWorkspace.artifactSubmit",
  threadQuestionUpdate: "threadWorkspace.questionUpdate",
  threadQuestionDraft: "threadWorkspace.questionDraft",
  xwingEnvironmentsList: "xwingEnvironments.list",
  xwingEnvironmentsInspect: "xwingEnvironments.inspect",
  developmentEnvironmentsListCheckouts: "developmentEnvironments.listCheckouts",
  developmentEnvironmentsListUsage: "developmentEnvironments.listUsage",
  developmentEnvironmentsSelectCheckout: "developmentEnvironments.selectCheckout",
  developmentEnvironmentsUnlink: "developmentEnvironments.unlink",
  developmentEnvironmentsCreate: "developmentEnvironments.create",
  developmentEnvironmentsAttach: "developmentEnvironments.attach",
  developmentEnvironmentsRestore: "developmentEnvironments.restore",
  developmentEnvironmentsRepair: "developmentEnvironments.repair",
  developmentEnvironmentsListAppCommands: "developmentEnvironments.listAppCommands",
  developmentEnvironmentsStartApp: "developmentEnvironments.startApp",
  developmentEnvironmentsStopApp: "developmentEnvironments.stopApp",
  developmentEnvironmentsReadAppLogs: "developmentEnvironments.readAppLogs",
  developmentEnvironmentsAssessCleanup: "developmentEnvironments.assessCleanup",
  developmentEnvironmentsCleanUp: "developmentEnvironments.cleanUp",
  agentSessionsProgress: "agentSessions.progress",
  agentSessionsScan: "agentSessions.scan",
  agentSessionsImport: "agentSessions.import",
  assetsCreateUrl: "assets.createUrl",
  assetsPersistChatAttachments: "assets.persistChatAttachments",
  attachmentsCreateUploadUrl: "attachments.createUploadUrl",
  attachmentsDelete: "attachments.delete",

  mcpAppsCallTool: "mcpApps.callTool",
  mcpAppsToolInfo: "mcpApps.toolInfo",
  mcpAppsReadResource: "mcpApps.readResource",
  mcpAppsUpdateModelContext: "mcpApps.updateModelContext",

  providerUploadFeedback: "provider.uploadFeedback",
  providerAuthStart: "provider.auth.start",
  providerConsumeResetCredit: "provider.consumeResetCredit",
  providerAuthComplete: "provider.auth.complete",
  chatGptReconnectProfile: "provider.chatgpt.reconnect-profile",
  chatGptImportProfile: "provider.chatgpt.import-profile",
  chatGptHandoffSubscribe: "provider.chatgpt.handoff.subscribe",
  providerAuthRespond: "provider.auth.respond",
  providerAuthCancel: "provider.auth.cancel",
  providerAuthRemoveMethod: "provider.auth.removeMethod",
  providerAuthLogout: "provider.auth.logout",
  providerAuthSubscribe: "provider.auth.subscribe",
  providerInstallStart: "provider.install.start",
  providerInstallCancel: "provider.install.cancel",
  providerInstallSubscribe: "provider.install.subscribe",
  providerInstallRemove: "provider.install.remove",

  vcsPull: "vcs.pull",
  vcsRefreshStatus: "vcs.refreshStatus",
  vcsListRefs: "vcs.listRefs",
  vcsCreateWorktree: "vcs.createWorktree",
  vcsRemoveWorktree: "vcs.removeWorktree",
  vcsCreateRef: "vcs.createRef",
  vcsSwitchRef: "vcs.switchRef",
  vcsInit: "vcs.init",

  gitRunStackedAction: "git.runStackedAction",
  gitResolvePullRequest: "git.resolvePullRequest",
  gitPreparePullRequestThread: "git.preparePullRequestThread",

  reviewGetBranchCommits: "review.getBranchCommits",
  reviewGetDiffPreview: "review.getDiffPreview",
  reviewGenerateDiffGuide: "review.generateDiffGuide",
  reviewGetDiffFileContents: "review.getDiffFileContents",

  terminalOpen: "terminal.open",
  terminalAttach: "terminal.attach",
  terminalObserve: "terminal.observe",
  terminalWrite: "terminal.write",
  terminalResize: "terminal.resize",
  terminalClear: "terminal.clear",
  terminalClose: "terminal.close",
  terminalMove: "terminal.move",

  previewOpen: "preview.open",
  previewResize: "preview.resize",
  previewAdjust: "preview.adjust",
  previewClose: "preview.close",
  previewList: "preview.list",
  previewClearProfile: "preview.clearProfile",
  previewReportProfiles: "preview.reportProfiles",
  previewReportStatus: "preview.reportStatus",
  previewStopLocalServer: "preview.stopLocalServer",

  deviceConfigure: "device.configure",
  deviceList: "device.list",
  deviceTestHost: "device.testHost",
  deviceEasAccount: "device.easAccount",
  deviceSimlockIdentity: "device.simlockIdentity",
  deviceOpen: "device.open",
  deviceClose: "device.close",
  deviceShutdown: "device.shutdown",
  deviceDetail: "device.detail",
  deviceAction: "device.action",

  serverProbe: "server.probe",
  serverGetConfig: "server.getConfig",
  serverGetNpmRelease: "server.getNpmRelease",
  serverRefreshProviders: "server.refreshProviders",
  serverUpdateProvider: "server.updateProvider",
  serverUpdateServer: "server.updateServer",
  serverUpdateServerWithProgress: "server.updateServerWithProgress",
  serverCommitDesktopUpdate: "server.commitDesktopUpdate",
  serverUpsertKeybinding: "server.upsertKeybinding",
  serverRemoveKeybinding: "server.removeKeybinding",
  serverResetKeybindings: "server.resetKeybindings",
  serverRunStorageCleanup: "server.runStorageCleanup",
  serverGetStorageCleanupReport: "server.getStorageCleanupReport",
  serverGetThreadErasure: "server.getThreadErasure",
  serverRetryThreadErasure: "server.retryThreadErasure",
  serverGetStorageCleanupRemovals: "server.getStorageCleanupRemovals",
  serverGetDatabaseStorage: "server.getDatabaseStorage",
  serverGetWingTools: "server.getWingTools",
  serverRefreshWingTools: "server.refreshWingTools",
  serverInstallWingTool: "server.installWingTool",
  serverRemoveWingTool: "server.removeWingTool",
  serverApproveWingToolLedger: "server.approveWingToolLedger",
  serverReclaimDatabaseSpace: "server.reclaimDatabaseSpace",
  peerLinksList: "peerLinks.list",
  peerLinksLink: "peerLinks.link",
  peerLinksUnlink: "peerLinks.unlink",
  peerLinksAnswerRequest: "peerLinks.answerRequest",
  serverUpdateSettings: "server.updateSettings",
  serverRereadSettings: "server.rereadSettings",
  serverPreviewCompactionReplacement: "server.previewCompactionReplacement",
  threadSetCompactionOverride: "thread.setCompactionOverride",
  serverDiscoverSourceControl: "server.discoverSourceControl",
  serverCheckSecretSource: "server.checkSecretSource",
  serverSearchAcpRegistry: "server.searchAcpRegistry",
  serverPrepareAcpRegistryAgent: "server.prepareAcpRegistryAgent",
  serverUninstallAcpRegistryManagedBinary: "server.uninstallAcpRegistryManagedBinary",
  serverAcceptAcpRegistryUrlAuth: "server.acceptAcpRegistryUrlAuth",
  serverListAcpRegistrySessions: "server.listAcpRegistrySessions",
  serverImportAcpRegistrySession: "server.importAcpRegistrySession",
  serverDeleteAcpRegistrySession: "server.deleteAcpRegistrySession",
  serverListAcpRegistryProviders: "server.listAcpRegistryProviders",
  serverSetAcpRegistryProvider: "server.setAcpRegistryProvider",
  serverDisableAcpRegistryProvider: "server.disableAcpRegistryProvider",
  serverLogoutAcpRegistry: "server.logoutAcpRegistry",
  serverGetTraceDiagnostics: "server.getTraceDiagnostics",
  serverGetProcessDiagnostics: "server.getProcessDiagnostics",
  serverListConnectionAttempts: "server.listConnectionAttempts",
  serverGetHostResources: "server.getHostResources",
  throughputSummary: "throughput.summary",
  workMapSnapshot: "workMap.snapshot",
  serverGetProcessResourceHistory: "server.getProcessResourceHistory",
  serverGetResourceTelemetryHistory: "server.getResourceTelemetryHistory",
  serverRetryResourceTelemetry: "server.retryResourceTelemetry",
  serverCheckOtlpEndpoint: "server.checkOtlpEndpoint",
  serverListTextGeneratorModels: "server.listTextGeneratorModels",
  serverPrepareTriage: "server.prepareTriage",
  serverSignalProcess: "server.signalProcess",
  serverReportClientActivity: "server.reportClientActivity",
  serverRecordPhoneTiming: "server.recordPhoneTiming",
  serverGetUsageSummary: "server.getUsageSummary",
  serverRefreshUsageRates: "server.refreshUsageRates",
  serverGetThreadCost: "server.getThreadCost",
  serverGetAppSpend: "server.getAppSpend",

  scheduledTasksSubscribe: "scheduledTasks.subscribe",
  scheduledTasksSubscribeSummaries: "scheduledTasks.subscribeSummaries",
  profilesSubscribe: "profiles.subscribe",
  profilesUpdate: "profiles.update",

  calendarSubscribe: "calendar.subscribe",
  calendarUpsert: "calendar.upsert",
  calendarDelete: "calendar.delete",
  calendarRefresh: "calendar.refresh",
  calendarAgenda: "calendar.agenda",
  mcpSignInSubscribe: "mcpSignIn.subscribe",
  mcpSignInBegin: "mcpSignIn.begin",
  mcpSignInSignOut: "mcpSignIn.signOut",
  mcpServerTest: "mcpServers.test",
  bitwingTickets: "bitwing.tickets",
  bitwingTicket: "bitwing.ticket",
  bitwingGroups: "bitwing.groups",
  scheduledTasksUpsert: "scheduledTasks.upsert",
  notificationsSubscribe: "notifications.subscribe",
  notificationsUpdate: "notifications.update",
  notificationsMarkAllRead: "notifications.markAllRead",
  messageFollowUpsList: "messageFollowUps.list",
  messageFollowUpsUpdate: "messageFollowUps.update",

  scheduledTasksSetEnabled: "scheduledTasks.setEnabled",
  scheduledTasksDelete: "scheduledTasks.delete",
  scheduledTasksRunNow: "scheduledTasks.runNow",
  scheduledTasksRotateWebhookToken: "scheduledTasks.rotateWebhookToken",
  secretsAnswerRequest: "secrets.answerRequest",
  scheduledTasksListWebhookDeliveries: "scheduledTasks.listWebhookDeliveries",
  scheduledTasksGetWebhookDelivery: "scheduledTasks.getWebhookDelivery",
  scheduledTasksListRuns: "scheduledTasks.listRuns",
  scheduledTasksSetThreadEnabled: "scheduledTasks.setThreadEnabled",

  pullRequestsList: "pullRequests.list",
  pullRequestsListStats: "pullRequests.listStats",
  pullRequestsFilterOptions: "pullRequests.filterOptions",
  pullRequestsSummary: "pullRequests.summary",
  pullRequestsRouting: "pullRequests.routing",
  pullRequestsRoutingIdentity: "pullRequests.routingIdentity",
  pullRequestsStack: "pullRequests.stack",
  pullRequestsLinkedThreads: "pullRequests.linkedThreads",
  pullRequestsDetail: "pullRequests.detail",
  pullRequestsPreview: "pullRequests.preview",
  pullRequestsChecks: "pullRequests.checks",
  pullRequestsActivity: "pullRequests.activity",
  pullRequestsReviewGuide: "pullRequests.reviewGuide",
  pullRequestsGenerateReviewGuide: "pullRequests.generateReviewGuide",
  pullRequestsThreadComments: "pullRequests.threadComments",
  pullRequestsDiffFileContents: "pullRequests.diffFileContents",
  pullRequestsFilesViewed: "pullRequests.filesViewed",
  pullRequestsChangeBreakdown: "pullRequests.changeBreakdown",
  pullRequestsSetFilesViewed: "pullRequests.setFilesViewed",
  pullRequestsRunAction: "pullRequests.runAction",
  pullRequestsUpdate: "pullRequests.update",
  pullRequestsComment: "pullRequests.comment",
  pullRequestsUpdateComment: "pullRequests.updateComment",
  pullRequestsSubmitReview: "pullRequests.submitReview",
  pullRequestsReplyToThread: "pullRequests.replyToThread",
  pullRequestsSetThreadResolution: "pullRequests.setThreadResolution",
  pullRequestsSetReaction: "pullRequests.setReaction",
  pullRequestsInvalidate: "pullRequests.invalidate",
  pullRequestsReportState: "pullRequests.reportState",
  pullRequestsSubscribeRefreshes: "pullRequests.subscribeRefreshes",
  pullRequestsSubscribeLinkedThreadRefreshes: "pullRequests.subscribeLinkedThreadRefreshes",
  pullRequestsReviewerCandidates: "pullRequests.reviewerCandidates",
  pullRequestsRequestReviewers: "pullRequests.requestReviewers",
  pullRequestsLabelCandidates: "pullRequests.labelCandidates",
  pullRequestsSetLabels: "pullRequests.setLabels",

  sourceControlLookupRepository: "sourceControl.lookupRepository",
  sourceControlPublishRepository: "sourceControl.publishRepository",
  sourceControlSignInStart: "sourceControl.signInStart",
  sourceControlSignInWait: "sourceControl.signInWait",
  sourceControlSignInCancel: "sourceControl.signInCancel",
  sourceControlAppAccess: "sourceControl.appAccess",
  sourceControlStarred: "sourceControl.starred",
  sourceControlStar: "sourceControl.star",
  sourceControlFileLink: "sourceControl.fileLink",
  projectCloneStart: "projectClone.start",
  projectCloneCancel: "projectClone.cancel",
  projectCloneRetry: "projectClone.retry",
  subscribeProjectClones: "subscribeProjectClones",

  subscribeVcsStatus: "subscribeVcsStatus",
  subscribeVcsBranch: "subscribeVcsBranch",
  vcsRefreshBranch: "vcs.refreshBranch",
  subscribeWorktreeSetup: "subscribeWorktreeSetup",
  worktreeSetupCancel: "worktreeSetup.cancel",
  subscribeTerminalMetadata: "subscribeTerminalMetadata",
  subscribePreviewEvents: "subscribePreviewEvents",
  subscribeDiscoveredLocalServers: "subscribeDiscoveredLocalServers",
  subscribeDeviceState: "subscribeDeviceState",
  subscribeServerConfig: "subscribeServerConfig",
  subscribeServerLifecycle: "subscribeServerLifecycle",
  subscribeAuthAccess: "subscribeAuthAccess",
  subscribeResourceTelemetry: "subscribeResourceTelemetry",
} as const;

const WsServerUpsertKeybindingRpc = Rpc.make(WS_METHODS.serverUpsertKeybinding, {
  payload: ServerUpsertKeybindingInput,
  success: ServerUpsertKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerRemoveKeybindingRpc = Rpc.make(WS_METHODS.serverRemoveKeybinding, {
  payload: ServerRemoveKeybindingInput,
  success: ServerRemoveKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerResetKeybindingsRpc = Rpc.make(WS_METHODS.serverResetKeybindings, {
  payload: Schema.Struct({}),
  success: ServerRemoveKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerProbeRpc = Rpc.make(WS_METHODS.serverProbe, {
  payload: Schema.Struct({}),
  success: Schema.Struct({}),
  error: EnvironmentAuthorizationError,
});

const WsServerGetConfigRpc = Rpc.make(WS_METHODS.serverGetConfig, {
  payload: Schema.Struct({}),
  success: ServerConfig,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
});

export const WsServerRefreshProvidersRpc = Rpc.make(WS_METHODS.serverRefreshProviders, {
  payload: Schema.Struct({
    instanceId: Schema.optional(ProviderInstanceId),
    cwd: Schema.optional(TrimmedNonEmptyString),
    fresh: Schema.optional(Schema.Boolean),
    /** Bypass model caches; explicit rediscovery may open sessions, background refreshes must not. */
    refreshModels: Schema.optional(Schema.Boolean),
    /**
     * A model picker opened: refetch a model manifest older than a few minutes and probe providers
     * only when it changed. The other fields are ignored and the config stream carries the result.
     */
    modelCatalogOnly: Schema.optional(Schema.Boolean),
    /** Read secret references again; unlocking a vault can prompt on the host, so only explicit user refreshes ask. */
    reloadSecrets: Schema.optional(Schema.Boolean),
    /**
     * Reply without snapshots, or with only the requested instance's cwd snapshot. Snapshots then
     * reach the client only through these replies, so another client's scan shows on its next
     * refresh, at most one TTL later.
     */
    workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean),
    /** As on `subscribeServerConfig`: add /usage-limits to the replied snapshot. */
    usageLimitsCommand: Schema.optional(Schema.Boolean),
    /** As on `subscribeServerConfig`: a failed cwd scan replies with the machine catalog as a pending snapshot. */
    providerCatalogsOnDemand: Schema.optional(Schema.Boolean),
    /**
     * Reply with no providers; the config stream carries the result. For callers that only wait
     * for the refresh. Ignored with `instanceId` and `cwd`, whose reply is the snapshot.
     */
    omitProviders: Schema.optional(Schema.Boolean),
    /**
     * With `providerCatalogsOnDemand`, a cwd reply also carries the machine slash command names
     * and skills with their `catalogDigest`. Sent by a client whose held lists are not current.
     */
    machineCatalog: Schema.optional(Schema.Boolean),
  }),
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([EnvironmentAuthorizationError, ProviderSetupError]),
});

const WsServerUpdateProviderRpc = Rpc.make(WS_METHODS.serverUpdateProvider, {
  payload: ServerProviderUpdateInput,
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([ServerProviderUpdateError, EnvironmentAuthorizationError]),
});

const ProviderSetupRpcError = Schema.Union([ProviderSetupError, EnvironmentAuthorizationError]);

const WsProviderConsumeResetCreditRpc = Rpc.make(WS_METHODS.providerConsumeResetCredit, {
  payload: ProviderConsumeResetCreditInput,
  success: ProviderConsumeResetCreditResult,
  error: Schema.Union([ProviderSetupError, UsageLimitSourceError, EnvironmentAuthorizationError]),
});

const WsProviderAuthStartRpc = Rpc.make(WS_METHODS.providerAuthStart, {
  payload: ProviderAuthStartInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthRespondRpc = Rpc.make(WS_METHODS.providerAuthRespond, {
  payload: ProviderAuthRespondInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthCompleteRpc = Rpc.make(WS_METHODS.providerAuthComplete, {
  payload: ProviderAuthCompleteInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsChatGptReconnectProfileRpc = Rpc.make(WS_METHODS.chatGptReconnectProfile, {
  payload: ChatGptReconnectProfileInput,
  success: Schema.NullOr(ChatGptReconnectProfile),
  error: ProviderSetupRpcError,
});
const WsChatGptImportProfileRpc = Rpc.make(WS_METHODS.chatGptImportProfile, {
  payload: ChatGptImportProfileInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});
const WsChatGptHandoffSubscribeRpc = Rpc.make(WS_METHODS.chatGptHandoffSubscribe, {
  payload: ChatGptHandoffInput,
  success: ChatGptHandoffState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderAuthCancelRpc = Rpc.make(WS_METHODS.providerAuthCancel, {
  payload: ProviderAuthCancelInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthRemoveMethodRpc = Rpc.make(WS_METHODS.providerAuthRemoveMethod, {
  payload: ProviderAuthRemoveMethodInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthLogoutRpc = Rpc.make(WS_METHODS.providerAuthLogout, {
  payload: ProviderSetupInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthSubscribeRpc = Rpc.make(WS_METHODS.providerAuthSubscribe, {
  payload: ProviderSetupInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderInstallStartRpc = Rpc.make(WS_METHODS.providerInstallStart, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsProviderInstallCancelRpc = Rpc.make(WS_METHODS.providerInstallCancel, {
  payload: ProviderInstallCancelInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsProviderInstallSubscribeRpc = Rpc.make(WS_METHODS.providerInstallSubscribe, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderInstallRemoveRpc = Rpc.make(WS_METHODS.providerInstallRemove, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsServerGetNpmReleaseRpc = Rpc.make(WS_METHODS.serverGetNpmRelease, {
  payload: ServerNpmReleaseInput,
  success: Schema.NullOr(ServerNpmRelease),
  error: Schema.Union([ServerNpmReleaseError, EnvironmentAuthorizationError]),
});

const WsServerUpdateServerRpc = Rpc.make(WS_METHODS.serverUpdateServer, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

const WsServerUpdateServerWithProgressRpc = Rpc.make(WS_METHODS.serverUpdateServerWithProgress, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateProgressEvent,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsServerCommitDesktopUpdateRpc = Rpc.make(WS_METHODS.serverCommitDesktopUpdate, {
  payload: DesktopUpdateCommitInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

const WsServerRunStorageCleanupRpc = Rpc.make(WS_METHODS.serverRunStorageCleanup, {
  payload: Schema.Struct({}),
  success: StorageCleanupReport,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});
/** Deleted threads whose messages could not be erased. */
const ThreadErasure = Schema.Struct({ failed: NonNegativeInt });
const WsServerGetThreadErasureRpc = Rpc.make(WS_METHODS.serverGetThreadErasure, {
  payload: Schema.Struct({}),
  success: ThreadErasure,
  stream: true,
  error: EnvironmentAuthorizationError,
});
const WsServerRetryThreadErasureRpc = Rpc.make(WS_METHODS.serverRetryThreadErasure, {
  payload: Schema.Struct({}),
  success: ThreadErasure,
  error: EnvironmentAuthorizationError,
});
const WsServerGetStorageCleanupReportRpc = Rpc.make(WS_METHODS.serverGetStorageCleanupReport, {
  payload: Schema.Struct({}),
  success: Schema.NullOr(StorageCleanupReport),
  stream: true,
  error: EnvironmentAuthorizationError,
});
const WsServerGetStorageCleanupRemovalsRpc = Rpc.make(WS_METHODS.serverGetStorageCleanupRemovals, {
  payload: Schema.Struct({}),
  success: Schema.Array(StorageCleanupRemoval),
  stream: true,
  error: EnvironmentAuthorizationError,
});

const WsServerGetDatabaseStorageRpc = Rpc.make(WS_METHODS.serverGetDatabaseStorage, {
  payload: Schema.Struct({}),
  success: Schema.NullOr(DatabaseStorageStatus),
  stream: true,
  error: EnvironmentAuthorizationError,
});

const WsServerGetWingToolsRpc = Rpc.make(WS_METHODS.serverGetWingTools, {
  payload: Schema.Struct({}),
  success: WingToolsStatus,
  stream: true,
  error: EnvironmentAuthorizationError,
});

const WsServerRefreshWingToolsRpc = Rpc.make(WS_METHODS.serverRefreshWingTools, {
  payload: Schema.Struct({}),
  error: EnvironmentAuthorizationError,
});

const WsServerInstallWingToolRpc = Rpc.make(WS_METHODS.serverInstallWingTool, {
  payload: WingToolLifecycleInput,
  error: Schema.Union([WingToolLifecycleError, EnvironmentAuthorizationError]),
});

const WsServerRemoveWingToolRpc = Rpc.make(WS_METHODS.serverRemoveWingTool, {
  payload: WingToolLifecycleInput,
  error: Schema.Union([WingToolLifecycleError, EnvironmentAuthorizationError]),
});

const WsServerApproveWingToolLedgerRpc = Rpc.make(WS_METHODS.serverApproveWingToolLedger, {
  payload: WingToolLedgerApprovalInput,
  error: Schema.Union([WingToolLifecycleError, EnvironmentAuthorizationError]),
});

const WsServerReclaimDatabaseSpaceRpc = Rpc.make(WS_METHODS.serverReclaimDatabaseSpace, {
  payload: Schema.Struct({}),
  error: Schema.Union([DatabaseReclaimError, EnvironmentAuthorizationError]),
});

const WsPeerLinksListRpc = Rpc.make(WS_METHODS.peerLinksList, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ links: Schema.Array(PeerLinkSummary) }),
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksLinkRpc = Rpc.make(WS_METHODS.peerLinksLink, {
  payload: PeerLinkCreateInput,
  success: PeerLink,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksUnlinkRpc = Rpc.make(WS_METHODS.peerLinksUnlink, {
  payload: PeerLinkRemoveInput,
  success: PeerLinkRemoveResult,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksAnswerRequestRpc = Rpc.make(WS_METHODS.peerLinksAnswerRequest, {
  payload: PeerLinkRequestAnswerInput,
  error: Schema.Union([PeerLinkRequestError, EnvironmentAuthorizationError]),
});

const WsThreadSetCompactionOverrideRpc = Rpc.make(WS_METHODS.threadSetCompactionOverride, {
  payload: Schema.Struct({
    commandId: CommandId,
    threadId: ThreadId,
    compactionOverride: ThreadCompactionOverrideUpdate,
  }),
  success: Schema.Struct({ sequence: NonNegativeInt }),
  error: Schema.Union([OrchestrationV2DispatchCommandError, EnvironmentAuthorizationError]),
});

const WsServerPreviewCompactionReplacementRpc = Rpc.make(
  WS_METHODS.serverPreviewCompactionReplacement,
  {
    payload: ProviderCompactionReplacement,
    success: ProviderCompactionReplacementPreview,
    error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
  },
);

/** Reads the settings files again, for a user who has just repaired one. */
const WsServerRereadSettingsRpc = Rpc.make(WS_METHODS.serverRereadSettings, {
  payload: Schema.Struct({}),
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerUpdateSettingsRpc = Rpc.make(WS_METHODS.serverUpdateSettings, {
  payload: Schema.Struct({
    patch: ClientServerSettingsPatch,
    providerInstanceMutation: Schema.optionalKey(ProviderInstanceMutation),
  }),
  success: ServerSettings,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerDiscoverSourceControlRpc = Rpc.make(WS_METHODS.serverDiscoverSourceControl, {
  payload: Schema.Struct({}),
  success: SourceControlDiscoveryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerCheckSecretSourceRpc = Rpc.make(WS_METHODS.serverCheckSecretSource, {
  payload: Schema.Struct({ source: SecretReference }),
  success: SecretSourceCheckResult,
  error: EnvironmentAuthorizationError,
});

const WsServerSearchAcpRegistryRpc = Rpc.make(WS_METHODS.serverSearchAcpRegistry, {
  payload: AcpRegistrySearchInput,
  success: AcpRegistrySearchResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerPrepareAcpRegistryAgentRpc = Rpc.make(WS_METHODS.serverPrepareAcpRegistryAgent, {
  payload: AcpRegistryPrepareInput,
  success: AcpRegistryPrepareResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerUninstallAcpRegistryManagedBinaryRpc = Rpc.make(
  WS_METHODS.serverUninstallAcpRegistryManagedBinary,
  {
    payload: AcpRegistryManagedBinaryUninstallInput,
    success: AcpRegistryManagedBinaryUninstallResult,
    error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
  },
);

const WsServerAcceptAcpRegistryUrlAuthRpc = Rpc.make(WS_METHODS.serverAcceptAcpRegistryUrlAuth, {
  payload: AcpRegistryAcceptUrlAuthInput,
  success: AcpRegistryAcceptUrlAuthResult,
  error: EnvironmentAuthorizationError,
});

const WsServerListAcpRegistrySessionsRpc = Rpc.make(WS_METHODS.serverListAcpRegistrySessions, {
  payload: AcpRegistryListSessionsInput,
  success: AcpRegistryListSessionsResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerImportAcpRegistrySessionRpc = Rpc.make(WS_METHODS.serverImportAcpRegistrySession, {
  payload: AcpRegistryImportSessionInput,
  success: AcpRegistryImportSessionResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerDeleteAcpRegistrySessionRpc = Rpc.make(WS_METHODS.serverDeleteAcpRegistrySession, {
  payload: AcpRegistryDeleteSessionInput,
  success: AcpRegistryDeleteSessionResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerListAcpRegistryProvidersRpc = Rpc.make(WS_METHODS.serverListAcpRegistryProviders, {
  payload: AcpRegistryListProvidersInput,
  success: AcpRegistryListProvidersResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerSetAcpRegistryProviderRpc = Rpc.make(WS_METHODS.serverSetAcpRegistryProvider, {
  payload: AcpRegistrySetProviderInput,
  success: AcpRegistrySetProviderResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerDisableAcpRegistryProviderRpc = Rpc.make(
  WS_METHODS.serverDisableAcpRegistryProvider,
  {
    payload: AcpRegistryDisableProviderInput,
    success: AcpRegistryDisableProviderResult,
    error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
  },
);

const WsServerLogoutAcpRegistryRpc = Rpc.make(WS_METHODS.serverLogoutAcpRegistry, {
  payload: AcpRegistryLogoutInput,
  success: AcpRegistryLogoutResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerGetTraceDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetTraceDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerTraceDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerListConnectionAttemptsRpc = Rpc.make(WS_METHODS.serverListConnectionAttempts, {
  payload: ServerListConnectionAttemptsInput,
  success: ServerListConnectionAttemptsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetProcessDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetProcessDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerProcessDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetHostResourcesRpc = Rpc.make(WS_METHODS.serverGetHostResources, {
  payload: Schema.Struct({}),
  success: HostResourcesSnapshot,
  error: EnvironmentAuthorizationError,
});

const WsThroughputSummaryRpc = Rpc.make(WS_METHODS.throughputSummary, {
  payload: ThroughputSummaryInput,
  success: ThroughputSummary,
  error: EnvironmentAuthorizationError,
});

const WsWorkMapSnapshotRpc = Rpc.make(WS_METHODS.workMapSnapshot, {
  payload: WorkMapSnapshotInput,
  success: WorkMapEnvironmentSnapshot,
  error: EnvironmentAuthorizationError,
});

const WsServerGetProcessResourceHistoryRpc = Rpc.make(WS_METHODS.serverGetProcessResourceHistory, {
  payload: ServerProcessResourceHistoryInput,
  success: ServerProcessResourceHistoryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetResourceTelemetryHistoryRpc = Rpc.make(
  WS_METHODS.serverGetResourceTelemetryHistory,
  {
    payload: ResourceTelemetryHistoryInput,
    success: ResourceTelemetryHistory,
    error: EnvironmentAuthorizationError,
  },
);

const WsServerRetryResourceTelemetryRpc = Rpc.make(WS_METHODS.serverRetryResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetryRetryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerCheckOtlpEndpointRpc = Rpc.make(WS_METHODS.serverCheckOtlpEndpoint, {
  payload: OtlpEndpointCheckInput,
  success: OtlpEndpointCheckResult,
  error: EnvironmentAuthorizationError,
});

const WsServerListTextGeneratorModelsRpc = Rpc.make(WS_METHODS.serverListTextGeneratorModels, {
  payload: ListTextGeneratorModelsInput,
  success: ListTextGeneratorModelsResult,
  error: Schema.Union([TextGeneratorError, EnvironmentAuthorizationError]),
});

const WsServerPrepareTriageRpc = Rpc.make(WS_METHODS.serverPrepareTriage, {
  payload: ServerPrepareTriageInput,
  success: ServerPrepareTriageResult,
  error: Schema.Union([ServerPrepareTriageError, EnvironmentAuthorizationError]),
});

const WsServerGetUsageSummaryRpc = Rpc.make(WS_METHODS.serverGetUsageSummary, {
  payload: UsageSummaryInput,
  success: UsageSummary,
  error: Schema.Union([EnvironmentAuthorizationError, UsageReadError]),
});

const WsServerRefreshUsageRatesRpc = Rpc.make(WS_METHODS.serverRefreshUsageRates, {
  payload: Schema.Struct({}),
  success: UsagePricing,
  error: EnvironmentAuthorizationError,
});

const WsServerGetThreadCostRpc = Rpc.make(WS_METHODS.serverGetThreadCost, {
  payload: ThreadCostInput,
  success: ThreadCost,
  error: EnvironmentAuthorizationError,
});

const WsServerGetAppSpendRpc = Rpc.make(WS_METHODS.serverGetAppSpend, {
  payload: AppSpendInput,
  success: AppSpend,
  error: Schema.Union([EnvironmentAuthorizationError, UsageReadError]),
});

const WsServerSignalProcessRpc = Rpc.make(WS_METHODS.serverSignalProcess, {
  payload: ServerSignalProcessInput,
  success: ServerSignalProcessResult,
  error: EnvironmentAuthorizationError,
});

const WsServerRecordPhoneTimingRpc = Rpc.make(WS_METHODS.serverRecordPhoneTiming, {
  payload: PhoneTiming,
  error: EnvironmentAuthorizationError,
});

const WsServerReportClientActivityRpc = Rpc.make(WS_METHODS.serverReportClientActivity, {
  payload: ClientActivityReportInput,
  error: EnvironmentAuthorizationError,
});

const PullRequestRpcError = Schema.Union([
  PullRequestUnavailableError,
  PullRequestOperationError,
  EnvironmentAuthorizationError,
]);

const WsPullRequestsListRpc = Rpc.make(WS_METHODS.pullRequestsList, {
  payload: PullRequestListInput,
  success: PullRequestListResult,
  error: PullRequestRpcError,
});

// GitHub line counts cost 40-60% of the listing read; fetch separately so rows arrive first.
const WsPullRequestsListStatsRpc = Rpc.make(WS_METHODS.pullRequestsListStats, {
  payload: PullRequestListStatsInput,
  success: PullRequestListStatsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsFilterOptionsRpc = Rpc.make(WS_METHODS.pullRequestsFilterOptions, {
  payload: PullRequestFilterOptionsInput,
  success: PullRequestFilterOptions,
  error: PullRequestRpcError,
});

const WsPullRequestsRoutingRpc = Rpc.make(WS_METHODS.pullRequestsRouting, {
  payload: PullRequestRef,
  success: PullRequestRoutingResult,
  error: PullRequestRpcError,
});

const WsPullRequestsRoutingIdentityRpc = Rpc.make(WS_METHODS.pullRequestsRoutingIdentity, {
  payload: PullRequestRoutingIdentityInput,
  success: PullRequestRoutingIdentityResult,
  error: PullRequestRpcError,
});

const WsPullRequestsSummaryRpc = Rpc.make(WS_METHODS.pullRequestsSummary, {
  payload: PullRequestRef,
  success: PullRequestSummary,
  error: PullRequestRpcError,
});

const WsPullRequestsStackRpc = Rpc.make(WS_METHODS.pullRequestsStack, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestStack),
  error: PullRequestRpcError,
});

const WsPullRequestsLinkedThreadsRpc = Rpc.make(WS_METHODS.pullRequestsLinkedThreads, {
  payload: PullRequestRef,
  success: PullRequestLinkedThreadsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsDetailRpc = Rpc.make(WS_METHODS.pullRequestsDetail, {
  payload: PullRequestRef,
  success: PullRequestDetail,
  error: PullRequestRpcError,
});

const WsPullRequestsPreviewRpc = Rpc.make(WS_METHODS.pullRequestsPreview, {
  payload: PullRequestRef,
  success: PullRequestPreview,
  error: PullRequestRpcError,
});

const WsPullRequestsChecksRpc = Rpc.make(WS_METHODS.pullRequestsChecks, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestChecks),
  error: PullRequestRpcError,
});

const WsPullRequestsActivityRpc = Rpc.make(WS_METHODS.pullRequestsActivity, {
  payload: PullRequestRef,
  success: PullRequestActivity,
  error: PullRequestRpcError,
});

const WsPullRequestsReviewGuideRpc = Rpc.make(WS_METHODS.pullRequestsReviewGuide, {
  payload: PullRequestRef,
  success: PullRequestReviewGuideResult,
  error: PullRequestRpcError,
});

const WsPullRequestsGenerateReviewGuideRpc = Rpc.make(WS_METHODS.pullRequestsGenerateReviewGuide, {
  payload: PullRequestGenerateReviewGuideInput,
  success: PullRequestReviewGuideResult,
  error: PullRequestRpcError,
});

const WsPullRequestsThreadCommentsRpc = Rpc.make(WS_METHODS.pullRequestsThreadComments, {
  payload: PullRequestThreadCommentsInput,
  success: PullRequestThreadCommentsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsDiffFileContentsRpc = Rpc.make(WS_METHODS.pullRequestsDiffFileContents, {
  payload: PullRequestDiffFileContentsInput,
  success: PullRequestDiffFileContentsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestsFilesViewed, {
  payload: PullRequestRef,
  success: PullRequestFilesViewedResult,
  error: PullRequestRpcError,
});

const WsPullRequestsChangeBreakdownRpc = Rpc.make(WS_METHODS.pullRequestsChangeBreakdown, {
  payload: PullRequestRef,
  success: PullRequestChangeBreakdown,
  error: PullRequestRpcError,
});

const WsPullRequestsSetFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestsSetFilesViewed, {
  payload: PullRequestSetFilesViewedInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsRunActionRpc = Rpc.make(WS_METHODS.pullRequestsRunAction, {
  payload: PullRequestActionInput,
  // Undefined unless asked for with replyWithSummary, or when the host's reply lacked it.
  success: Schema.UndefinedOr(PullRequestSummary),
  error: PullRequestRpcError,
});

const WsPullRequestsUpdateRpc = Rpc.make(WS_METHODS.pullRequestsUpdate, {
  payload: PullRequestUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsCommentRpc = Rpc.make(WS_METHODS.pullRequestsComment, {
  payload: PullRequestCommentInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsUpdateCommentRpc = Rpc.make(WS_METHODS.pullRequestsUpdateComment, {
  payload: PullRequestCommentUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSubmitReviewRpc = Rpc.make(WS_METHODS.pullRequestsSubmitReview, {
  payload: PullRequestSubmitReviewInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsReplyToThreadRpc = Rpc.make(WS_METHODS.pullRequestsReplyToThread, {
  payload: PullRequestThreadReplyInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSetThreadResolutionRpc = Rpc.make(WS_METHODS.pullRequestsSetThreadResolution, {
  payload: PullRequestThreadResolutionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSetReactionRpc = Rpc.make(WS_METHODS.pullRequestsSetReaction, {
  payload: PullRequestReactionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsInvalidateRpc = Rpc.make(WS_METHODS.pullRequestsInvalidate, {
  payload: PullRequestInvalidateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsReportStateRpc = Rpc.make(WS_METHODS.pullRequestsReportState, {
  payload: PullRequestReportStateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSubscribeRefreshesRpc = Rpc.make(WS_METHODS.pullRequestsSubscribeRefreshes, {
  payload: Schema.Struct({}),
  success: NonNegativeInt,
  error: EnvironmentAuthorizationError,
  stream: true,
});

// Separate from the refreshes above so linked-thread changes don't refetch forge-backed reads.
const WsPullRequestsSubscribeLinkedThreadRefreshesRpc = Rpc.make(
  WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes,
  {
    payload: Schema.Struct({}),
    success: NonNegativeInt,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

// Fetch reviewer candidates only when the menu opens to avoid unused host requests.
const WsPullRequestsReviewerCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsReviewerCandidates, {
  payload: PullRequestReviewerCandidatesInput,
  success: PullRequestReviewerCandidateList,
  error: PullRequestRpcError,
});

const WsPullRequestsRequestReviewersRpc = Rpc.make(WS_METHODS.pullRequestsRequestReviewers, {
  payload: PullRequestReviewerRequestInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsLabelCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsLabelCandidates, {
  payload: PullRequestRef,
  success: PullRequestLabelCandidateList,
  error: PullRequestRpcError,
});

const WsPullRequestsSetLabelsRpc = Rpc.make(WS_METHODS.pullRequestsSetLabels, {
  payload: PullRequestLabelChangeInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsSourceControlLookupRepositoryRpc = Rpc.make(WS_METHODS.sourceControlLookupRepository, {
  payload: SourceControlRepositoryLookupInput,
  success: SourceControlRepositoryInfo,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

// Starts a device-flow sign-in the server finishes on its own, so a client can leave meanwhile.
const WsSourceControlSignInStartRpc = Rpc.make(WS_METHODS.sourceControlSignInStart, {
  payload: SourceControlSignInInput,
  success: SourceControlSignInPrompt,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

// Resolves when the sign-in `signInStart` began ends, however long the user takes.
const WsSourceControlSignInWaitRpc = Rpc.make(WS_METHODS.sourceControlSignInWait, {
  payload: SourceControlSignInInput,
  success: SourceControlSignInResult,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

// Ends the sign-in `signInStart` began, so approving the code afterwards signs nothing in.
const WsSourceControlSignInCancelRpc = Rpc.make(WS_METHODS.sourceControlSignInCancel, {
  payload: SourceControlSignInInput,
  success: Schema.Void,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

const WsSourceControlAppAccessRpc = Rpc.make(WS_METHODS.sourceControlAppAccess, {
  payload: SourceControlAppAccessInput,
  success: SourceControlAppAccess,
  error: EnvironmentAuthorizationError,
});

// False when the server's forge account has not starred the repository or the forge cannot say.
const WsSourceControlStarredRpc = Rpc.make(WS_METHODS.sourceControlStarred, {
  payload: SourceControlStarredInput,
  success: Schema.Boolean,
  error: EnvironmentAuthorizationError,
});

// Stars the repository as the server's forge account. False when the forge refused or cannot star.
const WsSourceControlStarRpc = Rpc.make(WS_METHODS.sourceControlStar, {
  payload: SourceControlStarredInput,
  success: Schema.Boolean,
  error: EnvironmentAuthorizationError,
});

// The forge's web view of a host file, read from local git refs without fetching.
const WsSourceControlFileLinkRpc = Rpc.make(WS_METHODS.sourceControlFileLink, {
  payload: SourceControlFileLinkInput,
  success: SourceControlFileLink,
  error: EnvironmentAuthorizationError,
});

// Returns when the project exists and cloning starts; progress uses the subscription.
const WsProjectCloneStartRpc = Rpc.make(WS_METHODS.projectCloneStart, {
  payload: ProjectCloneStartInput,
  success: ProjectCloneStartResult,
  error: Schema.Union([
    SourceControlRepositoryError,
    OrchestrationDispatchCommandError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectCloneCancelRpc = Rpc.make(WS_METHODS.projectCloneCancel, {
  payload: ProjectCloneActionInput,
  success: ProjectCloneActionResult,
  error: EnvironmentAuthorizationError,
});

const WsProjectCloneRetryRpc = Rpc.make(WS_METHODS.projectCloneRetry, {
  payload: ProjectCloneActionInput,
  success: ProjectCloneActionResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSubscribeProjectClonesRpc = Rpc.make(WS_METHODS.subscribeProjectClones, {
  payload: ProjectCloneSubscribeInput,
  success: ProjectCloneListEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSourceControlPublishRepositoryRpc = Rpc.make(WS_METHODS.sourceControlPublishRepository, {
  payload: SourceControlPublishRepositoryInput,
  success: SourceControlPublishRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsProjectsSearchEntriesRpc = Rpc.make(WS_METHODS.projectsSearchEntries, {
  payload: ProjectSearchEntriesInput,
  success: ProjectSearchEntriesResult,
  error: Schema.Union([ProjectSearchEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsSearchContentsRpc = Rpc.make(WS_METHODS.projectsSearchContents, {
  payload: ProjectSearchContentsInput,
  success: ProjectSearchContentsResult,
  error: Schema.Union([ProjectSearchContentsError, EnvironmentAuthorizationError]),
});

const WsProjectsListEntriesRpc = Rpc.make(WS_METHODS.projectsListEntries, {
  payload: ProjectListEntriesInput,
  success: ProjectListEntriesResult,
  error: Schema.Union([ProjectListEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsListIgnoredFilesRpc = Rpc.make(WS_METHODS.projectsListIgnoredFiles, {
  payload: ProjectListIgnoredFilesInput,
  success: ProjectListIgnoredFilesResult,
  error: Schema.Union([ProjectListEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsReadFileRpc = Rpc.make(WS_METHODS.projectsReadFile, {
  payload: ProjectReadFileInput,
  success: ProjectReadFileResult,
  error: Schema.Union([ProjectReadFileError, EnvironmentAuthorizationError]),
});

const WsProjectsWriteFileRpc = Rpc.make(WS_METHODS.projectsWriteFile, {
  payload: ProjectWriteFileInput,
  success: ProjectWriteFileResult,
  error: Schema.Union([ProjectWriteFileError, EnvironmentAuthorizationError]),
});

const WsProjectsAllowOutsideEditsRpc = Rpc.make(WS_METHODS.projectsAllowOutsideEdits, {
  payload: ProjectAllowOutsideEditsInput,
  success: OutsideWorkspaceEditGrant,
  error: Schema.Union([ProjectWriteFileError, EnvironmentAuthorizationError]),
});

const WsProjectsRevokeOutsideEditsRpc = Rpc.make(WS_METHODS.projectsRevokeOutsideEdits, {
  payload: ProjectRevokeOutsideEditsInput,
  error: Schema.Union([ProjectWriteFileError, EnvironmentAuthorizationError]),
});

/** What deleting a project or threads would erase, for the question before it. */
const WsProjectsPreviewDeletionRpc = Rpc.make(WS_METHODS.projectsPreviewDeletion, {
  payload: Schema.Union([
    Schema.Struct({ projectId: ProjectId }),
    Schema.Struct({ threadIds: Schema.Array(ThreadId) }),
  ]),
  success: Schema.Struct({
    /** As thread lists count: archived ones too, but no side chats or helpers, which go along. */
    threadCount: NonNegativeInt,
    hasSideChats: Schema.Boolean,
    /** Whether subagents go along, as with a project. Also ones left from deleted threads. */
    hasSubagents: Schema.Boolean,
    /** Whether a fork that stays shows a part of them or of their side chats. */
    hasForks: Schema.Boolean,
    /**
     * For each thread that was asked about, or for the project: stands for exactly the threads and
     * side chats that go. Deleting hands it back.
     */
    confirmed: Schema.Record(Schema.String, Schema.String),
  }),
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsProjectsMutateRpc = Rpc.make(WS_METHODS.projectsMutate, {
  payload: ProjectMutation,
  success: Project,
  error: Schema.Union([ProjectMutationError, EnvironmentAuthorizationError]),
});

const WsProjectsEnsureScratchRpc = Rpc.make(WS_METHODS.projectsEnsureScratch, {
  payload: Schema.Struct({}),
  success: ProjectEnsureScratchResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsProjectsCreateNewRpc = Rpc.make(WS_METHODS.projectsCreateNew, {
  payload: ProjectCreateNewInput,
  success: ProjectCreateNewResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsThreadsChangeFolderRpc = Rpc.make(WS_METHODS.threadsChangeFolder, {
  payload: ThreadChangeFolderInput,
  success: DevelopmentEnvironmentSelectCheckoutResult,
  error: Schema.Union([ThreadChangeFolderError, EnvironmentAuthorizationError]),
});

const WsThreadsPreviewFolderChangeRpc = Rpc.make(WS_METHODS.threadsPreviewFolderChange, {
  payload: Schema.Struct({ threadId: ThreadId, folder: TrimmedNonEmptyString }),
  success: ThreadFolderChangePreview,
  error: Schema.Union([ThreadChangeFolderError, EnvironmentAuthorizationError]),
});

const WsThreadsHandoffToWorktreeRpc = Rpc.make(WS_METHODS.threadsHandoffToWorktree, {
  payload: ThreadWorktreeHandoffInput,
  success: WorktreeMcpHandoffResult,
  error: Schema.Union([WorktreeMcpFailure, EnvironmentAuthorizationError]),
});

const WsShellOpenInEditorRpc = Rpc.make(WS_METHODS.shellOpenInEditor, {
  payload: LaunchEditorInput,
  error: Schema.Union([ExternalLauncherError, EnvironmentAuthorizationError]),
});

const WsFilesystemGetMetadataRpc = Rpc.make(WS_METHODS.filesystemGetMetadata, {
  payload: FilesystemGetMetadataInput,
  success: FilesystemGetMetadataResult,
  error: EnvironmentAuthorizationError,
});

const WsFilesystemBrowseRpc = Rpc.make(WS_METHODS.filesystemBrowse, {
  payload: FilesystemBrowseInput,
  success: FilesystemBrowseResult,
  error: Schema.Union([FilesystemBrowseError, EnvironmentAuthorizationError]),
});

const WsThreadMarksGetRpc = Rpc.make(WS_METHODS.threadMarksGet, {
  payload: ThreadMarksGetInput,
  success: Schema.Array(ThreadMark),
  error: Schema.Union([ThreadMarksError, EnvironmentAuthorizationError]),
});

const WsLinksSearchRpc = Rpc.make(WS_METHODS.linksSearch, {
  payload: LinksSearchInput,
  success: LinksSearchResult,
  error: Schema.Union([LinksError, EnvironmentAuthorizationError]),
});

const WsLinksOccurrencesRpc = Rpc.make(WS_METHODS.linksOccurrences, {
  payload: LinksOccurrencesInput,
  success: LinksOccurrencesResult,
  error: Schema.Union([LinksError, EnvironmentAuthorizationError]),
});

const WsLibrarySearchRpc = Rpc.make(WS_METHODS.librarySearch, {
  payload: LibrarySearchInput,
  success: LibrarySearchResult,
  error: Schema.Union([LibraryError, EnvironmentAuthorizationError]),
});

const WsLibraryCountsRpc = Rpc.make(WS_METHODS.libraryCounts, {
  payload: LibraryCountsInput,
  success: LibraryCounts,
  error: Schema.Union([LibraryError, EnvironmentAuthorizationError]),
});

const WsApprovalHistoryRpc = Rpc.make(WS_METHODS.approvalHistory, {
  payload: ApprovalHistoryInput,
  success: ApprovalHistoryPage,
  error: Schema.Union([ApprovalHistoryError, EnvironmentAuthorizationError]),
});

const WsLibraryPinsListRpc = Rpc.make(WS_METHODS.libraryPinsList, {
  payload: LibraryPinsListInput,
  success: Schema.Array(LibraryPin),
  error: Schema.Union([LibraryPinError, EnvironmentAuthorizationError]),
});

const WsLibraryPinsUpdateRpc = Rpc.make(WS_METHODS.libraryPinsUpdate, {
  payload: LibraryPinsUpdateInput,
  success: Schema.Void,
  error: Schema.Union([LibraryPinError, EnvironmentAuthorizationError]),
});

const WsScriptsSubscribeRpc = Rpc.make(WS_METHODS.scriptsSubscribe, {
  payload: ScriptsSubscribeInput,
  success: ScriptsSnapshot,
  error: Schema.Union([ScriptError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsScriptsUpdateRpc = Rpc.make(WS_METHODS.scriptsUpdate, {
  payload: ScriptsUpdateInput,
  success: Schema.Void,
  error: Schema.Union([ScriptError, EnvironmentAuthorizationError]),
});

const WsScriptsRunRpc = Rpc.make(WS_METHODS.scriptsRun, {
  payload: ScriptInput,
  success: Schema.Void,
  error: Schema.Union([ScriptError, EnvironmentAuthorizationError]),
});

const WsScriptsStopRpc = Rpc.make(WS_METHODS.scriptsStop, {
  payload: ScriptInput,
  success: Schema.Void,
  error: Schema.Union([ScriptError, EnvironmentAuthorizationError]),
});

const WsScriptsOutputRpc = Rpc.make(WS_METHODS.scriptsOutput, {
  payload: ScriptInput,
  success: ScriptOutputEvent,
  error: Schema.Union([ScriptError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsThreadContextGetRpc = Rpc.make(WS_METHODS.threadContextGet, {
  payload: ThreadContextGetInput,
  success: ThreadContextResult,
  error: Schema.Union([ThreadInsightsError, EnvironmentAuthorizationError]),
});

const WsThreadDefaultContextGetRpc = Rpc.make(WS_METHODS.threadDefaultContextGet, {
  payload: DefaultContextGetInput,
  success: DefaultContextPreview,
  error: Schema.Union([ThreadInsightsError, EnvironmentAuthorizationError]),
});

const WsThreadDefaultContextItemRpc = Rpc.make(WS_METHODS.threadDefaultContextItem, {
  payload: DefaultContextItemInput,
  success: DefaultContextItemText,
  error: Schema.Union([ThreadInsightsError, EnvironmentAuthorizationError]),
});

const agentContextErrors = Schema.Union([AgentContextError, EnvironmentAuthorizationError]);
const WsAgentContextGetRpc = Rpc.make(WS_METHODS.agentContextGet, {
  payload: AgentContextGetInput,
  success: AgentContextOverview,
  error: agentContextErrors,
});
const WsAgentContextReadRpc = Rpc.make(WS_METHODS.agentContextRead, {
  payload: AgentContextReadInput,
  success: AgentContextSourceText,
  error: agentContextErrors,
});
const WsAgentContextSaveRpc = Rpc.make(WS_METHODS.agentContextSave, {
  payload: AgentContextSaveInput,
  success: AgentContextSaveResult,
  error: agentContextErrors,
});

const WsThreadInsightsGetRpc = Rpc.make(WS_METHODS.threadInsightsGet, {
  payload: ThreadInsightsGetInput,
  success: ThreadInsights,
  error: Schema.Union([ThreadInsightsError, EnvironmentAuthorizationError]),
});

const WsThreadTimelineGetRpc = Rpc.make(WS_METHODS.threadTimelineGet, {
  payload: ThreadTimelineGetInput,
  success: ThreadTimeline,
  error: Schema.Union([ThreadInsightsError, EnvironmentAuthorizationError]),
});

const WsThreadUserTurnsGetRpc = Rpc.make(WS_METHODS.threadUserTurnsGet, {
  payload: ThreadUserTurnsGetInput,
  success: ThreadUserTurns,
  error: Schema.Union([ThreadInsightsError, EnvironmentAuthorizationError]),
});

const WsThreadChatReplayGetRpc = Rpc.make(WS_METHODS.threadChatReplayGet, {
  payload: ThreadChatReplayGetInput,
  success: ThreadChatReplayPreview,
  error: Schema.Union([ThreadInsightsError, EnvironmentAuthorizationError]),
});

const WsThreadNotesGetRpc = Rpc.make(WS_METHODS.threadNotesGet, {
  payload: ThreadNotesGetInput,
  success: ThreadNote,
  error: Schema.Union([ThreadNotesError, EnvironmentAuthorizationError]),
});

const WsThreadRecordReadRpc = Rpc.make(WS_METHODS.threadRecordRead, {
  payload: ThreadRecordReadInput,
  success: ThreadRecordPage,
  error: ThreadRecordError,
});

const WsThreadRecordAddRpc = Rpc.make(WS_METHODS.threadRecordAdd, {
  payload: ThreadRecordAddRequest,
  success: ThreadRecordAppliedEntry,
  error: ThreadRecordError,
});

const WsThreadRecordReviseRpc = Rpc.make(WS_METHODS.threadRecordRevise, {
  payload: ThreadRecordReviseInput,
  success: ThreadRecordEntry,
  error: ThreadRecordError,
});

const WsThreadRecordRetireRpc = Rpc.make(WS_METHODS.threadRecordRetire, {
  payload: ThreadRecordRetireInput,
  success: ThreadRecordEntry,
  error: ThreadRecordError,
});

const WsThreadRecordRestoreRpc = Rpc.make(WS_METHODS.threadRecordRestore, {
  payload: ThreadRecordRestoreInput,
  success: ThreadRecordEntry,
  error: ThreadRecordError,
});

const WsThreadRecordRescopeRpc = Rpc.make(WS_METHODS.threadRecordRescope, {
  payload: ThreadRecordRescopeInput,
  success: ThreadRecordEntry,
  error: ThreadRecordError,
});

const WsThreadRecordActivityRpc = Rpc.make(WS_METHODS.threadRecordActivity, {
  payload: ThreadRecordActivityInput,
  success: ThreadRecordActivityPage,
  error: ThreadRecordError,
});

const WsThreadRecordPreviewRpc = Rpc.make(WS_METHODS.threadRecordPreview, {
  payload: ThreadRecordTarget,
  success: ThreadRecordPreview,
  error: ThreadRecordError,
});

const WsDecisionsListRpc = Rpc.make(WS_METHODS.decisionsList, {
  payload: DecisionListInput,
  success: DecisionList,
  error: DecisionError,
});

const WsDecisionsConfirmRpc = Rpc.make(WS_METHODS.decisionsConfirm, {
  payload: DecisionConfirmInput,
  success: Decision,
  error: DecisionError,
});

const WsDecisionsCorrectRpc = Rpc.make(WS_METHODS.decisionsCorrect, {
  payload: DecisionCorrectInput,
  success: Decision,
  error: DecisionError,
});

const WsDecisionsDiscardRpc = Rpc.make(WS_METHODS.decisionsDiscard, {
  payload: DecisionDiscardInput,
  success: Decision,
  error: DecisionError,
});

const WsDecisionsWithdrawRpc = Rpc.make(WS_METHODS.decisionsWithdraw, {
  payload: DecisionWithdrawInput,
  success: Decision,
  error: DecisionError,
});

const WsDecisionsRestoreRpc = Rpc.make(WS_METHODS.decisionsRestore, {
  payload: DecisionRestoreInput,
  success: Decision,
  error: DecisionError,
});

const WsDecisionsAuthorRpc = Rpc.make(WS_METHODS.decisionsAuthor, {
  payload: DecisionAuthorInput,
  success: Decision,
  error: DecisionError,
});

const WsDecisionsRescopeRpc = Rpc.make(WS_METHODS.decisionsRescope, {
  payload: DecisionRescopeInput,
  success: Decision,
  error: DecisionError,
});

const WsDecisionsOverviewRpc = Rpc.make(WS_METHODS.decisionsOverview, {
  payload: DecisionOverviewInput,
  success: DecisionOverview,
  error: DecisionError,
});

const WsDecisionsHistoryRpc = Rpc.make(WS_METHODS.decisionsHistory, {
  payload: DecisionHistoryInput,
  success: DecisionHistoryPage,
  error: DecisionError,
});
/** Gets a quick-answer session ready for a thread whose comment composer just opened. */
const WsCommentsWarmRpc = Rpc.make(WS_METHODS.commentsWarm, {
  payload: Schema.Struct({ threadId: ThreadId }),
  success: Schema.Void,
  error: EnvironmentAuthorizationError,
});
const WsThreadNotesSaveRpc = Rpc.make(WS_METHODS.threadNotesSave, {
  payload: ThreadNotesSaveInput,
  success: ThreadNote,
  error: Schema.Union([ThreadNotesError, EnvironmentAuthorizationError]),
});
const WsThreadNotesSettingsRpc = Rpc.make(WS_METHODS.threadNotesSettings, {
  payload: ThreadNotesSettingsInput,
  success: ThreadNotesSettings,
  error: Schema.Union([ThreadNotesError, EnvironmentAuthorizationError]),
});
const WsThreadNotesUpdateSettingsRpc = Rpc.make(WS_METHODS.threadNotesUpdateSettings, {
  payload: ThreadNotesUpdateSettingsInput,
  success: ThreadNotesSettings,
  error: Schema.Union([ThreadNotesError, EnvironmentAuthorizationError]),
});
const WsThreadNotesSaveImageRpc = Rpc.make(WS_METHODS.threadNotesSaveImage, {
  payload: ThreadNotesSaveImageInput,
  success: ThreadNotesSavedImage,
  error: Schema.Union([ThreadNotesError, EnvironmentAuthorizationError]),
});

const WsChannelsSubscribeRpc = Rpc.make(WS_METHODS.channelsSubscribe, {
  payload: Schema.Struct({}),
  success: ChannelList,
  error: Schema.Union([ChannelError, EnvironmentAuthorizationError]),
  stream: true,
});
const WsChannelsPostsRpc = Rpc.make(WS_METHODS.channelsPosts, {
  payload: ChannelPostsInput,
  success: ChannelPostsPage,
  error: Schema.Union([ChannelError, EnvironmentAuthorizationError]),
});
const WsChannelsPostRpc = Rpc.make(WS_METHODS.channelsPost, {
  payload: ChannelPublishInput,
  success: ChannelPost,
  error: Schema.Union([ChannelError, EnvironmentAuthorizationError]),
});
const WsChannelsDispatchRpc = Rpc.make(WS_METHODS.channelsDispatch, {
  payload: ChannelDispatchInput,
  success: Schema.Void,
  error: Schema.Union([ChannelError, EnvironmentAuthorizationError]),
});

export const DESIGN_DOCUMENT_STARTER = "# Design\n";

export class CreateDesignDocumentError extends Schema.TaggedError<CreateDesignDocumentError>()(
  "CreateDesignDocumentError",
  { message: Schema.String },
) {}

const WsGroupsCreateDesignDocumentRpc = Rpc.make(WS_METHODS.groupsCreateDesignDocument, {
  payload: Schema.Struct({ filename: Schema.String.check(Schema.isMaxLength(123)) }),
  success: Schema.Struct({ path: Schema.String }),
  error: Schema.Union([CreateDesignDocumentError, EnvironmentAuthorizationError]),
});
const WsGroupsAttachExternalDocumentRpc = Rpc.make(WS_METHODS.groupsAttachExternalDocument, {
  payload: GroupAttachExternalDocumentInput,
  success: GroupCommandResult,
  error: Schema.Union([GroupError, EnvironmentAuthorizationError]),
});
const WsGroupsDispatchRpc = Rpc.make(WS_METHODS.groupsDispatch, {
  payload: GroupDispatchInput,
  success: GroupCommandResult,
  error: Schema.Union([GroupError, EnvironmentAuthorizationError]),
});
const WsGroupsImportRpc = Rpc.make(WS_METHODS.groupsImport, {
  payload: GroupImportInput,
  success: GroupCommandResult,
  error: Schema.Union([GroupError, EnvironmentAuthorizationError]),
});
const WsGroupsHistoryRpc = Rpc.make(WS_METHODS.groupsHistory, {
  payload: GroupHistoryInput,
  success: GroupHistoryPage,
  error: Schema.Union([GroupError, EnvironmentAuthorizationError]),
});
const WsGroupsSearchRpc = Rpc.make(WS_METHODS.groupsSearch, {
  payload: GroupSearchInput,
  success: GroupSearchResult,
  error: Schema.Union([GroupError, EnvironmentAuthorizationError]),
});
const WsGroupsOpenGoalsRpc = Rpc.make(WS_METHODS.groupsOpenGoals, {
  payload: GroupOpenGoalsInput,
  success: GroupOpenGoals,
  error: Schema.Union([GroupError, EnvironmentAuthorizationError]),
});
const WsGroupsTicketStatesRpc = Rpc.make(WS_METHODS.groupsTicketStates, {
  payload: GroupTicketStatesInput,
  success: GroupTicketStates,
  error: Schema.Union([GroupError, EnvironmentAuthorizationError]),
});
const WsGroupsGoalReviewsRpc = Rpc.make(WS_METHODS.groupsGoalReviews, {
  payload: GoalReviewsInput,
  success: GoalReviews,
  error: Schema.Union([GroupError, EnvironmentAuthorizationError]),
});

/** The arc's or goal's document links whose file is gone or cannot be read. */
const WsGroupsMissingDocumentsRpc = Rpc.make(WS_METHODS.groupsMissingDocuments, {
  payload: Schema.Struct({ groupId: GroupId }),
  success: Schema.Array(GroupDocumentLinkId),
  error: Schema.Union([GroupError, EnvironmentAuthorizationError]),
});
const WsGroupsGoalPhasesRpc = Rpc.make(WS_METHODS.groupsGoalPhases, {
  payload: GoalPhasesInput,
  success: GoalPhases,
  error: Schema.Union([GroupError, EnvironmentAuthorizationError]),
});
const WsGroupsGoalDecisionSourcesRpc = Rpc.make(WS_METHODS.groupsGoalDecisionSources, {
  payload: GoalDecisionSourcesInput,
  success: GoalDecisionSources,
  error: Schema.Union([GroupError, EnvironmentAuthorizationError]),
});
const WsGroupsGoalLanesRpc = Rpc.make(WS_METHODS.groupsGoalLanes, {
  payload: Schema.Struct({}),
  success: GoalLanes,
  error: Schema.Union([GroupError, EnvironmentAuthorizationError]),
});
const WsGroupsSubscribeRpc = Rpc.make(WS_METHODS.groupsSubscribe, {
  payload: GroupSubscribeInput,
  success: GroupStreamItem,
  error: Schema.Union([GroupError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsThreadListReadRpc = Rpc.make(WS_METHODS.threadListRead, {
  payload: ThreadListReadInput,
  success: Schema.Array(ThreadListEntry),
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadArtifactReadRpc = Rpc.make(WS_METHODS.threadArtifactRead, {
  payload: ThreadArtifactReadInput,
  success: ThreadArtifactVersion,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadArtifactListRpc = Rpc.make(WS_METHODS.threadArtifactList, {
  payload: ThreadWorkspaceGetInput,
  success: Schema.Array(ThreadArtifactMetadata),
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadWorkspaceGetRpc = Rpc.make(WS_METHODS.threadWorkspaceGet, {
  payload: ThreadWorkspaceGetInput,
  success: ThreadWorkspace,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadTrackMessageRpc = Rpc.make(WS_METHODS.threadTrackMessage, {
  payload: ThreadTrackMessageInput,
  success: TrackedAsk,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadUpdateAskRpc = Rpc.make(WS_METHODS.threadUpdateAsk, {
  payload: ThreadUpdateAskInput,
  success: TrackedAsk,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadUpdateFlagRpc = Rpc.make(WS_METHODS.threadUpdateFlag, {
  payload: ThreadUpdateFlagInput,
  success: ThreadFlag,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadFlagSourceRpc = Rpc.make(WS_METHODS.threadFlagSource, {
  payload: ThreadFlagSourceInput,
  success: ThreadFlagSourceResult,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadAsksReadRpc = Rpc.make(WS_METHODS.threadAsksRead, {
  payload: TrackedAnswersReadInput,
  success: TrackedAnswersPage,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadUserTurnAgesRpc = Rpc.make(WS_METHODS.threadUserTurnAges, {
  payload: ThreadUserTurnAgesInput,
  success: ThreadUserTurnAges,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadBriefUpdateRpc = Rpc.make(WS_METHODS.threadBriefUpdate, {
  payload: ThreadBriefUpdateInput,
  success: ThreadBrief,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadListUpdateRpc = Rpc.make(WS_METHODS.threadListUpdate, {
  payload: ThreadListUpdateInput,
  success: ThreadWorkspace,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadArtifactWriteRpc = Rpc.make(WS_METHODS.threadArtifactWrite, {
  payload: ThreadArtifactWriteInput,
  success: ThreadWorkspace,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadArtifactAnswerRpc = Rpc.make(WS_METHODS.threadArtifactAnswer, {
  payload: ThreadArtifactAnswerInput,
  success: ThreadWorkspace,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadArtifactSubmitRpc = Rpc.make(WS_METHODS.threadArtifactSubmit, {
  payload: ThreadArtifactSubmitInput,
  success: ThreadWorkspace,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadQuestionUpdateRpc = Rpc.make(WS_METHODS.threadQuestionUpdate, {
  payload: ThreadQuestionUpdateInput,
  success: ThreadWorkspace,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});
const WsThreadQuestionDraftRpc = Rpc.make(WS_METHODS.threadQuestionDraft, {
  payload: ThreadQuestionDraftInput,
  success: ThreadWorkspace,
  error: Schema.Union([ThreadWorkspaceError, EnvironmentAuthorizationError]),
});

const WsXwingEnvironmentsListRpc = Rpc.make(WS_METHODS.xwingEnvironmentsList, {
  payload: Schema.Struct({}),
  success: Schema.Array(XwingEnvironmentSummary),
  error: Schema.Union([XwingListError, EnvironmentAuthorizationError]),
});
const WsXwingEnvironmentsInspectRpc = Rpc.make(WS_METHODS.xwingEnvironmentsInspect, {
  payload: XwingEnvironmentsInspectInput,
  success: XwingEnvironmentDetail,
  error: Schema.Union([XwingInspectError, EnvironmentAuthorizationError]),
});
const WsDevelopmentEnvironmentsListCheckoutsRpc = Rpc.make(
  WS_METHODS.developmentEnvironmentsListCheckouts,
  {
    payload: DevelopmentEnvironmentListCheckoutsInput,
    success: Schema.Array(DevelopmentEnvironmentCheckoutChoice),
    error: Schema.Union([DevelopmentEnvironmentListCheckoutsError, EnvironmentAuthorizationError]),
  },
);
const WsDevelopmentEnvironmentsListUsageRpc = Rpc.make(
  WS_METHODS.developmentEnvironmentsListUsage,
  {
    payload: DevelopmentEnvironmentListUsageInput,
    success: DevelopmentEnvironmentUsageList,
    error: Schema.Union([DevelopmentEnvironmentPersistenceError, EnvironmentAuthorizationError]),
  },
);
const WsDevelopmentEnvironmentsUnlinkRpc = Rpc.make(WS_METHODS.developmentEnvironmentsUnlink, {
  payload: DevelopmentEnvironmentUnlinkInput,
  success: Schema.Void,
  error: Schema.Union([DevelopmentEnvironmentPersistenceError, EnvironmentAuthorizationError]),
});
const WsDevelopmentEnvironmentsSelectCheckoutRpc = Rpc.make(
  WS_METHODS.developmentEnvironmentsSelectCheckout,
  {
    payload: DevelopmentEnvironmentSelectCheckoutInput,
    success: DevelopmentEnvironmentSelectCheckoutResult,
    error: Schema.Union([DevelopmentEnvironmentSelectError, EnvironmentAuthorizationError]),
  },
);

const WsDevelopmentEnvironmentsCreateRpc = Rpc.make(WS_METHODS.developmentEnvironmentsCreate, {
  payload: DevelopmentEnvironmentCreateInput,
  success: DevelopmentEnvironmentSetupResult,
  error: Schema.Union([DevelopmentEnvironmentLifecycleError, EnvironmentAuthorizationError]),
});
const WsDevelopmentEnvironmentsAttachRpc = Rpc.make(WS_METHODS.developmentEnvironmentsAttach, {
  payload: DevelopmentEnvironmentAttachInput,
  success: DevelopmentEnvironmentSetupResult,
  error: Schema.Union([DevelopmentEnvironmentLifecycleError, EnvironmentAuthorizationError]),
});
const WsDevelopmentEnvironmentsRestoreRpc = Rpc.make(WS_METHODS.developmentEnvironmentsRestore, {
  payload: DevelopmentEnvironmentRef,
  success: XwingRestoreResult,
  error: Schema.Union([DevelopmentEnvironmentLifecycleError, EnvironmentAuthorizationError]),
});

const WsDevelopmentEnvironmentsRepairRpc = Rpc.make(WS_METHODS.developmentEnvironmentsRepair, {
  payload: DevelopmentEnvironmentRef,
  success: DevelopmentEnvironmentRepairResult,
  error: Schema.Union([DevelopmentEnvironmentLifecycleError, EnvironmentAuthorizationError]),
});
const WsDevelopmentEnvironmentsListAppCommandsRpc = Rpc.make(
  WS_METHODS.developmentEnvironmentsListAppCommands,
  {
    payload: DevelopmentEnvironmentAppCommandsInput,
    success: DevelopmentEnvironmentAppCommands,
    error: Schema.Union([DevelopmentEnvironmentLifecycleError, EnvironmentAuthorizationError]),
  },
);
const WsDevelopmentEnvironmentsStartAppRpc = Rpc.make(WS_METHODS.developmentEnvironmentsStartApp, {
  payload: DevelopmentEnvironmentStartAppInput,
  success: DevelopmentEnvironmentAppRuns,
  error: Schema.Union([DevelopmentEnvironmentLifecycleError, EnvironmentAuthorizationError]),
});
const WsDevelopmentEnvironmentsStopAppRpc = Rpc.make(WS_METHODS.developmentEnvironmentsStopApp, {
  payload: DevelopmentEnvironmentStopAppInput,
  success: XwingApplicationRun,
  error: Schema.Union([DevelopmentEnvironmentLifecycleError, EnvironmentAuthorizationError]),
});
const WsDevelopmentEnvironmentsReadAppLogsRpc = Rpc.make(
  WS_METHODS.developmentEnvironmentsReadAppLogs,
  {
    payload: DevelopmentEnvironmentAppLogsInput,
    success: DevelopmentEnvironmentAppLogs,
    error: Schema.Union([DevelopmentEnvironmentLifecycleError, EnvironmentAuthorizationError]),
  },
);
const WsDevelopmentEnvironmentsAssessCleanupRpc = Rpc.make(
  WS_METHODS.developmentEnvironmentsAssessCleanup,
  {
    payload: DevelopmentEnvironmentRef,
    success: DevelopmentEnvironmentCleanupAssessment,
    error: Schema.Union([DevelopmentEnvironmentLifecycleError, EnvironmentAuthorizationError]),
  },
);
const WsDevelopmentEnvironmentsCleanUpRpc = Rpc.make(WS_METHODS.developmentEnvironmentsCleanUp, {
  payload: DevelopmentEnvironmentCleanUpInput,
  success: DevelopmentEnvironmentCleanUpResult,
  error: Schema.Union([DevelopmentEnvironmentLifecycleError, EnvironmentAuthorizationError]),
});

const WsAgentSessionsProgressRpc = Rpc.make(WS_METHODS.agentSessionsProgress, {
  payload: AgentSessionProgressInput,
  success: AgentSessionProgressResult,
  error: EnvironmentAuthorizationError,
});

const WsAgentSessionsScanRpc = Rpc.make(WS_METHODS.agentSessionsScan, {
  payload: AgentSessionScanInput,
  success: AgentSessionScanResult,
  error: Schema.Union([AgentSessionScanError, EnvironmentAuthorizationError]),
});

const WsAgentSessionsImportRpc = Rpc.make(WS_METHODS.agentSessionsImport, {
  payload: AgentSessionImportInput,
  success: AgentSessionImportResult,
  error: Schema.Union([
    AgentSessionImportProjectChangedError,
    AgentSessionImportProjectNotFoundError,
    AgentSessionScanError,
    EnvironmentAuthorizationError,
  ]),
});

const WsAssetsCreateUrlRpc = Rpc.make(WS_METHODS.assetsCreateUrl, {
  payload: AssetCreateUrlInput,
  success: AssetCreateUrlResult,
  error: Schema.Union([AssetAccessError, EnvironmentAuthorizationError]),
});

const WsAssetsPersistChatAttachmentsRpc = Rpc.make(WS_METHODS.assetsPersistChatAttachments, {
  payload: PersistChatAttachmentsInput,
  success: PersistChatAttachmentsResult,
  error: Schema.Union([PersistChatAttachmentsError, EnvironmentAuthorizationError]),
});

const WsAttachmentsCreateUploadUrlRpc = Rpc.make(WS_METHODS.attachmentsCreateUploadUrl, {
  payload: AttachmentCreateUploadUrlInput,
  success: AttachmentCreateUploadUrlResult,
  error: Schema.Union([AttachmentUploadSigningKeyError, EnvironmentAuthorizationError]),
});

const WsAttachmentsDeleteRpc = Rpc.make(WS_METHODS.attachmentsDelete, {
  payload: AttachmentDeleteInput,
  error: EnvironmentAuthorizationError,
});

const WsMcpAppsCallToolRpc = Rpc.make(WS_METHODS.mcpAppsCallTool, {
  payload: McpAppCallToolInput,
  success: McpAppCallToolResult,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsToolInfoRpc = Rpc.make(WS_METHODS.mcpAppsToolInfo, {
  payload: McpAppToolInfoInput,
  success: McpAppToolInfo,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsUpdateModelContextRpc = Rpc.make(WS_METHODS.mcpAppsUpdateModelContext, {
  payload: McpAppUpdateModelContextInput,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsReadResourceRpc = Rpc.make(WS_METHODS.mcpAppsReadResource, {
  payload: McpAppReadResourceInput,
  success: McpAppReadResourceResult,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsProviderUploadFeedbackRpc = Rpc.make(WS_METHODS.providerUploadFeedback, {
  payload: ProviderUploadFeedbackInput,
  success: ProviderUploadFeedbackResult,
  error: Schema.Union([ProviderUploadFeedbackError, EnvironmentAuthorizationError]),
});

const WsSubscribeVcsBranchRpc = Rpc.make(WS_METHODS.subscribeVcsBranch, {
  payload: VcsStatusInput,
  success: VcsBranchStatus,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsVcsRefreshBranchRpc = Rpc.make(WS_METHODS.vcsRefreshBranch, {
  payload: VcsStatusInput,
  success: Schema.Void,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsSubscribeVcsStatusRpc = Rpc.make(WS_METHODS.subscribeVcsStatus, {
  payload: VcsStatusSubscriptionInput,
  success: VcsStatusStreamEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsVcsPullRpc = Rpc.make(WS_METHODS.vcsPull, {
  payload: VcsPullInput,
  success: VcsPullResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsRefreshStatusRpc = Rpc.make(WS_METHODS.vcsRefreshStatus, {
  payload: Schema.Struct({
    ...VcsStatusInput.fields,
    localOnly: Schema.optional(Schema.Boolean),
  }),
  success: VcsStatusResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsSubscribeWorktreeSetupRpc = Rpc.make(WS_METHODS.subscribeWorktreeSetup, {
  payload: WorktreeSetupSubscribeInput,
  success: WorktreeSetupStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorktreeSetupCancelRpc = Rpc.make(WS_METHODS.worktreeSetupCancel, {
  payload: WorktreeSetupCancelInput,
  success: WorktreeSetupCancelResult,
  error: EnvironmentAuthorizationError,
});

const WsGitRunStackedActionRpc = Rpc.make(WS_METHODS.gitRunStackedAction, {
  payload: GitRunStackedActionInput,
  success: GitActionProgressEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsGitResolvePullRequestRpc = Rpc.make(WS_METHODS.gitResolvePullRequest, {
  payload: GitPullRequestRefInput,
  success: GitResolvePullRequestResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsGitPreparePullRequestThreadRpc = Rpc.make(WS_METHODS.gitPreparePullRequestThread, {
  payload: GitPreparePullRequestThreadInput,
  success: GitPreparePullRequestThreadResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsListRefsRpc = Rpc.make(WS_METHODS.vcsListRefs, {
  payload: VcsListRefsInput,
  success: VcsListRefsResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCreateWorktreeRpc = Rpc.make(WS_METHODS.vcsCreateWorktree, {
  // Worktrees use the managed folder; required null path preserves compatibility with older servers.
  payload: Schema.Struct({ ...VcsCreateWorktreeInput.fields, path: Schema.Null }),
  success: VcsCreateWorktreeResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsRemoveWorktreeRpc = Rpc.make(WS_METHODS.vcsRemoveWorktree, {
  payload: VcsRemoveWorktreeInput,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCreateRefRpc = Rpc.make(WS_METHODS.vcsCreateRef, {
  payload: VcsCreateRefInput,
  success: VcsCreateRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsSwitchRefRpc = Rpc.make(WS_METHODS.vcsSwitchRef, {
  payload: VcsSwitchRefInput,
  success: VcsSwitchRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsInitRpc = Rpc.make(WS_METHODS.vcsInit, {
  payload: VcsInitInput,
  error: Schema.Union([VcsError, EnvironmentAuthorizationError]),
});

const WsReviewGetBranchCommitsRpc = Rpc.make(WS_METHODS.reviewGetBranchCommits, {
  payload: ReviewBranchCommitsInput,
  success: ReviewBranchCommitsResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsReviewGenerateDiffGuideRpc = Rpc.make(WS_METHODS.reviewGenerateDiffGuide, {
  payload: GenerateDiffReviewGuideInput,
  success: DiffReviewGuide,
  error: PullRequestRpcError,
});

const WsReviewGetDiffPreviewRpc = Rpc.make(WS_METHODS.reviewGetDiffPreview, {
  payload: ReviewDiffPreviewInput,
  success: ReviewDiffPreviewResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsReviewGetDiffFileContentsRpc = Rpc.make(WS_METHODS.reviewGetDiffFileContents, {
  payload: ReviewDiffFileContentsInput,
  success: ReviewDiffFileContentsResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsTerminalOpenRpc = Rpc.make(WS_METHODS.terminalOpen, {
  payload: TerminalOpenInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalAttachRpc = Rpc.make(WS_METHODS.terminalAttach, {
  payload: TerminalAttachInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsTerminalObserveRpc = Rpc.make(WS_METHODS.terminalObserve, {
  payload: TerminalObserveInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsTerminalWriteRpc = Rpc.make(WS_METHODS.terminalWrite, {
  payload: TerminalWriteInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalResizeRpc = Rpc.make(WS_METHODS.terminalResize, {
  payload: TerminalResizeInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalClearRpc = Rpc.make(WS_METHODS.terminalClear, {
  payload: TerminalClearInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalCloseRpc = Rpc.make(WS_METHODS.terminalClose, {
  payload: TerminalCloseInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalMoveRpc = Rpc.make(WS_METHODS.terminalMove, {
  payload: TerminalMoveInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([
    TerminalError,
    TerminalSessionExistsError,
    TerminalMoveRefusedError,
    EnvironmentAuthorizationError,
  ]),
});

const WsPreviewOpenRpc = Rpc.make(WS_METHODS.previewOpen, {
  payload: PreviewOpenInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewResizeRpc = Rpc.make(WS_METHODS.previewResize, {
  payload: PreviewResizeInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewAdjustRpc = Rpc.make(WS_METHODS.previewAdjust, {
  payload: PreviewAdjustInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewCloseRpc = Rpc.make(WS_METHODS.previewClose, {
  payload: PreviewCloseInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewListRpc = Rpc.make(WS_METHODS.previewList, {
  payload: PreviewListInput,
  success: PreviewListResult,
  error: EnvironmentAuthorizationError,
});

const WsPreviewClearProfileRpc = Rpc.make(WS_METHODS.previewClearProfile, {
  payload: PreviewClearProfileInput,
  error: Schema.Union([PreviewClearProfileError, EnvironmentAuthorizationError]),
});

const WsPreviewReportProfilesRpc = Rpc.make(WS_METHODS.previewReportProfiles, {
  payload: PreviewReportProfilesInput,
  error: EnvironmentAuthorizationError,
});

const WsPreviewReportStatusRpc = Rpc.make(WS_METHODS.previewReportStatus, {
  payload: PreviewReportStatusInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsSubscribePreviewEventsRpc = Rpc.make(WS_METHODS.subscribePreviewEvents, {
  payload: Schema.Struct({}),
  success: PreviewEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsPreviewStopLocalServerRpc = Rpc.make(WS_METHODS.previewStopLocalServer, {
  payload: PreviewStopLocalServerInput,
  error: Schema.Union([PreviewStopLocalServerError, EnvironmentAuthorizationError]),
});

const WsSubscribeDiscoveredLocalServersRpc = Rpc.make(WS_METHODS.subscribeDiscoveredLocalServers, {
  payload: Schema.Struct({
    configuredUrls: Schema.optional(ConfiguredLocalServerUrls),
  }),
  success: DiscoveredLocalServerList,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsDeviceTestHostRpc = Rpc.make(WS_METHODS.deviceTestHost, {
  payload: SshDeviceHostConfig,
  success: DeviceHostSummary,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceEasAccountRpc = Rpc.make(WS_METHODS.deviceEasAccount, {
  payload: DeviceEasAccountInput,
  success: DeviceEasAccount,
  error: Schema.Union([DeviceEasAccountError, EnvironmentAuthorizationError]),
});

const WsDeviceSimlockIdentityRpc = Rpc.make(WS_METHODS.deviceSimlockIdentity, {
  payload: DeviceSimlockIdentityInput,
  success: DeviceSimlockIdentity,
  error: Schema.Union([DeviceSimlockIdentityError, EnvironmentAuthorizationError]),
});

const WsDeviceListRpc = Rpc.make(WS_METHODS.deviceList, {
  payload: DeviceListInput,
  success: DeviceServiceState,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceConfigureRpc = Rpc.make(WS_METHODS.deviceConfigure, {
  payload: DeviceConfigureInput,
  success: DeviceServiceState,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceOpenRpc = Rpc.make(WS_METHODS.deviceOpen, {
  payload: DeviceOpenInput,
  success: DeviceSession,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceCloseRpc = Rpc.make(WS_METHODS.deviceClose, {
  payload: DeviceCloseInput,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceShutdownRpc = Rpc.make(WS_METHODS.deviceShutdown, {
  payload: DeviceShutdownInput,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceDetailRpc = Rpc.make(WS_METHODS.deviceDetail, {
  payload: DeviceDetailInput,
  success: DeviceDetail,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceActionRpc = Rpc.make(WS_METHODS.deviceAction, {
  payload: DeviceActionInput,
  success: DeviceDetail,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsSubscribeDeviceStateRpc = Rpc.make(WS_METHODS.subscribeDeviceState, {
  payload: Schema.Struct({}),
  success: DeviceServiceState,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsOrchestrationV2DispatchCommandRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
  payload: OrchestrationV2RpcSchemas.dispatchCommand.input,
  success: OrchestrationV2RpcSchemas.dispatchCommand.output,
  error: Schema.Union([OrchestrationV2DispatchCommandError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetTurnDiffRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getTurnDiff, {
  payload: OrchestrationV2RpcSchemas.getTurnDiff.input,
  success: OrchestrationV2RpcSchemas.getTurnDiff.output,
  error: Schema.Union([OrchestrationGetTurnDiffError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetFullThreadDiffRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
  {
    payload: OrchestrationV2RpcSchemas.getFullThreadDiff.input,
    success: OrchestrationV2RpcSchemas.getFullThreadDiff.output,
    error: Schema.Union([OrchestrationGetFullThreadDiffError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2SearchThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.searchThread, {
  payload: OrchestrationV2SearchThreadInput,
  success: OrchestrationV2SearchThreadResult,
  error: Schema.Union([OrchestrationV2SearchThreadError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2SearchThreadStreamRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.searchThreadStream,
  {
    payload: OrchestrationV2SearchThreadInput,
    success: OrchestrationV2SearchThreadResult,
    error: Schema.Union([OrchestrationV2SearchThreadError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SearchThreadsRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.searchThreads, {
  payload: OrchestrationV2SearchThreadsInput,
  success: OrchestrationV2SearchThreadsResult,
  error: Schema.Union([OrchestrationSearchThreadsError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetArchivedShellSnapshotRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
  {
    payload: OrchestrationV2RpcSchemas.getArchivedShellSnapshot.input,
    success: OrchestrationV2RpcSchemas.getArchivedShellSnapshot.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetThreadFamilyRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getThreadFamily, {
  payload: OrchestrationV2RpcSchemas.getThreadFamily.input,
  success: OrchestrationV2RpcSchemas.getThreadFamily.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetThreadTitlesRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getThreadTitles, {
  payload: OrchestrationV2RpcSchemas.getThreadTitles.input,
  success: OrchestrationV2RpcSchemas.getThreadTitles.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetThreadLinkMetadataRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata,
  {
    payload: OrchestrationV2RpcSchemas.getThreadLinkMetadata.input,
    success: OrchestrationV2RpcSchemas.getThreadLinkMetadata.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetWorktreeThreadIdsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds,
  {
    payload: OrchestrationV2RpcSchemas.getWorktreeThreadIds.input,
    success: OrchestrationV2RpcSchemas.getWorktreeThreadIds.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetOlderSettledThreadsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads,
  {
    payload: OrchestrationV2RpcSchemas.getOlderSettledThreads.input,
    success: OrchestrationV2RpcSchemas.getOlderSettledThreads.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2PrepareSummaryHandoffRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.prepareSummaryHandoff,
  {
    payload: OrchestrationV2RpcSchemas.prepareSummaryHandoff.input,
    success: OrchestrationV2RpcSchemas.prepareSummaryHandoff.output,
    error: Schema.Union([OrchestrationV2PrepareSummaryHandoffError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2PreviewProviderSwitchRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.previewProviderSwitch,
  {
    payload: OrchestrationV2RpcSchemas.previewProviderSwitch.input,
    success: OrchestrationV2RpcSchemas.previewProviderSwitch.output,
    error: Schema.Union([OrchestrationV2ProviderSwitchError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2SendApprovedProviderSwitchRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.sendApprovedProviderSwitch,
  {
    payload: OrchestrationV2RpcSchemas.sendApprovedProviderSwitch.input,
    success: OrchestrationV2RpcSchemas.sendApprovedProviderSwitch.output,
    error: Schema.Union([OrchestrationV2ProviderSwitchError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2CancelProviderSwitchRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.cancelProviderSwitch,
  {
    payload: OrchestrationV2RpcSchemas.cancelProviderSwitch.input,
    success: OrchestrationV2RpcSchemas.cancelProviderSwitch.output,
    error: Schema.Union([OrchestrationV2ProviderSwitchError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetThreadProjectionRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
  {
    payload: OrchestrationV2RpcSchemas.getThreadProjection.input,
    success: OrchestrationV2RpcSchemas.getThreadProjection.output,
    error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2StopWorkflowRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.stopWorkflow, {
  payload: OrchestrationV2RpcSchemas.stopWorkflow.input,
  success: OrchestrationV2RpcSchemas.stopWorkflow.output,
  error: Schema.Union([OrchestrationV2StopWorkflowError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2ForceStopThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.forceStopThread, {
  payload: OrchestrationV2RpcSchemas.forceStopThread.input,
  success: OrchestrationV2RpcSchemas.forceStopThread.output,
  error: Schema.Union([OrchestrationV2ForceStopThreadError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2AskThreadsRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.askThreads, {
  payload: OrchestrationV2RpcSchemas.askThreads.input,
  success: OrchestrationV2RpcSchemas.askThreads.output,
  error: Schema.Union([OrchestrationV2AskThreadsError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2SettleFinishedDelegatesRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.settleFinishedDelegates,
  {
    payload: OrchestrationV2RpcSchemas.settleFinishedDelegates.input,
    success: OrchestrationV2RpcSchemas.settleFinishedDelegates.output,
    error: Schema.Union([
      OrchestrationV2SettleFinishedDelegatesError,
      EnvironmentAuthorizationError,
    ]),
  },
);

const WsOrchestrationV2RewindWithSummaryRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.rewindWithSummary,
  {
    payload: OrchestrationV2RpcSchemas.rewindWithSummary.input,
    success: OrchestrationV2RpcSchemas.rewindWithSummary.output,
    error: Schema.Union([OrchestrationV2RewindWithSummaryError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2SetThreadToolOverridesRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.setThreadToolOverrides,
  {
    payload: OrchestrationV2RpcSchemas.setThreadToolOverrides.input,
    success: OrchestrationV2RpcSchemas.setThreadToolOverrides.output,
    error: Schema.Union([
      OrchestrationV2SetThreadToolOverridesError,
      EnvironmentAuthorizationError,
    ]),
  },
);

const WsOrchestrationV2ListThreadMcpServersRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.listThreadMcpServers,
  {
    payload: OrchestrationV2RpcSchemas.listThreadMcpServers.input,
    success: OrchestrationV2RpcSchemas.listThreadMcpServers.output,
    error: Schema.Union([OrchestrationV2ListThreadMcpServersError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetWorkflowScriptRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getWorkflowScript,
  {
    payload: OrchestrationV2RpcSchemas.getWorkflowScript.input,
    success: OrchestrationV2RpcSchemas.getWorkflowScript.output,
    error: Schema.Union([OrchestrationGetWorkflowScriptError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetNativeChildWorkRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getNativeChildWork,
  {
    payload: OrchestrationV2RpcSchemas.getNativeChildWork.input,
    success: OrchestrationV2RpcSchemas.getNativeChildWork.output,
    error: Schema.Union([OrchestrationV2GetNativeChildWorkError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetTurnItemRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getTurnItem, {
  payload: OrchestrationV2RpcSchemas.getTurnItem.input,
  success: OrchestrationV2RpcSchemas.getTurnItem.output,
  error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2LaunchThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.launchThread, {
  payload: OrchestrationV2RpcSchemas.launchThread.input,
  success: OrchestrationV2RpcSchemas.launchThread.output,
  error: Schema.Union([OrchestrationV2ThreadLaunchError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2SubscribeShellRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.subscribeShell, {
  payload: OrchestrationV2RpcSchemas.subscribeShell.input,
  success: OrchestrationV2RpcSchemas.subscribeShell.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsOrchestrationV2SubscribeThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.subscribeThread, {
  payload: OrchestrationV2RpcSchemas.subscribeThread.input,
  success: OrchestrationV2RpcSchemas.subscribeThread.output,
  error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsOrchestrationV2SubscribeCommandOutputRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
  {
    payload: OrchestrationV2RpcSchemas.subscribeCommandOutput.input,
    success: OrchestrationV2RpcSchemas.subscribeCommandOutput.output,
    error: Schema.Union([OrchestrationV2CommandOutputError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SubscribePromptSuggestionRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion,
  {
    payload: OrchestrationV2RpcSchemas.subscribePromptSuggestion.input,
    success: OrchestrationV2RpcSchemas.subscribePromptSuggestion.output,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

const WsSubscribeTerminalMetadataRpc = Rpc.make(WS_METHODS.subscribeTerminalMetadata, {
  payload: Schema.Struct({}),
  success: TerminalMetadataStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeServerConfigRpc = Rpc.make(WS_METHODS.subscribeServerConfig, {
  payload: Schema.Struct({
    /** Opt-in protects older clients that reject unknown theme event types. */
    environmentThemes: Schema.optional(Schema.Boolean),
    usageLimitSources: Schema.optional(Schema.Boolean),
    machinePressure: Schema.optional(Schema.Boolean),
    /** Advertise client handling before the server offers /usage-limits, or older clients send it as a prompt. */
    usageLimitsCommand: Schema.optional(Schema.Boolean),
    /** Omit per-cwd provider snapshots; the client fetches its cwd through `server.refreshProviders`. */
    workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean),
    /** With on-demand snapshots, also omit machine slash commands and skills a cwd snapshot replaces. */
    providerCatalogsOnDemand: Schema.optional(Schema.Boolean),
    /**
     * With on-demand catalogs, send a `catalogDigest` in place of the machine slash command names
     * and skills. The client keeps the lists it holds and loads new ones with a cwd snapshot.
     */
    providerCatalogDigests: Schema.optional(Schema.Boolean),
    /** Send provider changes as `providerStatusDeltas`; older clients reject the event type. */
    providerStatusDeltas: Schema.optional(Schema.Boolean),
  }),
  success: ServerConfigStreamEvent,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsSubscribeServerLifecycleRpc = Rpc.make(WS_METHODS.subscribeServerLifecycle, {
  payload: Schema.Struct({}),
  success: ServerLifecycleStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsNotificationsSubscribeRpc = Rpc.make(WS_METHODS.notificationsSubscribe, {
  payload: Schema.Struct({}),
  success: NotificationStreamEvent,
  error: Schema.Union([NotificationError, EnvironmentAuthorizationError]),
  stream: true,
});
const WsNotificationsUpdateRpc = Rpc.make(WS_METHODS.notificationsUpdate, {
  payload: NotificationUpdateInput,
  success: NotificationUpdateResult,
  error: Schema.Union([NotificationError, EnvironmentAuthorizationError]),
});
const WsNotificationsMarkAllReadRpc = Rpc.make(WS_METHODS.notificationsMarkAllRead, {
  payload: Schema.Struct({}),
  success: NotificationMarkAllReadResult,
  error: Schema.Union([NotificationError, EnvironmentAuthorizationError]),
});

const WsMessageFollowUpsListRpc = Rpc.make(WS_METHODS.messageFollowUpsList, {
  payload: MessageFollowUpListInput,
  success: Schema.Array(MessageFollowUp),
  error: Schema.Union([MessageFollowUpError, EnvironmentAuthorizationError]),
});
const WsMessageFollowUpsUpdateRpc = Rpc.make(WS_METHODS.messageFollowUpsUpdate, {
  payload: MessageFollowUpUpdateInput,
  success: Schema.NullOr(MessageFollowUp),
  error: Schema.Union([MessageFollowUpError, EnvironmentAuthorizationError]),
});

const WsProfilesUpdateRpc = Rpc.make(WS_METHODS.profilesUpdate, {
  payload: ProfilesUpdateInput,
  success: ProfileList,
  error: Schema.Union([ProfilesError, ProfilesRefusedError, EnvironmentAuthorizationError]),
});
const WsProfilesSubscribeRpc = Rpc.make(WS_METHODS.profilesSubscribe, {
  payload: Schema.Struct({}),
  success: ProfileList,
  error: Schema.Union([ProfilesError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsCalendarSubscribeRpc = Rpc.make(WS_METHODS.calendarSubscribe, {
  payload: Schema.Struct({}),
  success: CalendarSubscriptionList,
  error: Schema.Union([CalendarError, EnvironmentAuthorizationError]),
  stream: true,
});
const WsCalendarUpsertRpc = Rpc.make(WS_METHODS.calendarUpsert, {
  payload: CalendarSubscriptionUpsertInput,
  success: CalendarSubscription,
  error: Schema.Union([CalendarError, EnvironmentAuthorizationError]),
});
const WsCalendarDeleteRpc = Rpc.make(WS_METHODS.calendarDelete, {
  payload: CalendarSubscriptionDeleteInput,
  success: Schema.Void,
  error: Schema.Union([CalendarError, EnvironmentAuthorizationError]),
});
const WsCalendarRefreshRpc = Rpc.make(WS_METHODS.calendarRefresh, {
  payload: CalendarRefreshInput,
  success: CalendarSubscriptionList,
  error: Schema.Union([CalendarError, EnvironmentAuthorizationError]),
});
const WsCalendarAgendaRpc = Rpc.make(WS_METHODS.calendarAgenda, {
  payload: CalendarAgendaInput,
  success: CalendarAgenda,
  error: Schema.Union([CalendarError, EnvironmentAuthorizationError]),
});

const WsMcpSignInSubscribeRpc = Rpc.make(WS_METHODS.mcpSignInSubscribe, {
  payload: Schema.Struct({}),
  success: McpSignInStatus,
  error: Schema.Union([McpSignInError, EnvironmentAuthorizationError]),
  stream: true,
});
const WsMcpSignInBeginRpc = Rpc.make(WS_METHODS.mcpSignInBegin, {
  payload: McpSignInBeginInput,
  success: McpSignInBeginResult,
  error: Schema.Union([McpSignInError, EnvironmentAuthorizationError]),
});
const WsMcpSignInSignOutRpc = Rpc.make(WS_METHODS.mcpSignInSignOut, {
  payload: McpSignInServer,
  success: Schema.Void,
  error: Schema.Union([McpSignInError, EnvironmentAuthorizationError]),
});
const WsMcpServerTestRpc = Rpc.make(WS_METHODS.mcpServerTest, {
  payload: McpServerTestInput,
  success: McpServerTestResult,
  error: Schema.Union([McpServerTestError, EnvironmentAuthorizationError]),
});

const WsBitwingTicketsRpc = Rpc.make(WS_METHODS.bitwingTickets, {
  payload: BitwingTicketListInput,
  success: BitwingTicketList,
  error: Schema.Union([BitwingError, EnvironmentAuthorizationError]),
});
const WsBitwingTicketRpc = Rpc.make(WS_METHODS.bitwingTicket, {
  payload: BitwingTicketInput,
  success: BitwingTicketDetail,
  error: Schema.Union([BitwingError, EnvironmentAuthorizationError]),
});
const WsBitwingGroupsRpc = Rpc.make(WS_METHODS.bitwingGroups, {
  payload: BitwingGroupListInput,
  success: BitwingGroupList,
  error: Schema.Union([BitwingError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksSubscribeRpc = Rpc.make(WS_METHODS.scheduledTasksSubscribe, {
  payload: ScheduledTaskListInput,
  success: ScheduledTaskListResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  stream: true,
});

// Re-emits only when a task's summary changes, so prompt edits and runs send nothing.
const WsScheduledTasksSubscribeSummariesRpc = Rpc.make(
  WS_METHODS.scheduledTasksSubscribeSummaries,
  {
    payload: ScheduledTaskListInput,
    success: ScheduledTaskSummaryListResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsScheduledTasksUpsertRpc = Rpc.make(WS_METHODS.scheduledTasksUpsert, {
  payload: ScheduledTaskUpsertInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksSetEnabledRpc = Rpc.make(WS_METHODS.scheduledTasksSetEnabled, {
  payload: ScheduledTaskSetEnabledInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksDeleteRpc = Rpc.make(WS_METHODS.scheduledTasksDelete, {
  payload: ScheduledTaskDeleteInput,
  success: ScheduledTaskDeleteResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRunNowRpc = Rpc.make(WS_METHODS.scheduledTasksRunNow, {
  payload: ScheduledTaskRunNowInput,
  success: ScheduledTaskRunNowResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRotateWebhookTokenRpc = Rpc.make(
  WS_METHODS.scheduledTasksRotateWebhookToken,
  {
    payload: ScheduledTaskRotateWebhookTokenInput,
    success: ScheduledTaskMutationResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsSecretsAnswerRequestRpc = Rpc.make(WS_METHODS.secretsAnswerRequest, {
  payload: SecretRequestAnswerInput,
  error: Schema.Union([SecretRequestError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksListWebhookDeliveriesRpc = Rpc.make(
  WS_METHODS.scheduledTasksListWebhookDeliveries,
  {
    payload: ScheduledTaskListWebhookDeliveriesInput,
    success: ScheduledTaskListWebhookDeliveriesResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsScheduledTasksGetWebhookDeliveryRpc = Rpc.make(
  WS_METHODS.scheduledTasksGetWebhookDelivery,
  {
    payload: ScheduledTaskGetWebhookDeliveryInput,
    success: ScheduledTaskGetWebhookDeliveryResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsScheduledTasksSetThreadEnabledRpc = Rpc.make(WS_METHODS.scheduledTasksSetThreadEnabled, {
  payload: ScheduledTaskSetThreadEnabledInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksListRunsRpc = Rpc.make(WS_METHODS.scheduledTasksListRuns, {
  payload: ScheduledTaskListRunsInput,
  success: ScheduledTaskListRunsResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsSubscribeAuthAccessRpc = Rpc.make(WS_METHODS.subscribeAuthAccess, {
  payload: Schema.Struct({}),
  success: AuthAccessStreamEvent,
  error: Schema.Union([AuthAccessStreamError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsSubscribeResourceTelemetryRpc = Rpc.make(WS_METHODS.subscribeResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetrySnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export class RpcScopeAuthorization extends RpcMiddleware.Service<RpcScopeAuthorization>()(
  "weave/contracts/RpcScopeAuthorization",
  { error: EnvironmentAuthorizationError },
) {}

export const WsRpcGroup = RpcGroup.make(
  WsServerProbeRpc,
  WsServerGetConfigRpc,
  WsServerRefreshProvidersRpc,
  WsServerUpdateProviderRpc,
  WsProviderConsumeResetCreditRpc,
  WsProviderAuthStartRpc,
  WsProviderAuthCompleteRpc,
  WsChatGptReconnectProfileRpc,
  WsChatGptImportProfileRpc,
  WsChatGptHandoffSubscribeRpc,
  WsProviderAuthRespondRpc,
  WsProviderAuthCancelRpc,
  WsProviderAuthRemoveMethodRpc,
  WsProviderAuthLogoutRpc,
  WsProviderAuthSubscribeRpc,
  WsProviderInstallStartRpc,
  WsProviderInstallCancelRpc,
  WsProviderInstallSubscribeRpc,
  WsProviderInstallRemoveRpc,
  WsServerUpdateServerRpc,
  WsServerGetNpmReleaseRpc,
  WsServerUpdateServerWithProgressRpc,
  WsServerCommitDesktopUpdateRpc,
  WsServerUpsertKeybindingRpc,
  WsServerRemoveKeybindingRpc,
  WsServerResetKeybindingsRpc,
  WsServerRunStorageCleanupRpc,
  WsServerGetStorageCleanupReportRpc,
  WsServerGetThreadErasureRpc,
  WsServerRetryThreadErasureRpc,
  WsServerGetStorageCleanupRemovalsRpc,
  WsServerGetDatabaseStorageRpc,
  WsServerGetWingToolsRpc,
  WsServerRefreshWingToolsRpc,
  WsServerInstallWingToolRpc,
  WsServerRemoveWingToolRpc,
  WsServerApproveWingToolLedgerRpc,
  WsServerReclaimDatabaseSpaceRpc,
  WsServerUpdateSettingsRpc,
  WsServerRereadSettingsRpc,
  WsServerPreviewCompactionReplacementRpc,
  WsThreadSetCompactionOverrideRpc,
  WsPeerLinksListRpc,
  WsPeerLinksLinkRpc,
  WsPeerLinksUnlinkRpc,
  WsPeerLinksAnswerRequestRpc,
  WsServerDiscoverSourceControlRpc,
  WsServerCheckSecretSourceRpc,
  WsServerSearchAcpRegistryRpc,
  WsServerPrepareAcpRegistryAgentRpc,
  WsServerUninstallAcpRegistryManagedBinaryRpc,
  WsServerAcceptAcpRegistryUrlAuthRpc,
  WsServerListAcpRegistrySessionsRpc,
  WsServerImportAcpRegistrySessionRpc,
  WsServerDeleteAcpRegistrySessionRpc,
  WsServerListAcpRegistryProvidersRpc,
  WsServerSetAcpRegistryProviderRpc,
  WsServerDisableAcpRegistryProviderRpc,
  WsServerLogoutAcpRegistryRpc,
  WsServerGetTraceDiagnosticsRpc,
  WsServerGetProcessDiagnosticsRpc,
  WsServerListConnectionAttemptsRpc,
  WsServerGetHostResourcesRpc,
  WsThroughputSummaryRpc,
  WsWorkMapSnapshotRpc,
  WsServerGetProcessResourceHistoryRpc,
  WsServerGetResourceTelemetryHistoryRpc,
  WsServerRetryResourceTelemetryRpc,
  WsServerCheckOtlpEndpointRpc,
  WsServerListTextGeneratorModelsRpc,
  WsServerPrepareTriageRpc,
  WsServerGetUsageSummaryRpc,
  WsServerRefreshUsageRatesRpc,
  WsServerGetThreadCostRpc,
  WsServerGetAppSpendRpc,
  WsServerSignalProcessRpc,
  WsNotificationsSubscribeRpc,
  WsNotificationsUpdateRpc,
  WsNotificationsMarkAllReadRpc,
  WsMessageFollowUpsListRpc,
  WsMessageFollowUpsUpdateRpc,
  WsScheduledTasksSubscribeRpc,
  WsScheduledTasksSubscribeSummariesRpc,
  WsProfilesSubscribeRpc,
  WsProfilesUpdateRpc,
  WsCalendarSubscribeRpc,
  WsCalendarUpsertRpc,
  WsCalendarDeleteRpc,
  WsCalendarRefreshRpc,
  WsCalendarAgendaRpc,
  WsMcpSignInSubscribeRpc,
  WsMcpSignInBeginRpc,
  WsMcpSignInSignOutRpc,
  WsMcpServerTestRpc,
  WsBitwingTicketsRpc,
  WsBitwingTicketRpc,
  WsBitwingGroupsRpc,
  WsScheduledTasksUpsertRpc,
  WsScheduledTasksSetEnabledRpc,
  WsScheduledTasksDeleteRpc,
  WsScheduledTasksRunNowRpc,
  WsScheduledTasksRotateWebhookTokenRpc,
  WsSecretsAnswerRequestRpc,
  WsScheduledTasksListWebhookDeliveriesRpc,
  WsScheduledTasksGetWebhookDeliveryRpc,
  WsScheduledTasksListRunsRpc,
  WsScheduledTasksSetThreadEnabledRpc,
  WsServerReportClientActivityRpc,
  WsServerRecordPhoneTimingRpc,
  WsPullRequestsListRpc,
  WsPullRequestsListStatsRpc,
  WsPullRequestsFilterOptionsRpc,
  WsPullRequestsSummaryRpc,
  WsPullRequestsRoutingRpc,
  WsPullRequestsRoutingIdentityRpc,
  WsPullRequestsStackRpc,
  WsPullRequestsLinkedThreadsRpc,
  WsPullRequestsDetailRpc,
  WsPullRequestsPreviewRpc,
  WsPullRequestsChecksRpc,
  WsPullRequestsActivityRpc,
  WsPullRequestsReviewGuideRpc,
  WsPullRequestsGenerateReviewGuideRpc,
  WsPullRequestsThreadCommentsRpc,
  WsPullRequestsDiffFileContentsRpc,
  WsPullRequestsFilesViewedRpc,
  WsPullRequestsChangeBreakdownRpc,
  WsPullRequestsSetFilesViewedRpc,
  WsPullRequestsRunActionRpc,
  WsPullRequestsUpdateRpc,
  WsPullRequestsCommentRpc,
  WsPullRequestsUpdateCommentRpc,
  WsPullRequestsSubmitReviewRpc,
  WsPullRequestsReplyToThreadRpc,
  WsPullRequestsSetThreadResolutionRpc,
  WsPullRequestsSetReactionRpc,
  WsPullRequestsInvalidateRpc,
  WsPullRequestsReportStateRpc,
  WsPullRequestsSubscribeRefreshesRpc,
  WsPullRequestsSubscribeLinkedThreadRefreshesRpc,
  WsPullRequestsReviewerCandidatesRpc,
  WsPullRequestsRequestReviewersRpc,
  WsPullRequestsLabelCandidatesRpc,
  WsPullRequestsSetLabelsRpc,
  WsSourceControlLookupRepositoryRpc,
  WsSourceControlPublishRepositoryRpc,
  WsSourceControlSignInStartRpc,
  WsSourceControlSignInWaitRpc,
  WsSourceControlSignInCancelRpc,
  WsSourceControlAppAccessRpc,
  WsSourceControlStarredRpc,
  WsSourceControlStarRpc,
  WsSourceControlFileLinkRpc,
  WsProjectCloneStartRpc,
  WsProjectCloneCancelRpc,
  WsProjectCloneRetryRpc,
  WsSubscribeProjectClonesRpc,
  WsProjectsListEntriesRpc,
  WsProjectsListIgnoredFilesRpc,
  WsProjectsReadFileRpc,
  WsProjectsSearchContentsRpc,
  WsProjectsSearchEntriesRpc,
  WsProjectsEnsureScratchRpc,
  WsProjectsCreateNewRpc,
  WsThreadsChangeFolderRpc,
  WsThreadsPreviewFolderChangeRpc,
  WsThreadsHandoffToWorktreeRpc,
  WsProjectsWriteFileRpc,
  WsProjectsAllowOutsideEditsRpc,
  WsProjectsRevokeOutsideEditsRpc,
  WsProjectsPreviewDeletionRpc,
  WsProjectsMutateRpc,
  WsShellOpenInEditorRpc,
  WsFilesystemBrowseRpc,
  WsFilesystemGetMetadataRpc,
  WsThreadMarksGetRpc,
  WsLinksSearchRpc,
  WsLinksOccurrencesRpc,
  WsLibrarySearchRpc,
  WsLibraryCountsRpc,
  WsApprovalHistoryRpc,
  WsLibraryPinsListRpc,
  WsLibraryPinsUpdateRpc,
  WsScriptsSubscribeRpc,
  WsScriptsUpdateRpc,
  WsScriptsRunRpc,
  WsScriptsStopRpc,
  WsScriptsOutputRpc,
  WsThreadInsightsGetRpc,
  WsThreadDefaultContextGetRpc,
  WsThreadDefaultContextItemRpc,
  WsAgentContextGetRpc,
  WsAgentContextReadRpc,
  WsAgentContextSaveRpc,
  WsThreadContextGetRpc,
  WsThreadTimelineGetRpc,
  WsThreadUserTurnsGetRpc,
  WsThreadChatReplayGetRpc,
  WsThreadNotesGetRpc,
  WsThreadRecordReadRpc,
  WsThreadRecordAddRpc,
  WsThreadRecordReviseRpc,
  WsThreadRecordRetireRpc,
  WsThreadRecordPreviewRpc,
  WsThreadRecordRestoreRpc,
  WsThreadRecordRescopeRpc,
  WsThreadRecordActivityRpc,
  WsDecisionsListRpc,
  WsDecisionsConfirmRpc,
  WsDecisionsCorrectRpc,
  WsDecisionsDiscardRpc,
  WsDecisionsWithdrawRpc,
  WsDecisionsRestoreRpc,
  WsDecisionsAuthorRpc,
  WsDecisionsRescopeRpc,
  WsDecisionsOverviewRpc,
  WsDecisionsHistoryRpc,
  WsThreadNotesSaveRpc,
  WsCommentsWarmRpc,
  WsThreadNotesSettingsRpc,
  WsThreadNotesUpdateSettingsRpc,
  WsThreadNotesSaveImageRpc,
  WsThreadWorkspaceGetRpc,
  WsThreadTrackMessageRpc,
  WsThreadUpdateAskRpc,
  WsThreadUpdateFlagRpc,
  WsThreadFlagSourceRpc,
  WsThreadAsksReadRpc,
  WsThreadUserTurnAgesRpc,
  WsChannelsSubscribeRpc,
  WsChannelsPostsRpc,
  WsChannelsPostRpc,
  WsChannelsDispatchRpc,
  WsGroupsDispatchRpc,
  WsGroupsCreateDesignDocumentRpc,
  WsGroupsAttachExternalDocumentRpc,
  WsGroupsImportRpc,
  WsGroupsSubscribeRpc,
  WsGroupsHistoryRpc,
  WsGroupsSearchRpc,
  WsGroupsOpenGoalsRpc,
  WsGroupsTicketStatesRpc,
  WsGroupsMissingDocumentsRpc,
  WsGroupsGoalPhasesRpc,
  WsGroupsGoalDecisionSourcesRpc,
  WsGroupsGoalLanesRpc,
  WsGroupsGoalReviewsRpc,
  WsThreadListReadRpc,
  WsThreadArtifactReadRpc,
  WsThreadArtifactListRpc,
  WsThreadListUpdateRpc,
  WsThreadBriefUpdateRpc,
  WsThreadArtifactWriteRpc,
  WsThreadArtifactAnswerRpc,
  WsThreadArtifactSubmitRpc,
  WsThreadQuestionUpdateRpc,
  WsThreadQuestionDraftRpc,
  WsXwingEnvironmentsListRpc,
  WsXwingEnvironmentsInspectRpc,
  WsDevelopmentEnvironmentsListCheckoutsRpc,
  WsDevelopmentEnvironmentsListUsageRpc,
  WsDevelopmentEnvironmentsSelectCheckoutRpc,
  WsDevelopmentEnvironmentsUnlinkRpc,
  WsDevelopmentEnvironmentsCreateRpc,
  WsDevelopmentEnvironmentsAttachRpc,
  WsDevelopmentEnvironmentsRepairRpc,
  WsDevelopmentEnvironmentsRestoreRpc,
  WsDevelopmentEnvironmentsListAppCommandsRpc,
  WsDevelopmentEnvironmentsStartAppRpc,
  WsDevelopmentEnvironmentsStopAppRpc,
  WsDevelopmentEnvironmentsReadAppLogsRpc,
  WsDevelopmentEnvironmentsAssessCleanupRpc,
  WsDevelopmentEnvironmentsCleanUpRpc,
  WsAgentSessionsProgressRpc,
  WsAgentSessionsScanRpc,
  WsAgentSessionsImportRpc,
  WsAssetsCreateUrlRpc,
  WsAssetsPersistChatAttachmentsRpc,
  WsAttachmentsCreateUploadUrlRpc,
  WsAttachmentsDeleteRpc,
  WsMcpAppsCallToolRpc,
  WsMcpAppsToolInfoRpc,
  WsMcpAppsReadResourceRpc,
  WsMcpAppsUpdateModelContextRpc,
  WsProviderUploadFeedbackRpc,
  WsSubscribeVcsStatusRpc,
  WsSubscribeVcsBranchRpc,
  WsVcsRefreshBranchRpc,
  WsSubscribeWorktreeSetupRpc,
  WsWorktreeSetupCancelRpc,
  WsVcsPullRpc,
  WsVcsRefreshStatusRpc,
  WsGitRunStackedActionRpc,
  WsGitResolvePullRequestRpc,
  WsGitPreparePullRequestThreadRpc,
  WsVcsListRefsRpc,
  WsVcsCreateWorktreeRpc,
  WsVcsRemoveWorktreeRpc,
  WsVcsCreateRefRpc,
  WsVcsSwitchRefRpc,
  WsVcsInitRpc,
  WsReviewGetBranchCommitsRpc,
  WsReviewGetDiffPreviewRpc,
  WsReviewGenerateDiffGuideRpc,
  WsReviewGetDiffFileContentsRpc,
  WsTerminalOpenRpc,
  WsTerminalAttachRpc,
  WsTerminalObserveRpc,
  WsTerminalWriteRpc,
  WsTerminalResizeRpc,
  WsTerminalClearRpc,
  WsTerminalCloseRpc,
  WsTerminalMoveRpc,
  WsSubscribeTerminalMetadataRpc,
  WsPreviewOpenRpc,
  WsPreviewResizeRpc,
  WsPreviewAdjustRpc,
  WsPreviewCloseRpc,
  WsPreviewListRpc,
  WsPreviewClearProfileRpc,
  WsPreviewReportProfilesRpc,
  WsPreviewReportStatusRpc,
  WsSubscribePreviewEventsRpc,
  WsPreviewStopLocalServerRpc,
  WsSubscribeDiscoveredLocalServersRpc,
  WsDeviceConfigureRpc,
  WsDeviceListRpc,
  WsDeviceTestHostRpc,
  WsDeviceEasAccountRpc,
  WsDeviceSimlockIdentityRpc,
  WsDeviceOpenRpc,
  WsDeviceCloseRpc,
  WsDeviceShutdownRpc,
  WsDeviceDetailRpc,
  WsDeviceActionRpc,
  WsSubscribeDeviceStateRpc,
  WsSubscribeServerConfigRpc,
  WsSubscribeServerLifecycleRpc,
  WsSubscribeAuthAccessRpc,
  WsSubscribeResourceTelemetryRpc,
  WsOrchestrationV2DispatchCommandRpc,
  WsOrchestrationV2GetWorkflowScriptRpc,
  WsOrchestrationV2GetNativeChildWorkRpc,
  WsOrchestrationV2StopWorkflowRpc,
  WsOrchestrationV2ForceStopThreadRpc,
  WsOrchestrationV2AskThreadsRpc,
  WsOrchestrationV2SettleFinishedDelegatesRpc,
  WsOrchestrationV2RewindWithSummaryRpc,
  WsOrchestrationV2SetThreadToolOverridesRpc,
  WsOrchestrationV2ListThreadMcpServersRpc,
  WsOrchestrationV2GetTurnItemRpc,
  WsOrchestrationV2GetTurnDiffRpc,
  WsOrchestrationV2GetFullThreadDiffRpc,
  WsOrchestrationV2SearchThreadsRpc,
  WsOrchestrationV2SearchThreadRpc,
  WsOrchestrationV2SearchThreadStreamRpc,
  WsOrchestrationV2GetArchivedShellSnapshotRpc,
  WsOrchestrationV2GetThreadFamilyRpc,
  WsOrchestrationV2GetThreadTitlesRpc,
  WsOrchestrationV2GetThreadLinkMetadataRpc,
  WsOrchestrationV2GetWorktreeThreadIdsRpc,
  WsOrchestrationV2GetOlderSettledThreadsRpc,
  WsOrchestrationV2GetThreadProjectionRpc,
  WsOrchestrationV2PrepareSummaryHandoffRpc,
  WsOrchestrationV2PreviewProviderSwitchRpc,
  WsOrchestrationV2SendApprovedProviderSwitchRpc,
  WsOrchestrationV2CancelProviderSwitchRpc,
  WsOrchestrationV2LaunchThreadRpc,
  WsOrchestrationV2SubscribeShellRpc,
  WsOrchestrationV2SubscribeThreadRpc,
  WsOrchestrationV2SubscribeCommandOutputRpc,
  WsOrchestrationV2SubscribePromptSuggestionRpc,
).middleware(RpcScopeAuthorization);

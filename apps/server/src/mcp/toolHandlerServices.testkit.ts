import * as ContextRecords from "../threadInsights/ContextRecords.ts";
import * as CommentService from "../comments/CommentService.ts";
import { MonitoringDialogue } from "../monitoring/MonitoringDialogue.ts";
import { NotificationService } from "../notifications/NotificationService.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { McpProviderSessions } from "@weave/provider-core/server/McpProviderSessions";
import * as Layer from "effect/Layer";
import { AssetSigner } from "../assets/AssetSigner.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { DeviceService } from "../device/DeviceService.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { PreviewAutomationBroker } from "./PreviewAutomationBroker.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProviderAdapterRegistryV2 } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { McpServerRequests } from "../orchestration-v2/McpServerRequests.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ApprovalHistory } from "../orchestration-v2/ApprovalHistory.ts";
import { ThreadSearch } from "../orchestration-v2/ThreadSearch.ts";
import { GroupService } from "../orchestration-v2/groups/GroupService.ts";
import { ThreadMarks } from "../threadWorkspace/ThreadMarks.ts";
import { ThreadWorkspace } from "../threadWorkspace/ThreadWorkspace.ts";
import { ThreadRecord } from "../threadRecord/ThreadRecord.ts";
import * as Decisions from "../decisions/Decisions.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { PeerLinkRequests } from "../peer/PeerLinkRequests.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { RemoteDelegation } from "../peer/RemoteDelegation.ts";
import { XwingEnvironmentPull } from "../peer/XwingEnvironmentPull.ts";
import { PreviewManager } from "../preview/Manager.ts";
import { PreviewBrowser } from "../preview/PreviewBrowser.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as DevelopmentEnvironmentLifecycle from "../developmentEnvironments/DevelopmentEnvironmentLifecycle.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import { ProjectCloneTracker } from "../project/ProjectCloneTracker.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import { PullRequestReviewGuideService } from "../pullRequest/PullRequestReviewGuideService.ts";
import { PullRequestService } from "../pullRequest/PullRequestService.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { HostResources } from "../resourceTelemetry/HostResources.ts";
import { CalendarService } from "../calendar/CalendarService.ts";
import { SecretRequests } from "../secrets/SecretRequests.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { SourceControlRepositoryService } from "../sourceControl/SourceControlRepositoryService.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { VcsProcess } from "../vcs/VcsProcess.ts";
import { VcsStatusBroadcaster } from "../vcs/VcsStatusBroadcaster.ts";
import { DocumentText } from "../provider/DocumentText.ts";
import { EnvironmentThemeService } from "../environmentTheme.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as Terminal from "../terminal/Manager.ts";

/** A stand-in for every service the Weave tools use, for tests that call few or none of them. */
export const toolHandlerServices = Layer.mergeAll(
  Layer.mock(CommentService.CommentService)({}),
  Layer.mock(McpServerRequests)({}),
  Layer.mock(GroupService)({}),
  Layer.mock(ThreadRecord)({}),
  Layer.mock(Decisions.Decisions)({}),
  Layer.mock(MonitoringDialogue)({}),
  Layer.mock(XwingEnvironmentPull)({}),
  Layer.mock(NotificationService)({}),
  Layer.mock(AssetSigner)({}),
  Layer.mock(DeviceService)({}),
  Layer.mock(DocumentText)({}),
  Layer.mock(EnvironmentThemeService)({}),
  Layer.mock(GitVcsDriver)({}),
  Layer.mock(VcsProcess)({}),
  Layer.mock(GitWorkflowService)({}),
  Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "" }),
  Layer.mock(DevelopmentEnvironments.DevelopmentEnvironments)({}),
  Layer.mock(DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle)({}),
  Layer.mock(McpProviderSessions)({}),
  Layer.mock(OrchestratorV2)({}),
  Layer.mock(PeerForwarding)({}),
  Layer.mock(PeerLinkRequests)({}),
  Layer.mock(PeerLinks)({}),
  Layer.mock(PreviewAutomationBroker)({}),
  Layer.mock(PreviewBrowser)({}),
  Layer.mock(PreviewManager)({}),
  Layer.mock(ProjectCloneTracker)({}),
  Layer.mock(ProjectService)({}),
  Layer.mock(ProjectSetupScriptRunner)({}),
  Layer.mock(ProviderAdapterRegistryV2)({}),
  Layer.mock(ProviderRegistry)({}),
  Layer.mock(PullRequestReviewGuideService)({}),
  Layer.mock(PullRequestService)({}),
  Layer.mock(RemoteDelegation)({}),
  Layer.mock(ThreadWorkspace)({}),
  Layer.mock(ThreadMarks)({}),
  Layer.mock(ScheduledTaskService)({}),
  Layer.mock(CalendarService)({}),
  Layer.mock(HostResources)({}),
  Layer.mock(SecretRequests)({}),
  ServerConfig.layerTest(process.cwd(), { prefix: "weave-agent-context-budget-" }),
  Layer.mock(ServerEnvironment)({}),
  Layer.mock(ServerSecretStore)({}),
  Layer.mock(ServerSettingsService)({}),
  Layer.mock(SourceControlRepositoryService)({}),
  Layer.mock(ThreadLaunchService)({}),
  Layer.mock(Terminal.TerminalManager)({}),
  Layer.mock(ThreadManagementService)({}),
  Layer.mock(ThreadSearch)({}),
  Layer.mock(ApprovalHistory)({}),
  Layer.mock(ContextRecords.ContextRecords)({}),
  Layer.mock(VcsStatusBroadcaster)({}),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

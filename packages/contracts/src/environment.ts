import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  ForwardCompatibleOptional,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  LiteralsWithLegacy,
} from "./baseSchemas.ts";
import { ProviderDriverKind } from "./providerInstance.ts";
import { SourceControlProviderKind } from "./sourceControl.ts";

export const ORCHESTRATION_PROTOCOL_VERSION = 2;
export const ORCHESTRATION_PROTOCOL_VERSION_TEXT = "2";
export const ORCHESTRATION_PROTOCOL_QUERY_PARAM = "orchestrationProtocol";
export const ORCHESTRATION_PROTOCOL_HEADER = "x-weave-orchestration-protocol";
/** The header's name in clients built before the Weave rename; servers accept either. */
export const LEGACY_ORCHESTRATION_PROTOCOL_HEADER = "x-t3-orchestration-protocol";

/**
 * The wire revision this client decodes, sent as `clientWireRevision` when it asks for a WebSocket
 * ticket. Raise it with any server change that older clients cannot decode, and raise
 * `MINIMUM_CLIENT_WIRE_REVISION` to match, so older clients are told to update instead of being
 * served data they cannot read.
 */
export const CLIENT_WIRE_REVISION = 1;
/**
 * The lowest client wire revision this server accepts. Clients built before revisions existed send
 * none and count as revision 0.
 */
export const MINIMUM_CLIENT_WIRE_REVISION = 0;
export const CLIENT_WIRE_REVISION_QUERY_PARAM = "clientWireRevision";

/**
 * Wire shapes a client understands, comma-separated. A client that omits one gets the older shape:
 * this server maps the ones its `clientWireCompat.ts` reads, and servers built before the Weave
 * rename map the rest.
 */
export const CLIENT_CAPABILITIES_QUERY_PARAM = "clientCapabilities";
/** Secret fields may hold a secret provider reference instead of a string. */
export const SETTINGS_SECRET_REFERENCES_CAPABILITY = "settingsSecretReferences";
/** Scheduled tasks may report a `skipped` last run; others see it as `succeeded`. */
export const SCHEDULED_TASK_SKIPPED_STATUS_CAPABILITY = "scheduledTaskSkippedStatus";
/** Peer links may report an `unauthorized` status; others see it as `expired`. */
export const PEER_LINK_UNAUTHORIZED_STATUS_CAPABILITY = "peerLinkUnauthorizedStatus";
/** Terminal calls may fail with `TerminalWorkspaceChangedError`; others get a `TerminalCwdStatError`. */
export const TERMINAL_WORKSPACE_CHANGED_ERROR_CAPABILITY = "terminalWorkspaceChangedError";
/** Scheduled tasks may have an `event` schedule; others never see or change such a task. */
export const SCHEDULED_TASK_EVENT_SCHEDULE_CAPABILITY = "scheduledTaskEventSchedule";
/** Scheduled tasks may have a review `agent`; others never see or change such a task. */
export const AUTOMATIONS_CLIENT_CAPABILITY = "automations";
/** Older fork servers mark every assistant text part `final_answer` for a client without this. */
export const ASSISTANT_TEXT_PARTS_CAPABILITY = "assistantTextParts";
/** The inbox may hold `bookmark` reminders; others receive them as `status-source` alerts. */
export const BOOKMARK_REMINDER_NOTIFICATIONS_CAPABILITY = "bookmarkReminderNotifications";
/** Settings may name the `weave` worktree provider; others receive its pre-rename name `t3`. */
export const WEAVE_WIRE_LITERALS_CAPABILITY = "weaveWireLiterals";
/**
 * Auth failures may carry the `expired_credential` reason; others receive `invalid_credential`.
 * HTTP requests declare it in the same `clientCapabilities` query parameter as the socket.
 */
export const EXPIRED_CREDENTIAL_REASON_CAPABILITY = "expiredCredentialReason";
/** As above for the `revoked_credential` reason. */
export const REVOKED_CREDENTIAL_REASON_CAPABILITY = "revokedCredentialReason";
/** As above for `stale_proof` and `proof_required`, which tell a client to send a new proof. */
export const SERVER_PROOF_REASONS_CAPABILITY = "serverProofReasons";

export const ExecutionEnvironmentPlatformOs = Schema.Literals([
  "darwin",
  "linux",
  "windows",
  "unknown",
]);
export type ExecutionEnvironmentPlatformOs = typeof ExecutionEnvironmentPlatformOs.Type;

export const ExecutionEnvironmentPlatformArch = Schema.Literals(["arm64", "x64", "other"]);
export type ExecutionEnvironmentPlatformArch = typeof ExecutionEnvironmentPlatformArch.Type;

export const ENVIRONMENT_MACHINE_KINDS = [
  "server",
  "cloud",
  "linux",
  "desktop",
  "laptop",
  "mac-mini",
  "mac-studio",
] as const;
export const EnvironmentMachineKind = Schema.Literals(ENVIRONMENT_MACHINE_KINDS);
export type EnvironmentMachineKind = typeof EnvironmentMachineKind.Type;
export const isEnvironmentMachineKind = Schema.is(EnvironmentMachineKind);

/** The quoting family of the shell a new terminal starts; "other" has no known quoting rules. */
export const TerminalShellFamily = Schema.Literals(["posix", "fish", "powershell", "cmd", "other"]);
export type TerminalShellFamily = typeof TerminalShellFamily.Type;

export const ExecutionEnvironmentPlatform = Schema.Struct({
  os: ExecutionEnvironmentPlatformOs,
  arch: ExecutionEnvironmentPlatformArch,
  machine: ForwardCompatibleOptional(EnvironmentMachineKind),
  terminalShell: ForwardCompatibleOptional(TerminalShellFamily),
});

// Kept outside settings.ts to avoid an orchestration import cycle.
export const ThreadEnvMode = Schema.Literals(["local", "worktree"]);
export type ThreadEnvMode = typeof ThreadEnvMode.Type;

export const WorktreeSubmodules = Schema.Literals(["recursive", "top-level", "none"]);
export type WorktreeSubmodules = typeof WorktreeSubmodules.Type;
export type ExecutionEnvironmentPlatform = typeof ExecutionEnvironmentPlatform.Type;

export const ServerSelfUpdateMethod = Schema.Literals(["boot-service", "respawn", "desktop-app"]);
export type ServerSelfUpdateMethod = typeof ServerSelfUpdateMethod.Type;

// Not trimmed: a path that differs from the installed one would update the wrong home.
const InstalledPath = Schema.String.check(Schema.isNonEmpty());

export const ServerInstallation = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["npx", "pnpm-dlx", "bunx"]) }),
  Schema.Struct({ kind: Schema.Literal("npm-global"), prefix: TrimmedNonEmptyString }),
  // A launcher (script, or a legacy symlink) into a downloaded runtime, as the install script and `weavewing update` leave.
  Schema.Struct({
    kind: LiteralsWithLegacy(["weave-launcher"], { "t3-launcher": "weave-launcher" }),
    launcher: InstalledPath,
    baseDir: InstalledPath,
  }),
]);
export type ServerInstallation = typeof ServerInstallation.Type;

export const ServerSelfUpdateCapability = Schema.Literals([
  "boot-service",
  "respawn",
  "desktop-managed",
]);
export type ServerSelfUpdateCapability = typeof ServerSelfUpdateCapability.Type;

export const ExecutionEnvironmentCapabilities = Schema.Struct({
  forkHistoryPolicy: Schema.optionalKey(Schema.Literal(true)),
  summaryHandoff: Schema.optionalKey(Schema.Literal(true)),
  summaryHandoffOptions: Schema.optionalKey(Schema.Literal(true)),
  /** Serves `prepareSummaryHandoff` with `strategy: "saved_context"`, which calls no model. */
  summaryHandoffSavedContext: Schema.optionalKey(Schema.Literal(true)),
  conversationContextRewind: Schema.optionalKey(Schema.Literal(true)),
  rewindToReply: Schema.optionalKey(Schema.Literal(true)),
  /** Serves `orchestration.rewindWithSummary`; hide the action where it is absent. */
  rewindWithSummary: Schema.optionalKey(Schema.Literal(true)),
  /** Keeps profiles apart and lists them; hide them where absent. */
  profiles: Schema.optionalKey(Schema.Literal(true)),
  /** Serves the `calendar.*` methods and the `calendar_agenda` tool; hide Calendar where absent. */
  calendarSubscriptions: Schema.optionalKey(Schema.Boolean),
  /** Serves the `mcpSignIn.*` methods; hide Sign in on URL servers where absent. */
  mcpServerSignIn: Schema.optionalKey(Schema.Boolean),
  /** Serves `mcpServers.test`; hide Test connection where absent. */
  mcpServerTest: Schema.optionalKey(Schema.Boolean),
  repositoryIdentity: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  connectionProbe: Schema.optionalKey(Schema.Boolean),
  attachmentUploads: Schema.optionalKey(Schema.Boolean),
  questionAttachments: Schema.optionalKey(Schema.Boolean),
  fileAttachments: Schema.optionalKey(
    Schema.Struct({
      maxUploadBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    }),
  ),
  pullRequests: Schema.optionalKey(Schema.Boolean),
  pullRequestChecks: Schema.optionalKey(Schema.Boolean),
  /** Threads accept `thread.sidebar-group.set`, so sidebar group membership syncs. */
  sidebarGroups: Schema.optionalKey(Schema.Boolean),
  /** Bookmarks cover assistant messages and text passages, and carry `id` and `anchor`. */
  messageBookmarks: Schema.optionalKey(Schema.Boolean),
  /** Bookmarks carry the user's `note`, set by the `note` update action. */
  messageBookmarkNotes: Schema.optionalKey(Schema.Boolean),
  /** Bookmarks carry `remindAt`, set by the `remind` update action, and raise an inbox reminder. */
  messageBookmarkReminders: Schema.optionalKey(Schema.Boolean),
  /** A thread's question can be bookmarked, named in `messageId` as `markSource` reads it. */
  questionBookmarks: Schema.optionalKey(Schema.Boolean),
  /** Side chats: hidden `lineage.sideChat` forks. Older servers ignore the fork flag. */
  sideChats: Schema.optionalKey(Schema.Boolean),
  /** Supports taking a one-shot side-chat context snapshot on send. */
  sideChatContextRefresh: Schema.optionalKey(Schema.Boolean),
  /** Supports `thread.runtime-mode.apply` and applying a changed `runtimeMode` on `message.dispatch`. */
  runtimeModeApply: Schema.optionalKey(Schema.Boolean),
  /** Root chats automatically include fresh side-chat context on send. */
  sideChatAutoContext: Schema.optionalKey(Schema.Boolean),
  /** Side chats can fork from an assistant selection and can contain side chats. */
  anchoredSideChats: Schema.optionalKey(Schema.Boolean),
  /** Notes without a thread: the environment's one page, read and saved with a null `threadId`. */
  environmentNotes: Schema.optionalKey(Schema.Boolean),
  /** Comments on chat messages, answered by a quick session and checked by a hidden fork. */
  comments: Schema.optionalKey(Schema.Boolean),
  workspaceVersion: Schema.optionalKey(Schema.Literal(2)),
  vcsBranchStatus: Schema.optionalKey(Schema.Boolean),
  /** Every protocol-2 server sends this; older mobile builds still read it. */
  inlineMessageContext: Schema.optionalKey(Schema.Boolean),
  requiredWorktreeBootstrap: Schema.optionalKey(Schema.Boolean),
  threadSettlement: Schema.optionalKey(Schema.Boolean),
  threadAutoSettlement: Schema.optionalKey(Schema.Boolean),
  storageCleanup: Schema.optionalKey(Schema.Boolean),
  storageCleanupRun: Schema.optionalKey(Schema.Boolean),
  databaseStorage: Schema.optionalKey(Schema.Boolean),
  /**
   * Serves `links.search` and `links.occurrences`, and honors `supplementalOnly` on
   * `threadMarks.get`; older servers ignore that flag and return every mark.
   */
  linksIndex: Schema.optionalKey(Schema.Boolean),
  /** Serves `library.search`. */
  librarySearch: Schema.optionalKey(Schema.Boolean),
  /**
   * Honors every field of `library.search` and serves `library.counts`. Older servers ignore the
   * fields they do not know, so a search of one thread would answer with all of them.
   */
  libraryFilters: Schema.optionalKey(Schema.Boolean),
  /** Serves `approvals.history`. */
  approvalHistory: Schema.optionalKey(Schema.Boolean),
  /** Serves `libraryPins.list` and `libraryPins.update`. */
  libraryPins: Schema.optionalKey(Schema.Boolean),
  /** Serves `scripts.*`. */
  scripts: Schema.optionalKey(Schema.Boolean),
  /** Serves `server.getWingTools` and `server.refreshWingTools`. */
  wingTools: Schema.optionalKey(Schema.Boolean),
  /** Serves `server.installWingTool` and `server.removeWingTool`. */
  wingToolInstall: Schema.optionalKey(Schema.Boolean),
  otlpEndpointCheck: Schema.optionalKey(Schema.Boolean),
  /** Honors the `recordPhoneTimings` setting; hide the switch where it is absent. */
  phoneTimings: Schema.optionalKey(Schema.Boolean),
  /** Serves `server.checkSecretSource`; hide the secret check where it is absent. */
  secretSourceCheck: Schema.optionalKey(Schema.Boolean),
  projectWorktreeCleanup: Schema.optionalKey(Schema.Boolean),
  settledWorktreeCleanup: Schema.optionalKey(Schema.Boolean),
  /** Cleanup only deletes merged worktrees of settled threads, and lists what it deleted. */
  mergedWorktreeCleanup: Schema.optionalKey(Schema.Boolean),
  worktreesDirectory: Schema.optionalKey(Schema.Boolean),
  /** A thread can listen to a feed, and the owner can set a name for messages to address. */
  feedListeners: Schema.optionalKey(Schema.Boolean),
  /**
   * Recognizes a repeated post or answer by its request id, posts by channel id, and wakes the
   * listening thread for the user's answer under a post it wrote.
   */
  feedWriting: Schema.optionalKey(Schema.Boolean),
  /** Mutes a channel for a time and remembers what "Unread dot" was. */
  channelMute: Schema.optionalKey(Schema.Boolean),
  /** Sent by macOS servers, which honor the fastWorktreeCheckout setting. */
  fastWorktreeCheckout: Schema.optionalKey(Schema.Boolean),
  /** Sent by servers that honor the gitStarter setting. */
  gitStarter: Schema.optionalKey(Schema.Boolean),
  threadAutoSettlementScope: Schema.optionalKey(Schema.Boolean),
  threadRestartContinuation: Schema.optionalKey(Schema.Boolean),
  projectSettingsOverrides: Schema.optionalKey(Schema.Boolean),
  /** Hide the switch when absent; older servers silently drop per-project provider patches. */
  projectProviderInstanceOverrides: Schema.optionalKey(Schema.Boolean),
  /** Shared MCP configuration and environment/project skill switches. */
  agentTools: Schema.optionalKey(Schema.Boolean),
  threadSnooze: Schema.optionalKey(Schema.Boolean),
  /** Accepts `message` on `scheduledTasks.upsert`; older servers would save it as an automation. */
  scheduledMessages: Schema.optionalKey(Schema.Boolean),
  /** Serves `orchestration.forceStopThread`; hide Force stop where it is absent. */
  threadForceStop: Schema.optionalKey(Schema.Boolean),
  /** Serves `orchestration.askThreads`; hide the message to several threads where it is absent. */
  threadAskSeveral: Schema.optionalKey(Schema.Boolean),
  /** Serves `orchestration.setThreadToolOverrides`; hide the thread tools control where it is absent. */
  threadToolOverrides: Schema.optionalKey(Schema.Boolean),
  /** Every protocol-2 server sends this; older mobile builds still read it. */
  environmentThemes: Schema.optionalKey(Schema.Boolean),
  usageLimitSources: Schema.optionalKey(Schema.Boolean),
  /** Honors `workspaceSnapshotsOnDemand`; older servers send every snapshot and drop them in the stream. */
  providerWorkspaceSnapshotsOnDemand: Schema.optionalKey(Schema.Boolean),
  /** Honors `modelCatalogOnly`; older servers drop the field and probe every provider. */
  modelCatalogRefresh: Schema.optionalKey(Schema.Boolean),
  usagePriceOverrides: Schema.optionalKey(Schema.Boolean),
  usageModelAliases: Schema.optionalKey(Schema.Boolean),
  threadPinning: Schema.optionalKey(Schema.Boolean),
  threadPinReorder: Schema.optionalKey(Schema.Boolean),
  threadActiveReorder: Schema.optionalKey(Schema.Boolean),
  threadAutoSettleOptOut: Schema.optionalKey(Schema.Boolean),
  confirmedDelegateSettlement: Schema.optionalKey(Schema.Boolean),
  threadTitleRegeneration: Schema.optionalKey(Schema.Boolean),
  threadVisitedTracking: Schema.optionalKey(Schema.Boolean),
  threadPullRequestLinking: Schema.optionalKey(Schema.Boolean),
  serverResolvedCommandContext: Schema.optionalKey(Schema.Boolean),
  threadStop: Schema.optionalKey(Schema.Boolean),
  /** Absent on older servers and on Windows hosts, which cannot stop a discovered server. */
  localServerStop: Schema.optionalKey(Schema.Boolean),
  threadPullRequests: Schema.optionalKey(Schema.Boolean),
  threadPullRequestWatch: Schema.optionalKey(Schema.Boolean),
  pullRequestStackActions: Schema.optionalKey(Schema.Boolean),
  serverSelfUpdate: Schema.optionalKey(ServerSelfUpdateCapability),
  /** Server answers server.getNpmRelease using its configured npm registry. */
  npmReleaseLookup: Schema.optionalKey(Schema.Boolean),
  /** Manual commands must update this install, not the host's default global prefix. */
  serverInstallation: ForwardCompatibleOptional(ServerInstallation),
  serverSelfUpdateProgress: Schema.optionalKey(Schema.Boolean),
  serverUpdateStaging: Schema.optionalKey(Schema.Boolean),
  projectCloneTracking: Schema.optionalKey(Schema.Boolean),
  /** Server keeps `pinned` and `archived` from project.update. Older servers drop them. */
  projectOrganization: Schema.optionalKey(Schema.Boolean),
  /** Server answers projects.listIgnoredFiles. */
  ignoredFileListing: Schema.optionalKey(Schema.Boolean),
  /** projects.listIgnoredFiles honors `query`. Older servers ignore it. */
  ignoredFileSearch: Schema.optionalKey(Schema.Boolean),
  environmentIcon: Schema.optionalKey(Schema.Boolean),
  desktopAppUpdate: Schema.optionalKey(Schema.Boolean),
  /** The desktop app switches update tracks when a server update request names one. */
  desktopAppChannelSwitch: Schema.optionalKey(Schema.Boolean),
  /** Subscribe to command output only when advertised; older servers never send it. */
  commandOutputStreaming: Schema.optionalKey(Schema.Boolean),
  /** Hosts headless Chromium tabs streamed over /api/preview-stream for clients without a local runtime. */
  serverBrowser: Schema.optionalKey(Schema.Boolean),
  /** Server links to other environments (`PeerLink`) and its agents can work
      in them. Absent on servers from before linking, which clients must not
      offer linking for. */
  peerLinks: Schema.optionalKey(Schema.Boolean),
  threadHandoff: Schema.optionalKey(Schema.Boolean),
  /** Receives a handed-off thread's branch, uncommitted edits and evidence folders. Older
      servers would drop the workspace, so a source carries one only when this is set. */
  threadHandoffWorkspace: Schema.optionalKey(Schema.Boolean),
  /** Receives associated work and attachment metadata in the thread's handoff records. */
  threadHandoffDocuments: Schema.optionalKey(Schema.Boolean),
  /** A receiving peer preserves source checks as evidence separate from local verification. */
  threadHandoffCheckSnapshots: Schema.optionalKey(Schema.Boolean),
  threadHandoffExternalCopies: Schema.optionalKey(Schema.Boolean),
  threadHandoffDocumentSummaries: Schema.optionalKey(Schema.Boolean),
  /** Keeps who sent each message of a handed-off thread. A source writes the sender into the text
      for a server without it, which would show every message as the user's. */
  threadHandoffSenders: Schema.optionalKey(Schema.Boolean),
  /** Drivers whose native session a handed-off workspace can carry here, so the next turn
      resumes it. A source sends a session only for a driver listed. */
  threadHandoffNativeSessions: Schema.optionalKey(Schema.Array(ProviderDriverKind)),
  /** Sends an Xwing environment's repository work to a linked machine that pulls it. */
  xwingEnvironmentPull: Schema.optionalKey(Schema.Boolean),
  /** Names a fork by its own origin (`repositoryGroupingKeyOf`). Another machine matches its
      projects to this one's repositories only when it is set. */
  forkAwareRepositoryIdentity: Schema.optionalKey(Schema.Boolean),
  /** Server's `/mcp` narrows an OAuth client's modes from `Weave-Mode-Limit`, so
      a linked environment's calls keep its agent's limits. Another environment
      links to this one only when it is set. */
  mcpModeLimitHeader: Schema.optionalKey(Schema.Boolean),
  /** Work a linked environment starts here stays within its link
      (`linkOrigin`). Another environment links to this one only when it is
      set, since without it that work could change the user's own threads. */
  linkFence: Schema.optionalKey(Schema.Boolean),
  /** Mints pairing codes that approve one agent sign-in at a set level (`AUTO-…`). */
  mcpApprovalCodes: Schema.optionalKey(Schema.Boolean),
  /**
   * Grants Post to feeds and ends an agent's or link's session at `/oauth/mcp/revoke`. A peer
   * that sets it and answers that route with 404 is misrouted, not old.
   */
  feedGrants: Schema.optionalKey(Schema.Boolean),
  /** Server answers server.prepareTriage. */
  triage: Schema.optionalKey(Schema.Boolean),
  /** Server accepts `{ type: "once" }` scheduled tasks; older servers reject them on save. */
  cronSchedules: Schema.optionalKey(Schema.Boolean),
  oneTimeSchedules: Schema.optionalKey(Schema.Boolean),
  /** Server honors `freshContext` on sends; older servers ignore it and keep the old context. */
  freshContext: Schema.optionalKey(Schema.Boolean),
  /**
   * Server honors `contextCarry` whole, messages and recent on sends; older servers ignore it and
   * carry messages first.
   */
  contextCarry: Schema.optionalKey(Schema.Boolean),
  /** Server honors `contextCarry` `{ mode: "summary" }` on provider-switch sends. */
  contextCarrySummary: Schema.optionalKey(Schema.Boolean),
  /** A deletion with `erase` erases the messages. Without this they stay, and the apps say so. */
  threadErasure: Schema.optionalKey(Schema.Boolean),
  /** Server honors `contextCarry` on folder and machine moves. */
  contextCarryMoves: Schema.optionalKey(Schema.Boolean),
  /**
   * Server previews provider switches and sends only the switch the user approved
   * (orchestration.previewProviderSwitch). Clients preview every switch send when it is set.
   */
  providerSwitchConsent: Schema.optionalKey(Schema.Boolean),
  /** Server saves and runs scheduled task `threadMode`; older servers ignore it. */
  scheduledTaskThreadModes: Schema.optionalKey(Schema.Boolean),
  /** Server answers notifications.* and agents can call `weave_notify`. */
  notifications: Schema.optionalKey(Schema.Boolean),
  idleWorkCheckins: Schema.optionalKey(Schema.Boolean),
  /** Server records automation runs and answers scheduledTasks.listRuns. */
  automations: Schema.optionalKey(Schema.Boolean),
  /** Server can list automation runs without filtering by automation. */
  automationRunHistory: Schema.optionalKey(Schema.Boolean),
  /** Server saves and runs scheduled tasks with an `event` schedule. */
  eventTriggers: Schema.optionalKey(Schema.Boolean),
  /** Server honors more than one trigger project for a thread event. */
  automationTriggerProjects: Schema.optionalKey(Schema.Boolean),
  /**
   * Server answers xwingEnvironments.* and developmentEnvironments.*, and launches accept an
   * `xwing_environment` workspace strategy. The host may still lack Xwing.
   */
  xwingEnvironments: Schema.optionalKey(Schema.Boolean),
  /** Server can transcribe 16 kHz mono PCM audio on the environment machine. */
  voiceTranscription: Schema.optionalKey(Schema.Boolean),
  cloudVoiceTranscription: Schema.optionalKey(Schema.Boolean),
  /**
   * The server config's flags of the same names. A server that names them here lets a client
   * load the shell snapshot before the socket opens, and answers its `resumeFrom`.
   */
  shellThreadFamilies: Schema.optionalKey(Schema.Boolean),
  shellOlderSettled: Schema.optionalKey(Schema.Boolean),
  /** Publishes a pull request refresh when linked-thread answers change; older servers need polling. */
  linkedThreadRefreshes: Schema.optionalKey(Schema.Boolean),
  /** The highest version of `POST /api/auth/server-proof` it supports, along with all below it. */
  serverProofVersion: Schema.optionalKey(Schema.Int),
  /** Accepts one-use proofs for tokens, sockets and requests instead of the saved sign-in. */
  serverProofSignIn: Schema.optionalKey(Schema.Boolean),
  /** Looks at finished goals the user keeps checked, and takes the four commands for it. */
  goalKeepChecking: Schema.optionalKey(Schema.Boolean),
});
export type ExecutionEnvironmentCapabilities = typeof ExecutionEnvironmentCapabilities.Type;

export const ExecutionEnvironmentDescriptor = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
  platform: ExecutionEnvironmentPlatform,
  serverVersion: TrimmedNonEmptyString,
  orchestrationProtocolVersion: Schema.optionalKey(Schema.Int),
  /** Highest migration this server's database holds; absent on older servers. */
  databaseMigration: Schema.optionalKey(Schema.Int),
  capabilities: ExecutionEnvironmentCapabilities,
});
export type ExecutionEnvironmentDescriptor = typeof ExecutionEnvironmentDescriptor.Type;

export const RepositoryIdentityLocator = Schema.Struct({
  source: Schema.Literal("git-remote"),
  remoteName: TrimmedNonEmptyString,
  remoteUrl: TrimmedNonEmptyString,
});
export type RepositoryIdentityLocator = typeof RepositoryIdentityLocator.Type;

export const RepositoryOrigin = Schema.Struct({
  canonicalKey: TrimmedNonEmptyString,
  remoteUrl: Schema.optionalKey(TrimmedNonEmptyString),
  displayName: Schema.optionalKey(TrimmedNonEmptyString),
});
export type RepositoryOrigin = typeof RepositoryOrigin.Type;

export const RepositoryIdentity = Schema.Struct({
  canonicalKey: TrimmedNonEmptyString,
  locator: RepositoryIdentityLocator,
  webUrl: Schema.optionalKey(TrimmedNonEmptyString),
  /** Work tree root, or the git dir for a bare repository. */
  rootPath: Schema.optionalKey(TrimmedNonEmptyString),
  displayName: Schema.optionalKey(TrimmedNonEmptyString),
  provider: Schema.optionalKey(SourceControlProviderKind),
  owner: Schema.optionalKey(TrimmedNonEmptyString),
  name: Schema.optionalKey(TrimmedNonEmptyString),
  /**
   * The checkout's `origin` remote when the identity names another repository: a
   * `gh repo set-default` mark chose it, or an older server put `upstream` first.
   */
  origin: Schema.optionalKey(RepositoryOrigin),
});
export type RepositoryIdentity = typeof RepositoryIdentity.Type;

/**
 * The repository a checkout belongs to: its own `origin`, even when the identity names an
 * upstream. Machines compare these keys to find each other's checkouts of one repository.
 */
export function repositoryGroupingKeyOf(identity: RepositoryIdentity): string {
  return identity.origin?.canonicalKey ?? identity.canonicalKey;
}

/**
 * The checkout's remote for the repository `repositoryGroupingKeyOf` names, which a clone of it
 * on another machine has. `origin` describes the remote of that name.
 */
export function repositoryGroupingRemoteOf(identity: RepositoryIdentity): string {
  return identity.origin === undefined ? identity.locator.remoteName : "origin";
}

export function repositoryGroupingDisplayNameOf(identity: RepositoryIdentity): string | undefined {
  return identity.origin
    ? (identity.origin.displayName ?? identity.origin.canonicalKey)
    : identity.displayName;
}

export const ScopedProjectRef = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
});
export type ScopedProjectRef = typeof ScopedProjectRef.Type;

export const ScopedThreadRef = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type ScopedThreadRef = typeof ScopedThreadRef.Type;

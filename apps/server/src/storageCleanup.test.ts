import { oneProfileSettings } from "./profiles/ProfileSettings.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import type * as Digest from "effect/crypto/Digest";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { SCAN_CACHE_FILE_NAME } from "./usage/usageScanCache.ts";
import { TestClock } from "effect/testing";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "./persistence/Sqlite.ts";
import { checkpointRefForScopeOrdinal } from "./orchestration-v2/CheckpointService.ts";
import {
  DEFAULT_SERVER_SETTINGS,
  type WorktreeKeepWhen,
  type StorageCleanupSettings,
  type TerminalMetadataStreamEvent,
  type TerminalSummary,
} from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import * as ProviderEventLoggers from "@weave/provider-core/server/ProviderEventLoggers";
import * as ServerConfig from "./config.ts";
import * as StorageCleanup from "./storageCleanup.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as GitManager from "./git/GitManager.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as Settings from "./serverSettings.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import * as DevelopmentEnvironmentCheckouts from "./developmentEnvironments/DevelopmentEnvironmentCheckouts.ts";
import { WorktreeRemovalOwnership } from "./vcs/worktreeRemoval.ts";
import { CodexProviderCapabilitiesV2 } from "./orchestration-v2/Adapters/CodexAdapterV2.ts";
import { ServerActivation } from "./serverActivation.ts";
import { withWorkspaceLease } from "./workspace/workspaceLease.ts";
import { describe, expect, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { storageCleanupActivityAt, storageCleanupThreadIdle } from "./storageCleanup.ts";

const NOW_MS = Date.parse("2026-06-10T12:00:00.000Z");
const HOUR_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * HOUR_MS;

function at(offsetMs: number): DateTime.Utc {
  return DateTime.makeUnsafe(NOW_MS + offsetMs);
}

function shell(overrides: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell {
  return {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: ThreadId.make("thread-1"),
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "idle",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: at(-30 * DAY_MS),
    updatedAt: at(-10 * DAY_MS),
    archivedAt: null,
    settledOverride: null,
    settledAt: at(-20 * DAY_MS),
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

describe("V2 storage cleanup eligibility", () => {
  const candidate = () => shell({ branch: "feature", worktreePath: "/worktrees/feature" });

  it("allows an idle worktree and rejects the project checkout", () => {
    expect(storageCleanupThreadIdle(candidate(), NOW_MS, DEFAULT_SERVER_SETTINGS)).toBe(true);
    expect(storageCleanupThreadIdle(shell(), NOW_MS, DEFAULT_SERVER_SETTINGS)).toBe(false);
  });

  it.each(["running", "starting", "preparing", "waiting", "queued"] as const)(
    "retains a worktree while its thread is %s",
    (status) => {
      expect(
        storageCleanupThreadIdle(candidateWithStatus(status), NOW_MS, DEFAULT_SERVER_SETTINGS),
      ).toBe(false);
    },
  );

  it.each(["completed", "interrupted", "cancelled", "rolled_back"] as const)(
    "retains %s while background work is pending",
    (status) => {
      expect(
        storageCleanupThreadIdle(
          {
            ...candidateWithStatus(status),
            pendingBackgroundTasks: [{ taskId: "task-1", kind: "command" }],
          },
          NOW_MS,
          DEFAULT_SERVER_SETTINGS,
        ),
      ).toBe(false);
    },
  );

  it.each(["completed", "interrupted", "cancelled", "rolled_back"] as const)(
    "retains %s while a runtime request is pending",
    (status) => {
      expect(
        storageCleanupThreadIdle(
          {
            ...candidateWithStatus(status),
            pendingRuntimeRequest: {
              id: RuntimeRequestId.make("request-1"),
              kind: "command",
              createdAt: at(0),
            },
          },
          NOW_MS,
          DEFAULT_SERVER_SETTINGS,
        ),
      ).toBe(false);
    },
  );

  it("retains an active run even if the shell status is idle", () => {
    expect(
      storageCleanupThreadIdle(
        { ...candidate(), activeRunId: RunId.make("run") },
        NOW_MS,
        DEFAULT_SERVER_SETTINGS,
      ),
    ).toBe(false);
  });

  it("retains a queued prompt before the new run has been projected", () => {
    expect(
      storageCleanupThreadIdle(
        { ...candidate(), latestUserMessageAt: at(-1_000) },
        NOW_MS,
        DEFAULT_SERVER_SETTINGS,
      ),
    ).toBe(false);
  });

  it.each([
    { name: "snoozed until a future reset", snooze: true, resetIn: DAY_MS, idle: false },
    { name: "set to auto-resume", autoResume: true, resetIn: DAY_MS, idle: false },
    { name: "with recovery turned off", resetIn: DAY_MS, idle: true },
    { name: "auto-resuming after the reset", autoResume: true, resetIn: -1_000, idle: false },
    { name: "snoozed past its reset", snooze: true, resetIn: -1_000, idle: true },
    {
      name: "settled with an auto-resume pending",
      autoResume: true,
      settled: true,
      resetIn: -1_000,
      idle: true,
    },
    { name: "not yet armed by the recovery worker", armed: false, resetIn: DAY_MS, idle: false },
    {
      name: "not yet armed, auto-resume after reset",
      armed: false,
      autoResumeSetting: true,
      resetIn: -1_000,
      idle: false,
    },
    {
      name: "never armed because its reset is days overdue",
      armed: false,
      autoResumeSetting: true,
      resetIn: -5 * DAY_MS,
      idle: true,
    },
    {
      name: "not armed with recovery settings off",
      armed: false,
      settingsOff: true,
      resetIn: DAY_MS,
      idle: true,
    },
  ])(
    "treats a usage-limited thread $name as idle: $idle",
    ({
      autoResume = false,
      snooze = false,
      armed = true,
      autoResumeSetting = false,
      settled,
      settingsOff,
      resetIn,
      idle,
    }) => {
      const runId = RunId.make("run-1");
      const resetAt = DateTime.formatIso(at(resetIn));
      expect(
        storageCleanupThreadIdle(
          {
            ...candidateWithStatus("failed"),
            latestRunId: runId,
            lastErrorClass: "usage_limit",
            usageLimitResetAt: resetAt,
            settledOverride: settled ? "settled" : null,
            limitRecovery: armed ? { runId, resetAt, autoResume, snooze } : null,
          },
          NOW_MS,
          { autoResumeLimitedThreads: autoResumeSetting, snoozeLimitedThreads: !settingsOff },
        ),
      ).toBe(idle);
    },
  );

  it("uses V2 run activity instead of metadata refreshes for retention", () => {
    const thread = candidate();
    const runTime = at(-3 * DAY_MS);
    expect(
      storageCleanupActivityAt({ ...thread, latestRunCompletedAt: runTime, updatedAt: at(0) }),
    ).toBe(DateTime.toEpochMillis(runTime));
  });

  function candidateWithStatus(status: OrchestrationV2ThreadShell["status"]) {
    return { ...candidate(), status };
  }
});

const allocatedBytes = (fs: FileSystem.FileSystem, file: string) =>
  fs.stat(file).pipe(
    Effect.map((stat) =>
      Option.getOrElse(
        Option.map(stat.blocks, (blocks) => Number(blocks) * 512),
        () => Number(stat.size),
      ),
    ),
  );

interface SettlementRow {
  readonly started: string | null;
  readonly updatedAt: string;
  /** When this version first started, as SQLite writes it. */
  readonly recorded: string | null;
}

const cleanupFixture = (
  storageCleanup: StorageCleanupSettings = {
    ...DEFAULT_SERVER_SETTINGS.storageCleanup,
    worktreeSettledAfterDays: 8,
    browserArtifactsAfterDays: null,
    logsAfterDays: null,
  },
  sqlOverride?: SqlClient.SqlClient,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const repo = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "cleanup-repo-" }));
    const command = (cwd: string, args: string[]) =>
      git.execute({ operation: "cleanup-test", cwd, args });
    yield* command(repo, ["init", "-b", "main"]);
    yield* command(repo, ["config", "user.email", "cleanup@example.test"]);
    yield* command(repo, ["config", "user.name", "Cleanup test"]);
    yield* fs.writeFileString(`${repo}/tracked.txt`, "original\n");
    yield* fs.writeFileString(
      `${repo}/.gitignore`,
      ".env\ndist/\nbuild/\nnode_modules/\n.weave/\n*.tsbuildinfo\n",
    );
    yield* command(repo, ["add", "."]);
    yield* command(repo, ["commit", "-m", "initial"]);
    const origin = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "cleanup-origin-" }),
    );
    yield* command(origin, ["init", "--bare", "-b", "main"]);
    yield* command(repo, ["remote", "add", "origin", origin]);
    yield* command(repo, ["push", "origin", "main"]);
    yield* command(repo, ["remote", "set-head", "origin", "main"]);
    const markMade = Effect.fnUntraced(function* (cwd: string) {
      const directory = (yield* command(cwd, ["rev-parse", "--absolute-git-dir"])).stdout.trim();
      yield* fs.writeFileString(`${directory}/weave-created`, `${config.worktreesDir}\n`);
      return `${directory}/weave-created`;
    });
    yield* fs.makeDirectory(config.worktreesDir, { recursive: true });
    const worktree = `${config.worktreesDir}/feature`;
    yield* command(repo, ["worktree", "add", "-b", "feature", worktree]);
    const marker = yield* markMade(worktree);
    let mergedPullRequest: object | null = null;
    let canReadProfiles = true;
    let settings: import("@weave/contracts").ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      storageCleanup,
    };
    let threads = [shell({ branch: "feature", worktreePath: worktree })];
    let deletedThreads: OrchestrationV2ThreadShell[] = [];
    let storedWorktreePaths: string[] = [worktree];
    let developmentEnvironmentCheckouts: string[] = [];
    let projectRoots = [repo];
    let onRecorded: Effect.Effect<void> = Effect.void;
    let recorded = 0;
    let settlements: Record<string, SettlementRow> = {};
    const settlementRows = (threadId: string): SettlementRow[] => {
      const thread = threads.find((candidate) => candidate.id === threadId);
      const iso = (value: DateTime.Utc | null | undefined) =>
        value == null ? null : DateTime.formatIso(value);
      return [
        settlements[threadId] ?? {
          started: iso(thread?.settledAt),
          updatedAt: iso(thread?.updatedAt) ?? "",
          recorded: null,
        },
      ];
    };
    let openSessionCwd: string | null = null;
    let sessionLive = true;
    let sessionLiveChecks = 0;
    let onLiveCheck: Effect.Effect<void> = Effect.void;
    let outboxStatus: string | null = null;
    let scheduledThreadIds: string[] = [];
    let fullStatusCalls = 0;
    let statusCommands = 0;
    let gitInspections = 0;
    let snapshotReads = 0;
    let wholeSnapshotReads = 0;
    let terminalListener: ((event: TerminalMetadataStreamEvent) => Effect.Effect<void>) | undefined;
    let events: Stream.Stream<OrchestrationV2DomainEvent> = Stream.empty;
    const activated = yield* Deferred.make<void>();
    const build = Layer.build(StorageCleanup.layer).pipe(
      Effect.provideService(GitVcsDriver.GitVcsDriver, {
        ...git,
        execute: (input) =>
          Effect.gen(function* () {
            gitInspections++;
            if (input.args[0] === "status") statusCommands++;
            return yield* git.execute(input);
          }),
        statusDetailsLocal: (...args) => {
          fullStatusCalls++;
          return git.statusDetailsLocal(...args);
        },
      }),
      Effect.provideService(Settings.ServerSettingsService, {
        ...oneProfileSettings(Effect.sync(() => settings)),
        canReadEveryProfile: Effect.sync(() => canReadProfiles),
        getSettings: Effect.sync(() => settings),
        subscribeChanges: Effect.succeed(Stream.empty),
      } as unknown as Settings.ServerSettingsService["Service"]),
      Effect.provideService(ProjectStore.ProjectStoreV2, {
        list: () => Effect.sync(() => projectRoots.map((workspaceRoot) => ({ workspaceRoot }))),
        listShells: () =>
          Effect.sync(() =>
            projectRoots.map((workspaceRoot, index) => ({
              id: ProjectId.make(`project-${index + 1}`),
              workspaceRoot,
            })),
          ),
      } as unknown as ProjectStore.ProjectStoreV2["Service"]),
      Effect.provideService(ProjectionStore.ProjectionStoreV2, {
        getShellSnapshot: (input?: { location?: string; withWorktree?: boolean }) =>
          Effect.sync(() => {
            snapshotReads++;
            if (input?.withWorktree !== true) wholeSnapshotReads++;
            const visible = threads.filter((thread) => thread.deletedAt === null);
            return {
              threads:
                input?.location === "archive"
                  ? []
                  : visible.filter((thread) => thread.archivedAt === null),
              archivedThreads:
                input?.location === "active"
                  ? []
                  : visible.filter((thread) => thread.archivedAt !== null),
            };
          }),
        getThreadWorktreePaths: (input?: { includeArchived?: boolean }) =>
          Effect.sync(() =>
            threads.flatMap((thread) =>
              thread.deletedAt === null &&
              (input?.includeArchived === true || thread.archivedAt === null) &&
              thread.worktreePath !== null
                ? [{ threadId: thread.id, worktreePath: thread.worktreePath }]
                : [],
            ),
          ),
        getThreadShell: (threadId: ThreadId) =>
          Effect.sync(() => threads.find((thread) => thread.id === threadId) ?? null),
      } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
      Effect.provideService(ThreadManagement.ThreadManagementService, {
        getShellSnapshot: (input?: { threadIds?: ReadonlyArray<ThreadId> }) =>
          Effect.sync(() => ({
            threads: threads.filter((thread) => input?.threadIds?.includes(thread.id) ?? true),
            archivedThreads: [],
          })),
        dispatch: (command: OrchestrationV2ServerCommand) =>
          Effect.sync(() => {
            if (command.type === "thread.metadata.update" && command.branch != null) {
              const branch = command.branch;
              threads = threads.map((thread) =>
                thread.id === command.threadId && thread.branch === command.expectedBranch
                  ? { ...thread, branch }
                  : thread,
              );
            }
            return { sequence: 0, storedEvents: [] };
          }),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]),
      Effect.provideService(GitWorkflowService.GitWorkflowService, {
        currentBranch: (cwd: string) =>
          command(cwd, ["branch", "--show-current"]).pipe(
            Effect.map((result) => result.stdout.trim() || null),
          ),
      } as unknown as GitWorkflowService.GitWorkflowService["Service"]),
      Effect.provideService(ProviderSessionManager.ProviderSessionManagerV2, {
        isLive: () =>
          Effect.sync(() => {
            sessionLiveChecks++;
            return sessionLive;
          }).pipe(Effect.tap(() => Effect.suspend(() => onLiveCheck))),
      } as unknown as ProviderSessionManager.ProviderSessionManagerV2["Service"]),
      Effect.provideService(Orchestrator.OrchestratorV2, {
        streamDomainEvents: Stream.suspend(() => events),
      } as unknown as Orchestrator.OrchestratorV2["Service"]),
      Effect.provideServiceEffect(
        WorktreeRemovalOwnership,
        DevelopmentEnvironmentCheckouts.makeRemovalOwnership,
      ),
      Effect.provideService(
        SqlClient.SqlClient,
        sqlOverride ??
          (((strings: TemplateStringsArray, ...values: unknown[]) =>
            (strings.join("").includes("INSERT INTO storage_cleanup_removals")
              ? Effect.suspend(() => onRecorded)
              : Effect.void
            ).pipe(
              Effect.as(undefined),
              Effect.andThen(
                Effect.sync(() =>
                  strings.join("").includes("settlementStartedAt")
                    ? settlementRows(String(values[0]))
                    : strings.join("").includes("INSERT INTO storage_cleanup_removals")
                      ? [{ id: ++recorded }]
                      : strings.join("").includes("retained_checkpoint_threads")
                        ? []
                        : strings.join("").includes("SELECT DISTINCT checkout_path")
                          ? developmentEnvironmentCheckouts.map((checkoutPath) => ({
                              checkoutPath,
                            }))
                          : openSessionCwd !== null &&
                              strings.join("").includes("projection_provider_sessions")
                            ? [
                                {
                                  payload_json: JSON.stringify({
                                    id: "session-1",
                                    driver: "codex",
                                    providerInstanceId: "codex",
                                    status: "ready",
                                    cwd: openSessionCwd,
                                    model: null,
                                    capabilities: CodexProviderCapabilitiesV2,
                                    createdAt: "2026-06-01T12:00:00.000Z",
                                    updatedAt: "2026-06-01T12:00:00.000Z",
                                    lastError: null,
                                  }),
                                },
                              ]
                            : outboxStatus !== null &&
                                strings.join("").includes("orchestration_v2_effect_outbox")
                              ? [{ status: outboxStatus }]
                              : strings.join("").includes("deleted_at IS NOT NULL")
                                ? deletedThreads.map((thread) => ({
                                    threadId: thread.id,
                                    payload_json: JSON.stringify(thread),
                                    workspaceRoot: repo,
                                  }))
                                : strings.join("").includes('AS "worktreePath"')
                                  ? [
                                      ...threads.flatMap((thread) => thread.worktreePath ?? []),
                                      ...storedWorktreePaths,
                                    ].map((worktreePath) => ({ worktreePath }))
                                  : strings.join("").includes("scheduled_tasks")
                                    ? scheduledThreadIds.map((threadId) => ({ threadId }))
                                    : [],
                ),
              ),
            )) as unknown as SqlClient.SqlClient),
      ),
      Effect.provideService(GitManager.GitManager, {
        invalidateStatus: () => Effect.void,
        branchPullRequest: () => Effect.sync(() => mergedPullRequest),
      } as unknown as GitManager.GitManager["Service"]),
      Effect.provideService(TerminalManager.TerminalManager, {
        subscribeMetadata: (
          listener: (event: TerminalMetadataStreamEvent) => Effect.Effect<void>,
        ) =>
          Effect.sync(() => {
            terminalListener = listener;
            return () => {};
          }),
      } as unknown as TerminalManager.TerminalManager["Service"]),
      Effect.provideService(ServerActivation, Deferred.await(activated)),
      Effect.map((context) => Context.get(context, StorageCleanup.StorageCleanup)),
    );
    return {
      service: yield* build,
      /** The service of the next server start, with the same disk and database. */
      restart: build,
      repo,
      setTerminals: (terminals: TerminalSummary[]) =>
        terminalListener?.({ type: "snapshot", terminals }) ?? Effect.void,
      setSettlement: (threadId: string, row: SettlementRow) => {
        settlements = { ...settlements, [threadId]: row };
      },
      /** Runs once the deletion is recorded, when the checks before it have all passed. */
      setOnRecorded: <E>(hook: Effect.Effect<unknown, E>) => {
        onRecorded = Effect.orDie(hook).pipe(Effect.asVoid);
      },
      fs,
      worktree,
      config,
      command,
      origin,
      marker,
      markMade,
      setMergedPullRequest: () =>
        command(worktree, ["rev-parse", "HEAD"]).pipe(
          Effect.map(({ stdout }) => {
            mergedPullRequest = {
              state: "merged",
              headRef: "feature",
              baseRef: "main",
              headSha: stdout.trim(),
            };
          }),
        ),
      enableFiles: () => {
        settings = {
          ...settings,
          storageCleanup: {
            ...settings.storageCleanup,
            browserArtifactsAfterDays: 8,
            logsAfterDays: 8,
          },
        };
      },
      setUnreadable: () => void (canReadProfiles = false),
      setSettings: (next: Partial<typeof settings>) => {
        settings = { ...settings, ...next };
      },
      setPolicy: (worktreeKeepWhen: WorktreeKeepWhen) => {
        settings = {
          ...settings,
          storageCleanup: { ...settings.storageCleanup, worktreeKeepWhen },
        };
      },
      disable: () => {
        settings = {
          ...settings,
          storageCleanup: {
            ...settings.storageCleanup,
            worktreeSettledAfterDays: null,
          },
        };
      },
      setThreads: (next: typeof threads) => {
        threads = next;
      },
      threadBranches: () => threads.map((thread) => thread.branch),
      setOnLiveCheck: (hook: Effect.Effect<void>) => {
        onLiveCheck = hook;
      },
      setOutboxStatus: (status: string | null) => {
        outboxStatus = status;
      },
      setScheduledThreadIds: (next: string[]) => {
        scheduledThreadIds = next;
      },
      setDeletedThreads: (next: OrchestrationV2ThreadShell[]) => {
        deletedThreads = next;
      },
      setStoredWorktreePaths: (paths: string[]) => {
        storedWorktreePaths = paths;
      },
      setDevelopmentEnvironmentCheckouts: (paths: string[]) => {
        developmentEnvironmentCheckouts = paths;
      },
      setProjectRoots: (roots: string[]) => {
        projectRoots = roots;
      },
      setSessionLive: (live: boolean) => {
        sessionLive = live;
      },
      setOpenSessionCwd: (cwd: string | null) => {
        openSessionCwd = cwd;
      },
      openTerminal: (paths: { cwd: string; worktreePath: string | null }) =>
        terminalListener?.({
          type: "upsert",
          terminal: {
            threadId: "thread-1",
            terminalId: "terminal-1",
            status: "running",
            pid: 1,
            exitCode: null,
            exitSignal: null,
            hasRunningSubprocess: false,
            label: "Terminal",
            updatedAt: "2026-06-10T12:00:00.000Z",
            ...paths,
          },
        }) ?? Effect.void,
      gitInspections: () => gitInspections,
      fullStatusCalls: () => fullStatusCalls,
      statusCommands: () => statusCommands,
      snapshotReads: () => snapshotReads,
      wholeSnapshotReads: () => wholeSnapshotReads,
      sessionLiveChecks: () => sessionLiveChecks,
      activate: (domainEvents: Stream.Stream<OrchestrationV2DomainEvent>) => {
        events = domainEvents;
        return Deferred.succeed(activated, undefined);
      },
    };
  });
const pausedMeasurementFixture = (storageCleanup?: StorageCleanupSettings) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const measuring = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    let measuredPath: string | undefined;
    const fixture = yield* cleanupFixture(storageCleanup).pipe(
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        readDirectory: (directory, options) =>
          Effect.gen(function* () {
            if (directory === measuredPath) {
              yield* Deferred.succeed(measuring, undefined);
              yield* Deferred.await(resume);
            }
            return yield* fs.readDirectory(directory, options);
          }),
      }),
    );
    measuredPath = yield* fs.realPath(fixture.worktree);
    return { ...fixture, measuring, resume };
  });
const cleanupTestLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "storage-cleanup-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const annexWorktree = Effect.fnUntraced(function* (
  fixture: Effect.Success<ReturnType<typeof cleanupFixture>>,
  worktree: string,
) {
  const adminDir = (yield* fixture.command(worktree, ["rev-parse", "--absolute-git-dir"])).stdout;
  yield* fixture.fs.remove(`${worktree}/.git`);
  yield* fixture.fs.symlink(adminDir.trim(), `${worktree}/.git`);
});

const runCleanupTest = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | FileSystem.FileSystem
    | Digest.Digest
    | ServerConfig.ServerConfig
    | GitVcsDriver.GitVcsDriver
    | ChildProcessSpawner.ChildProcessSpawner
    | Path.Path
    | Scope.Scope
  >,
) => effect.pipe(Effect.provide(cleanupTestLayer));

const legacyCheckpointRef = (threadId: string, turn: number) =>
  `refs/weave/checkpoints/${Base64Url.encode(threadId)}/turn/${turn}`;

const checkpointCleanupFixture = Effect.fn("test.checkpointCleanupFixture")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fixture = yield* cleanupFixture(DEFAULT_SERVER_SETTINGS.storageCleanup, sql);
  const { repo, worktree, command } = fixture;
  const timestamp = DateTime.formatIso(at(0));
  yield* sql`INSERT INTO projection_projects ${sql.insert({
    project_id: "project-1",
    title: "Checkpoint cleanup",
    workspace_root: repo,
    scripts_json: "[]",
    created_at: timestamp,
    updated_at: timestamp,
    deleted_at: timestamp,
  })}`;
  const addThread = Effect.fn("test.addCheckpointThread")(function* (
    id: string,
    options: { deleted?: boolean; archived?: boolean; source?: string; legacyOnly?: boolean } = {},
  ) {
    const scopeId = CheckpointScopeId.make(`scope:${id}`);
    yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
      thread_id: id,
      project_id: "project-1",
      title: id,
      default_provider: "codex",
      runtime_mode: "full-access",
      interaction_mode: "default",
      created_at: timestamp,
      updated_at: timestamp,
      archived_at: options.archived ? timestamp : null,
      deleted_at: options.deleted ? timestamp : null,
      payload_json: JSON.stringify({
        worktreePath: worktree,
        forkedFrom: options.source ? { type: "run", threadId: options.source } : null,
      }),
    })}`;
    if (!options.legacyOnly)
      yield* sql`INSERT INTO orchestration_v2_projection_checkpoint_scopes ${sql.insert({
        scope_id: scopeId,
        thread_id: id,
        node_id: `node:${id}`,
        kind: "root_run",
        ordinal_within_parent: 0,
        advances_app_run_count: 1,
        created_at: timestamp,
        payload_json: JSON.stringify({ cwd: worktree }),
      })}`;
    const refs: string[] = options.legacyOnly
      ? [legacyCheckpointRef(id, 0)]
      : [
          yield* checkpointRefForScopeOrdinal({ scopeId, ordinalWithinScope: 0 }),
          yield* checkpointRefForScopeOrdinal({ scopeId, ordinalWithinScope: 1 }),
          legacyCheckpointRef(id, 0),
        ];
    for (const ref of refs) yield* command(repo, ["update-ref", ref, "HEAD"]);
    return refs;
  });
  const listRefs = () =>
    git
      .execute({
        operation: "cleanup-test.list-checkpoints",
        cwd: repo,
        args: ["for-each-ref", "--format=%(refname)", "refs/weave/"],
        maxOutputBytes: 16 * 1024 * 1024,
      })
      .pipe(Effect.map(({ stdout }) => stdout.trim().split("\n").filter(Boolean).sort()));
  return { ...fixture, sql, addThread, listRefs };
});

describe("checkpoint ref cleanup", () => {
  it.live("prunes refs owned by deleted threads after their worktree is removed", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, repo, worktree, command, addThread, listRefs } =
          yield* checkpointCleanupFixture();
        yield* addThread("deleted", { deleted: true });
        yield* addThread("imported-deleted", { deleted: true, legacyOnly: true });
        const retained = [
          ...(yield* addThread("active")),
          ...(yield* addThread("archived", { archived: true })),
          legacyCheckpointRef("unknown-owner", 0),
        ];
        yield* command(repo, ["update-ref", retained.at(-1)!, "HEAD"]);
        yield* command(repo, ["pack-refs", "--all"]);
        yield* command(repo, ["worktree", "remove", worktree]);
        yield* service.runNow;
        expect(yield* listRefs()).toEqual(retained.sort());
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ),
  );

  it.live("keeps deleted fork ancestry while a live or archived descendant needs it", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, sql, addThread, listRefs } = yield* checkpointCleanupFixture();
        const root = yield* addThread("root", { deleted: true });
        const intermediate = yield* addThread("intermediate", { deleted: true, source: "root" });
        const child = yield* addThread("child", { archived: true, source: "intermediate" });
        yield* service.runNow;
        expect(yield* listRefs()).toEqual([...root, ...intermediate, ...child].sort());
        yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = 'deleted' WHERE thread_id = 'child'`;
        yield* service.runNow;
        expect(yield* listRefs()).toEqual([]);
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ),
  );

  it.live("waits for a deleted thread's pending checkpoint effects", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, sql, addThread, listRefs } = yield* checkpointCleanupFixture();
        const refs = yield* addThread("capturing", { deleted: true });
        yield* sql`INSERT INTO orchestration_v2_effect_outbox ${sql.insert({
          effect_id: "capture",
          command_id: "capture",
          thread_id: "capturing",
          effect_type: "checkpoint.capture",
          payload_json: "{}",
          status: "running",
          available_at: "2026-01-01T00:00:00Z",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        })}`;
        yield* service.runNow;
        expect(yield* listRefs()).toEqual(refs.toSorted());
        yield* sql`UPDATE orchestration_v2_effect_outbox SET status = 'succeeded'`;
        yield* service.runNow;
        expect(yield* listRefs()).toEqual([]);
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ),
  );

  it.live("deletes a symbolic checkpoint ref without its target or neighbouring refs", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, repo, command, addThread, listRefs } = yield* checkpointCleanupFixture();
        const refs = yield* addThread("deleted", { deleted: true });
        yield* command(repo, ["symbolic-ref", refs[0]!, "refs/heads/main"]);
        const retained = [
          "refs/weave/unrelated/0",
          `${refs[1]}-other`,
          refs[1]!.replace(/1$/, "2/nested"),
        ];
        for (const ref of retained) yield* command(repo, ["update-ref", ref, "HEAD"]);
        yield* service.runNow;
        expect(yield* listRefs()).toEqual(retained.sort());
        yield* command(repo, ["show-ref", "--verify", "refs/heads/main"]);
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ),
  );

  it.live("cleans many deleted checkpoint scopes without removing live refs", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, addThread, listRefs } = yield* checkpointCleanupFixture();
        const retained = yield* addThread("active");
        // Each deleted thread has two owned ref prefixes; exceed the targeted query limit.
        for (let index = 0; index < 33; index++) {
          yield* addThread(`deleted-${index}`, { deleted: true });
        }
        yield* service.runNow;
        expect(yield* listRefs()).toEqual(retained.toSorted());
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ),
  );

  it.live("cleans more checkpoint refs than default git output holds", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, repo, addThread, listRefs } = yield* checkpointCleanupFixture();
        const git = yield* GitVcsDriver.GitVcsDriver;
        const prefix = (yield* addThread("many-checkpoints", { deleted: true }))[0]!.slice(0, -1);
        yield* git.execute({
          operation: "cleanup-test.seed-checkpoints",
          cwd: repo,
          args: ["update-ref", "--stdin"],
          stdin: Array.from(
            { length: 12_283 },
            (_, ordinal) => `update ${prefix}${ordinal} HEAD\n`,
          ).join(""),
        });
        yield* service.runNow;
        expect(yield* listRefs()).toEqual([]);
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ),
  );
});

it.live.each(["repository", "uppercase", "bare"] as const)(
  "keeps a worktree holding an ignored nested %s",
  (kind) =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, repo, worktree, command } = yield* cleanupFixture();
        const nested = `${worktree}/node_modules/nested`;
        if (kind === "uppercase") {
          yield* command(repo, ["worktree", "add", "-b", "nested", nested]);
        } else {
          yield* command(repo, [
            "clone",
            "--no-hardlinks",
            ...(kind === "bare" ? ["--bare"] : []),
            repo,
            nested,
          ]);
        }
        if (kind === "uppercase") yield* fs.rename(`${nested}/.git`, `${nested}/.GIT`);
        yield* fs.writeFileString(`${nested}/uncommitted.txt`, "irreplaceable work\n");
        expect((yield* command(worktree, ["status", "--porcelain"])).stdout).toBe("");
        const report = yield* service.runNow;
        expect(report.entries.find((entry) => entry.path === worktree)).toMatchObject({
          outcome: "kept",
          reason: "Contains a nested Git repository",
        });
        expect(yield* fs.readFileString(`${nested}/uncommitted.txt`)).toBe("irreplaceable work\n");
        expect(
          (yield* command(nested, [
            ...(kind === "uppercase"
              ? [
                  `--git-dir=${(yield* fs.readFileString(`${nested}/.GIT`)).trim().slice(8)}`,
                  "--work-tree=.",
                ]
              : []),
            "-c",
            "safe.bareRepository=all",
            "rev-parse",
            "--is-bare-repository",
          ])).stdout.trim(),
        ).toBe(String(kind === "bare"));
      }),
    ),
);

it.live("inspects a pnpm store excluded from reclaimed bytes for nested repositories", () =>
  runCleanupTest(
    Effect.gen(function* () {
      const { service, fs, repo, worktree, command } = yield* cleanupFixture();
      const storeDir = yield* fs.makeTempDirectoryScoped({ prefix: "cleanup-store-" });
      const nested = `${worktree}/node_modules/.pnpm/nested`;
      yield* command(repo, ["clone", "--no-hardlinks", repo, nested]);
      yield* fs.writeFileString(`${nested}/uncommitted.txt`, "keep me");
      yield* fs.writeFileString(
        `${worktree}/node_modules/.modules.yaml`,
        JSON.stringify({ storeDir, virtualStoreDir: ".pnpm" }),
      );
      const report = yield* service.runNow;
      expect(report.entries.find((entry) => entry.path === worktree)).toMatchObject({
        outcome: "kept",
        reason: "Contains a nested Git repository",
      });
      expect(yield* fs.readFileString(`${nested}/uncommitted.txt`)).toBe("keep me");
    }),
  ),
);

describe("subagent worktree ownership", () => {
  it.effect.each([
    "child",
    "grandchild",
    "active-parent",
    "recent-settle",
    "settle-grace",
    "recent-child-activity",
    "running-child",
    "pending-child",
    "running-parent",
    "pending-parent",
    "unsettled-child",
    "pinned-child",
    "fork",
    "missing-parent",
    "cycle",
  ] as const)("checks isolated subagent settlement (%s)", (scenario) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const fixture = yield* cleanupFixture({
        ...DEFAULT_SERVER_SETTINGS.storageCleanup,
        worktreeSettledAfterDays: 8,
      });
      const root = shell({
        settledAt:
          scenario === "active-parent"
            ? null
            : scenario === "recent-settle" || scenario === "settle-grace"
              ? at(-30_000)
              : at(-20 * DAY_MS),
        settledOverride: scenario === "active-parent" ? null : "settled",
        updatedAt: scenario === "settle-grace" ? at(-30_000) : at(-10 * DAY_MS),
      });
      const child = shell({
        id: ThreadId.make("child"),
        settledAt: null,
        branch: "feature",
        worktreePath: fixture.worktree,
        lineage: {
          parentThreadId:
            scenario === "missing-parent"
              ? ThreadId.make("missing")
              : scenario === "cycle"
                ? ThreadId.make("child")
                : ["grandchild", "running-parent", "pending-parent"].includes(scenario)
                  ? ThreadId.make("middle")
                  : root.id,
          rootThreadId: root.id,
          relationshipToParent: scenario === "fork" ? "fork" : "subagent",
        },
        status: scenario === "running-child" ? "running" : "completed",
        pendingBackgroundTasks:
          scenario === "pending-child" ? [{ taskId: "task", kind: "command" }] : [],
        latestRunCompletedAt: scenario === "recent-child-activity" ? at(-2 * DAY_MS) : null,
        settledOverride: scenario === "unsettled-child" ? "active" : null,
        pinnedAt: scenario === "pinned-child" ? at(-DAY_MS) : null,
      });
      const middle = shell({
        id: ThreadId.make("middle"),
        settledAt: null,
        status: scenario === "running-parent" ? "running" : "idle",
        pendingBackgroundTasks:
          scenario === "pending-parent" ? [{ taskId: "task", kind: "command" }] : [],
        lineage: {
          parentThreadId: root.id,
          rootThreadId: root.id,
          relationshipToParent: "subagent",
        },
      });
      fixture.setThreads([child, middle, root]);
      const report = yield* fixture.service.runNow;
      const removed = ["child", "grandchild"].includes(scenario);
      expect(yield* fixture.fs.exists(fixture.worktree)).toBe(!removed);
      expect(report.entries[0]).toMatchObject({
        threadId: child.id,
        outcome: removed ? "removed" : "kept",
        reason: removed
          ? "Settled for 20 days, merged into the default branch"
          : scenario === "settle-grace"
            ? "Settled moments ago"
            : scenario === "recent-settle"
              ? "Settled for 0 of 8 days"
              : scenario === "recent-child-activity"
                ? "Settled for 2 of 8 days"
                : scenario === "running-child" || scenario === "pending-child"
                  ? "Thread is running or has pending work"
                  : "Not settled",
      });
    }).pipe(Effect.provide(cleanupTestLayer)),
  );

  it.effect.each([
    "parent-unsettled",
    "parent-resettled",
    "child-unsettled",
    "intermediate-running",
    "intermediate-pending",
  ] as const)("cancels inherited settlement during measurement (%s)", (change) =>
    runCleanupTest(
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const fixture = yield* pausedMeasurementFixture({
          ...DEFAULT_SERVER_SETTINGS.storageCleanup,
          worktreeSettledAfterDays: 8,
        });
        const root = shell({ settledAt: at(-20 * DAY_MS), settledOverride: "settled" });
        const middle = shell({
          id: ThreadId.make("middle"),
          settledAt: null,
          lineage: {
            parentThreadId: root.id,
            rootThreadId: root.id,
            relationshipToParent: "subagent",
          },
        });
        const child = shell({
          id: ThreadId.make("child"),
          settledAt: null,
          branch: "feature",
          worktreePath: fixture.worktree,
          lineage: {
            parentThreadId: middle.id,
            rootThreadId: root.id,
            relationshipToParent: "subagent",
          },
        });
        fixture.setThreads([child, middle, root]);
        const run = yield* fixture.service.runNow.pipe(Effect.forkChild);
        yield* Deferred.await(fixture.measuring);
        fixture.setThreads([
          { ...child, settledOverride: change === "child-unsettled" ? "active" : null },
          {
            ...middle,
            status: change === "intermediate-running" ? "running" : "idle",
            pendingBackgroundTasks:
              change === "intermediate-pending" ? [{ taskId: "task", kind: "command" }] : [],
          },
          change === "child-unsettled" || change.startsWith("intermediate-")
            ? root
            : {
                ...root,
                settledAt: change === "parent-resettled" ? at(0) : null,
                settledOverride: change === "parent-resettled" ? "settled" : "active",
                updatedAt: at(0),
              },
        ]);
        yield* Deferred.succeed(fixture.resume, undefined);
        expect((yield* Fiber.join(run)).entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Parent settlement changed since check",
        });
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
      }),
    ),
  );

  it.effect.each([
    "idle",
    "grandchild",
    "branchless",
    "branchless-running",
    "null-branch",
    "stale-branch",
    "isolated-owner",
    "fork-owner",
    "missing-parent",
    "cycle",
    "two-tops",
    "wrong-root",
    "running",
    "pending",
    "unrelated",
    "fork",
    "side-chat",
    "recent-activity",
    "recent-inactive",
    "recent-grace",
    "recent-settle",
    "child-settled-now",
    "child-settled-only",
  ] as const)("checks the whole owner group (%s)", (scenario) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const fixture = yield* cleanupFixture();
      fixture.setSettings({
        storageCleanup: {
          ...DEFAULT_SERVER_SETTINGS.storageCleanup,
          worktreeSettledAfterDays: scenario === "recent-inactive" ? null : 8,
          worktreeAfterDays: scenario === "recent-inactive" ? 8 : null,
        },
      });
      const root = shell({
        branch: ["branchless", "branchless-running"].includes(scenario) ? null : "feature",
        worktreePath: fixture.worktree,
        settledAt: scenario === "child-settled-only" ? null : at(-20 * DAY_MS),
        ...(scenario === "isolated-owner" || scenario === "fork-owner"
          ? {
              lineage: {
                parentThreadId: ThreadId.make("ancestor"),
                rootThreadId: ThreadId.make("ancestor"),
                relationshipToParent:
                  scenario === "fork-owner" ? ("fork" as const) : ("subagent" as const),
              },
            }
          : {}),
      });
      const child = shell({
        id: ThreadId.make("child"),
        branch:
          scenario === "null-branch"
            ? null
            : scenario === "stale-branch"
              ? "weave/15a6e5ae"
              : "feature",
        worktreePath: fixture.worktree,
        lineage: {
          parentThreadId:
            scenario === "missing-parent"
              ? ThreadId.make("missing")
              : scenario === "cycle"
                ? ThreadId.make("child")
                : scenario === "two-tops"
                  ? null
                  : root.id,
          rootThreadId:
            scenario === "wrong-root" ? ThreadId.make("other-root") : root.lineage.rootThreadId,
          relationshipToParent:
            scenario === "fork" || scenario === "side-chat"
              ? "fork"
              : scenario === "unrelated"
                ? null
                : "subagent",
          ...(scenario === "side-chat" ? { sideChat: true } : {}),
        },
        status: ["running", "branchless-running"].includes(scenario) ? "running" : "completed",
        pendingBackgroundTasks: scenario === "pending" ? [{ taskId: "task", kind: "command" }] : [],
        latestRunCompletedAt:
          scenario === "recent-activity" || scenario === "recent-inactive"
            ? at(-2 * DAY_MS)
            : scenario === "recent-grace"
              ? at(-30_000)
              : null,
        settledAt: scenario === "child-settled-only" ? at(-20 * DAY_MS) : null,
      });
      const grandchild = {
        ...child,
        id: ThreadId.make("grandchild"),
        lineage: { ...child.lineage, parentThreadId: child.id },
      };
      fixture.setThreads(
        scenario === "grandchild"
          ? [grandchild, child, root]
          : scenario === "isolated-owner" || scenario === "fork-owner"
            ? [child, root, shell({ id: ThreadId.make("ancestor") })]
            : [child, root],
      );
      if (scenario === "recent-settle" || scenario === "child-settled-now")
        fixture.setThreads([
          {
            ...child,
            settledAt: scenario === "recent-settle" ? at(0) : at(-20 * DAY_MS),
            updatedAt: at(0),
          },
          root,
        ]);
      const report = yield* fixture.service.runNow;
      const removed = ["idle", "grandchild", "isolated-owner", "fork-owner", "side-chat"].includes(
        scenario,
      );
      const shared = [
        "unrelated",
        "fork",
        "missing-parent",
        "cycle",
        "two-tops",
        "wrong-root",
      ].includes(scenario);
      expect(yield* fixture.fs.exists(fixture.worktree)).toBe(!removed);
      expect(report.entries[0]).toMatchObject({
        threadId: shared ? child.id : root.id,
        outcome: removed ? "removed" : "kept",
        reason: removed
          ? "Settled for 20 days, merged into the default branch"
          : ["running", "pending", "branchless-running"].includes(scenario)
            ? "Thread is running or has pending work"
            : shared
              ? "Shared by 2 threads"
              : scenario === "null-branch" || scenario === "stale-branch"
                ? "A subagent thread's branch differs from this worktree's branch"
                : scenario === "recent-activity"
                  ? "Settled for 2 of 8 days"
                  : scenario === "recent-inactive"
                    ? "Settled for 2 of 8 days"
                    : ["recent-grace", "recent-settle", "child-settled-now"].includes(scenario)
                      ? "Settled moments ago"
                      : scenario === "branchless"
                        ? "Thread has no branch"
                        : "Not settled",
      });
    }).pipe(Effect.provide(cleanupTestLayer)),
  );

  it.effect("keeps a checkout two top-level threads store through a symlinked parent", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const fixture = yield* cleanupFixture({
        ...DEFAULT_SERVER_SETTINGS.storageCleanup,
        worktreeSettledAfterDays: 8,
        browserArtifactsAfterDays: null,
        logsAfterDays: null,
      });
      const linkedParent = `${yield* fixture.fs.makeTempDirectoryScoped({ prefix: "cleanup-link-" })}/worktrees`;
      yield* fixture.fs.symlink(fixture.config.worktreesDir, linkedParent);
      const settled = { branch: "feature", settledAt: at(-20 * DAY_MS) };
      fixture.setThreads([
        shell({ ...settled, worktreePath: fixture.worktree }),
        shell({ ...settled, id: ThreadId.make("other"), worktreePath: `${linkedParent}/feature` }),
      ]);
      const report = yield* fixture.service.runNow;
      expect(report.entries).toEqual([
        expect.objectContaining({ outcome: "kept", reason: "Shared by 2 threads" }),
      ]);
      expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
    }).pipe(Effect.provide(cleanupTestLayer)),
  );

  it.effect("keeps a checkout two top-level threads store in different case on Windows", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const fixture = yield* cleanupFixture({
        ...DEFAULT_SERVER_SETTINGS.storageCleanup,
        worktreeSettledAfterDays: 8,
        browserArtifactsAfterDays: null,
        logsAfterDays: null,
      }).pipe(Effect.provideService(HostProcess.Platform, "win32"));
      const settled = { branch: "feature", settledAt: at(-20 * DAY_MS) };
      fixture.setThreads([
        shell({ ...settled, worktreePath: fixture.worktree }),
        shell({
          ...settled,
          id: ThreadId.make("other"),
          worktreePath: fixture.worktree.toUpperCase(),
        }),
      ]);
      const report = yield* fixture.service.runNow;
      expect(report.entries).toEqual([
        expect.objectContaining({ outcome: "kept", reason: "Shared by 2 threads" }),
      ]);
      expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
    }).pipe(Effect.provide(cleanupTestLayer)),
  );

  it.effect.each([
    "running",
    "pending",
    "activity",
    "unrelated",
    "settled",
    "resettled",
    "null-branch",
    "stale-branch",
  ] as const)("cancels removal when a child changes during measurement (%s)", (change) =>
    runCleanupTest(
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const fixture = yield* pausedMeasurementFixture();
        const root = shell({ branch: "feature", worktreePath: fixture.worktree });
        const child = {
          ...root,
          id: ThreadId.make("child"),
          settledAt: change === "resettled" ? at(-20 * DAY_MS) : null,
          lineage: {
            parentThreadId: root.id,
            rootThreadId: root.id,
            relationshipToParent: "subagent" as const,
          },
        };
        fixture.setThreads([child, root]);
        const run = yield* fixture.service.runNow.pipe(Effect.forkChild);
        yield* Deferred.await(fixture.measuring);
        fixture.setThreads([
          root,
          {
            ...child,
            branch:
              change === "null-branch"
                ? null
                : change === "stale-branch"
                  ? "weave/15a6e5ae"
                  : child.branch,
            settledAt: change === "settled" ? at(-20 * DAY_MS) : child.settledAt,
            updatedAt: change === "settled" || change === "resettled" ? at(0) : child.updatedAt,
            status: change === "running" ? "running" : "idle",
            pendingBackgroundTasks:
              change === "pending" ? [{ taskId: "task", kind: "command" }] : [],
            latestRunCompletedAt: change === "activity" ? at(-DAY_MS) : null,
          },
          ...(change === "unrelated" ? [shell({ ...root, id: ThreadId.make("other") })] : []),
        ]);
        yield* Deferred.succeed(fixture.resume, undefined);
        expect((yield* Fiber.join(run)).entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Thread activity or shared worktree changed since check",
        });
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
      }),
    ),
  );
});

describe("Xwing checkouts", () => {
  it.effect("keeps a checkout an Xwing environment owns", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const fixture = yield* cleanupFixture();
      // Xwing recorded the checkout through a symlinked parent; the thread names its real path.
      const alias = `${fixture.config.worktreesDir}-alias`;
      yield* fixture.fs.symlink(fixture.config.worktreesDir, alias);
      fixture.setDevelopmentEnvironmentCheckouts([`${alias}/feature`]);
      const report = yield* fixture.service.runNow;
      expect(report.entries[0]).toMatchObject({
        outcome: "kept",
        reason: "Owned by an Xwing development environment",
      });
      expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
    }).pipe(Effect.provide(cleanupTestLayer), Effect.scoped),
  );
});

describe("orphan worktree reports", () => {
  it.live("keeps orphan results visible when thread results fill the report", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads(
          Array.from({ length: 205 }, (_, index) =>
            shell({
              id: ThreadId.make(`busy-${index}`),
              branch: "busy",
              worktreePath: `${fixture.config.worktreesDir}/busy-${index}`,
              status: "running",
            }),
          ),
        );
        for (let index = 0; index < 205; index++) {
          yield* fixture.fs.makeDirectory(`${fixture.config.worktreesDir}/busy-${index}`);
        }
        const orphans = ["one", "two"].map(
          (name) => `${fixture.config.worktreesDir}/repository/${name}`,
        );
        for (const orphan of orphans) {
          yield* fixture.fs.makeDirectory(orphan, { recursive: true });
          yield* fixture.fs.utimes(orphan, 1, 1);
        }
        const report = yield* fixture.service.runNow;
        expect(report.entries).toHaveLength(200);
        expect(
          report.entries
            .slice(0, 2)
            .map((entry) => entry.path)
            .sort(),
        ).toEqual(orphans);
        expect(report.counts).toEqual({ removed: 0, kept: 207, failed: 0 });
        expect(report.omittedCount).toBe(7);
      }),
    ),
  );

  it.live.each(["canonical", "win32", "linux"] as const)(
    "skips an ancestor of a referenced thread worktree (%s)",
    (platform) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture().pipe(
            Effect.provideService(HostProcess.Platform, platform === "win32" ? "win32" : "linux"),
          );
          fixture.setThreads([]);
          const ancestor = `${fixture.config.worktreesDir}/repository/stack`;
          const worktree = `${ancestor}/feature`;
          yield* fixture.command(fixture.repo, ["worktree", "add", "-b", "nested", worktree]);
          const alias = `${fixture.repo}/alias`;
          if (platform === "canonical") yield* fixture.fs.symlink(worktree, alias);
          fixture.setStoredWorktreePaths([
            platform === "canonical"
              ? alias
              : platform === "win32"
                ? worktree.toUpperCase()
                : worktree,
          ]);
          yield* fixture.fs.utimes(ancestor, 1, 1);
          expect((yield* fixture.service.runNow).entries).toEqual([]);
          expect(yield* fixture.fs.exists(worktree)).toBe(true);
        }),
      ),
  );

  it.live("continues reporting when a project root cannot be probed", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        const loop = `${fixture.repo}/loop`;
        yield* fixture.fs.symlink(loop, loop);
        fixture.setProjectRoots([fixture.repo, loop]);
        const orphan = `${fixture.config.worktreesDir}/repository/orphan`;
        yield* fixture.fs.makeDirectory(orphan, { recursive: true });
        yield* fixture.fs.utimes(orphan, 1, 1);
        expect((yield* fixture.service.runNow).entries).toEqual([
          expect.objectContaining({ path: orphan, outcome: "kept", bytes: 0 }),
        ]);
      }),
    ),
  );

  it.live.each(["nested", "direct", "annexed"] as const)(
    "reports a linked orphan's size without removing its files (%s)",
    (location) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture();
          fixture.setThreads([]);
          const orphan = `${fixture.config.worktreesDir}/${location === "nested" ? "repository/" : ""}orphan`;
          yield* fixture.command(fixture.repo, ["worktree", "add", "-b", "orphan", orphan]);
          if (location === "annexed") yield* annexWorktree(fixture, orphan);
          const sizes = yield* Effect.forEach(
            // Links are not measured, and the annexed `.git` is one.
            (yield* fixture.fs.readDirectory(orphan)).filter(
              (name) => location !== "annexed" || name !== ".git",
            ),
            (name) => allocatedBytes(fixture.fs, `${orphan}/${name}`),
          );
          const outside = yield* fixture.fs.makeTempDirectoryScoped();
          yield* fixture.fs.writeFileString(`${outside}/external`, "outside data");
          yield* fixture.fs.symlink(outside, `${orphan}/linked-directory`);
          yield* fixture.fs.symlink(`${outside}/missing`, `${orphan}/dangling-link`);
          yield* fixture.fs.utimes(orphan, 1, 1);
          const report = yield* fixture.service.runNow;
          expect(report.entries).toEqual([
            {
              kind: "worktree",
              outcome: "kept",
              reason: "No thread uses this worktree",
              path: orphan,
              projectPath: null,
              threadId: null,
              threadTitle: null,
              bytes: sizes.reduce((sum, size) => sum + size, 0),
              files: null,
            },
          ]);
          expect(report.bytesFreed).toBe(0);
          expect(yield* fixture.fs.readFileString(`${orphan}/tracked.txt`)).toBe("original\n");
          expect(yield* fixture.fs.readFileString(`${outside}/external`)).toBe("outside data");
          expect(
            (yield* fixture.command(orphan, ["rev-parse", "--is-inside-work-tree"])).stdout.trim(),
          ).toBe("true");
        }),
      ),
  );

  it.live.each(["active", "outside-active-snapshot"] as const)(
    "does not report a folder referenced by a thread (%s)",
    (location) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture();
          const worktreePath = `${fixture.config.worktreesDir}/repository/referenced`;
          yield* fixture.command(fixture.repo, [
            "worktree",
            "add",
            "-b",
            "referenced",
            worktreePath,
          ]);
          fixture.setThreads(
            location === "active"
              ? [shell({ branch: "referenced", worktreePath, status: "running" })]
              : [],
          );
          if (location !== "active")
            fixture.setStoredWorktreePaths([fixture.worktree, worktreePath]);
          yield* fixture.fs.utimes(worktreePath, 1, 1);
          const report = yield* fixture.service.runNow;
          expect(report.entries.filter((entry) => entry.threadId === null)).toEqual([]);
          expect(yield* fixture.fs.exists(worktreePath)).toBe(true);
        }),
      ),
  );

  it.live.each(["exact", "nested", "symlink"] as const)(
    "does not report a folder containing a project checkout (%s)",
    (location) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture();
          fixture.setThreads([]);
          const worktreePath = `${fixture.config.worktreesDir}/repository/project-checkout`;
          yield* fixture.fs.makeDirectory(`${worktreePath}/nested`, { recursive: true });
          const alias = `${fixture.repo}/alias`;
          if (location === "symlink") yield* fixture.fs.symlink(`${worktreePath}/nested`, alias);
          fixture.setProjectRoots([
            fixture.repo,
            location === "exact"
              ? worktreePath
              : location === "nested"
                ? `${worktreePath}/nested`
                : alias,
          ]);
          yield* fixture.fs.utimes(worktreePath, 1, 1);
          expect((yield* fixture.service.runNow).entries).toEqual([]);
          expect(yield* fixture.fs.exists(worktreePath)).toBe(true);
        }),
      ),
  );

  it.live.each(["exact", "contains", "symlink"] as const)(
    "does not report project internals under a custom managed root (%s)",
    (location) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture();
          fixture.setThreads([]);
          const source = `${fixture.repo}/src`;
          yield* fixture.fs.makeDirectory(`${source}/nested/deep`, { recursive: true });
          const alias = `${fixture.config.worktreesDir}/project-alias`;
          if (location === "symlink") {
            yield* fixture.fs.symlink(fixture.repo, alias);
            fixture.setProjectRoots([alias]);
          }
          if (location === "contains") fixture.setProjectRoots([fixture.repo, `${source}/nested`]);
          fixture.setSettings({
            worktreesDirectory: location === "contains" ? source : fixture.repo,
          });
          expect((yield* fixture.service.runNow).entries).toEqual([]);
          expect(yield* fixture.fs.exists(`${source}/nested/deep`)).toBe(true);
        }),
      ),
  );

  it.live.each([
    { home: "an installed", worktreeHome: false, customFolderOutcome: "removed" },
    { home: "a git worktree's dev", worktreeHome: true, customFolderOutcome: "kept" },
  ] as const)(
    "on $home home, a custom worktrees folder ends $customFolderOutcome",
    ({ worktreeHome, customFolderOutcome }) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const config = yield* ServerConfig.ServerConfig;
          const checkout = yield* fs.makeTempDirectoryScoped({ prefix: "cleanup-dev-checkout-" });
          yield* fs.writeFileString(`${checkout}/.git`, "gitdir: /repo/.git/worktrees/dev\n");
          const baseDir = worktreeHome ? `${checkout}/.weave` : config.baseDir;
          const fixture = yield* cleanupFixture().pipe(
            Effect.provideService(ServerConfig.ServerConfig, {
              ...config,
              baseDir,
              worktreesDir: `${baseDir}/worktrees`,
            }),
          );
          const customFolder = yield* fs.realPath(
            yield* fs.makeTempDirectoryScoped({ prefix: "cleanup-real-worktrees-" }),
          );
          const realWorktree = `${customFolder}/seeded`;
          yield* fixture.command(fixture.repo, ["worktree", "add", "-b", "seeded", realWorktree]);
          yield* fixture.markMade(realWorktree);
          fixture.setSettings({ worktreesDirectory: customFolder });
          fixture.setThreads([
            shell({ branch: "feature", worktreePath: fixture.worktree }),
            shell({
              id: ThreadId.make("seeded"),
              lineage: {
                rootThreadId: ThreadId.make("seeded"),
                parentThreadId: null,
                relationshipToParent: null,
              },
              branch: "seeded",
              worktreePath: realWorktree,
            }),
          ]);

          const { entries } = yield* fixture.service.runNow;

          expect(entries.find((entry) => entry.path === realWorktree)?.outcome).toBe(
            customFolderOutcome,
          );
          expect(yield* fs.exists(realWorktree)).toBe(customFolderOutcome === "kept");
          expect(yield* fs.exists(fixture.worktree)).toBe(false);
        }),
      ),
  );

  it.live("skips symbolic links at both directory levels and disabled cleanup", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        const outside = yield* fixture.fs.makeTempDirectoryScoped();
        yield* fixture.fs.makeDirectory(`${outside}/checkout`);
        const projectDirectory = `${fixture.config.worktreesDir}/repository`;
        yield* fixture.fs.makeDirectory(projectDirectory);
        yield* fixture.fs.symlink(outside, `${fixture.config.worktreesDir}/linked-project`);
        yield* fixture.fs.symlink(`${outside}/checkout`, `${projectDirectory}/linked-checkout`);
        yield* fixture.fs.symlink(`${outside}/missing`, `${projectDirectory}/dangling-link`);
        expect((yield* fixture.service.runNow).entries).toEqual([]);
        const orphan = `${projectDirectory}/orphan`;
        yield* fixture.fs.makeDirectory(orphan);
        fixture.disable();
        expect((yield* fixture.service.runNow).entries).toEqual([]);
        expect(yield* fixture.fs.exists(orphan)).toBe(true);
      }),
    ),
  );

  it.live("reports ordinary folders with an honest reason and keeps their files", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        const folder = `${fixture.config.worktreesDir}/repository/leftover`;
        yield* fixture.fs.makeDirectory(folder, { recursive: true });
        yield* fixture.fs.writeFileString(`${folder}/payload`, "leftover data");
        yield* fixture.fs.utimes(folder, 1, 1);
        const report = yield* fixture.service.runNow;
        expect(report.entries).toEqual([
          expect.objectContaining({
            path: folder,
            outcome: "kept",
            bytes: yield* allocatedBytes(fixture.fs, `${folder}/payload`),
            reason: "No thread uses this folder, and it isn't a git worktree",
          }),
        ]);
        expect(report.bytesFreed).toBe(0);
        expect(yield* fixture.fs.readFileString(`${folder}/payload`)).toBe("leftover data");
      }),
    ),
  );

  it.live("reports linked worktrees nested deeper inside a plain folder", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        const replay = `${fixture.config.worktreesDir}/repository/replay`;
        const deep = `${fixture.config.worktreesDir}/repository/deep`;
        const worktrees = [`${deep}/a/b`, `${replay}/1376`];
        for (const [index, worktree] of worktrees.entries()) {
          yield* fixture.command(fixture.repo, [
            "worktree",
            "add",
            "-b",
            `nested-${index}`,
            worktree,
          ]);
        }
        for (const folder of [...worktrees, `${deep}/a`, deep, replay]) {
          yield* fixture.fs.utimes(folder, 1, 1);
        }
        const report = yield* fixture.service.runNow;
        expect(
          report.entries
            .map((entry) => ({ path: entry.path, reason: entry.reason }))
            .sort((left, right) => String(left.path).localeCompare(String(right.path))),
        ).toEqual(worktrees.map((path) => ({ path, reason: "No thread uses this worktree" })));
      }),
    ),
  );

  it.live("still reports a plain folder whose nested worktree registration is stale", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        const replay = `${fixture.config.worktreesDir}/repository/replay`;
        const worktree = `${replay}/1376`;
        yield* fixture.command(fixture.repo, ["worktree", "add", "-b", "locked", worktree]);
        yield* fixture.command(fixture.repo, ["worktree", "lock", worktree]);
        yield* fixture.fs.rename(worktree, `${replay}/moved`);
        yield* fixture.fs.makeDirectory(worktree);
        yield* fixture.fs.utimes(replay, 1, 1);
        expect((yield* fixture.service.runNow).entries.map((entry) => entry.path)).toEqual([
          replay,
        ]);
      }),
    ),
  );

  it.live("does not report nested worktrees inside a project checkout", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        const project = `${fixture.config.worktreesDir}/repository/replay/project`;
        const worktree = `${project}/nested`;
        yield* fixture.fs.makeDirectory(project, { recursive: true });
        fixture.setProjectRoots([fixture.repo, project]);
        yield* fixture.command(fixture.repo, ["worktree", "add", "-b", "nested", worktree]);
        for (const folder of [worktree, project]) yield* fixture.fs.utimes(folder, 1, 1);
        expect((yield* fixture.service.runNow).entries).toEqual([]);
      }),
    ),
  );

  it.live("continues after an inaccessible directory's git probe", (context) =>
    runCleanupTest(
      Effect.gen(function* () {
        if ((yield* HostProcess.isWindows) || (yield* HostProcess.UserId) === 0)
          return context.skip();
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        const blocked = `${fixture.config.worktreesDir}/a-inaccessible`;
        const orphan = `${fixture.config.worktreesDir}/z-repository/orphan`;
        yield* fixture.fs.makeDirectory(blocked);
        yield* fixture.fs.makeDirectory(orphan, { recursive: true });
        yield* fixture.fs.writeFileString(`${orphan}/file`, "x");
        yield* fixture.fs.chmod(blocked, 0);
        yield* fixture.fs.utimes(orphan, 1, 1);
        const report = yield* fixture.service.runNow.pipe(
          Effect.ensuring(fixture.fs.chmod(blocked, 0o700).pipe(Effect.orDie)),
        );
        expect(report.entries).toEqual([
          expect.objectContaining({
            path: orphan,
            outcome: "kept",
            bytes: yield* allocatedBytes(fixture.fs, `${orphan}/file`),
          }),
        ]);
        expect(yield* fixture.fs.exists(orphan)).toBe(true);
      }),
    ),
  );

  it.live.each(["win32", "linux"] as const)(
    "compares thread paths with host casing rules and excludes existing projects (%s)",
    (platform) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture().pipe(
            Effect.provideService(HostProcess.Platform, platform),
          );
          fixture.setThreads([]);
          const parent = `${fixture.config.worktreesDir}/repository`;
          const referenced = `${parent}/Referenced`;
          const project = `${parent}/Project`;
          const nested = `${parent}/Nested`;
          for (const folder of [referenced, project, nested]) {
            yield* fixture.fs.makeDirectory(`${folder}/child`, { recursive: true });
            yield* fixture.fs.utimes(folder, 1, 1);
          }
          fixture.setStoredWorktreePaths([fixture.worktree, referenced.toUpperCase()]);
          fixture.setProjectRoots([fixture.repo, project, `${nested}/child`]);
          const report = yield* fixture.service.runNow;
          expect(report.entries.map((entry) => entry.path).sort()).toEqual(
            platform === "win32" ? [] : [referenced],
          );
        }),
      ),
  );

  it.live.each([
    ["win32", "cwd"],
    ["win32", "worktreePath"],
    ["linux", "cwd"],
    ["linux", "worktreePath"],
  ] as const)(
    "matches a terminal at the worktree root with host casing rules (%s, %s)",
    ([platform, field]) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture().pipe(
            Effect.provideService(HostProcess.Platform, platform),
          );
          const upper = fixture.worktree.toUpperCase();
          yield* fixture.openTerminal(
            field === "cwd"
              ? { cwd: upper, worktreePath: null }
              : { cwd: fixture.repo, worktreePath: upper },
          );
          const report = yield* fixture.service.runNow;
          expect(report.entries[0]).toMatchObject(
            platform === "win32"
              ? { outcome: "kept", reason: "Open terminal" }
              : { outcome: "removed" },
          );
        }),
      ),
  );

  it.live.each(["win32", "linux"] as const)(
    "matches a provider session at the worktree root with host casing rules (%s)",
    (platform) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture().pipe(
            Effect.provideService(HostProcess.Platform, platform),
          );
          fixture.setOpenSessionCwd(fixture.worktree.toUpperCase());
          const report = yield* fixture.service.runNow;
          expect(report.entries[0]).toMatchObject(
            platform === "win32"
              ? { outcome: "kept", reason: "Provider session is still open" }
              : { outcome: "removed" },
          );
        }),
      ),
  );
});

describe("storage cleanup reports and local file policies", () => {
  it.effect("keeps a thread's worktree folder that lost its .git link", () =>
    runCleanupTest(
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const fixture = yield* cleanupFixture();
        fixture.setThreads([
          shell({ branch: "feature", worktreePath: fixture.worktree, archivedAt: at(-DAY_MS) }),
        ]);
        yield* fixture.fs.remove(`${fixture.worktree}/.git`);
        yield* fixture.fs.makeDirectory(`${fixture.worktree}/node_modules`);
        const report = yield* fixture.service.runNow;
        expect(report.entries).toEqual([
          expect.objectContaining({ path: fixture.worktree, outcome: "kept" }),
        ]);
        expect(yield* fixture.fs.exists(`${fixture.worktree}/node_modules`)).toBe(true);
      }),
    ),
  );
  it.live("skips a stored worktree path whose parent is a regular file", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        const legacyRoot = `${fixture.config.worktreesDir}/legacy-root`;
        yield* fixture.fs.writeFileString(legacyRoot, "");
        fixture.setThreads([
          shell({ branch: "feature", worktreePath: `${legacyRoot}/stored-workspace` }),
        ]);
        const report = yield* fixture.service.runNow;
        expect(report.entries).toEqual([]);
        expect(report.counts).toEqual({ removed: 0, kept: 0, failed: 0 });
      }),
    ),
  );
  it.live.each([
    ["before-check", "stored"],
    ["while-measuring", "stored"],
    ["before-check", "symlinked parent"],
    ["while-measuring", "symlinked parent"],
  ] as const)(
    "keeps a worktree protected by a missing project root (%s, %s spelling)",
    ([timing, spelling]) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* pausedMeasurementFixture();
          let worktree = fixture.worktree;
          if (spelling === "symlinked parent") {
            const linkedParent = `${yield* fixture.fs.makeTempDirectoryScoped({ prefix: "cleanup-link-" })}/worktrees`;
            yield* fixture.fs.symlink(fixture.config.worktreesDir, linkedParent);
            worktree = `${linkedParent}/feature`;
            fixture.setThreads([shell({ branch: "feature", worktreePath: worktree })]);
          }
          if (timing === "before-check")
            fixture.setProjectRoots([fixture.repo, `${worktree}/removed-checkout`]);
          const cleanup = yield* fixture.service.runNow.pipe(Effect.forkChild);
          if (timing === "while-measuring") {
            yield* Deferred.await(fixture.measuring);
            fixture.setProjectRoots([fixture.repo, `${worktree}/removed-checkout`]);
          }
          yield* Deferred.succeed(fixture.resume, undefined);
          const report = yield* Fiber.join(cleanup);
          expect(report.entries[0]).toMatchObject({
            outcome: "kept",
            reason: "Contains a project checkout",
          });
          expect(yield* fixture.fs.readFileString(`${fixture.worktree}/tracked.txt`)).toBe(
            "original\n",
          );
        }),
      ),
  );

  it.live("reports allocated bytes of single-link files without following symlinks", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, worktree, setPolicy } = yield* cleanupFixture();
        setPolicy("tracked-changes");
        const sizes = yield* Effect.forEach(yield* fs.readDirectory(worktree), (name) =>
          allocatedBytes(fs, `${worktree}/${name}`),
        );
        const outside = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(`${outside}/external`, "must not count");
        yield* fs.writeFileString(`${outside}/store-file`, "shared ".repeat(10_000));
        yield* fs.makeDirectory(`${worktree}/node_modules/nested`, { recursive: true });
        yield* fs.writeFileString(`${worktree}/node_modules/nested/file`, "count me");
        sizes.push(yield* allocatedBytes(fs, `${worktree}/node_modules/nested/file`));
        yield* fs.link(`${outside}/store-file`, `${worktree}/node_modules/hardlinked`);
        yield* fs.symlink(outside, `${worktree}/node_modules/directory-link`);
        yield* fs.symlink(`${outside}/external`, `${worktree}/node_modules/file-link`);
        yield* fs.symlink(`${outside}/missing`, `${worktree}/node_modules/dangling-link`);
        const report = yield* service.runNow;
        const bytes = sizes.reduce((sum, size) => sum + size, 0);
        expect(report.entries[0]).toMatchObject({ outcome: "removed", bytes, files: null });
        expect(report.bytesFreed).toBe(bytes);
        expect(yield* fs.readFileString(`${outside}/external`)).toBe("must not count");
        expect(yield* fs.readFileString(`${outside}/store-file`)).toBe("shared ".repeat(10_000));
        expect(yield* fs.exists(worktree)).toBe(false);
      }),
    ),
  );
  it.live.each(["same-device", "other-device", "no-manifest"] as const)(
    "counts the pnpm virtual store only when its store forces copies (%s)",
    (store) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const storeDir = yield* fs.makeTempDirectoryScoped({ prefix: "pnpm-store-" });
          const statted: string[] = [];
          const { service, worktree } = yield* cleanupFixture().pipe(
            Effect.provideService(FileSystem.FileSystem, {
              ...fs,
              lstat: (target) => {
                statted.push(target);
                return fs.lstat(target);
              },
              stat: (target) =>
                fs
                  .stat(target)
                  .pipe(
                    Effect.map((info) =>
                      store === "other-device" && target === storeDir
                        ? { ...info, dev: info.dev + 1n }
                        : info,
                    ),
                  ),
            }),
          );
          const nodeModules = `${worktree}/node_modules`;
          yield* fs.makeDirectory(`${nodeModules}/.pnpm/pkg@1.0.0`, { recursive: true });
          yield* fs.makeDirectory(`${nodeModules}/.vite`);
          yield* fs.writeFileString(
            `${nodeModules}/.pnpm/pkg@1.0.0/index.js`,
            "clone ".repeat(10_000),
          );
          yield* fs.writeFileString(`${nodeModules}/.vite/deps.js`, "cache");
          if (store !== "no-manifest")
            yield* fs.writeFileString(
              `${nodeModules}/.modules.yaml`,
              JSON.stringify({ storeDir, virtualStoreDir: ".pnpm" }),
            );
          const counted = [
            ...(yield* fs.readDirectory(worktree)).flatMap((name) =>
              name === "node_modules" ? [] : [`${worktree}/${name}`],
            ),
            `${nodeModules}/.vite/deps.js`,
            ...(store === "no-manifest" ? [] : [`${nodeModules}/.modules.yaml`]),
            ...(store === "same-device" ? [] : [`${nodeModules}/.pnpm/pkg@1.0.0/index.js`]),
          ];
          const bytes = (yield* Effect.forEach(counted, (file) => allocatedBytes(fs, file))).reduce(
            (sum, size) => sum + size,
            0,
          );
          const report = yield* service.runNow;
          expect(report.entries[0]).toMatchObject({ outcome: "removed", bytes });
          expect(statted.includes(`${nodeModules}/.pnpm/pkg@1.0.0/index.js`)).toBe(
            store !== "same-device",
          );
        }),
      ),
  );
  // An agent can write this manifest. Statting its store sent the Windows
  // user's NTLM credentials to attacker.test during a background sweep.
  it.live.each([
    { storeDir: "\\\\attacker.test\\s" },
    { storeDir: "/local/store", virtualStoreDir: "//attacker.test/s" },
  ])("never stats a network pnpm store %o", (manifest) =>
    runCleanupTest(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const statted: Array<string> = [];
        const { service, worktree } = yield* cleanupFixture().pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            stat: (target) => {
              statted.push(target);
              return fs.stat(target);
            },
          }),
        );
        yield* fs.makeDirectory(`${worktree}/node_modules`);
        yield* fs.writeFileString(
          `${worktree}/node_modules/.modules.yaml`,
          JSON.stringify(manifest),
        );
        expect((yield* service.runNow).entries[0]).toMatchObject({ outcome: "removed" });
        expect(statted.filter((target) => target.includes("attacker.test"))).toEqual([]);
      }),
    ),
  );
  it.effect.each([
    { days: 8, reason: "Settled for 1 of 8 days" },
    { days: 0, reason: "Settled for 1 of 7 days" },
  ])("keeps a recently used worktree without asking Git ($days)", ({ days, reason }) =>
    runCleanupTest(
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const fixture = yield* cleanupFixture({
          ...DEFAULT_SERVER_SETTINGS.storageCleanup,
          worktreeSettledAfterDays: days,
        });
        fixture.setThreads([
          shell({
            branch: "feature",
            worktreePath: fixture.worktree,
            latestUserMessageAt: at(-DAY_MS),
          }),
        ]);
        yield* fixture.fs.writeFileString(`${fixture.worktree}/tracked.txt`, "local edit\n");
        const report = yield* fixture.service.runNow;
        expect(report.entries[0]).toMatchObject({
          outcome: "kept",
          reason,
          bytes: null,
        });
        expect(fixture.gitInspections()).toBe(0);
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
      }),
    ),
  );
  it.live("lets a turn acquire the checkout during accounting and protects its new activity", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* pausedMeasurementFixture();
        const cleanup = yield* fixture.service.runNow.pipe(Effect.forkChild);
        yield* Deferred.await(fixture.measuring);
        yield* withWorkspaceLease(
          fixture.worktree,
          Effect.sync(() => {
            fixture.setThreads([
              shell({
                branch: "feature",
                worktreePath: fixture.worktree,
                status: "running",
              }),
            ]);
          }),
        );
        yield* Deferred.succeed(fixture.resume, undefined);
        const report = yield* Fiber.join(cleanup);
        expect(report.entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Thread activity or shared worktree changed since check",
          bytes: null,
        });
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
      }),
    ),
  );
  it.live("keeps a worktree when a terminal opens in it after the first check", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* pausedMeasurementFixture();
        const cleanup = yield* fixture.service.runNow.pipe(Effect.forkChild);
        yield* Deferred.await(fixture.measuring);
        yield* fixture.openTerminal({ cwd: fixture.worktree, worktreePath: fixture.worktree });
        yield* Deferred.succeed(fixture.resume, undefined);
        const report = yield* Fiber.join(cleanup);
        expect(report.entries[0]).toMatchObject({ outcome: "kept", reason: "Open terminal" });
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
      }),
    ),
  );
  it.live("keeps a worktree whose .git file git-annex replaced with a symlink", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        const { service, worktree, fs } = fixture;
        yield* annexWorktree(fixture, worktree);
        expect((yield* service.runNow).entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Not a linked worktree",
        });
        expect(yield* fs.exists(`${worktree}/tracked.txt`)).toBe(true);
      }),
    ),
  );
  it.live("keeps a worktree when the inspection cannot read its directories", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { service, worktree } = yield* cleanupFixture().pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            readDirectory: (directory) =>
              fs.readDirectory(
                directory === "/proc" ? directory : `${directory}/missing-directory`,
              ),
          }),
        );
        const report = yield* service.runNow;
        expect(report.entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Worktree could not be fully inspected",
          bytes: null,
          files: null,
        });
        expect(report.bytesFreed).toBe(0);
        expect(yield* fs.exists(worktree)).toBe(true);
      }),
    ),
  );
  it.effect.each([
    [
      "its owner's branch is cleared",
      (worktree: string) => [shell({ branch: null, worktreePath: worktree, updatedAt: at(0) })],
    ],
    [
      "its owner's branch changes",
      (worktree: string) => [shell({ branch: "other", worktreePath: worktree, updatedAt: at(0) })],
    ],
    [
      "its thread starts",
      (worktree: string) => [
        shell({ branch: "feature", worktreePath: worktree, status: "running" }),
      ],
    ],
    [
      "another thread starts using it",
      (worktree: string) => [
        shell({ branch: "feature", worktreePath: worktree }),
        shell({ id: ThreadId.make("thread-2"), branch: "feature", worktreePath: worktree }),
      ],
    ],
    [
      "an archived thread starts using it",
      (worktree: string) => [
        shell({ branch: "feature", worktreePath: worktree }),
        shell({
          id: ThreadId.make("thread-2"),
          branch: "feature",
          worktreePath: worktree,
          archivedAt: at(-DAY_MS),
        }),
      ],
    ],
  ] as const)("keeps a worktree when %s during size measurement", ([, threadsWhileMeasuring]) =>
    runCleanupTest(
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const fixture = yield* pausedMeasurementFixture();
        const { fs, worktree } = fixture;
        const cleanup = yield* fixture.service.runNow.pipe(Effect.forkChild);
        yield* Deferred.await(fixture.measuring);
        fixture.setThreads(threadsWhileMeasuring(worktree));
        yield* Deferred.succeed(fixture.resume, undefined);
        const report = yield* Fiber.join(cleanup);
        expect(report.entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Thread activity or shared worktree changed since check",
          bytes: null,
        });
        expect(report.bytesFreed).toBe(0);
        expect(yield* fs.exists(worktree)).toBe(true);
      }),
    ),
  );
  it.live("follows a branch switched while nothing watched the worktree", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, worktree, command, threadBranches } = yield* cleanupFixture();
        yield* command(worktree, ["switch", "-c", "renamed"]);
        expect((yield* service.runNow).entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Repository or branch changed",
        });
        expect(threadBranches()).toEqual(["renamed"]);
        expect((yield* service.runNow).entries[0]).toMatchObject({ outcome: "removed" });
      }),
    ),
  );
  it.live("does not measure a worktree kept for an open provider session", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const walked: Array<string> = [];
        const fixture = yield* cleanupFixture().pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            readDirectory: (directory, options) => {
              walked.push(directory);
              return fs.readDirectory(directory, options);
            },
          }),
        );
        const root = yield* fs.realPath(fixture.worktree);
        fixture.setOpenSessionCwd(fixture.worktree);
        const kept = yield* fixture.service.runNow;
        expect(kept.entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Provider session is still open",
          bytes: null,
        });
        expect(walked.filter((directory) => directory.startsWith(root))).toEqual([]);
        fixture.setSessionLive(false);
        const removed = yield* fixture.service.runNow;
        expect(removed.entries[0]).toMatchObject({ outcome: "removed" });
        expect(removed.entries[0]?.bytes).toBeGreaterThan(0);
        expect(walked).toContain(root);
      }),
    ),
  );
  it.live("keeps a worktree for a live session in a missing folder under its stored alias", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        const linkedParent = `${yield* fixture.fs.makeTempDirectoryScoped({ prefix: "cleanup-link-" })}/worktrees`;
        yield* fixture.fs.symlink(fixture.config.worktreesDir, linkedParent);
        fixture.setThreads([shell({ branch: "feature", worktreePath: `${linkedParent}/feature` })]);
        fixture.setOpenSessionCwd(`${linkedParent}/feature/removed-folder`);
        const report = yield* fixture.service.runNow;
        expect(report.entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Provider session is still open",
        });
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
      }),
    ),
  );
  it.live("compares the checked-out branch without a full status", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, repo, worktree, command, fullStatusCalls, threadBranches } =
          yield* cleanupFixture();
        const changed = { outcome: "kept", reason: "Repository or branch changed" };
        yield* command(worktree, ["switch", "--orphan", "other"]);
        expect((yield* service.runNow).entries[0]).toMatchObject(changed);
        yield* command(worktree, ["tag", "feature", "feature"]);
        // Newer Git refuses to create a tag named HEAD, but still reads one.
        yield* command(worktree, ["update-ref", "refs/tags/HEAD", "refs/heads/feature"]);
        yield* command(worktree, ["switch", "feature"]);
        expect((yield* service.runNow).entries[0]).toMatchObject(changed);
        expect(threadBranches()).toEqual(["feature"]);
        yield* command(worktree, ["update-ref", "-d", "refs/tags/HEAD"]);
        const index = (yield* command(worktree, ["rev-parse", "--git-path", "index"])).stdout;
        yield* fs.writeFileString(`${index.trim()}.lock`, "");
        const locked = (yield* service.runNow).entries[0];
        expect(locked).toMatchObject({
          outcome: "failed",
          projectPath: repo,
          path: worktree,
          threadId: "thread-1",
          threadTitle: "Thread",
        });
        expect(locked?.reason).toContain("Git index is locked");
        expect(yield* fs.readFileString(`${worktree}/tracked.txt`)).toBe("original\n");
        yield* fs.remove(`${index.trim()}.lock`);
        const gitFile = yield* fs.readFileString(`${worktree}/.git`);
        yield* fs.writeFileString(`${worktree}/.git`, "gitdir: /missing-git-directory\n");
        expect((yield* service.runNow).entries[0]).toMatchObject(changed);
        yield* fs.writeFileString(`${worktree}/.git`, gitFile);
        expect((yield* service.runNow).entries[0]).toMatchObject({ outcome: "removed" });
        expect(fullStatusCalls()).toBe(0);
      }),
    ),
  );
  it.live("preserves tracked edits written after the final status check", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setOnRecorded(
          fixture.fs.writeFileString(`${fixture.worktree}/tracked.txt`, "late edit\n"),
        );
        const report = yield* fixture.service.runNow;
        expect(report.entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Has uncommitted changes (1 file)",
          bytes: null,
        });
        expect(report.bytesFreed).toBe(0);
        expect(yield* fixture.fs.readFileString(`${fixture.worktree}/tracked.txt`)).toBe(
          "late edit\n",
        );
      }),
    ),
  );
  it.live("caps entries while preserving totals and prioritizing removals", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, worktree, setThreads } = yield* cleanupFixture();
        const threads = [];
        for (let i = 0; i < 205; i++) {
          const worktreePath = `${worktree}-${i}`;
          yield* fs.makeDirectory(worktreePath);
          threads.push(
            shell({
              id: ThreadId.make(`thread-${i + 2}`),
              branch: "feature",
              worktreePath,
              status: "running",
            }),
          );
        }
        threads.push(shell({ branch: "feature", worktreePath: worktree }));
        setThreads(threads);
        const report = yield* service.runNow;
        expect(report.entries).toHaveLength(200);
        expect(report.omittedCount).toBe(6);
        expect(report.counts).toEqual({ removed: 1, kept: 205, failed: 0 });
        expect(report.entries[0]?.outcome).toBe("removed");
        expect(report.entries[0]?.bytes).toBeGreaterThan(0);
        expect(report.bytesFreed).toBe(report.entries[0]?.bytes);
      }),
    ),
  );
  it.live.each(["--assume-unchanged", "--skip-worktree"] as const)(
    "keeps tracked edits that git status hides (%s)",
    (flag) =>
      runCleanupTest(
        Effect.gen(function* () {
          const { service, fs, worktree, command } = yield* cleanupFixture();
          yield* command(worktree, ["update-index", flag, "tracked.txt"]);
          yield* fs.writeFileString(`${worktree}/tracked.txt`, "hidden edit\n");
          expect((yield* service.runNow).entries[0]).toMatchObject({ outcome: "kept" });
          expect(yield* fs.readFileString(`${worktree}/tracked.txt`)).toBe("hidden edit\n");
        }),
      ),
  );
  // macOS and Windows file systems reject names that are not valid UTF-8.
  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "keeps hidden edits to files whose names are not valid UTF-8",
    () =>
      runCleanupTest(
        Effect.gen(function* () {
          const { service, fs, worktree, command } = yield* cleanupFixture();
          const git = yield* GitVcsDriver.GitVcsDriver;
          // Git unquotes C-quoted paths on stdin, which reaches a name a JS string cannot.
          const quoted = '"bad-\\377.txt"';
          const stdin = (args: string[], input: string) =>
            git.execute({ operation: "cleanup-test", cwd: worktree, args, stdin: input });
          const blob = (content: string) =>
            stdin(["hash-object", "-w", "--stdin"], content).pipe(
              Effect.map((result) => result.stdout.trim()),
            );
          const original = yield* blob("original\n");
          yield* stdin(["update-index", "--index-info"], `100644 ${original}\t${quoted}\n`);
          yield* stdin(["checkout-index", "--stdin"], `${quoted}\n`);
          yield* command(worktree, ["commit", "-m", "bad name"]);
          // The committed content moves on while the file on disk keeps the other version.
          const edited = yield* blob("edited\n");
          yield* stdin(["update-index", "--index-info"], `100644 ${edited}\t${quoted}\n`);
          yield* command(worktree, ["commit", "-m", "edit"]);
          yield* command(worktree, ["push", "origin", "HEAD:main"]);
          yield* stdin(["update-index", "--assume-unchanged", "--stdin"], `${quoted}\n`);
          expect((yield* command(worktree, ["status", "--porcelain"])).stdout).toBe("");
          expect((yield* service.runNow).entries[0]).toMatchObject({ outcome: "kept" });
          expect((yield* fs.readDirectory(worktree)).some((name) => name.startsWith("bad-"))).toBe(
            true,
          );
        }),
      ),
  );
  it.live("removes worktrees whose flagged files are unchanged or outside a sparse checkout", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, worktree, command } = yield* cleanupFixture();
        yield* command(worktree, ["update-index", "--skip-worktree", "tracked.txt"]);
        yield* fs.remove(`${worktree}/tracked.txt`);
        yield* command(worktree, ["update-index", "--assume-unchanged", ".gitignore"]);
        expect((yield* service.runNow).entries[0]).toMatchObject({ outcome: "removed" });
      }),
    ),
  );
  it.live.each([
    ["missing", "symlink"],
    ["tracked.txt", "symlink"],
    ["missing", "file"],
    ["tracked.txt", "file"],
  ] as const)("compares flagged tracked symlinks by target (%s as a %s)", ([target, kind]) =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, worktree, command } = yield* cleanupFixture();
        yield* fs.symlink("tracked.txt", `${worktree}/link`);
        yield* command(worktree, ["add", "link"]);
        yield* command(worktree, ["commit", "-m", "link"]);
        yield* command(worktree, ["push", "origin", "HEAD:main"]);
        yield* command(worktree, ["update-index", "--assume-unchanged", "link"]);
        yield* fs.remove(`${worktree}/link`);
        // Without core.symlinks, Git checks a link out as a regular file holding its target.
        if (kind === "file") {
          yield* command(worktree, ["config", "core.symlinks", "false"]);
          yield* fs.writeFileString(`${worktree}/link`, target);
        } else yield* fs.symlink(target, `${worktree}/link`);
        expect((yield* service.runNow).entries[0]).toMatchObject(
          target === "missing"
            ? { outcome: "kept", reason: expect.stringContaining("(link)") }
            : { outcome: "removed" },
        );
      }),
    ),
  );
  it.live.each([
    ["untracked", "Local changes exceed the inspection limit"],
    ["ignored", "Ignored files exceed the inspection limit"],
  ] as const)(
    "keeps a worktree when its %s file listing exceeds the inspection limit",
    ([kind, reason]) =>
      runCleanupTest(
        Effect.gen(function* () {
          const { service, fs, worktree } = yield* cleanupFixture();
          const files = Array.from({ length: 3000 }, (_, i) =>
            kind === "untracked"
              ? `${worktree}/many/untracked-file-with-a-long-name-${i}.txt`
              : `${worktree}/many/ignored-directory-with-a-long-name-${i}/.env`,
          );
          yield* fs.makeDirectory(`${worktree}/many`);
          yield* Effect.forEach(
            files,
            (file) =>
              Effect.gen(function* () {
                if (kind === "ignored") yield* fs.makeDirectory(file.slice(0, -"/.env".length));
                yield* fs.writeFileString(file, "local\n");
              }),
            { concurrency: 64, discard: true },
          );
          expect((yield* service.runNow).entries[0]).toMatchObject({ outcome: "kept", reason });
          expect(yield* fs.exists(files[0]!)).toBe(true);
        }),
      ),
  );
  it.live("serializes concurrent requests and returns each run's report", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service } = yield* cleanupFixture();
        const reports = yield* Effect.all([service.runNow, service.runNow], {
          concurrency: "unbounded",
        });
        yield* service.drain;
        expect(
          reports.flatMap((report) => report.entries).filter((entry) => entry.kind === "worktree"),
        ).toMatchObject([{ outcome: "removed" }]);
        expect(yield* service.latestReport).toEqual(reports[1]);
      }),
    ),
  );
  it.live("aggregates expired artifacts and rotated logs while retaining current logs", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, config, enableFiles, disable } = yield* cleanupFixture();
        disable();
        enableFiles();
        yield* fs.makeDirectory(config.browserArtifactsDir, { recursive: true });
        yield* fs.makeDirectory(config.logsDir, { recursive: true });
        for (const name of ["one.png", "two.webm"]) {
          const file = config.browserArtifactsDir + "/" + name;
          yield* fs.writeFileString(file, "capture");
          yield* fs.utimes(file, 1, 1);
        }
        for (const name of ["server.log.1", "server.log.2", "server.log"]) {
          const file = config.logsDir + "/" + name;
          yield* fs.writeFileString(file, "log");
          yield* fs.utimes(file, 1, 1);
        }
        const report = yield* service.runNow;
        expect(report.entries.filter((entry) => entry.kind !== "worktree")).toMatchObject([
          {
            kind: "browser-artifacts",
            outcome: "removed",
            reason: "Removed 2 browser artifacts",
            bytes: 14,
            files: 2,
          },
          {
            kind: "logs",
            outcome: "removed",
            reason: "Removed 2 rotated logs",
            bytes: 6,
            files: 2,
          },
        ]);
        expect(report.bytesFreed).toBe(20);
        expect(yield* fs.readDirectory(config.browserArtifactsDir)).toEqual([]);
        expect(yield* fs.exists(config.logsDir + "/server.log")).toBe(true);
        expect(yield* fs.exists(config.logsDir + "/server.log.1")).toBe(false);
        expect(yield* fs.exists(config.logsDir + "/server.log.2")).toBe(false);
      }),
    ),
  );
  it.live("never follows a linked folder out of the logs", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, config, enableFiles, disable } = yield* cleanupFixture();
        disable();
        enableFiles();
        const outside = yield* fs.makeTempDirectoryScoped({ prefix: "outside-logs-" });
        yield* fs.makeDirectory(config.logsDir, { recursive: true });
        yield* fs.symlink(outside, `${config.logsDir}/elsewhere`);
        for (const file of [`${outside}/other.log.1`, `${config.logsDir}/server.log.1`]) {
          yield* fs.writeFileString(file, "log");
          yield* fs.utimes(file, 1, 1);
        }
        yield* service.runNow;
        expect(yield* fs.exists(`${config.logsDir}/server.log.1`)).toBe(false);
        expect(yield* fs.exists(`${outside}/other.log.1`)).toBe(true);
      }),
    ),
  );
  it.live(
    "prunes 30-day and deleted-thread instruction footprints while skipping dangling symlinks",
    () =>
      runCleanupTest(
        Effect.gen(function* () {
          const { service, fs, config, enableFiles, disable, setDeletedThreads } =
            yield* cleanupFixture();
          disable();
          enableFiles();

          const footprintsRoot = config.stateDir + "/instruction-footprints";
          const expiredDir = footprintsRoot + "/active-expired-hash";
          const freshDir = footprintsRoot + "/active-fresh-hash";
          const { createHash } = yield* Effect.promise(() => import("node:crypto"));
          const deletedThreadId = ThreadId.make("thread-deleted-fp");
          const deletedDir =
            footprintsRoot + "/" + createHash("sha256").update(deletedThreadId).digest("hex");
          yield* fs.makeDirectory(expiredDir, { recursive: true });
          yield* fs.makeDirectory(freshDir, { recursive: true });
          yield* fs.makeDirectory(deletedDir, { recursive: true });
          yield* fs.symlink(footprintsRoot + "/missing-target", footprintsRoot + "/dangling-link");
          yield* fs.writeFileString(expiredDir + "/old.json", "{}");
          yield* fs.utimes(expiredDir + "/old.json", 1, 1);
          yield* fs.writeFileString(freshDir + "/fresh.json", "{}");
          yield* fs.writeFileString(deletedDir + "/fresh.json", "{}");
          setDeletedThreads([shell({ id: deletedThreadId, deletedAt: at(-1 * DAY_MS) })]);

          yield* service.runNow;
          expect(yield* fs.exists(expiredDir + "/old.json")).toBe(false);
          expect(yield* fs.exists(expiredDir)).toBe(true);
          expect(yield* fs.exists(deletedDir)).toBe(false);
          expect(yield* fs.exists(freshDir + "/fresh.json")).toBe(true);
        }),
      ),
  );
  it.live("delegates provider log pruning to ProviderEventLoggers during log cleanup", () =>
    runCleanupTest(
      Effect.gen(function* () {
        let pruneCalls = 0;
        const { service, fs, config, enableFiles, disable } = yield* cleanupFixture().pipe(
          Effect.provideService(ProviderEventLoggers.ProviderEventLoggers, {
            native: undefined,
            canonical: undefined,
            pruneExpired: () =>
              Effect.sync(() => {
                pruneCalls++;
                return { files: 2, bytes: 120 };
              }),
          }),
        );
        disable();
        enableFiles();
        yield* fs.makeDirectory(config.logsDir + "/provider", { recursive: true });
        const providerRotated = config.logsDir + "/provider/events.thread-1.log.1";
        yield* fs.writeFileString(providerRotated, "provider-log");
        yield* fs.utimes(providerRotated, 1, 1);

        const report = yield* service.runNow;
        expect(pruneCalls).toBe(1);
        expect(report.entries.filter((entry) => entry.kind === "logs")).toMatchObject([
          { outcome: "removed", files: 2, bytes: 120 },
        ]);
        expect(yield* fs.exists(providerRotated)).toBe(true);
      }),
    ),
  );
  it.live("runs provider log pruning even when generic log scan fails on a dangling symlink", () =>
    runCleanupTest(
      Effect.gen(function* () {
        let pruneCalls = 0;
        const { service, fs, config, enableFiles, disable } = yield* cleanupFixture().pipe(
          Effect.provideService(ProviderEventLoggers.ProviderEventLoggers, {
            native: undefined,
            canonical: undefined,
            pruneExpired: () =>
              Effect.sync(() => {
                pruneCalls++;
                return {
                  files: 1,
                  bytes: 64,
                  error: "Provider log retention failed (EACCES)",
                };
              }),
          }),
        );
        disable();
        enableFiles();
        yield* fs.makeDirectory(config.logsDir + "/provider", { recursive: true });
        yield* fs.symlink(config.logsDir + "/missing-target", config.logsDir + "/dangling.log");

        const report = yield* service.runNow;
        expect(pruneCalls).toBe(1);
        const logEntry = report.entries.find((entry) => entry.kind === "logs");
        expect(logEntry).toMatchObject({ outcome: "failed", files: 1, bytes: 64 });
        expect(logEntry?.reason).toContain("Provider log retention failed (EACCES)");
        expect(logEntry?.reason).toContain(";");
      }),
    ),
  );
  it.live("surfaces provider log pruning errors and skips symlinked logs or provider folders", () =>
    runCleanupTest(
      Effect.gen(function* () {
        let pruneCalls = 0;
        const { service, fs, config, enableFiles, disable } = yield* cleanupFixture().pipe(
          Effect.provideService(ProviderEventLoggers.ProviderEventLoggers, {
            native: undefined,
            canonical: undefined,
            pruneExpired: () =>
              Effect.sync(() => {
                pruneCalls++;
                return { files: 1, bytes: 42, error: "Provider log retention failed (EACCES)" };
              }),
          }),
        );
        disable();
        enableFiles();
        yield* fs.makeDirectory(config.logsDir + "/provider", { recursive: true });

        const failedReport = yield* service.runNow;
        expect(pruneCalls).toBe(1);
        expect(failedReport.entries.filter((entry) => entry.kind === "logs")).toMatchObject([
          {
            outcome: "failed",
            reason: "Provider log retention failed (EACCES)",
            files: 1,
            bytes: 42,
          },
        ]);

        const external = yield* fs.makeTempDirectoryScoped({ prefix: "linked-provider-logs-" });
        yield* fs.remove(config.logsDir + "/provider", { recursive: true, force: true });
        yield* fs.symlink(external, config.logsDir + "/provider");
        const skippedProviderReport = yield* service.runNow;
        expect(pruneCalls).toBe(1);
        expect(
          skippedProviderReport.entries.filter((entry) => entry.kind === "logs"),
        ).toMatchObject([{ outcome: "kept" }]);

        yield* fs.makeDirectory(external + "/provider", { recursive: true });
        yield* fs.remove(config.logsDir, { recursive: true, force: true });
        yield* fs.symlink(external, config.logsDir);
        const skippedLogsReport = yield* service.runNow;
        expect(pruneCalls).toBe(1);
        expect(skippedLogsReport.entries.filter((entry) => entry.kind === "logs")).toMatchObject([
          { outcome: "kept" },
        ]);
      }),
    ),
  );
  it.live.each([
    { linked: "home", outcome: "removed", reason: "Removed 1 rotated logs" },
    { linked: "logs folder", outcome: "kept", reason: "No expired files" },
  ] as const)(
    "rotated logs behind a symlinked $linked are $outcome",
    ({ linked, outcome, reason }) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const config = yield* ServerConfig.ServerConfig;
          const disk = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
          yield* fs.makeDirectory(`${disk}/real/logs`, { recursive: true });
          if (linked === "home") {
            yield* fs.symlink(`${disk}/real`, `${disk}/home`);
          } else {
            yield* fs.makeDirectory(`${disk}/home`);
            yield* fs.symlink(`${disk}/real/logs`, `${disk}/home/logs`);
          }
          yield* fs.writeFileString(`${disk}/real/logs/server.log.1`, "log");
          yield* fs.utimes(`${disk}/real/logs/server.log.1`, 1, 1);
          const { service, enableFiles, disable } = yield* cleanupFixture().pipe(
            Effect.provideService(ServerConfig.ServerConfig, {
              ...config,
              logsDir: `${disk}/home/logs`,
            }),
          );
          disable();
          enableFiles();
          const report = yield* service.runNow;
          expect(report.entries.filter((entry) => entry.kind === "logs")).toMatchObject([
            { outcome, reason },
          ]);
          expect(yield* fs.exists(`${disk}/real/logs/server.log.1`)).toBe(outcome === "kept");
        }),
      ),
  );
  it.live("reports git failures without aborting the remaining categories", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, marker, enableFiles } = yield* cleanupFixture();
        enableFiles();
        yield* fs.writeFileString(marker.replace("weave-created", "index.lock"), "");
        const report = yield* service.runNow;
        expect(report.entries[0]).toMatchObject({ outcome: "failed" });
        expect(report.entries[0]?.reason).toContain("Git index is locked");
        expect(report.entries.map((entry) => entry.kind)).toEqual([
          "worktree",
          "browser-artifacts",
          "logs",
        ]);
      }),
    ),
  );
});

describe("settled worktree rechecks", () => {
  it.effect.each(["autoResumeLimitedThreads", "snoozeLimitedThreads", "unreadable"] as const)(
    "keeps a usage-limited checkout when a profile's settings change to %s during measurement",
    (preference) =>
      runCleanupTest(
        Effect.gen(function* () {
          yield* TestClock.setTime(NOW_MS);
          const fixture = yield* pausedMeasurementFixture();
          fixture.setSettings({ autoResumeLimitedThreads: false, snoozeLimitedThreads: false });
          fixture.setThreads([
            shell({
              branch: "feature",
              worktreePath: fixture.worktree,
              status: "failed",
              latestRunId: RunId.make("limited-run"),
              lastErrorClass: "usage_limit",
              usageLimitResetAt: DateTime.formatIso(at(DAY_MS)),
            }),
          ]);
          const run = yield* fixture.service.runNow.pipe(Effect.forkChild);
          yield* Deferred.await(fixture.measuring);
          if (preference === "unreadable") fixture.setUnreadable();
          else fixture.setSettings({ [preference]: true });
          yield* Deferred.succeed(fixture.resume, undefined);
          const report = yield* Fiber.join(run);
          expect(report.entries[0]).toMatchObject({
            outcome: "kept",
            reason: "Settings changed since check",
          });
          expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
        }),
      ),
  );
  it.effect.each([{ settledAt: null }, { settledAt: at(DAY_MS) }])(
    "keeps a checkout changed during measurement (%j)",
    (change) =>
      runCleanupTest(
        Effect.gen(function* () {
          yield* TestClock.setTime(NOW_MS);
          const fixture = yield* pausedMeasurementFixture();
          const thread = shell({
            branch: "feature",
            worktreePath: fixture.worktree,
          });
          fixture.setThreads([thread]);
          const run = yield* fixture.service.runNow.pipe(Effect.forkChild);
          yield* Deferred.await(fixture.measuring);
          fixture.setThreads([{ ...thread, ...change }]);
          yield* Deferred.succeed(fixture.resume, undefined);
          const report = yield* Fiber.join(run);
          expect(report.entries[0]?.reason).toBe(
            "Thread activity or shared worktree changed since check",
          );
          expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
        }),
      ),
  );
});

it.effect("keeps saved usage data when removing a settled checkout", () =>
  runCleanupTest(
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const fixture = yield* cleanupFixture();
      yield* fixture.fs.makeDirectory(fixture.config.stateDir, { recursive: true });
      const cachePath = `${fixture.config.stateDir}/${SCAN_CACHE_FILE_NAME}`;
      const savedUsage = JSON.stringify({ tokens: 12345, cost: 1.25 });
      yield* fixture.fs.writeFileString(cachePath, savedUsage);
      expect((yield* fixture.service.runNow).counts.removed).toBe(1);
      expect(yield* fixture.fs.readFileString(cachePath)).toBe(savedUsage);
    }),
  ),
);

type CleanupFixture = Effect.Success<ReturnType<typeof cleanupFixture>>;

const isAside = (target: string) => /\.weave-deleting-\w+$/.test(target);
/** Where a worktree was set aside, or undefined. */
const findAside = ({ fs, worktree }: Pick<CleanupFixture, "fs" | "worktree">) => {
  const parent = worktree.slice(0, worktree.lastIndexOf("/"));
  return fs.readDirectory(parent).pipe(
    Effect.map((names) => names.find(isAside)),
    Effect.map((name) => (name === undefined ? undefined : `${parent}/${name}`)),
  );
};

const commitFile = Effect.fnUntraced(function* (
  { fs, command }: Pick<CleanupFixture, "fs" | "command">,
  cwd: string,
  file: string,
  content: string,
) {
  yield* fs.writeFileString(`${cwd}/${file}`, content);
  yield* command(cwd, ["add", "--", file]);
  yield* command(cwd, ["commit", "-m", `${file} ${content.length}`]);
});
const TWENTY_LINES = Array.from({ length: 20 }, (_, index) => `line ${index}\n`).join("");
// Main moves on first, so the same change gets other line numbers and blob ids there.
const divergedBranch = Effect.fnUntraced(function* (fixture: CleanupFixture) {
  const { repo, worktree } = fixture;
  yield* commitFile(fixture, repo, "shared.txt", TWENTY_LINES);
  yield* fixture.command(worktree, ["reset", "--hard", "main"]);
  yield* commitFile(fixture, repo, "shared.txt", `first\n${TWENTY_LINES}`);
  yield* commitFile(fixture, worktree, "shared.txt", TWENTY_LINES.replace("line 15", "changed 15"));
  yield* commitFile(fixture, worktree, "second.txt", "if ready:\n    go()\n");
});
const pushMain = (fixture: CleanupFixture) =>
  fixture.command(fixture.repo, ["push", "origin", "main"]);

describe("merged work", () => {
  it.live.each([
    [
      "its commits are in the default branch",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* commitFile(fixture, fixture.worktree, "a.txt", "a\n");
        yield* fixture.command(fixture.worktree, ["push", "origin", "HEAD:main"]);
      }),
    ],
    [
      "it was squashed into one commit",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* divergedBranch(fixture);
        yield* fixture.command(fixture.repo, ["merge", "--squash", "feature"]);
        yield* fixture.command(fixture.repo, ["commit", "-m", "squashed"]);
        yield* pushMain(fixture);
      }),
    ],
    [
      "each commit has the same change there",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* divergedBranch(fixture);
        yield* fixture.command(fixture.repo, ["cherry-pick", "main..feature"]);
        yield* pushMain(fixture);
      }),
    ],
    [
      "a merge commit adds nothing the default branch lacks",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* commitFile(fixture, fixture.worktree, "a.txt", "a\n");
        yield* commitFile(fixture, fixture.repo, "b.txt", "b\n");
        yield* fixture.command(fixture.worktree, ["merge", "--no-edit", "main"]);
        yield* fixture.command(fixture.repo, ["cherry-pick", "feature^1"]);
        yield* pushMain(fixture);
      }),
    ],
    [
      "a detached HEAD and the branch are both merged",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* commitFile(fixture, fixture.repo, "a.txt", "a\n");
        yield* pushMain(fixture);
        yield* fixture.command(fixture.worktree, ["checkout", "--detach", "main"]);
      }),
    ],
  ] as const)("deletes a worktree when %s", ([, prepare]) =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        yield* prepare(fixture);
        const branch = (yield* fixture.command(fixture.repo, ["rev-parse", "feature"])).stdout;
        const report = yield* fixture.service.runNow;
        expect(report.entries[0]).toMatchObject({
          outcome: "removed",
          reason: expect.stringContaining("merged into the default branch"),
        });
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(false);
        expect((yield* fixture.command(fixture.repo, ["rev-parse", "feature"])).stdout).toBe(
          branch,
        );
      }),
    ),
  );

  it.live.each([
    [
      "an unmerged commit",
      (fixture: CleanupFixture) => commitFile(fixture, fixture.worktree, "a.txt", "a\n"),
      "isn't merged",
    ],
    [
      "an unmerged commit that was pushed",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* commitFile(fixture, fixture.worktree, "a.txt", "a\n");
        yield* fixture.command(fixture.worktree, ["push", "origin", "feature"]);
      }),
      "isn't merged",
    ],
    [
      "one of two commits still unmerged",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* divergedBranch(fixture);
        yield* fixture.command(fixture.repo, ["cherry-pick", "feature~1"]);
        yield* pushMain(fixture);
      }),
      "isn't merged",
    ],
    [
      "a change that was merged with other indentation",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* commitFile(fixture, fixture.worktree, "a.py", "if ready:\n    go()\n");
        yield* commitFile(fixture, fixture.repo, "a.py", "if ready:\n  go()\n");
        yield* pushMain(fixture);
      }),
      "isn't merged",
    ],
    [
      "the same change merged into another, identical block",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        const block = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";
        const changed = block.replace("four", "FOUR");
        yield* commitFile(fixture, fixture.repo, "blocks.txt", block.repeat(4));
        yield* fixture.command(fixture.worktree, ["reset", "--hard", "main"]);
        yield* commitFile(
          fixture,
          fixture.worktree,
          "blocks.txt",
          block + changed + block.repeat(2),
        );
        yield* commitFile(fixture, fixture.repo, "blocks.txt", block.repeat(2) + changed + block);
        yield* pushMain(fixture);
      }),
      "isn't merged",
    ],
    [
      "a merged pull request whose result the default branch lacks",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* commitFile(fixture, fixture.worktree, "a.txt", "a\n");
        yield* fixture.setMergedPullRequest();
      }),
      "isn't merged",
    ],
    [
      "squashed work that the default branch changed again",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* divergedBranch(fixture);
        yield* fixture.command(fixture.repo, ["merge", "--squash", "feature"]);
        yield* fixture.command(fixture.repo, ["commit", "-m", "squashed"]);
        yield* commitFile(fixture, fixture.repo, "second.txt", "if done:\n    stop()\n");
        yield* pushMain(fixture);
      }),
      "isn't merged",
    ],
    [
      "commits that cancel each other out",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* commitFile(fixture, fixture.worktree, "tracked.txt", "tried\n");
        yield* commitFile(fixture, fixture.worktree, "tracked.txt", "original\n");
        yield* commitFile(fixture, fixture.repo, "other.txt", "other\n");
        yield* pushMain(fixture);
      }),
      "isn't merged",
    ],
    [
      "a merge driver that would drop its changes",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        const { repo, worktree, command } = fixture;
        yield* commitFile(fixture, repo, ".gitattributes", "tracked.txt merge=ours\n");
        yield* command(worktree, ["reset", "--hard", "main"]);
        yield* command(repo, ["config", "merge.ours.driver", "true"]);
        yield* commitFile(fixture, worktree, "tracked.txt", "branch\n");
        yield* commitFile(fixture, repo, "tracked.txt", "main\n");
        yield* pushMain(fixture);
      }),
      "isn't merged",
    ],
    [
      "a commit after its pull request was merged",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* commitFile(fixture, fixture.worktree, "a.txt", "a\n");
        yield* fixture.setMergedPullRequest();
        yield* commitFile(fixture, fixture.worktree, "b.txt", "b\n");
      }),
      "isn't merged",
    ],
    [
      "a merged detached HEAD but an unmerged branch",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* commitFile(fixture, fixture.worktree, "a.txt", "a\n");
        yield* fixture.command(fixture.worktree, ["checkout", "--detach", "main"]);
      }),
      "isn't merged",
    ],
    [
      "a detached commit that no branch has",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* fixture.command(fixture.worktree, ["checkout", "--detach"]);
        yield* commitFile(fixture, fixture.worktree, "a.txt", "a\n");
      }),
      "no branch has",
    ],
    [
      "a commit left behind on a detached HEAD",
      Effect.fnUntraced(function* (fixture: CleanupFixture) {
        yield* fixture.command(fixture.worktree, ["checkout", "--detach"]);
        yield* commitFile(fixture, fixture.worktree, "a.txt", "a\n");
        yield* fixture.command(fixture.worktree, ["checkout", "feature"]);
      }),
      "no branch has",
    ],
    [
      "a bisect in progress",
      ({ worktree, command }: CleanupFixture) => command(worktree, ["bisect", "start"]),
      "bisect is in progress",
    ],
    [
      "a branch that no longer exists",
      Effect.fnUntraced(function* ({ worktree, command }: CleanupFixture) {
        yield* command(worktree, ["checkout", "--detach"]);
        yield* command(worktree, ["branch", "-D", "feature"]);
      }),
      "no longer exists",
    ],
    [
      "no remote",
      ({ repo, command }: CleanupFixture) => command(repo, ["remote", "remove", "origin"]),
      "No remote",
    ],
    [
      "a remote that can't be fetched",
      ({ repo, command }: CleanupFixture) =>
        command(repo, ["remote", "set-url", "origin", "/missing-remote"]),
      "Couldn't fetch the default branch from origin",
    ],
  ] as const)("keeps a worktree with %s", ([, prepare, reason]) =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        yield* prepare(fixture);
        const report = yield* fixture.service.runNow;
        expect(report.entries[0]).toMatchObject({
          outcome: "kept",
          reason: expect.stringContaining(reason),
        });
        expect(yield* fixture.fs.exists(`${fixture.worktree}/tracked.txt`)).toBe(true);
      }),
    ),
  );
});

it.live("asks the remote again in each sweep, so rewritten history keeps a worktree", () =>
  runCleanupTest(
    Effect.gen(function* () {
      const fixture = yield* cleanupFixture();
      const { service, fs, repo, worktree, command } = fixture;
      yield* commitFile(fixture, worktree, "a.txt", "a\n");
      yield* command(worktree, ["push", "origin", "HEAD:main"]);
      yield* fs.writeFileString(`${worktree}/notes.txt`, "note\n");
      expect((yield* service.runNow).entries[0]?.reason).toContain("uncommitted changes");
      yield* fs.remove(`${worktree}/notes.txt`);
      // Straight in the remote, as another computer would do it.
      const old = (yield* command(repo, ["rev-parse", "main"])).stdout.trim();
      yield* command(fixture.origin, [
        "-c",
        "safe.bareRepository=all",
        "update-ref",
        "refs/heads/main",
        old,
      ]);
      expect((yield* service.runNow).entries[0]).toMatchObject({
        outcome: "kept",
        reason: "Branch isn't merged into origin/main",
      });
      expect(yield* fs.exists(`${worktree}/a.txt`)).toBe(true);
    }),
  ),
);

describe("the last moment before a deletion", () => {
  it.live.each([
    [
      "an ignored file appears",
      ({ fs, worktree }: CleanupFixture) => fs.writeFileString(`${worktree}/.env`, "KEY=1\n"),
      "Has ignored files (.env)",
    ],
    [
      "a commit arrives",
      (fixture: CleanupFixture) => commitFile(fixture, fixture.worktree, "late.txt", "late\n"),
      "Branch isn't merged into origin/main",
    ],
    [
      "HEAD leaves its branch",
      ({ worktree, command }: CleanupFixture) => command(worktree, ["checkout", "--detach"]),
      "Commit changed since check",
    ],
    [
      "its thread is reopened",
      (fixture: CleanupFixture) =>
        Effect.sync(() =>
          fixture.setThreads([
            shell({ branch: "feature", worktreePath: fixture.worktree, settledAt: null }),
          ]),
        ),
      "Thread activity or shared worktree changed since check",
    ],
    [
      "another thread starts using it",
      (fixture: CleanupFixture) =>
        Effect.sync(() =>
          fixture.setThreads([
            shell({ branch: "feature", worktreePath: fixture.worktree }),
            shell({
              id: ThreadId.make("thread-2"),
              branch: "feature",
              worktreePath: fixture.worktree,
            }),
          ]),
        ),
      "Thread activity or shared worktree changed since check",
    ],
  ] as const)("puts the worktree back when %s", ([, change, reason]) =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        const { service, fs, repo, worktree, command } = fixture;
        fixture.setOnRecorded(change(fixture));
        expect((yield* service.runNow).entries[0]).toMatchObject({ outcome: "kept", reason });
        expect(yield* fs.exists(`${worktree}/tracked.txt`)).toBe(true);
        expect(yield* findAside(fixture)).toBeUndefined();
        // Git still knows the worktree by its own path.
        yield* command(worktree, ["status", "--porcelain"]);
        expect((yield* command(repo, ["worktree", "list", "--porcelain"])).stdout).toContain(
          `worktree ${worktree}\n`,
        );
      }),
    ),
  );

  it.live("leaves both folders when something new is at the old path", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { service, worktree } = yield* cleanupFixture().pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            rename: (from, to) =>
              fs
                .rename(from, to)
                .pipe(
                  Effect.andThen(fs.makeDirectory(from)),
                  Effect.andThen(fs.writeFileString(`${from}/new.txt`, "new\n")),
                ),
          }),
        );
        const report = yield* service.runNow;
        const aside = yield* findAside({ fs, worktree });
        expect(report.entries.find((entry) => entry.path === worktree)).toMatchObject({
          outcome: "kept",
          reason: expect.stringContaining(`the worktree is now at ${aside}`),
        });
        expect(yield* fs.readFileString(`${worktree}/new.txt`)).toBe("new\n");
        expect(yield* fs.exists(`${aside}/tracked.txt`)).toBe(true);
      }),
    ),
  );

  it.live("drops only its own entry from the repository", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, config, repo, worktree, command } = yield* cleanupFixture();
        const unplugged = `${config.worktreesDir}/unplugged`;
        yield* command(repo, ["worktree", "add", "-b", "unplugged", unplugged]);
        yield* fs.rename(unplugged, `${repo}/elsewhere`);
        expect((yield* service.runNow).entries[0]).toMatchObject({ outcome: "removed" });
        const known = (yield* command(repo, ["worktree", "list", "--porcelain"])).stdout;
        expect(known).toContain(unplugged);
        expect(known).not.toContain(worktree);
      }),
    ),
  );
});

describe("the seven days", () => {
  const iso = (offsetMs: number) => DateTime.formatIso(at(offsetMs));
  it.effect.each([
    // The sidebar's time is the last activity, ten days ago; the thread was settled just now.
    ["settled by itself after ten quiet days", iso(-HOUR_MS), null, 0, false],
    ["settled by itself eight days ago", iso(-8 * DAY_MS), null, 8, true],
    ["settled again after it was reopened", iso(-2 * DAY_MS), null, 2, false],
    [
      "settled before this version, which started an hour ago",
      null,
      "2026-06-10 11:00:00",
      0,
      false,
    ],
    [
      "settled before this version, which started eight days ago",
      null,
      "2026-06-02 12:00:00",
      8,
      true,
    ],
    ["settled at a time still to come", iso(3 * DAY_MS), null, 0, false],
  ] as const)("counts a thread %s from then", ([, started, recorded, days, removed]) =>
    runCleanupTest(
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const fixture = yield* cleanupFixture({
          ...DEFAULT_SERVER_SETTINGS.storageCleanup,
          worktreeSettledAfterDays: 7,
        });
        fixture.setThreads([
          shell({
            branch: "feature",
            worktreePath: fixture.worktree,
            settledAt: at(-10 * DAY_MS),
            createdAt: at(-12 * DAY_MS),
            latestRunCompletedAt: at(-10 * DAY_MS),
          }),
        ]);
        fixture.setSettlement("thread-1", { started, updatedAt: iso(-10 * DAY_MS), recorded });
        expect((yield* fixture.service.runNow).entries[0]).toMatchObject(
          removed
            ? {
                outcome: "removed",
                reason: `Settled for ${days} days, merged into the default branch`,
              }
            : { outcome: "kept", reason: `Settled for ${days} of 7 days` },
        );
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(!removed);
      }),
    ),
  );

  it.effect("keeps a worktree when nothing says since when its thread is settled", () =>
    runCleanupTest(
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const fixture = yield* cleanupFixture();
        fixture.setSettlement("thread-1", {
          started: null,
          updatedAt: iso(-10 * DAY_MS),
          recorded: null,
        });
        expect((yield* fixture.service.runNow).entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Unknown since when its thread is settled",
        });
      }),
    ),
  );
});

describe("worktrees that are never deleted", () => {
  it.live.each([
    ["an edited file", "tracked.txt", "edit\n", "uncommitted changes (1 file)"],
    ["a new file", "notes.txt", "new\n", "uncommitted changes (1 file)"],
    [".env", ".env", "KEY=1\n", "ignored files (.env)"],
    ["dist", "dist/out.js", "out\n", "ignored files (dist/)"],
    ["build", "build/out.js", "out\n", "ignored files (build/)"],
    ["a note named like tool output", "notes.tsbuildinfo", "note\n", "(notes.tsbuildinfo)"],
    ["a folder named like a setup marker", ".weave/setup-done/a.txt", "a\n", "(.weave/setup-done)"],
    ["dev data", ".weave/state.sqlite", "data\n", "ignored files (.weave/state.sqlite)"],
  ] as const)("keeps one with %s and names it", ([, file, content, reason]) =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        const target = `${fixture.worktree}/${file}`;
        yield* fixture.fs.makeDirectory(target.slice(0, target.lastIndexOf("/")), {
          recursive: true,
        });
        yield* fixture.fs.writeFileString(target, content);
        // The loosest rules from before must not weaken this.
        fixture.setPolicy("tracked-changes");
        expect((yield* fixture.service.runNow).entries[0]).toMatchObject({
          outcome: "kept",
          reason: expect.stringContaining(reason),
        });
        expect(yield* fixture.fs.readFileString(target)).toBe(content);
      }),
    ),
  );

  it.live("deletes known tool output and setup markers with a worktree", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        const { service, fs, worktree } = fixture;
        yield* fs.makeDirectory(`${worktree}/packages/a`, { recursive: true });
        yield* commitFile(fixture, worktree, "packages/a/index.ts", "a\n");
        yield* fixture.command(worktree, ["push", "origin", "HEAD:main"]);
        for (const file of [
          "node_modules/pkg/index.js",
          "packages/a/node_modules/pkg/index.js",
          ".weave/setup-done",
          "app.tsbuildinfo",
        ]) {
          const target = `${worktree}/${file}`;
          yield* fs.makeDirectory(target.slice(0, target.lastIndexOf("/")), { recursive: true });
          yield* fs.writeFileString(
            target,
            file.endsWith(".tsbuildinfo")
              ? JSON.stringify({
                  version: "7.0.0",
                  fileNames: ["a.ts"],
                  fileInfos: ["1"],
                  root: [1],
                })
              : "output\n",
          );
        }
        expect((yield* service.runNow).entries[0]).toMatchObject({ outcome: "removed" });
      }),
    ),
  );

  it.live.each([
    [
      "a user made",
      ({ fs, marker }: CleanupFixture) => fs.remove(marker),
      "No record that Weavewing made this worktree",
    ],
    [
      "another Weave home made",
      ({ fs, marker }: CleanupFixture) => fs.writeFileString(marker, "/other-home/worktrees\n"),
      "No record that Weavewing made this worktree",
    ],
    [
      "is locked",
      ({ command, repo, worktree }: CleanupFixture) =>
        command(repo, ["worktree", "lock", worktree]),
      "Worktree is locked",
    ],
    [
      "has a submodule",
      Effect.fnUntraced(function* ({ command, worktree, origin }: CleanupFixture) {
        yield* command(worktree, [
          "-c",
          "protocol.file.allow=always",
          "submodule",
          "add",
          origin,
          "module",
        ]);
        yield* command(worktree, ["commit", "-m", "module"]);
        yield* command(worktree, ["push", "origin", "HEAD:main"]);
      }),
      "Has submodules",
    ],
    [
      "has a submodule that was never checked out",
      Effect.fnUntraced(function* ({ fs, command, worktree }: CleanupFixture) {
        const head = (yield* command(worktree, ["rev-parse", "HEAD"])).stdout.trim();
        yield* command(worktree, ["update-index", "--add", "--cacheinfo", `160000,${head},module`]);
        yield* command(worktree, ["commit", "-m", "module"]);
        yield* command(worktree, ["push", "origin", "HEAD:main"]);
        yield* fs.makeDirectory(`${worktree}/module`);
      }),
      "Has submodules (module)",
    ],
    [
      "was replaced with a link",
      Effect.fnUntraced(function* ({ fs, worktree }: CleanupFixture) {
        const elsewhere = yield* fs.makeTempDirectoryScoped({ prefix: "cleanup-elsewhere-" });
        yield* fs.rename(worktree, `${elsewhere}/feature`);
        yield* fs.symlink(`${elsewhere}/feature`, worktree);
      }),
      "Worktree is a symbolic link",
    ],
    [
      "belongs to a repository that was moved",
      Effect.fnUntraced(function* ({ fs, repo, setProjectRoots }: CleanupFixture) {
        yield* fs.rename(repo, `${repo}-moved`);
        yield* Effect.addFinalizer(() => Effect.ignore(fs.rename(`${repo}-moved`, repo)));
        setProjectRoots([`${repo}-moved`]);
      }),
      "Repository or branch changed",
    ],
  ] as const)("keeps one that %s", ([, prepare, reason]) =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        yield* prepare(fixture);
        const report = yield* fixture.service.runNow;
        expect(report.entries.find((entry) => entry.path === fixture.worktree)).toMatchObject({
          outcome: "kept",
          reason: expect.stringContaining(reason),
        });
        expect(yield* fixture.fs.exists(`${fixture.worktree}/tracked.txt`)).toBe(true);
      }),
    ),
  );

  it.live("keeps a folder from before the marker, also when its name fits", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, config, repo, command, setThreads } = yield* cleanupFixture();
        const name = yield* Effect.promise(async () => {
          const { createHash } = await import("node:crypto");
          return createHash("sha256").update(`${repo}/.git\0fix`).digest("hex").slice(0, 16);
        });
        const older = `${config.worktreesDir}/fix-${name}`;
        yield* command(repo, ["worktree", "add", "-b", "fix", older]);
        setThreads([shell({ branch: "fix", worktreePath: older })]);
        expect((yield* service.runNow).entries.find((entry) => entry.path === older)).toMatchObject(
          {
            outcome: "kept",
            reason: expect.stringContaining("made before this version"),
          },
        );
        expect(yield* fs.exists(older)).toBe(true);
      }),
    ),
  );

  // Windows is covered by the rename, which it refuses for a folder in use.
  it.live.each([
    ["works inside it", ["-c", "exec sleep 300"], true],
    ["has a file open there", ["-c", 'exec sleep 300 < "$1"', "sh"], false],
  ] as const)("keeps one while any program %s", ([, args, insideFolder]) =>
    runCleanupTest(
      Effect.gen(function* () {
        if (HostProcess.Platform.defaultValue() === "win32") return;
        const { service, fs, repo, worktree } = yield* cleanupFixture();
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* spawner.spawn(
              ChildProcess.make("sh", [...args, `${worktree}/tracked.txt`], {
                cwd: insideFolder ? worktree : repo,
              }),
            );
            expect((yield* service.runNow).entries[0]).toMatchObject({
              outcome: "kept",
              reason: "A program is running in it or has a file open",
            });
          }),
        );
        expect(yield* fs.exists(`${worktree}/tracked.txt`)).toBe(true);
        expect((yield* service.runNow).entries[0]).toMatchObject({ outcome: "removed" });
      }),
    ),
  );

  it.live("keeps one with another disk mounted inside", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { service, worktree } = yield* cleanupFixture().pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            lstat: (target) =>
              fs
                .lstat(target)
                .pipe(
                  Effect.map((info) =>
                    target.endsWith("/node_modules/mount") ? { ...info, dev: info.dev + 1n } : info,
                  ),
                ),
          }),
        );
        yield* fs.makeDirectory(`${worktree}/node_modules/mount`, { recursive: true });
        expect((yield* service.runNow).entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Another disk is mounted inside",
        });
      }),
    ),
  );

  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "keeps one with a folder of the same disk mounted inside, or when that can't be checked",
    () =>
      runCleanupTest(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          let mounts: string | null = null;
          const { service, worktree } = yield* cleanupFixture().pipe(
            Effect.provideService(FileSystem.FileSystem, {
              ...fs,
              readFileString: (target, encoding) =>
                target !== "/proc/self/mountinfo"
                  ? fs.readFileString(target, encoding)
                  : mounts === null
                    ? fs.readFileString("/missing/mountinfo")
                    : Effect.succeed(mounts),
            }),
          );
          const line = (target: string) =>
            `85 69 8:48 / ${target} rw,relatime shared:1 - ext4 /dev/sdd rw\n`;
          const mountedInside = `${line("/")}${line(`${worktree}/node_modules/my\\040data`)}`;
          // An unreadable list, an empty one, one without the root and one with an unknown line say nothing.
          for (const list of [null, "", line("/home"), `${line("/")}unknown\n`, mountedInside]) {
            mounts = list;
            expect((yield* service.runNow).entries[0]).toMatchObject({
              outcome: "kept",
              reason: "Something is mounted inside, or that can't be checked",
            });
          }
          mounts = `${line("/")}${line(`${worktree}-other`)}`;
          expect((yield* service.runNow).entries[0]).toMatchObject({ outcome: "removed" });
        }),
      ),
  );

  it.live("lists a worktree folder whose disk isn't there and leaves the rest alone", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, setSettings, setThreads } = yield* cleanupFixture();
        setSettings({ worktreesDirectory: "/missing-disk/worktrees" });
        setThreads([
          shell({ branch: "feature", worktreePath: "/missing-disk/worktrees/repo/feature" }),
        ]);
        expect((yield* service.runNow).entries).toMatchObject([
          {
            outcome: "kept",
            path: "/missing-disk/worktrees",
            reason: expect.stringContaining("disk may be disconnected"),
          },
        ]);
      }),
    ),
  );

  it.live("only lists the folder of a deleted thread", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, worktree, setThreads, setStoredWorktreePaths } =
          yield* cleanupFixture();
        const folder = `${worktree.slice(0, -"/feature".length)}/feature`;
        setThreads([]);
        setStoredWorktreePaths([]);
        yield* fs.utimes(folder, 1, 1);
        expect((yield* service.runNow).entries).toMatchObject([
          { outcome: "kept", path: worktree, reason: "No thread uses this worktree" },
        ]);
        expect(yield* fs.exists(worktree)).toBe(true);
      }),
    ),
  );

  // Saved by this computer before: 1 day settled, 7 days quiet, unmerged work and ignored files too.
  it.effect.each([
    ["settled three days ago", 3, false, "Settled for 3 of 7 days"],
    ["quiet and unmerged", 20, true, "isn't merged"],
  ] as const)("under looser saved rules keeps one that is %s", ([, days, commit, reason]) =>
    runCleanupTest(
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const fixture = yield* cleanupFixture();
        fixture.setSettings({
          worktreeCleanup: {
            mode: "custom",
            rules: {
              worktreeKeepWhen: "uncommitted-changes",
              worktreeAfterDays: 7,
              worktreeSettledAfterDays: 1,
              worktreeOnMerge: true,
              worktreeOnDelete: true,
              worktreeUnchanged: true,
            },
          },
        });
        fixture.setThreads([
          shell({
            branch: "feature",
            worktreePath: fixture.worktree,
            settledAt: at(-days * DAY_MS),
          }),
        ]);
        if (commit) yield* commitFile(fixture, fixture.worktree, "a.txt", "a\n");
        expect((yield* fixture.service.runNow).entries[0]).toMatchObject({
          outcome: "kept",
          reason: expect.stringContaining(reason),
        });
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
      }),
    ),
  );

  it.live("leaves a folder whole when Windows refuses to rename it", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const fixture = yield* cleanupFixture().pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            rename: (from) => fs.readFileString(`${from}/missing`).pipe(Effect.asVoid),
          }),
        );
        const [entry] = (yield* fixture.service.runNow).entries;
        expect(entry).toMatchObject({
          outcome: "kept",
          reason: "It can't be moved, so a program may be using it",
        });
        expect(yield* fs.exists(`${fixture.worktree}/tracked.txt`)).toBe(true);
        expect((yield* fixture.command(fixture.worktree, ["status", "--porcelain"])).stdout).toBe(
          "",
        );
      }),
    ),
  );
});

describe("deleted worktree list", () => {
  const databaseFixture = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const fixture = yield* cleanupFixture(undefined, sql);
    yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
      thread_id: "thread-1",
      project_id: "project-1",
      title: "Thread",
      default_provider: "codex",
      runtime_mode: "full-access",
      interaction_mode: "default",
      created_at: DateTime.formatIso(at(0)),
      updated_at: DateTime.formatIso(at(0)),
      archived_at: null,
      deleted_at: null,
      payload_json: JSON.stringify({ settlementStartedAt: DateTime.formatIso(at(0)) }),
    })}`;
    return { ...fixture, sql };
  });
  const listed = (fixture: { readonly service: CleanupFixture["service"] }) =>
    fixture.service.removals.pipe(Stream.runHead, Effect.map(Option.getOrThrow));

  it.live("keeps where the work of each deleted worktree is, across runs", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* databaseFixture;
        const head = (yield* fixture.command(fixture.worktree, [
          "rev-parse",
          "HEAD",
        ])).stdout.trim();
        yield* fixture.service.runNow;
        yield* fixture.service.runNow;
        expect(yield* listed(fixture)).toMatchObject([
          {
            path: fixture.worktree,
            projectPath: fixture.repo,
            threadId: "thread-1",
            branch: "feature",
            commit: head,
            reason: expect.stringContaining("merged into the default branch"),
          },
        ]);
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ),
  );

  it.live("lists a partly deleted worktree with its place until somebody deletes the rest", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        let attempts = 0;
        const fixture = yield* databaseFixture.pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            remove: (target, options) => {
              if (!isAside(target)) return fs.remove(target, options);
              attempts++;
              return fs.readFileString(`${target}/missing`).pipe(Effect.asVoid);
            },
          }),
        );
        const { service, worktree } = fixture;
        const partly = (aside: string | undefined) => ({
          path: worktree,
          outcome: "failed",
          reason: expect.stringContaining(`Partly deleted. The rest is at ${aside}`),
        });
        const first = yield* service.runNow;
        const aside = yield* findAside(fixture);
        expect(first.entries[0]).toMatchObject(partly(aside));
        expect(yield* listed(fixture)).toMatchObject([{ path: worktree, remains: aside }]);
        expect((yield* service.runNow).entries[0]).toMatchObject(partly(aside));
        expect(attempts).toBe(1);
        // The next server could delete it, but leaves it alone.
        const next = yield* fixture.restart;
        expect((yield* next.runNow).entries[0]).toMatchObject(partly(aside));
        expect(yield* fs.exists(`${aside}/tracked.txt`)).toBe(true);
        expect(yield* listed({ service: next })).toMatchObject([
          { remains: aside, remainsChecked: true },
        ]);
        yield* fs.remove(aside!, { recursive: true });
        yield* next.runNow;
        expect(yield* listed({ service: next })).toMatchObject([{ remains: null }]);
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ),
  );

  it.live("deletes nothing that can't be listed", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* databaseFixture;
        yield* fixture.sql`DROP TABLE storage_cleanup_removals`;
        expect((yield* fixture.service.runNow).entries[0]?.outcome).toBe("failed");
        expect(yield* fixture.fs.exists(`${fixture.worktree}/tracked.txt`)).toBe(true);
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ),
  );

  // A defect ends the sweep at once, as a killed server would, and leaves the disk and database.
  it.live.each([
    ["before the move", "folder", 0],
    ["after the move", "folder", 0],
    ["after the move, with something new at the path", "both", 0],
    ["after the move, with another worktree put in its place", "foreign", 0],
    ["after the move, with its .git gone", "unchecked", 1],
    ["while deleting", "rest", 1],
    ["after deleting", "nothing", 1],
  ] as const)("settles a crash %s at the next start", ([moment, left, entries]) =>
    runCleanupTest(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        let crashed = false;
        const crash = Effect.suspend(() => {
          crashed = true;
          return Effect.die(new Error("crash"));
        });
        const fixture = yield* databaseFixture.pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            rename: (from, to) =>
              crashed
                ? fs.rename(from, to)
                : moment === "before the move"
                  ? crash
                  : fs
                      .rename(from, to)
                      .pipe(
                        Effect.andThen(moment.startsWith("after the move") ? crash : Effect.void),
                      ),
            remove: (target, options) =>
              crashed || !isAside(target)
                ? fs.remove(target, options)
                : fs
                    .remove(moment === "while deleting" ? `${target}/tracked.txt` : target, options)
                    .pipe(Effect.andThen(crash)),
          }),
        );
        const { worktree, repo, command } = fixture;
        expect((yield* Effect.exit(fixture.service.runNow))._tag).toBe("Failure");
        if (left === "both") {
          yield* fs.makeDirectory(worktree);
          yield* fs.writeFileString(`${worktree}/new.txt`, "new\n");
        }
        const moved = yield* findAside(fixture);
        if (left === "foreign") {
          yield* fs.rename(moved!, `${repo}/elsewhere`);
          yield* command(repo, ["worktree", "add", "-b", "foreign", moved!]);
        }
        if (left === "unchecked") yield* fs.remove(`${moved}/.git`);
        // Whatever appears in the rest while no server runs has to survive.
        if (left === "rest") yield* fs.writeFileString(`${moved}/mine.txt`, "mine\n");
        // Cleanup is off by now, so this run only settles what was left.
        fixture.disable();
        const service = yield* fixture.restart;
        const report = yield* service.runNow;
        const aside = yield* findAside(fixture);
        expect(yield* listed({ service })).toHaveLength(entries);
        expect(yield* fs.exists(`${worktree}/tracked.txt`)).toBe(left === "folder");
        expect(aside).toBe(left === "folder" || left === "nothing" ? undefined : moved);
        if (left === "folder")
          expect((yield* command(worktree, ["status", "--porcelain"])).stdout).toBe("");
        if (left === "rest") expect(yield* fs.exists(`${aside}/mine.txt`)).toBe(true);
        if (left === "unchecked") expect(yield* fs.exists(`${aside}/tracked.txt`)).toBe(true);
        const reason = {
          folder: null,
          nothing: null,
          both: "something new is at its path",
          foreign: "isn't that worktree",
          unchecked: "wasn't checked",
          rest: "Partly deleted",
        }[left];
        expect(report.entries.filter((entry) => entry.path === worktree)).toMatchObject(
          reason === null ? [] : [{ reason: expect.stringContaining(reason) }],
        );
        if (reason !== null) expect(report.entries[0]?.reason).toContain(aside);
        const states = yield* fixture.sql<{
          state: string;
        }>`SELECT state FROM storage_cleanup_removals`;
        expect(states.map(({ state }) => state)).toEqual(
          {
            folder: [],
            nothing: ["completed"],
            both: ["pending"],
            foreign: ["pending"],
            unchecked: ["interrupted"],
            rest: ["deleting"],
          }[left],
        );
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ),
  );
});

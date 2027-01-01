// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import {
  CheckpointScopeId,
  GitCommandError,
  OrchestrationV2ProviderSessionJson,
} from "@weave/contracts";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type {
  OrchestrationV2ThreadShell,
  ProjectId,
  ServerSettings,
  SharedServerSettings,
  ServerSettingsError,
  TerminalSummary,
  StorageCleanupRemoval,
  StorageCleanupReport,
  StorageCleanupReportEntry,
  ThreadId,
} from "@weave/contracts";
import { resolveWorktreeCleanup, worktreeCleanupDays } from "@weave/shared/projectSettings";
import { resolveWorktreeWeaveHome } from "@weave/shared/devHome";
import { makeDrainableWorker } from "@weave/shared/DrainableWorker";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Layer from "effect/Layer";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import type { PlatformError } from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { parse as parseYaml } from "yaml";

import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import { scratchFolderRoot } from "./project/ManagedProjectFolders.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import { checkpointRefForScopeOrdinal } from "./orchestration-v2/CheckpointService.ts";
import { threadHasQueuedTurnStart } from "./orchestration-v2/ThreadSettlementService.ts";
import { MAX_OVERDUE_ARM_MS } from "./orchestration-v2/UsageLimitRecoveryWorker.ts";
import * as WorktreeBranchSync from "./orchestration-v2/WorktreeBranchSync.ts";
import * as ProcessRunner from "./processRunner.ts";
import { forkParked } from "./serverActivation.ts";
import * as Settings from "./serverSettings.ts";
import {
  INSTRUCTION_FOOTPRINTS_DIR_NAME,
  instructionFootprintThreadDirName,
} from "./threadInsights/InstructionFootprints.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import { isFilesystemRoot, managedWorktreesDirectories } from "./worktreesDirectory.ts";
import * as CheckpointCaptureIndex from "./vcs/checkpointCaptureIndex.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import { isNonRepositoryGitStderr } from "./vcs/GitVcsDriverCore.ts";
import { isLinkedWorktree, WorktreeRemovalOwnership } from "./vcs/worktreeRemoval.ts";
import { withWorkspaceLease } from "./workspace/workspaceLease.ts";
import {
  createdByHome,
  gitCommonDirectory,
  inspectWorktreeWork,
  isMountedInside,
  processWorksInside,
  readGitDirectory,
  registeredWorktree,
} from "./worktreeCleanupChecks.ts";
import * as ProviderEventLoggers from "@weave/provider-core/server/ProviderEventLoggers";
import * as HostProcess from "@weave/shared/HostProcess";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import { isNetworkPath } from "@weave/shared/path";
import { actingFor, theServer } from "./profiles/callerHome.ts";

const decodeCleanupSession = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ProviderSessionJson),
);
// pnpm 11 writes this file as JSON, older versions as YAML.
const decodePnpmModulesManifest = Schema.decodeUnknownEffect(
  Schema.Struct({
    storeDir: Schema.String,
    virtualStoreDir: Schema.optional(Schema.String),
  }),
);

class PnpmModulesManifestParseError extends Schema.TaggedError<PnpmModulesManifestParseError>()(
  "PnpmModulesManifestParseError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not parse the pnpm modules manifest.";
  }
}

class WorktreeDirectoryReadError extends Schema.TaggedError<WorktreeDirectoryReadError>()(
  "WorktreeDirectoryReadError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not read a worktree directory.";
  }
}

const DAY_MS = 86_400_000;
const INSTRUCTION_FOOTPRINTS_RETENTION_DAYS = 30;
// Give settle scripts time to open terminals that protect the worktree.
const SETTLE_SCRIPT_GRACE_MS = 60_000;
// Worktree creation can precede its thread row, including review-guide checkouts.
const ORPHAN_WORKTREE_GRACE_MS = 60 * 60 * 1_000;

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const REPORT_ENTRY_LIMIT = 200;
const partlyDeleted = (aside: string) =>
  `Partly deleted. The rest is at ${aside}. All its work is merged, so you can delete it by hand`;
const REMOVAL_LIST_LIMIT = 1_000;
// Tools make these again. Anything else that Git ignores, such as `.env`, `dist` or `build`, may be
// the only copy.
const TOOL_OUTPUT =
  /(?:^|\/)(?:node_modules|\.turbo|\.astro|\.vite-hooks\/_|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache)\//;
const readCompilerState = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.String,
      fileNames: Schema.Array(Schema.String),
      fileInfos: Schema.Array(Schema.Unknown),
    }),
  ),
);
const SETUP_MARKERS = new Set(["setup-done", "setup-failed"]);
const isGitCommandError = Schema.is(GitCommandError);
const errorCode = (error: PlatformError) =>
  error.cause instanceof Error && "code" in error.cause ? error.cause.code : undefined;

function cleanupFailureReason(error: { readonly message: string }) {
  return isGitCommandError(error)
    ? `${error.command}: ${error.detail.split(/\r?\n/)[0]}${error.reason ? ` (${error.reason})` : ""}`
    : (error.message.split(/\r?\n/)[0] ?? error.message);
}

const cleanupDays = (settings: SharedServerSettings, projectId: ProjectId | null) =>
  worktreeCleanupDays(resolveWorktreeCleanup(settings, projectId));

const anyWorktreeCleanup = (settings: SharedServerSettings) =>
  cleanupDays(settings, null) !== null ||
  Object.keys(settings.projectSettingsOverrides).some(
    (projectId) => cleanupDays(settings, projectId as ProjectId) !== null,
  );

function sameProjectWorktreePolicies(
  left: SharedServerSettings,
  right: SharedServerSettings,
): boolean {
  return [
    ...new Set([
      ...Object.keys(left.projectSettingsOverrides),
      ...Object.keys(right.projectSettingsOverrides),
    ]),
  ].every((projectId) =>
    Equal.equals(
      left.projectSettingsOverrides[projectId as ProjectId]?.worktreeCleanup,
      right.projectSettingsOverrides[projectId as ProjectId]?.worktreeCleanup,
    ),
  );
}

type LimitRecoverySettings = Pick<
  ServerSettings,
  "autoResumeLimitedThreads" | "snoozeLimitedThreads"
>;

export function storageCleanupThreadIdle(
  thread: OrchestrationV2ThreadShell,
  now: number,
  settings: LimitRecoverySettings,
): boolean {
  return thread.worktreePath !== null && threadIdle(thread, now, settings);
}

function threadIdle(
  thread: OrchestrationV2ThreadShell,
  now: number,
  settings: LimitRecoverySettings,
): boolean {
  return (
    thread.activeRunId === null &&
    (thread.status === "idle" ||
      thread.status === "completed" ||
      thread.status === "interrupted" ||
      thread.status === "failed" ||
      thread.status === "cancelled" ||
      thread.status === "rolled_back") &&
    (thread.pendingBackgroundTasks?.length ?? 0) === 0 &&
    thread.pendingRuntimeRequest === null &&
    !threadHasQueuedTurnStart(thread, now) &&
    !heldForLimitRecovery(thread, now, settings)
  );
}

// A run held for its usage-limit reset has its work still ahead of it, and a
// fresh worktree would otherwise look unchanged and be removed before it runs.
function heldForLimitRecovery(
  thread: OrchestrationV2ThreadShell,
  now: number,
  settings: LimitRecoverySettings,
): boolean {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled"
  )
    return false;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  const recovery = thread.limitRecovery;
  if (recovery?.runId === thread.latestRunId && recovery.resetAt === thread.usageLimitResetAt)
    // An auto-resume holds until its continuation replaces the failed run.
    return recovery.autoResume || (recovery.snooze === true && resetMs > now);
  // The recovery worker arms this failure on a later tick; hold it until then.
  // Like the worker, skip a reset that had already passed when the run ended
  // or that is too overdue to arm.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt) ||
    now - resetMs > MAX_OVERDUE_ARM_MS
  )
    return false;
  return settings.autoResumeLimitedThreads || (settings.snoozeLimitedThreads && resetMs > now);
}

/** PR metadata refreshes must not reset the inactivity clock. */
export function storageCleanupActivityAt(thread: OrchestrationV2ThreadShell): number {
  return Math.max(
    ...[
      thread.createdAt,
      thread.latestUserMessageAt,
      thread.latestRunRequestedAt,
      thread.latestRunStartedAt,
      thread.latestRunCompletedAt,
    ].flatMap((value) => (value == null ? [] : [DateTime.toEpochMillis(value)])),
  );
}

/** Only a complete subagent or side chat chain within this worktree shares ownership. */
function worktreeOwner<T extends Pick<OrchestrationV2ThreadShell, "id" | "lineage">>(
  threads: ReadonlyArray<T>,
) {
  if (threads.length === 1) return threads[0];
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const tops = threads.filter((thread) => !byId.has(thread.lineage.parentThreadId!));
  if (tops.length !== 1) return undefined;
  const owner = tops[0]!;
  for (const thread of threads) {
    let current = thread;
    const seen = new Set<string>();
    while (current.id !== owner.id) {
      if (
        seen.has(current.id) ||
        (current.lineage.relationshipToParent !== "subagent" &&
          current.lineage.sideChat !== true) ||
        current.lineage.rootThreadId !== owner.lineage.rootThreadId
      )
        return undefined;
      seen.add(current.id);
      const parent = byId.get(current.lineage.parentThreadId!);
      if (parent === undefined) return undefined;
      current = parent;
    }
  }
  return owner;
}

function worktreeSettlementChain(
  thread: OrchestrationV2ThreadShell,
  byId: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>,
  now: number,
  settings: LimitRecoverySettings,
) {
  const chain = [thread];
  let current = thread;
  while (current.settledAt === null) {
    if (
      current.lineage.relationshipToParent !== "subagent" ||
      current.settledOverride === "active" ||
      current.pinnedAt != null
    )
      return [];
    const parent = byId.get(current.lineage.parentThreadId!);
    if (
      parent === undefined ||
      chain.some((member) => member.id === parent.id) ||
      parent.projectId !== thread.projectId ||
      parent.lineage.rootThreadId !== thread.lineage.rootThreadId ||
      !threadIdle(parent, now, settings)
    )
      return [];
    chain.push(parent);
    current = parent;
  }
  return chain;
}

export class StorageCleanup extends Context.Service<
  StorageCleanup,
  {
    readonly runNow: Effect.Effect<StorageCleanupReport, ServerSettingsError>;
    readonly latestReport: Effect.Effect<StorageCleanupReport | null>;
    readonly reports: Stream.Stream<StorageCleanupReport | null>;
    /** Worktrees deleted by this and earlier runs, newest first, sent again after each run. */
    readonly removals: Stream.Stream<ReadonlyArray<StorageCleanupRemoval>>;
    readonly drain: Effect.Effect<void>;
  }
>()("weave/storageCleanup") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* Settings.ServerSettingsService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const sql = yield* SqlClient.SqlClient;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const worktreeOwnership = yield* WorktreeRemovalOwnership;
  const gitManager = yield* GitManager.GitManager;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const reconcileBranch = yield* WorktreeBranchSync.makeReconcile;
  const terminals = yield* TerminalManager.TerminalManager;
  const providerEventLoggers = yield* Effect.serviceOption(
    ProviderEventLoggers.ProviderEventLoggers,
  );
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const liveTerminals = new Map<string, Map<string, TerminalSummary>>();
  const orphanSizes = new Map<string, number | null>();
  const noteTerminal = (terminal: TerminalSummary) => {
    const threadTerminals =
      liveTerminals.get(terminal.threadId) ?? new Map<string, TerminalSummary>();
    threadTerminals.set(terminal.terminalId, terminal);
    liveTerminals.set(terminal.threadId, threadTerminals);
  };

  const isWindows = yield* HostProcess.isWindows;
  const pathKey = (target: string) => {
    const resolved = path.resolve(target);
    return isWindows ? resolved.toLowerCase() : resolved;
  };
  const inside = (root: string, target: string) => {
    const relative = path.relative(pathKey(root), pathKey(target));
    return (
      relative !== "" &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  };
  // pnpm imports packages by clone or reflink when its store shares a device
  // with the worktree. Those files have one link but share blocks with the
  // store, so removing them frees almost nothing. A store on another device
  // forces real copies, which still count.
  const sharedPnpmVirtualStore = Effect.fnUntraced(
    function* (root: string) {
      const nodeModules = path.join(root, "node_modules");
      const text = yield* fs.readFileString(path.join(nodeModules, ".modules.yaml"));
      const manifest = yield* decodePnpmModulesManifest(
        yield* Effect.try({
          try: () => parseYaml(text),
          catch: (cause) => new PnpmModulesManifestParseError({ cause }),
        }),
      );
      // An agent can write this manifest, and statting a network path makes
      // Windows sign in to its host with the user's NTLM credentials.
      if (isNetworkPath(manifest.storeDir) || isNetworkPath(manifest.virtualStoreDir ?? "")) {
        return null;
      }
      const virtualStore = path.resolve(nodeModules, manifest.virtualStoreDir ?? ".pnpm");
      const [store, virtual] = yield* Effect.all([
        fs.stat(manifest.storeDir),
        fs.stat(virtualStore),
      ]);
      return store.dev === virtual.dev ? virtualStore : null;
    },
    Effect.orElseSucceed(() => null),
  );

  const measureWorktree = Effect.fn("storageCleanup.measureWorktree")(
    function* (worktreePath: string, inspectRepositories = false) {
      const root = yield* fs.realPath(worktreePath);
      const skipped = yield* sharedPnpmVirtualStore(root);
      const incomplete = { bytes: null, reason: "worktree could not be fully inspected" };
      // Git status omits ignored repositories, and worktree remove deletes them.
      const isNestedRepository = (target: string, names: ReadonlyArray<string>) => {
        if (pathKey(target) === pathKey(root)) return false;
        const markers = new Set(names.map((name) => name.toLowerCase()));
        return (
          markers.has(".git") ||
          (markers.has("head") && markers.has("objects") && markers.has("refs"))
        );
      };
      const device = (yield* fs.lstat(root)).dev;
      const pending = [root];
      let entries = 1;
      let bytes = 0;
      while (pending.length > 0) {
        const inspected = yield* Effect.forEach(
          pending.splice(-8),
          // Untraced: this runs once per entry, and a worktree can hold millions.
          Effect.fnUntraced(function* (target) {
            const empty = { target, bytes: 0, names: [], children: [] };
            const inStore = skipped !== null && (target === skipped || inside(skipped, target));
            if (inStore && !inspectRepositories) return empty;
            const stat = yield* fs.lstat(target);
            if (stat.type === "SymbolicLink") return empty;
            // Deleting would continue into a disk or folder mounted here.
            if (stat.dev !== device) return "mounted" as const;
            // Only folders: a file that is no link is where its checked folder is. Resolving every file
            // took longer than the time limit for 40,000 of them.
            if (stat.type === "Directory" && (yield* fs.realPath(target)) !== target) return null;
            if (stat.type === "Directory") {
              if (!inStore) {
                const names = yield* fs.readDirectory(target);
                return { target, bytes: 0, names, children: names };
              }
              // The store is excluded from reclaimed bytes; only walk its directories.
              const dirents = yield* Effect.tryPromise({
                try: () => NodeFSP.readdir(target, { withFileTypes: true }),
                catch: (cause) => new WorktreeDirectoryReadError({ cause }),
              });
              return {
                target,
                bytes: 0,
                names: dirents.map((entry) => entry.name),
                children: dirents.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
              };
            }
            // Removing a shared hardlink leaves its blocks allocated.
            if (stat.type !== "File" || Option.getOrElse(stat.nlink, () => 1n) !== 1n) return empty;
            const bytes = Option.match(stat.blocks, {
              onNone: () => Number(stat.size),
              onSome: (blocks) => Number(blocks * 512n),
            });
            return { ...empty, bytes };
          }),
          { concurrency: "unbounded" },
        );
        for (const result of inspected) {
          if (result === null) return incomplete;
          if (result === "mounted")
            return { bytes: null, reason: "another disk is mounted inside" };
          if (inspectRepositories && isNestedRepository(result.target, result.names))
            return { bytes: null, reason: "contains a nested Git repository" };
          bytes += result.bytes;
          entries += result.names.length;
          if (entries > 2_000_000) return incomplete;
          for (const name of result.children) {
            const child = path.join(result.target, name);
            if (!inside(root, child)) return incomplete;
            pending.push(child);
          }
        }
      }
      return { bytes, reason: null };
    },
    Effect.timeout("30 seconds"),
    Effect.orElseSucceed(() => ({ bytes: null, reason: "worktree could not be fully inspected" })),
  );

  // Large snapshots take seconds; use the reader worker instead of blocking the event loop.
  const readThreads = Effect.fn("StorageCleanup.readThreads")(function* () {
    const snapshot = yield* projections
      .getShellSnapshot({ withWorktree: true })
      .pipe(NodeSqliteClient.readOnly);
    const projects = yield* projectStore.listShells();
    return { projects, threads: [...snapshot.threads, ...snapshot.archivedThreads] };
  });

  const containsProjectRoot = Effect.fn("StorageCleanup.containsProjectRoot")(function* (
    worktreePaths: ReadonlyArray<string>,
    projects: ReadonlyArray<{ readonly workspaceRoot: string }>,
  ) {
    const contains = (projectPath: string) =>
      worktreePaths.some(
        (worktreePath) =>
          pathKey(projectPath) === pathKey(worktreePath) || inside(worktreePath, projectPath),
      );
    for (const project of projects) {
      const projectPath = path.resolve(project.workspaceRoot);
      if (contains(projectPath)) return true;
      const realPath = yield* fs
        .realPath(projectPath)
        .pipe(Effect.orElseSucceed(() => projectPath));
      if (contains(realPath)) return true;
    }
    return false;
  });

  const reportOrphanWorktrees = Effect.fn("StorageCleanup.reportOrphanWorktrees")(function* (
    roots: ReadonlyArray<string>,
    projects: ReadonlyArray<{ readonly workspaceRoot: string }>,
    entries: StorageCleanupReportEntry[],
    scratchRoot: string | null,
  ) {
    // Xwing owns checkouts a thread has used, even after the thread moved on.
    const rows = yield* sql<{ worktreePath: string }>`
      SELECT json_extract(payload_json, '$.worktreePath') AS "worktreePath"
      FROM orchestration_v2_projection_threads
      WHERE json_extract(payload_json, '$.worktreePath') IS NOT NULL AND deleted_at IS NULL
      UNION
      SELECT checkout_path AS "worktreePath"
      FROM orchestration_v2_projection_development_environment_usage
    `.pipe(NodeSqliteClient.readOnly);
    const referenced = new Set<string>();
    for (const row of rows) {
      const resolved = path.resolve(row.worktreePath);
      referenced.add(pathKey(resolved));
      referenced.add(
        pathKey(yield* fs.realPath(resolved).pipe(Effect.orElseSucceed(() => resolved))),
      );
    }
    const referencedAncestors = new Set<string>();
    for (let ancestor of referenced) {
      while (roots.some((root) => inside(root, ancestor))) {
        ancestor = pathKey(path.dirname(ancestor));
        referencedAncestors.add(ancestor);
      }
    }
    const projectRoots = (yield* Effect.forEach(
      yield* Effect.filter(projects, (project) =>
        fs.exists(path.resolve(project.workspaceRoot)).pipe(Effect.orElseSucceed(() => true)),
      ),
      (project) => {
        const resolved = path.resolve(project.workspaceRoot);
        return fs.realPath(resolved).pipe(
          Effect.orElseSucceed(() => resolved),
          Effect.map((realPath) => [resolved, realPath]),
        );
      },
    )).flat();
    const inProject = (target: string, managedRoot: string) =>
      projectRoots.some(
        (root) =>
          !inside(root, managedRoot) && (pathKey(root) === pathKey(target) || inside(root, target)),
      );
    // The scratch root is itself a project, so its folders skip the project check.
    const directories = Effect.fnUntraced(function* (parent: string, managedRoot: string | null) {
      const skipped = (target: string) => managedRoot !== null && inProject(target, managedRoot);
      if (skipped(parent)) return [];
      const result: string[] = [];
      for (const name of yield* fs.readDirectory(parent).pipe(Effect.orElseSucceed(() => []))) {
        const target = path.join(parent, name);
        if (!inside(parent, target) || skipped(target)) continue;
        const directory = yield* Effect.gen(function* () {
          if (pathKey(yield* fs.realPath(target)) !== pathKey(target)) return false;
          return (yield* fs.stat(target)).type === "Directory";
        }).pipe(Effect.orElseSucceed(() => false));
        if (directory) result.push(target);
      }
      return result;
    });
    // Let the first walk time out and cache unmeasurable folders; later walks share the remaining budget.
    const now = yield* Clock.currentTimeMillis;
    const measurementDeadline = now + 30_000;
    let firstMeasurement = true;
    const reported = new Set<string>();
    const report = Effect.fnUntraced(
      function* (worktreePath: string, scratch = false) {
        const key = pathKey(worktreePath);
        if (
          reported.has(key) ||
          referenced.has(key) ||
          referencedAncestors.has(key) ||
          projectRoots.some((root) => pathKey(root) === key || inside(worktreePath, root))
        )
          return;
        const modified = Option.getOrNull((yield* fs.stat(worktreePath)).mtime);
        if (modified !== null && modified.getTime() > now - ORPHAN_WORKTREE_GRACE_MS) return;
        const gitPath = path.join(worktreePath, ".git");
        const linked = (yield* fs.exists(gitPath)) && (yield* isLinkedWorktree(worktreePath));
        reported.add(key);
        const remaining = measurementDeadline - (yield* Clock.currentTimeMillis);
        if (!orphanSizes.has(key) && (firstMeasurement || remaining > 0)) {
          const measured = yield* measureWorktree(worktreePath).pipe(
            firstMeasurement ? Effect.asSome : Effect.timeoutOption(remaining),
          );
          firstMeasurement = false;
          if (Option.isSome(measured)) orphanSizes.set(key, measured.value.bytes);
        }
        const bytes = orphanSizes.get(key) ?? null;
        entries.push({
          kind: "worktree",
          outcome: "kept",
          reason: linked
            ? "No thread uses this worktree"
            : scratch
              ? "No thread uses this folder"
              : "No thread uses this folder, and it isn't a git worktree",
          path: worktreePath,
          projectPath: null,
          threadId: null,
          threadTitle: null,
          bytes,
          files: null,
        });
      },
      Effect.orElseSucceed(() => undefined),
    );
    // Linked worktrees can sit deeper inside a plain folder, like <repository>/replay/<n>. Ask
    // the projects' Git for them rather than walking folders that may hold large non-git trees.
    let registered: ReadonlyArray<string> | undefined;
    const nestedWorktrees = Effect.fnUntraced(function* (folder: string, managedRoot: string) {
      if (yield* fs.exists(path.join(folder, ".git"))) return [];
      registered ??= (yield* Effect.forEach(new Set(projectRoots), (root) =>
        git.listWorktreePaths(root).pipe(Effect.orElseSucceed((): string[] => [])),
      )).flat();
      // Locked registrations outlive their directory, whose path may since hold something else.
      return yield* Effect.filter(
        registered.filter(
          (worktree) => inside(folder, worktree) && !inProject(worktree, managedRoot),
        ),
        (worktree) =>
          Effect.gen(function* () {
            if (pathKey(yield* fs.realPath(worktree)) !== pathKey(worktree)) return false;
            return yield* isLinkedWorktree(worktree);
          }).pipe(Effect.orElseSucceed(() => false)),
      );
    });
    for (const root of roots) {
      // Worktrees can be <root>/<repository>/<branch> or explicitly <root>/<name>.
      for (const projectDirectory of yield* directories(root, root)) {
        yield* Effect.gen(function* () {
          if (referenced.has(pathKey(projectDirectory))) return;
          const gitPath = path.join(projectDirectory, ".git");
          if (yield* fs.exists(gitPath)) {
            if (yield* isLinkedWorktree(projectDirectory)) yield* report(projectDirectory);
            return;
          }
          for (const worktreePath of yield* directories(projectDirectory, root)) {
            const nested = yield* nestedWorktrees(worktreePath, root);
            for (const target of nested.length > 0 ? nested : [worktreePath]) yield* report(target);
          }
        }).pipe(Effect.orElseSucceed(() => undefined));
      }
    }
    if (scratchRoot !== null)
      for (const folder of yield* directories(scratchRoot, null)) yield* report(folder, true);
    for (const key of orphanSizes.keys()) {
      if (!reported.has(key)) orphanSizes.delete(key);
    }
  });

  // Use two small Git reads: statusDetailsLocal also diffs and counts for every worktree.
  const branchChanged = Effect.fn("StorageCleanup.branchChanged")(function* (
    cwd: string,
    branch: string | null,
  ) {
    const failure = (detail: string) =>
      new GitCommandError({
        operation: "StorageCleanup.branchChanged",
        command: "git",
        cwd,
        detail,
      });
    // Return null for missing/non-repository cwd; force untranslated git diagnostics for matching.
    const read = Effect.fnUntraced(function* (args: string[], allowedExitCode?: number) {
      const result = yield* git
        .execute({
          operation: "StorageCleanup.branchChanged",
          cwd,
          args,
          env: { LC_ALL: "C" },
          allowNonZeroExit: true,
        })
        .pipe(
          Effect.catch((error) =>
            Effect.flatMap(fs.exists(cwd), (exists) =>
              exists ? Effect.fail(error) : Effect.succeed(null),
            ),
          ),
        );
      if (result === null) return null;
      if (result.exitCode === 0 || result.exitCode === allowedExitCode) return result;
      if (isNonRepositoryGitStderr(result.stderr)) return null;
      return yield* failure(
        result.stderr.trim().split(/\r?\n/)[0]?.slice(0, 1000) || "command failed",
      );
    });
    const index = yield* read(["rev-parse", "--git-path", "index"]);
    if (index === null) return true;
    if (yield* fs.exists(`${path.resolve(cwd, index.stdout.trim())}.lock`))
      return yield* failure(
        "Git index is locked. Status will resume when the index lock is removed.",
      );
    // Detached HEAD exits 1; full refs avoid shortening when a tag shares the branch name.
    const head = yield* read(["symbolic-ref", "--quiet", "HEAD"], 1);
    if (head === null) return true;
    const ref = head.exitCode === 0 ? head.stdout.trim() : "";
    const name = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length).trim() : null;
    // A detached HEAD left no branch to follow; the merge check covers its commit.
    return name !== null && name !== branch;
  });

  // Nothing watches an idle worktree, so its threads still record the branch it left.
  // Record the checked-out one so the next sweep can apply the rules to it.
  const followBranch = Effect.fn("StorageCleanup.followBranch")(
    function* (worktreePath: string) {
      const cwd = yield* fs.realPath(worktreePath);
      yield* reconcileBranch({ cwd, refName: yield* gitWorkflow.currentBranch(cwd) });
    },
    (effect, worktreePath) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to reconcile worktree branch", { cwd: worktreePath, cause }),
        ),
      ),
  );

  // Git status and non-forced worktree removal both skip assume-unchanged and skip-worktree files.
  const hiddenTrackedChange = Effect.fn("StorageCleanup.hiddenTrackedChange")(function* (
    cwd: string,
  ) {
    const inspect = (args: string[], stdin?: string) =>
      git.execute({
        operation: "StorageCleanup.hiddenTrackedChanges",
        cwd,
        args,
        ...(stdin === undefined ? {} : { stdin }),
        maxOutputBytes: 1024 * 1024,
      });
    const sparse = yield* inspect([
      "config",
      "--type=bool",
      "--default=false",
      "core.sparseCheckout",
    ]);
    // Sparse checkouts flag every file outside the cone; Git 2.37+ unflags those it finds on disk.
    const hiddenTag = sparse.stdout.trim() === "true" ? /^[a-z]$/ : /^(?:S|[a-z])$/;
    const flagged: Array<{ readonly mode: string; readonly id: string; readonly file: string }> =
      [];
    let overflow = false;
    let submodule: string | undefined;
    yield* git.execute({
      operation: "StorageCleanup.hiddenTrackedChanges",
      cwd,
      args: ["-c", "core.quotePath=false", "ls-files", "-s", "-v"],
      maxOutputBytes: 64 * 1024,
      appendTruncationMarker: true,
      keepLineCallbacksAfterTruncation: true,
      progress: {
        onStdoutLine: (line) =>
          Effect.sync(() => {
            const match = /^(\S) (\d+) ([0-9a-f]+) \d\t(.*)$/s.exec(line);
            if (match?.[2] === "160000") submodule ??= match[4]!;
            if (match === null || !hiddenTag.test(match[1]!)) return;
            if (flagged.length < 10_000)
              flagged.push({ mode: match[2]!, id: match[3]!, file: match[4]! });
            else overflow = true;
          }),
      },
    });
    if (submodule !== undefined) return `has submodules (${submodule})`;
    if (overflow) return "hidden tracked files exceed the inspection limit";
    const reason = (file: string) => `has uncommitted changes hidden from git status (${file})`;
    // Quoted names (control characters, quotes, backslashes) and names that are not valid UTF-8
    // decode to text that is not the path on disk.
    const unreadable = flagged.find(({ file }) => file.startsWith('"') || file.includes("\uFFFD"));
    if (unreadable !== undefined) return reason(unreadable.file);
    const onDisk = yield* Effect.forEach(
      flagged,
      (entry) => {
        const file = path.join(cwd, entry.file);
        return fs.readLink(file).pipe(
          Effect.map((target) => ({ ...entry, type: "SymbolicLink", target })),
          Effect.catchIf(
            (error) => errorCode(error) === "EINVAL",
            () => fs.stat(file).pipe(Effect.map((info) => ({ ...entry, type: info.type }))),
          ),
          Effect.catchIf(
            (error) => errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR",
            () => Effect.succeed(null),
          ),
        );
      },
      { concurrency: 16 },
    );
    const files: Array<{ readonly id: string; readonly file: string }> = [];
    // Without core.symlinks a tracked link is a regular file holding its target, compared unfiltered.
    const linkFiles: typeof files = [];
    for (const entry of onDisk) {
      if (entry === null) continue;
      if (entry.type === "File") (entry.mode === "120000" ? linkFiles : files).push(entry);
      else if (!("target" in entry) || entry.mode !== "120000") return reason(entry.file);
      // Hashing a link's path would hash the file it points to.
      else if (
        (yield* inspect(["hash-object", "--stdin"], entry.target)).stdout.trim() !== entry.id
      )
        return reason(entry.file);
    }
    const hashPaths = (entries: ReadonlyArray<{ readonly file: string }>, flags: string[]) =>
      entries.length === 0
        ? Effect.succeed([])
        : inspect(
            ["hash-object", ...flags, "--stdin-paths"],
            entries.map(({ file }) => `${file}\n`).join(""),
          ).pipe(Effect.map((result) => result.stdout.split("\n")));
    const worktreeIds = yield* hashPaths(files, []);
    const linkIds = yield* hashPaths(linkFiles, ["--no-filters"]);
    const changed =
      files.find(({ id }, i) => worktreeIds[i] !== id) ??
      linkFiles.find(({ id }, i) => linkIds[i] !== id);
    return changed === undefined ? null : reason(changed.file);
  });

  const localChangesReason = Effect.fn("StorageCleanup.localChangesReason")(function* (
    cwd: string,
  ) {
    const status = yield* git.execute({
      operation: "StorageCleanup.localChanges",
      cwd,
      args: ["status", "--porcelain=v1", "-z", "--ignore-submodules=none", "--untracked-files=all"],
      maxOutputBytes: 64 * 1024,
      appendTruncationMarker: true,
    });
    if (status.stdoutTruncated) return "local changes exceed the inspection limit";
    const records = status.stdout.split("\0").filter(Boolean);
    let count = 0;
    for (let i = 0; i < records.length; i++) {
      count++;
      if (/^[RC]|^.[RC]/.test(records[i]!)) i++;
    }
    if (count > 0) return `has uncommitted changes (${count} ${count === 1 ? "file" : "files"})`;
    const hidden = yield* hiddenTrackedChange(cwd);
    if (hidden !== null) return hidden;
    const ignored = yield* git.execute({
      operation: "StorageCleanup.ignoredFiles",
      cwd,
      args: ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"],
      maxOutputBytes: 64 * 1024,
      appendTruncationMarker: true,
    });
    if (ignored.stdoutTruncated) return "ignored files exceed the inspection limit";
    for (const file of ignored.stdout.split("\0")) {
      if (file === "" || TOOL_OUTPUT.test(file)) continue;
      if (file.endsWith(".tsbuildinfo")) {
        const target = path.join(cwd, file);
        // The name alone proves nothing, so the content has to be the compiler's.
        if (
          (yield* fs.lstat(target)).type === "File" &&
          Option.isSome(readCompilerState(yield* fs.readFileString(target)))
        )
          continue;
      }
      if (file === ".weave/") {
        const names = yield* fs.readDirectory(path.join(cwd, file));
        const files = yield* Effect.filter(names, (name) =>
          fs
            .lstat(path.join(cwd, file, name))
            .pipe(Effect.map((info) => info.type === "File" && SETUP_MARKERS.has(name))),
        );
        const unknown = names.find((name) => !files.includes(name));
        if (unknown === undefined) continue;
        return `has ignored files (${file}${unknown})`;
      }
      return `has ignored files (${file})`;
    }
    return null;
  });

  // When a thread was really settled, in epoch milliseconds, or NaN when nothing can tell. A thread
  // without that record counts from the first start with this version, or its last change.
  const settledSince = Effect.fn("StorageCleanup.settledSince")(function* (threadId: ThreadId) {
    const [row] = yield* sql<{
      started: string | null;
      updatedAt: string;
      recorded: string | null;
    }>`
      SELECT json_extract(payload_json, '$.settlementStartedAt') AS started,
        updated_at AS "updatedAt",
        (SELECT created_at FROM effect_sql_migrations WHERE name = 'StorageCleanupRemovals')
          AS recorded
      FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
    `.pipe(NodeSqliteClient.readOnly);
    if (row === undefined) return Number.NaN;
    if (row.started !== null) return Date.parse(row.started);
    // SQLite writes this time in UTC, without saying so.
    return Math.max(
      Date.parse(row.updatedAt),
      Date.parse(`${row.recorded?.replace(" ", "T") ?? ""}Z`),
    );
  });

  // Moves a folder that was set aside back, unless something new is at its path by now.
  const restoreWorktree = Effect.fn("StorageCleanup.restoreWorktree")(function* (
    id: number,
    worktreePath: string,
    aside: string,
  ) {
    if (yield* fs.exists(worktreePath)) return false;
    yield* fs.rename(aside, worktreePath);
    // Git may have noted the other path while the folder was there.
    yield* git
      .execute({
        operation: "StorageCleanup.repairWorktree",
        cwd: worktreePath,
        args: ["worktree", "repair"],
      })
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("could not repair a worktree's path", { worktreePath, cause }),
        ),
      );
    yield* sql`DELETE FROM storage_cleanup_removals WHERE removal_id = ${id}`;
    return true;
  });

  // Settles what a stopped server left halfway. Nothing is deleted here: what is left was checked
  // before the stop at best, so it is only listed.
  const settlePendingRemovals = Effect.fn("StorageCleanup.settlePendingRemovals")(function* (
    roots: ReadonlyArray<string>,
    entries: StorageCleanupReportEntry[],
  ) {
    const rows = yield* sql<{
      id: number;
      state: string;
      path: string;
      aside: string;
      gitDirectory: string;
      projectPath: string;
      threadId: ThreadId;
      threadTitle: string;
    }>`
      SELECT removal_id AS id, state, path, aside_path AS aside, git_directory AS "gitDirectory",
        project_path AS "projectPath", thread_id AS "threadId", thread_title AS "threadTitle"
      FROM storage_cleanup_removals WHERE state != 'completed'
    `;
    for (const { id, state, aside, gitDirectory, ...row } of rows) {
      yield* withWorkspaceLease(
        row.path,
        Effect.gen(function* () {
          // A disconnected disk, or another home's folder in copied data, says nothing yet.
          const parent = yield* fs
            .realPath(path.dirname(row.path))
            .pipe(Effect.orElseSucceed(() => null));
          if (parent === null) return;
          if (!roots.some((root) => inside(root, path.join(parent, path.basename(row.path)))))
            return;
          const list = (outcome: "kept" | "failed", reason: string) =>
            entries.push({ ...row, kind: "worktree", outcome, reason, bytes: null, files: null });
          if (!(yield* fs.exists(aside))) {
            if (state === "deleting" || !(yield* fs.exists(row.path)))
              yield* sql`UPDATE storage_cleanup_removals SET state = 'completed' WHERE removal_id = ${id}`;
            else yield* sql`DELETE FROM storage_cleanup_removals WHERE removal_id = ${id}`;
            return;
          }
          // Deletion starts with .git, so a folder that still has it is whole.
          if (yield* fs.exists(path.join(aside, ".git"))) {
            // Only the worktree that was set aside goes back, not something else put there since.
            const own = yield* Effect.gen(function* () {
              if ((yield* readGitDirectory(git, aside)) !== gitDirectory) return false;
              const registered = pathKey(yield* registeredWorktree(gitDirectory));
              return [row.path, aside].some(
                (known) =>
                  pathKey(known) === registered ||
                  pathKey(path.join(parent, path.basename(known))) === registered,
              );
            }).pipe(Effect.orElseSucceed(() => false));
            if (own && (yield* restoreWorktree(id, row.path, aside))) return;
            list(
              "kept",
              own
                ? `An interrupted cleanup left this worktree at ${aside}, and something new is at its path`
                : `An interrupted cleanup moved this worktree to ${aside}, but the folder there isn't that worktree`,
            );
            return;
          }
          if (state === "deleting") return void list("failed", partlyDeleted(aside));
          yield* sql`UPDATE storage_cleanup_removals SET state = 'interrupted' WHERE removal_id = ${id}`;
          list(
            "failed",
            `Interrupted. The rest is at ${aside} and wasn't checked, so look through it before you delete it`,
          );
        }),
      ).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("could not settle an interrupted cleanup", { path: row.path, cause }),
        ),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
    }
  });

  /** A worktree is the computer's, so it is kept as soon as one profile's thread may go on in it. */
  const cleanupSettings = Effect.gen(function* () {
    const all = (yield* settingsService.settingsOfEveryProfile).map(({ settings }) => settings);
    // What a profile that can't be read has set is unknown, and in doubt nothing is removed.
    const inDoubt = !(yield* settingsService.canReadEveryProfile);
    return {
      ...all[0]!,
      autoResumeLimitedThreads:
        inDoubt || all.some((settings) => settings.autoResumeLimitedThreads),
      snoozeLimitedThreads: inDoubt || all.some((settings) => settings.snoozeLimitedThreads),
    };
  });

  const cleanWorktrees = Effect.fn("StorageCleanup.cleanWorktrees")(function* (
    serverSettings: ServerSettings,
    now: number,
    entries: StorageCleanupReportEntry[],
  ) {
    const roots: Array<string> = [];
    const missingRoots: Array<string> = [];
    // A git worktree's dev home is seeded from real data, so its threads and any
    // copied settings can point at the developer's real worktrees.
    const isWorktreeDevHome =
      (yield* resolveWorktreeWeaveHome(config.baseDir)) === path.resolve(config.baseDir);
    for (const directory of isWorktreeDevHome
      ? [config.worktreesDir]
      : managedWorktreesDirectories(
          serverSettings,
          config.worktreesDir,
          path,
          yield* HostProcess.HomeDirectory,
        )) {
      const root = yield* fs.exists(directory).pipe(
        Effect.flatMap((exists) => (exists ? fs.realPath(directory) : Effect.succeed(null))),
        Effect.orElseSucceed(() => null),
      );
      if (root === null) missingRoots.push(directory);
      else if (!isFilesystemRoot(root, path)) roots.push(root);
    }
    yield* settlePendingRemovals(roots, entries);
    if (!anyWorktreeCleanup(serverSettings)) return;
    const scratchRoot = yield* fs
      .realPath(scratchFolderRoot(config.baseDir, path))
      .pipe(Effect.orElseSucceed(() => null));
    const worktreePathReason = Effect.fn("StorageCleanup.worktreePathReason")(function* (
      worktreePath: string,
    ) {
      // Allow symlinked parents, never a symlinked worktree directory.
      const realPath = yield* fs.realPath(worktreePath);
      const realParent = yield* fs.realPath(path.dirname(worktreePath));
      if (realPath !== path.join(realParent, path.basename(worktreePath)))
        return "worktree is a symbolic link";
      if (!roots.some((root) => inside(root, realPath)))
        return "outside the managed worktree folder";
      // git-annex makes this file a link, which Git can't follow once the folder is set aside.
      const linked = yield* fs.lstat(path.join(worktreePath, ".git")).pipe(
        Effect.map((info) => info.type === "File"),
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
      );
      if (!linked) return "not a linked worktree";
      return null;
    });
    const snapshot = yield* readThreads();
    const threadsById = new Map(snapshot.threads.map((thread) => [thread.id, thread]));
    const defaultBranches = new Map<string, { ref: string } | { keep: string }>();
    // Threads may store one checkout through different symlinked spellings; compare real paths.
    // Keys are only compared, never opened, so they take pathKey's Windows case folding.
    const canonicalPaths = new Map<string, string>();
    const canonical = Effect.fnUntraced(function* (target: string) {
      const resolved = path.resolve(target);
      const cached = canonicalPaths.get(resolved);
      if (cached !== undefined) return cached;
      // A folder that is set aside is still known by its parent.
      const realPath = yield* fs.realPath(resolved).pipe(
        Effect.catch(() =>
          fs
            .realPath(path.dirname(resolved))
            .pipe(Effect.map((parent) => path.join(parent, path.basename(resolved)))),
        ),
        Effect.orElseSucceed(() => resolved),
      );
      const key = pathKey(realPath);
      canonicalPaths.set(resolved, key);
      return key;
    });
    // A cwd in a deleted folder cannot be resolved, so stored spellings are compared too.
    const occupies = Effect.fnUntraced(function* (
      worktreePaths: ReadonlyArray<string>,
      target: string,
    ) {
      const targets = [path.resolve(target), yield* canonical(target)];
      return worktreePaths.some((worktree) =>
        targets.some((cwd) => pathKey(cwd) === pathKey(worktree) || inside(worktree, cwd)),
      );
    });
    const hasTerminal = Effect.fnUntraced(function* (worktreePaths: ReadonlyArray<string>) {
      for (const terminal of [...liveTerminals.values()].flatMap((entries) => [
        ...entries.values(),
      ])) {
        if (terminal.status !== "starting" && terminal.status !== "running") continue;
        if (
          (terminal.worktreePath !== null &&
            (yield* occupies(worktreePaths, terminal.worktreePath))) ||
          (yield* occupies(worktreePaths, terminal.cwd))
        )
          return true;
      }
      return false;
    });
    // Asks the remote for its default branch and fetches it, once per repository in each sweep.
    const defaultBranch = Effect.fn("StorageCleanup.defaultBranch")(function* (
      cwd: string,
      commonDir: string,
    ) {
      const known = defaultBranches.get(commonDir);
      if (known !== undefined) return known;
      const remotes = yield* git.execute({
        operation: "StorageCleanup.listRemotes",
        cwd,
        args: ["remote"],
      });
      if (remotes.stdout.trim() === "") return { keep: "no remote to compare its work with" };
      const remote = yield* git.resolvePrimaryRemoteName(cwd);
      const answer = yield* Effect.gen(function* () {
        const head = yield* git.execute({
          operation: "StorageCleanup.resolveDefaultBranch",
          cwd,
          args: ["ls-remote", "--symref", "--", remote, "HEAD"],
          timeoutMs: 20_000,
        });
        const branch = /^ref: refs\/heads\/(.+)\tHEAD\r?$/m.exec(head.stdout)?.[1];
        if (branch === undefined) return { keep: `${remote} names no default branch` };
        yield* git.fetchRemoteTrackingBranch({ cwd, remoteName: remote, remoteBranch: branch });
        return { ref: `refs/remotes/${remote}/${branch}` };
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("storage cleanup could not fetch the default branch", { cause }).pipe(
            Effect.as({ keep: `couldn't fetch the default branch from ${remote}` }),
          ),
        ),
      );
      defaultBranches.set(commonDir, answer);
      return answer;
    });
    const liveThreads = snapshot.threads.filter((thread) => thread.worktreePath !== null);
    for (const root of missingRoots) {
      if (liveThreads.some((thread) => inside(root, thread.worktreePath!)))
        entries.push({
          kind: "worktree",
          outcome: "kept",
          reason: "This worktree folder isn't there. Its disk may be disconnected",
          path: root,
          projectPath: null,
          threadId: null,
          threadTitle: null,
          bytes: null,
          files: null,
        });
    }
    const liveKeys = yield* Effect.forEach(liveThreads, (thread) =>
      canonical(thread.worktreePath!),
    );
    const groups = Map.groupBy(liveThreads, (_thread, index) => liveKeys[index]!);
    for (const [worktreeKey, group] of groups) {
      const thread = worktreeOwner(group) ?? group[0]!;
      const requiredDays = cleanupDays(serverSettings, thread.projectId);
      if (requiredDays === null) continue;
      const worktreePath = path.resolve(thread.worktreePath!);
      const worktreePaths = [worktreePath, worktreeKey];
      const suffix = `.weave-deleting-${now.toString(36)}`;
      const aside = `${worktreePath}${suffix}`;
      const asidePaths = [aside, `${worktreeKey}${suffix}`];
      // Removing the checkout also removes nested workspaces bound to other threads.
      const nestedOccupants = (keys: ReadonlyArray<string>) =>
        keys.filter((key) => worktreePaths.some((worktree) => inside(worktree, key))).length;
      const activityAt = Math.max(...group.map(storageCleanupActivityAt));
      const settlementChain = worktreeSettlementChain(thread, threadsById, now, serverSettings);
      const settledThread = settlementChain.at(-1);
      const project = snapshot.projects.find((entry) => entry.id === thread.projectId);
      const entry: StorageCleanupReportEntry = {
        kind: "worktree",
        outcome: "kept",
        reason: "",
        path: worktreePath,
        projectPath: project?.workspaceRoot ?? null,
        threadId: thread.id,
        threadTitle: thread.title,
        bytes: null,
        files: null,
      };
      const keep = (reason: string) => {
        entries.push({ ...entry, reason: sentence(reason) });
      };
      yield* Effect.gen(function* () {
        const exists = yield* fs.exists(worktreePath).pipe(
          // A stored path under a regular file cannot exist, but access() fails with ENOTDIR.
          Effect.catchIf(
            (error) => errorCode(error) === "ENOTDIR",
            () => Effect.succeed(false),
          ),
        );
        if (!exists) return;
        const owner = yield* worktreeOwnership.ownerOf(worktreePath);
        if (owner !== null) return keep(`owned by ${owner}`);
        const elsewhere = nestedOccupants(liveKeys);
        if (elsewhere > 0 || worktreeOwner(group) === undefined)
          return keep(`shared by ${group.length + elsewhere} threads`);
        if (project === undefined) return keep("project is unavailable");
        if (!group.every((member) => storageCleanupThreadIdle(member, now, serverSettings)))
          return keep("thread is running or has pending work");
        const branch = thread.branch;
        if (branch === null) return keep("thread has no branch");
        if (group.some((member) => member.branch !== branch))
          return keep("a subagent thread's branch differs from this worktree's branch");
        if (yield* hasTerminal(worktreePaths)) return keep("open terminal");
        if (
          [...group, ...settlementChain.slice(1)].some(
            (member) =>
              member.settledAt !== null &&
              now - Math.max(DateTime.toEpochMillis(member.updatedAt), activityAt) <
                SETTLE_SCRIPT_GRACE_MS,
          )
        )
          return keep("settled moments ago");
        if (settledThread?.settledAt == null) return keep("not settled");
        const since = Math.max(yield* settledSince(settledThread.id), activityAt);
        if (Number.isNaN(since)) return keep("unknown since when its thread is settled");
        // A clock that was ahead must not shorten the wait.
        const settledAt = Math.min(since, now);
        const settledDays = Math.floor((now - settledAt) / DAY_MS);
        if (now - settledAt < requiredDays * DAY_MS)
          return keep(`settled for ${settledDays} of ${requiredDays} days`);
        // Re-read this path's threads and sessions so new activity cancels removal; full per-worktree snapshots take seconds.
        const blockedSinceCheck = Effect.fnUntraced(function* () {
          const latestOwnership = yield* worktreeOwnership.ownerOf(worktreePath);
          if (latestOwnership !== null) return `owned by ${latestOwnership}`;
          const currentSettings = yield* cleanupSettings;
          if (
            currentSettings.autoResumeLimitedThreads !== serverSettings.autoResumeLimitedThreads ||
            currentSettings.snoozeLimitedThreads !== serverSettings.snoozeLimitedThreads ||
            cleanupDays(currentSettings, thread.projectId) !== requiredDays
          )
            return "settings changed since check";
          const latestProjects = yield* projectStore.listShells();
          if (yield* containsProjectRoot(worktreePaths, [project, ...latestProjects]))
            return "contains a project checkout";
          const bindings = yield* projections.getThreadWorktreePaths({
            includeArchived: true,
            includeProjectRoots: true,
          });
          const bindingKeys = yield* Effect.forEach(bindings, (binding) =>
            canonical(binding.worktreePath),
          );
          const elsewhere = nestedOccupants(bindingKeys);
          const latest = bindings.filter((_binding, index) => bindingKeys[index] === worktreeKey);
          if (elsewhere > 0) return `shared by ${latest.length + elsewhere} threads`;
          if (yield* hasTerminal(worktreePaths)) return "open terminal";
          const latestShells = yield* Effect.forEach(latest, (entry) =>
            projections.getThreadShell(entry.threadId),
          );
          const latestGroup = latestShells.filter((shell) => shell !== null);
          const latestKeys = yield* Effect.forEach(latestGroup, (shell) =>
            shell.worktreePath === null ? Effect.succeed(null) : canonical(shell.worktreePath),
          );
          const latestOwner = worktreeOwner(latestGroup);
          if (
            latestGroup.length !== group.length ||
            latestOwner?.id !== thread.id ||
            latestOwner?.branch !== thread.branch ||
            latestGroup.some((shell, index) => {
              const previous = group.find((member) => member.id === shell.id);
              return (
                previous === undefined ||
                shell.branch !== thread.branch ||
                !Equal.equals(shell.settledAt, previous.settledAt) ||
                (shell.settledAt !== null && !Equal.equals(shell.updatedAt, previous.updatedAt)) ||
                !storageCleanupThreadIdle(shell, now, serverSettings) ||
                latestKeys[index] !== worktreeKey ||
                storageCleanupActivityAt(shell) !== storageCleanupActivityAt(previous)
              );
            })
          )
            return "thread activity or shared worktree changed since check";
          if (settlementChain.length > 1) {
            const ancestors = yield* Effect.forEach(settlementChain.slice(1), (ancestor) =>
              projections.getThreadShell(ancestor.id),
            );
            const latestSettlement = worktreeSettlementChain(
              latestGroup.find((shell) => shell.id === thread.id)!,
              new Map(
                [...latestGroup, ...ancestors.filter((ancestor) => ancestor !== null)].map(
                  (ancestor) => [ancestor.id, ancestor],
                ),
              ),
              now,
              serverSettings,
            ).at(-1);
            if (
              latestSettlement?.id !== settledThread.id ||
              !Equal.equals(latestSettlement.settledAt, settledThread.settledAt) ||
              !Equal.equals(latestSettlement.updatedAt, settledThread.updatedAt)
            )
              return "parent settlement changed since check";
          }
          // Sessions can outlive their run and can be shared across app threads.
          const sessionRows = yield* sql<{ payload_json: string }>`
            SELECT payload_json FROM orchestration_v2_projection_provider_sessions
            WHERE status != 'stopped'
          `.pipe(NodeSqliteClient.readOnly);
          const sessions = yield* Effect.forEach(sessionRows, (row) =>
            decodeCleanupSession(row.payload_json),
          );
          // Ready persisted sessions may have released their runtime; only live sessions protect the path.
          for (const session of sessions) {
            if (
              (yield* occupies(worktreePaths, session.cwd)) &&
              (yield* providerSessions.isLive(session.id))
            )
              return "provider session is still open";
          }
          const ours = (target: string) =>
            [...worktreePaths, ...asidePaths].some(
              (worktree) => pathKey(target) === pathKey(worktree) || inside(worktree, target),
            );
          if (yield* isMountedInside(ours))
            return "something is mounted inside, or that can't be checked";
          return (yield* processWorksInside(ours))
            ? "a program is running in it or has a file open"
            : null;
        });
        // Every rule that reads the folder or its repository. Runs to decide, and again on the
        // folder once it is set aside.
        const inspect = Effect.fn("StorageCleanup.inspectWorktree")(function* (cwd: string) {
          const pathReason = yield* worktreePathReason(cwd);
          if (pathReason !== null) return { keep: pathReason };
          if (yield* containsProjectRoot(worktreePaths, [project, ...snapshot.projects]))
            return { keep: "contains a project checkout" };
          if (yield* branchChanged(cwd, branch))
            return { keep: "repository or branch changed", moved: true };
          const repository = yield* gitCommonDirectory(git, cwd);
          if (repository !== (yield* gitCommonDirectory(git, project.workspaceRoot)))
            return { keep: "belongs to another repository than its project" };
          if (!(yield* createdByHome(git, cwd, config.worktreesDir)))
            return {
              keep: "no record that Weavewing made this worktree. That is normal if it was made before this version; you can delete it by hand",
            };
          const base = yield* defaultBranch(cwd, repository);
          if ("keep" in base) return base;
          const work = yield* inspectWorktreeWork({
            git,
            worktreePath: cwd,
            branch,
            baseRef: base.ref,
          });
          if (work.keep !== null) return { keep: work.keep };
          // A full status walks the whole checkout, so only a removable worktree pays for it.
          return { ...work, keep: yield* localChangesReason(cwd) };
        });
        const checked = yield* inspect(worktreePath);
        if (checked.keep !== null) {
          if ("moved" in checked) yield* followBranch(worktreePath);
          return keep(checked.keep);
        }
        if (!("head" in checked)) return;
        const blocked = yield* blockedSinceCheck();
        if (blocked !== null) return keep(blocked);
        // Inspect before the lease; provider startup must not wait for directory traversal.
        const inspection = yield* measureWorktree(worktreePath, true);
        if (inspection.reason !== null) return keep(inspection.reason);
        yield* withWorkspaceLease(
          worktreePath,
          Effect.gen(function* () {
            const blockedBeforeMove = yield* blockedSinceCheck();
            if (blockedBeforeMove !== null) return keep(blockedBeforeMove);
            if (yield* fs.exists(aside)) return keep(`${aside} is left from an earlier cleanup`);
            const reason = sentence(
              `settled for ${settledDays} days, merged into the default branch`,
            );
            // Recorded first: a deletion that the list doesn't show must not happen.
            const [record] = yield* sql<{ id: number }>`
              INSERT INTO storage_cleanup_removals (removed_at, state, path, aside_path,
                git_directory, project_path, thread_id, thread_title, branch, commit_sha, detached, bytes, reason)
              VALUES (${DateTime.formatIso(yield* DateTime.now)}, 'pending', ${worktreePath},
                ${aside}, ${checked.gitDirectory}, ${project.workspaceRoot}, ${thread.id}, ${thread.title}, ${branch},
                ${checked.head}, ${Number(checked.detached)}, ${inspection.bytes}, ${reason})
              RETURNING removal_id AS id
            `;
            if (record === undefined) return keep("its deletion can't be listed");
            const { id } = record;
            // Nothing can reach the folder by its path any more, so what the checks find now stays
            // true. An interruption from here on is settled by the next sweep.
            const renamed = yield* fs.rename(worktreePath, aside).pipe(Effect.result);
            if (Result.isFailure(renamed)) {
              yield* sql`DELETE FROM storage_cleanup_removals WHERE removal_id = ${id}`;
              return keep("it can't be moved, so a program may be using it");
            }
            const changed = yield* Effect.gen(function* () {
              const walked = yield* measureWorktree(aside, true);
              if (walked.reason !== null) return walked.reason;
              const latest = yield* inspect(aside);
              if (latest.keep !== null) return latest.keep;
              if (
                !("head" in latest) ||
                latest.head !== checked.head ||
                latest.detached !== checked.detached ||
                latest.branchCommit !== checked.branchCommit
              )
                return "commit changed since check";
              const blockedAside = yield* blockedSinceCheck();
              if (blockedAside !== null) return blockedAside;
              if (yield* fs.exists(worktreePath)) return "something new is at its path";
              yield* sql`UPDATE storage_cleanup_removals SET state = 'deleting' WHERE removal_id = ${id}`;
              yield* fs.remove(path.join(aside, ".git"));
              return null;
            }).pipe(Effect.catch((error) => Effect.succeed(cleanupFailureReason(error))));
            if (changed !== null)
              return (yield* restoreWorktree(id, worktreePath, aside))
                ? keep(changed)
                : keep(`something new is at its path, so the worktree is now at ${aside}`);
            // Drop only this worktree's entry; `git worktree prune` would also drop those on a
            // disconnected disk.
            const registered = yield* registeredWorktree(checked.gitDirectory);
            if (
              [...worktreePaths, ...asidePaths].some(
                (own) => pathKey(own) === pathKey(registered),
              ) &&
              !(yield* fs.exists(worktreePath))
            )
              yield* fs.remove(checked.gitDirectory, { recursive: true });
            // Tried once, right after the checks. What is left is listed and never touched again.
            yield* fs.remove(aside, { recursive: true, force: true }).pipe(Effect.ignore);
            const left = yield* fs.exists(aside);
            if (!left)
              yield* sql`UPDATE storage_cleanup_removals SET state = 'completed' WHERE removal_id = ${id}`;
            yield* gitManager.invalidateStatus(project.workspaceRoot);
            if (left) {
              entries.push({ ...entry, outcome: "failed", reason: partlyDeleted(aside) });
              return;
            }
            entries.push({ ...entry, outcome: "removed", reason, bytes: inspection.bytes });
            // Preserve branch/path so ProviderTurnStartService can recreate the checkout on resume.
            yield* Effect.logInfo("storage cleanup removed worktree", { threadId: thread.id });
          }),
        );
      }).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            entries.push({
              ...entry,
              outcome: "failed",
              reason: cleanupFailureReason(error),
            });
            yield* Effect.logWarning("storage cleanup failed for worktree", {
              threadId: thread.id,
              error,
            });
          }),
        ),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ProcessRunner.ProcessRunner, processRunner),
      );
    }
    yield* reportOrphanWorktrees(
      roots,
      yield* projectStore.list({ includeDeleted: true }),
      entries,
      scratchRoot,
    );
  });

  const isPlainFolder = Effect.fn("StorageCleanup.isPlainFolder")(function* (root: string) {
    if (!(yield* fs.exists(root))) return false;
    const realRoot = yield* fs.realPath(root);
    const realParent = yield* fs.realPath(path.dirname(root));
    return realRoot === path.join(realParent, path.basename(root));
  });

  const cleanFiles = Effect.fn("StorageCleanup.cleanFiles")(function* (
    root: string,
    days: number | null,
    now: number,
    rotatedLogs: boolean,
    removed: { files: number; bytes: number },
  ) {
    // A symlinked parent (a linked Weave home) is fine; a symlinked folder is not.
    if (days === null || !(yield* isPlainFolder(root))) return removed;
    const realRoot = yield* fs.realPath(root);
    const visit = Effect.fn("StorageCleanup.visitFiles")(function* (
      directory: string,
    ): Effect.fn.Return<void, PlatformError | ServerSettingsError> {
      for (const name of yield* fs.readDirectory(directory)) {
        const target = path.join(directory, name);
        if ((yield* fs.realPath(target)) !== target || !inside(realRoot, target)) continue;
        // EventNdjsonLogger owns provider log retention and rotation under its own lock.
        if (rotatedLogs && pathKey(target) === pathKey(path.join(realRoot, "provider"))) continue;
        const stat = yield* fs.stat(target);
        if (stat.type === "Directory" && rotatedLogs) {
          yield* visit(target);
        } else if (stat.type === "File" && (!rotatedLogs || /\.(?:log|ndjson)\.\d+$/.test(name))) {
          const modified = Option.getOrNull(stat.mtime);
          if (modified !== null && modified.getTime() < now - days * DAY_MS) {
            const current = (yield* settingsService.getSettings).storageCleanup;
            if ((rotatedLogs ? current.logsAfterDays : current.browserArtifactsAfterDays) !== days)
              return;
            yield* fs.remove(target);
            removed.files++;
            removed.bytes += Number(stat.size);
          }
        }
      }
    });
    yield* visit(realRoot);
    return removed;
  });

  const cleanInstructionFootprints = Effect.fn("StorageCleanup.cleanInstructionFootprints")(
    function* (now: number) {
      const root = path.join(config.stateDir, INSTRUCTION_FOOTPRINTS_DIR_NAME);
      if (!(yield* fs.exists(root))) return;
      const realRoot = yield* fs.realPath(root);
      const realParent = yield* fs.realPath(path.dirname(root));
      if (realRoot !== path.join(realParent, path.basename(root))) return;
      const deletedRows = yield* sql<{ readonly threadId: string }>`
        SELECT thread_id AS "threadId"
        FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NOT NULL
      `.pipe(NodeSqliteClient.readOnly);
      const deletedDirs = new Set(
        deletedRows.map((row) => instructionFootprintThreadDirName(row.threadId)),
      );
      const cutoff = now - INSTRUCTION_FOOTPRINTS_RETENTION_DAYS * DAY_MS;
      const inspectPlainEntry = (parentReal: string, entryPath: string) =>
        fs.lstat(entryPath).pipe(
          Effect.flatMap((stat) =>
            stat.type === "SymbolicLink"
              ? Effect.succeed(null)
              : fs
                  .realPath(entryPath)
                  .pipe(
                    Effect.map((real) =>
                      real === entryPath && inside(parentReal, entryPath) ? stat : null,
                    ),
                  ),
          ),
          Effect.orElseSucceed(() => null),
        );
      for (const name of yield* fs.readDirectory(realRoot)) {
        const dirPath = path.join(realRoot, name);
        const dirStat = yield* inspectPlainEntry(realRoot, dirPath);
        if (dirStat === null || dirStat.type !== "Directory") continue;
        if (deletedDirs.has(name)) {
          yield* fs.remove(dirPath, { recursive: true, force: true }).pipe(Effect.ignore);
          continue;
        }
        const files = yield* fs.readDirectory(dirPath).pipe(Effect.orElseSucceed(() => []));
        for (const fileName of files) {
          const filePath = path.join(dirPath, fileName);
          const stat = yield* inspectPlainEntry(dirPath, filePath);
          if (stat === null) continue;
          const modified = Option.getOrNull(stat.mtime);
          if (stat.type === "File" && modified !== null && modified.getTime() < cutoff) {
            yield* fs.remove(filePath, { force: true }).pipe(Effect.ignore);
          }
        }
      }
    },
  );

  const listRemovals = sql<
    Omit<StorageCleanupRemoval, "remainsChecked"> & { readonly remainsChecked: number }
  >`
    SELECT removal_id AS id, removed_at AS "removedAt", path, project_path AS "projectPath",
      thread_id AS "threadId", thread_title AS "threadTitle", branch, commit_sha AS "commit",
      bytes, reason, CASE WHEN state != 'completed' THEN aside_path END AS remains,
      state = 'deleting' AS "remainsChecked"
    FROM storage_cleanup_removals WHERE state != 'pending' ORDER BY removal_id DESC LIMIT ${REMOVAL_LIST_LIMIT}
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => rows.map((row) => ({ ...row, remainsChecked: row.remainsChecked === 1 }))),
  );

  const reportRef = yield* SubscriptionRef.make<StorageCleanupReport | null>(null);
  const cleanCheckpointRefs = Effect.fn("StorageCleanup.cleanCheckpointRefs")(function* () {
    // Forks display their source history even after its thread is deleted. Keep
    // that ancestry, including deleted intermediate forks and archived children.
    const rows = yield* sql<{
      threadId: string;
      worktreePath: string | null;
      workspaceRoot: string | null;
      scopeId: string | null;
      cwd: string | null;
    }>`
      WITH RECURSIVE retained_checkpoint_threads(thread_id) AS (
        SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL
        UNION
        SELECT json_extract(t.payload_json, '$.forkedFrom.threadId')
        FROM orchestration_v2_projection_threads t
        JOIN retained_checkpoint_threads retained ON retained.thread_id = t.thread_id
        WHERE json_extract(t.payload_json, '$.forkedFrom.type') = 'run'
      )
      SELECT t.thread_id AS "threadId",
        json_extract(t.payload_json, '$.worktreePath') AS "worktreePath",
        p.workspace_root AS "workspaceRoot", s.scope_id AS "scopeId",
        json_extract(s.payload_json, '$.cwd') AS cwd
      FROM orchestration_v2_projection_threads t
      LEFT JOIN projection_projects p ON p.project_id = t.project_id
      LEFT JOIN orchestration_v2_projection_checkpoint_scopes s ON s.thread_id = t.thread_id
      WHERE t.deleted_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM retained_checkpoint_threads WHERE thread_id = t.thread_id)
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_effect_outbox e
          WHERE e.thread_id = t.thread_id AND e.status IN ('pending', 'running')
        )
    `.pipe(NodeSqliteClient.readOnly);
    const targets = new Map<string, Set<string>>();
    for (const row of rows) {
      // Derive ownership from tombstones, never from absence in this database:
      // another Weave home can own refs in the same Git repository.
      const prefixes = [`refs/weave/checkpoints/${Base64Url.encode(row.threadId)}/turn/`];
      if (row.scopeId !== null) {
        prefixes.push(
          (yield* checkpointRefForScopeOrdinal({
            scopeId: CheckpointScopeId.make(row.scopeId),
            ordinalWithinScope: 0,
          })).slice(0, -1),
        );
      }
      // A worktree may already be gone; its refs live in the shared repository.
      for (const cwd of [row.cwd, row.worktreePath, row.workspaceRoot]) {
        if (cwd === null) continue;
        const key = path.resolve(cwd);
        const owned = targets.get(key) ?? new Set<string>();
        for (const prefix of prefixes) owned.add(prefix);
        targets.set(key, owned);
      }
    }
    const repositories = new Map<string, { cwd: string; prefixes: Set<string> }>();
    for (const [cwd, prefixes] of targets) {
      yield* Effect.gen(function* () {
        if (!(yield* fs.exists(cwd))) return;
        const result = yield* git.execute({
          operation: "StorageCleanup.checkpointRepository",
          cwd,
          args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
          allowNonZeroExit: true,
        });
        if (result.exitCode !== 0) return;
        const commonDir = yield* fs.realPath(result.stdout.trim());
        const repository = repositories.get(commonDir) ?? { cwd, prefixes: new Set<string>() };
        for (const prefix of prefixes) repository.prefixes.add(prefix);
        repositories.set(commonDir, repository);
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("checkpoint repository inspection failed", { cause }),
        ),
      );
    }
    for (const [commonDir, { cwd, prefixes }] of repositories) {
      yield* Effect.gen(function* () {
        yield* CheckpointCaptureIndex.removeForScopes(fs, path, commonDir, prefixes);
        // Small sets of deleted scopes need not enumerate active threads' refs.
        // For large sets, retain the single broad query rather than spawning
        // multiple Git processes or building an unbounded command line.
        const patterns =
          prefixes.size <= 64
            ? [...prefixes].map((prefix) => prefix.slice(0, -1))
            : ["refs/weave/checkpoints/", "refs/weave/orchestration-v2/checkpoints/"];
        const result = yield* git.execute({
          operation: "StorageCleanup.listCheckpointRefs",
          cwd,
          args: ["for-each-ref", "--format=%(refname)", ...patterns],
          maxOutputBytes: 16 * 1024 * 1024,
        });
        const refs = result.stdout.split("\n").filter((ref) => {
          const ordinalStart = ref.lastIndexOf("/") + 1;
          return (
            prefixes.has(ref.slice(0, ordinalStart)) &&
            /^(0|[1-9]\d*)$/.test(ref.slice(ordinalStart))
          );
        });
        if (refs.length === 0) return;
        yield* git.execute({
          operation: "StorageCleanup.deleteCheckpointRefs",
          cwd,
          // Remove a symbolic checkpoint itself, never its branch/tag target.
          args: ["update-ref", "--no-deref", "-z", "--stdin"],
          stdin: refs.map((ref) => `delete ${ref}\0\0`).join(""),
        });
        yield* Effect.logInfo("storage cleanup removed checkpoint refs", { refCount: refs.length });
      }).pipe(
        Effect.catch((cause) => Effect.logWarning("checkpoint ref cleanup failed", { cause })),
      );
    }
  });
  // One server per home: startup takes the ownership lock before anything opens the database, and
  // only that server builds this service. So no other process sweeps or settles these entries.
  const sweep = Effect.fn("StorageCleanup.sweep")(function* (
    trigger: StorageCleanupReport["trigger"],
  ) {
    const now = yield* Clock.currentTimeMillis;
    const serverSettings = yield* cleanupSettings;
    const settings = serverSettings.storageCleanup;
    const entries: StorageCleanupReportEntry[] = [];
    yield* cleanCheckpointRefs().pipe(
      Effect.catch((cause) => Effect.logWarning("checkpoint ref cleanup failed", { cause })),
    );
    yield* cleanInstructionFootprints(now).pipe(
      Effect.catch((cause) => Effect.logWarning("instruction footprint cleanup failed", { cause })),
    );
    yield* cleanWorktrees(serverSettings, now, entries).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          entries.push({
            kind: "worktree",
            outcome: "failed",
            reason: cleanupFailureReason(error),
            path: null,
            projectPath: null,
            threadId: null,
            threadTitle: null,
            bytes: null,
            files: null,
          });
          yield* Effect.logWarning("worktree cleanup failed", { error });
        }),
      ),
    );
    for (const category of [
      {
        kind: "browser-artifacts" as const,
        root: config.browserArtifactsDir,
        days: settings.browserArtifactsAfterDays,
        label: "browser artifacts",
      },
      {
        kind: "logs" as const,
        root: config.logsDir,
        days: settings.logsAfterDays,
        label: "rotated logs",
      },
    ]) {
      if (category.days === null) continue;
      const removed = { files: 0, bytes: 0 };
      const fileResult = yield* cleanFiles(
        category.root,
        category.days,
        now,
        category.kind === "logs",
        removed,
      ).pipe(Effect.result);
      let providerFailureReason: string | null = null;
      if (
        category.kind === "logs" &&
        Option.isSome(providerEventLoggers) &&
        providerEventLoggers.value.pruneExpired !== undefined
      ) {
        const providerDir = path.join(category.root, "provider");
        const logsPlain = yield* isPlainFolder(category.root).pipe(
          Effect.orElseSucceed(() => false),
        );
        const providerPlain =
          logsPlain && (yield* isPlainFolder(providerDir).pipe(Effect.orElseSucceed(() => false)));
        if (providerPlain) {
          const pruned = yield* providerEventLoggers.value.pruneExpired();
          removed.files += pruned.files;
          removed.bytes += pruned.bytes;
          if (pruned.error !== undefined && pruned.error !== null) {
            providerFailureReason = pruned.error;
          }
        }
      }
      const failureReasons: Array<string> = [];
      if (Result.isFailure(fileResult)) {
        failureReasons.push(cleanupFailureReason(fileResult.failure));
      }
      if (providerFailureReason !== null) {
        failureReasons.push(providerFailureReason);
      }
      const failureReason = failureReasons.length > 0 ? failureReasons.join("; ") : null;
      if (failureReason !== null) {
        entries.push({
          kind: category.kind,
          outcome: "failed",
          reason: failureReason,
          path: null,
          projectPath: null,
          threadId: null,
          threadTitle: null,
          bytes: removed.files > 0 ? removed.bytes : null,
          files: removed.files > 0 ? removed.files : null,
        });
        yield* Effect.logWarning("storage file cleanup failed", {
          kind: category.kind,
          error: Result.isFailure(fileResult) ? fileResult.failure : failureReason,
        });
      } else {
        entries.push({
          kind: category.kind,
          outcome: removed.files > 0 ? "removed" : "kept",
          reason:
            removed.files === 0 ? "No expired files" : `Removed ${removed.files} ${category.label}`,
          path: null,
          projectPath: null,
          threadId: null,
          threadTitle: null,
          bytes: removed.files > 0 ? removed.bytes : null,
          files: removed.files > 0 ? removed.files : null,
        });
      }
    }
    const counts = { removed: 0, kept: 0, failed: 0 };
    let bytesFreed = 0;
    for (const entry of entries) {
      counts[entry.outcome]++;
      if (entry.outcome !== "kept") bytesFreed += entry.bytes ?? 0;
    }
    const priority = (entry: StorageCleanupReportEntry) =>
      entry.outcome === "failed"
        ? 0
        : entry.outcome === "removed"
          ? 1
          : entry.kind === "worktree" && entry.threadId === null
            ? 2
            : 3;
    const latestReport: StorageCleanupReport = {
      trigger,
      startedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
      finishedAt: DateTime.formatIso(yield* DateTime.now),
      entries: entries.sort((a, b) => priority(a) - priority(b)).slice(0, REPORT_ENTRY_LIMIT),
      counts,
      bytesFreed,
      omittedCount: Math.max(0, entries.length - REPORT_ENTRY_LIMIT),
    };
    yield* SubscriptionRef.set(reportRef, latestReport);
    return latestReport;
  });
  const automaticSweepQueued = yield* Ref.make(false);
  const worker = yield* makeDrainableWorker(
    (completion: Deferred.Deferred<StorageCleanupReport, ServerSettingsError> | undefined) =>
      (completion === undefined ? Ref.set(automaticSweepQueued, false) : Effect.void).pipe(
        Effect.andThen(sweep(completion === undefined ? "automatic" : "manual")),
        Effect.exit,
        Effect.flatMap((exit) =>
          completion === undefined
            ? exit.pipe(
                Effect.asVoid,
                Effect.catchCause((cause) =>
                  Effect.logWarning("storage cleanup failed", { cause }),
                ),
              )
            : Deferred.done(completion, exit).pipe(Effect.asVoid),
        ),
        actingFor(theServer("a folder is removed only when no thread uses it")),
      ),
  );
  const requestSweep = Ref.getAndSet(automaticSweepQueued, true).pipe(
    Effect.flatMap((queued) => (queued ? Effect.void : worker.enqueue(undefined))),
  );
  const runNow = Effect.gen(function* () {
    const completion = yield* Deferred.make<StorageCleanupReport, ServerSettingsError>();
    yield* worker.enqueue(completion);
    return yield* Deferred.await(completion);
  });

  const start = Effect.fn("StorageCleanup.start")(function* () {
    const unsubscribe = yield* terminals.subscribeMetadata((event) =>
      Effect.sync(() => {
        if (event.type === "snapshot") {
          liveTerminals.clear();
          for (const terminal of event.terminals) noteTerminal(terminal);
        } else if (event.type === "upsert") {
          noteTerminal(event.terminal);
        } else {
          const threadTerminals = liveTerminals.get(event.threadId);
          threadTerminals?.delete(event.terminalId);
          if (threadTerminals?.size === 0) liveTerminals.delete(event.threadId);
        }
      }),
    );
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
    const changes = yield* settingsService.subscribeChanges;
    const events = engine.streamDomainEvents;
    let lastSettings = yield* settingsService.getSettings.pipe(Effect.orDie);
    yield* forkParked(
      requestSweep.pipe(
        Effect.andThen(worker.drain),
        Effect.repeat(Schedule.spaced("1 hour")),
        Effect.asVoid,
      ),
    );
    yield* forkParked(
      Stream.runForEach(changes, (settings) => {
        if (
          Equal.equals(settings.storageCleanup, lastSettings.storageCleanup) &&
          Equal.equals(settings.worktreeCleanup, lastSettings.worktreeCleanup) &&
          sameProjectWorktreePolicies(settings, lastSettings)
        )
          return Effect.void;
        lastSettings = settings;
        return requestSweep;
      }),
    );
    yield* forkParked(
      // A deleted thread's checkpoint refs go with the next sweep.
      Stream.runForEach(events, (event) =>
        event.type === "thread.deleted" ? requestSweep : Effect.void,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Storage cleanup event stream failed", { cause }),
        ),
      ),
    );
  });
  yield* start();
  return StorageCleanup.of({
    runNow,
    latestReport: SubscriptionRef.get(reportRef),
    reports: SubscriptionRef.changes(reportRef),
    removals: SubscriptionRef.changes(reportRef).pipe(
      Stream.mapEffect(() =>
        listRemovals.pipe(
          Effect.catch((cause) =>
            Effect.logWarning("could not read deleted worktrees", { cause }).pipe(Effect.as([])),
          ),
        ),
      ),
    ),
    drain: worker.drain,
  });
});

export const layer = Layer.effect(StorageCleanup, make).pipe(Layer.provide(ProcessRunner.layer));

import {
  EnvironmentId,
  OrchestrationV2DelegateRole,
  OrchestrationV2DevelopmentEnvironmentUsage,
  OrchestrationV2ThreadDevelopmentEnvironment,
  ProjectId,
  ThreadId,
  ThreadPullRequestLink,
  type WorkMapDegradedReason,
  type WorkMapEnvironmentSnapshot,
  type WorkMapSnapshotInput,
  type XwingEnvironmentDetail,
  type XwingEnvironmentEvent,
  type XwingEnvironmentId,
  type XwingEnvironmentSummary,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as XwingEnvironments from "../xwing/XwingEnvironments.ts";
import {
  analyzeWorkMapCommandOperations,
  deriveEnvironmentWorkMap,
  type WorkMapGitCheckResult,
  type WorkMapSourceCommand,
  type WorkMapSourceProject,
  type WorkMapSourceSubagent,
  type WorkMapSourceThread,
} from "./workMapDerivation.ts";

const DEFAULT_WINDOW_HOURS = 24;
const HOUR_MS = 60 * 60_000;
const CATALOG_CACHE_MS = 15_000;
const INSPECT_CACHE_MS = 20_000;
const EVENTS_CACHE_MS = 15_000;
const GIT_CACHE_MS = 30_000;
const COMMIT_TIME_CACHE_MS = 5 * 60_000;
const INSPECT_CONCURRENCY = 3;
const GIT_CONCURRENCY = 2;
const INSPECT_TIMEOUT_MS = 2_500;
const GIT_TIMEOUT_MS = 1_500;
const INSPECT_PHASE_BUDGET_MS = 3_000;
const GIT_PHASE_BUDGET_MS = 1_500;
const REQUEST_DEADLINE_MS = 8_000;
const MAX_THREADS_READ = 250;
const MAX_COMMANDS_PER_SNAPSHOT = 1_200;
const MAX_INSPECTED_ENVS = 24;
const MAX_GIT_CHECKS = 24;
const DEFAULT_BRANCH_NAMES = new Set(["main", "master", "HEAD"]);

const WorkMapThreadDevEnv = OrchestrationV2ThreadDevelopmentEnvironment.mapFields((fields) => ({
  ...fields,
  selectedAt: Schema.DateTimeUtcFromString,
  releasedAt: Schema.optional(Schema.DateTimeUtcFromString),
}));

const WorkMapThreadPayload = Schema.Struct({
  branch: Schema.optional(Schema.NullOr(Schema.String)),
  worktreePath: Schema.optional(Schema.NullOr(Schema.String)),
  developmentEnvironment: Schema.optional(Schema.NullOr(WorkMapThreadDevEnv)),
  linkedDevelopmentEnvironments: Schema.optional(Schema.Array(WorkMapThreadDevEnv)),
  lineage: Schema.optional(
    Schema.Struct({
      parentThreadId: Schema.optional(Schema.NullOr(ThreadId)),
      relationshipToParent: Schema.optional(Schema.NullOr(Schema.String)),
      rootThreadId: Schema.optional(ThreadId),
      sideChat: Schema.optional(Schema.Boolean),
    }),
  ),
  delegatedFrom: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        environmentId: Schema.String,
        threadId: ThreadId,
        title: Schema.String,
      }),
    ),
  ),
  delegateRole: Schema.optional(OrchestrationV2DelegateRole),
  waitingCounts: Schema.optional(
    Schema.Struct({
      question: Schema.optional(Schema.Number),
      task: Schema.optional(Schema.Number),
    }),
  ),
  pullRequests: Schema.optional(Schema.Array(ThreadPullRequestLink)),
  settledAt: Schema.optional(Schema.NullOr(Schema.String)),
});

const decodeThread = Schema.decodeUnknownOption(Schema.fromJsonString(WorkMapThreadPayload));
const decodeDelegateRole = Schema.decodeUnknownOption(OrchestrationV2DelegateRole);

const decodeCommandPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      input: Schema.optional(Schema.String),
      exitCode: Schema.optional(Schema.Int),
      outputIndicatesFailure: Schema.optional(Schema.Boolean),
      startedAt: Schema.optional(Schema.NullOr(Schema.String)),
      completedAt: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
);

const decodeSubagentPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      delegateRole: Schema.optional(Schema.String),
      title: Schema.optional(Schema.NullOr(Schema.String)),
      prompt: Schema.optional(Schema.String),
    }),
  ),
);

const decodeProviderThreadPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      nativeThreadRef: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            nativeId: Schema.optional(Schema.String),
          }),
        ),
      ),
    }),
  ),
);

function normalizePath(value: string): string {
  return value.replace(/\/+$/u, "");
}

/**
 * Produces deterministic, VCS-anchored work map snapshots for this Weavewing server.
 * Combines read-only SQLite thread/subagent/command history with cached, bounded Xwing
 * and Git reads, degrading cleanly when Xwing is absent or a single inspection times out.
 */
export class WorkMapService extends Context.Service<
  WorkMapService,
  {
    readonly snapshot: (input?: WorkMapSnapshotInput) => Effect.Effect<WorkMapEnvironmentSnapshot>;
  }
>()("t3/workMap/WorkMapService") {}

function parsePorcelainV2Branch(stdout: string): {
  readonly branch: string | null;
  readonly headRevision: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly dirty: boolean;
} {
  let branch: string | null = null;
  let headRevision: string | null = null;
  let ahead = 0;
  let behind = 0;
  let dirty = false;
  for (const raw of stdout.split("\n")) {
    const line = raw.trimEnd();
    if (line === "") continue;
    if (line.startsWith("# branch.oid ")) {
      const oid = line.slice("# branch.oid ".length).trim();
      if (oid && oid !== "(initial)") headRevision = oid;
    } else if (line.startsWith("# branch.head ")) {
      const head = line.slice("# branch.head ".length).trim();
      if (head && head !== "(detached)") branch = head;
    } else if (line.startsWith("# branch.ab ")) {
      const match = /\+(\d+)\s+-(\d+)/u.exec(line);
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    } else if (!line.startsWith("# ")) {
      dirty = true;
    }
  }
  return { branch, headRevision, ahead, behind, dirty };
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projectsService = yield* ProjectService.ProjectService;
  const xwing = yield* XwingEnvironments.XwingEnvironments;
  const git = yield* GitVcsDriver.GitVcsDriver;

  const inspectSem = yield* Semaphore.make(INSPECT_CONCURRENCY);
  const gitSem = yield* Semaphore.make(GIT_CONCURRENCY);

  const catalogCache = yield* Cache.make({
    capacity: 1,
    timeToLive: `${CATALOG_CACHE_MS} millis`,
    lookup: (_key: "catalog") =>
      xwing.list().pipe(
        Effect.timeout(`${INSPECT_TIMEOUT_MS} millis`),
        Effect.map((entries) => ({
          available: true as const,
          entries,
          degraded: null as WorkMapDegradedReason | null,
        })),
        Effect.catch((error) => {
          const tag =
            typeof error === "object" && error !== null && "_tag" in error
              ? String(error._tag)
              : "";
          if (tag === "XwingUnavailableError" || tag === "XwingUnsupportedError") {
            return Effect.succeed({
              available: false as const,
              entries: [] as ReadonlyArray<XwingEnvironmentSummary>,
              degraded: null as WorkMapDegradedReason | null,
            });
          }
          return Effect.succeed({
            available: false as const,
            entries: [] as ReadonlyArray<XwingEnvironmentSummary>,
            degraded: {
              source: "Xwing catalog",
              reason: "failed",
              detail: "Could not read the Xwing environment catalog.",
            } satisfies WorkMapDegradedReason,
          });
        }),
      ),
  });

  const inspectCache = yield* Cache.make({
    capacity: 64,
    timeToLive: `${INSPECT_CACHE_MS} millis`,
    lookup: (id: XwingEnvironmentId) =>
      inspectSem.withPermit(
        xwing.inspect(id).pipe(
          Effect.timeout(`${INSPECT_TIMEOUT_MS} millis`),
          Effect.map((detail) => ({ detail, failed: false as const })),
          Effect.orElseSucceed(() => ({
            detail: null as XwingEnvironmentDetail | null,
            failed: true as const,
          })),
        ),
      ),
  });

  const eventsCache = yield* Cache.make({
    capacity: 64,
    timeToLive: `${EVENTS_CACHE_MS} millis`,
    lookup: (rootPath: string) =>
      xwing.readEvents
        ? xwing.readEvents(rootPath)
        : Effect.succeed([] as ReadonlyArray<XwingEnvironmentEvent>),
  });

  const manifestCache = yield* Cache.make({
    capacity: 64,
    timeToLive: `${COMMIT_TIME_CACHE_MS} millis`,
    lookup: (rootPath: string) =>
      xwing.readManifestAnnotations
        ? xwing.readManifestAnnotations(rootPath)
        : Effect.succeed(null),
  });

  const refShaCache = yield* Cache.make({
    capacity: 64,
    timeToLive: `${CATALOG_CACHE_MS} millis`,
    lookup: (cacheKey: string) =>
      gitSem.withPermit(
        Effect.gen(function* () {
          const [cwd, ref] = cacheKey.split("\u0000");
          if (!cwd || !ref) return null;
          const resolved = yield* git
            .execute({
              operation: "WorkMapService.resolveRef",
              cwd,
              args: ["rev-parse", "--verify", `${ref}^{commit}`],
              allowNonZeroExit: true,
              timeoutMs: GIT_TIMEOUT_MS,
            })
            .pipe(Effect.orElseSucceed(() => null));
          const sha = resolved?.exitCode === 0 ? resolved.stdout.trim() : "";
          return sha !== "" ? sha : null;
        }),
      ),
  });

  const headCommitTimeCache = yield* Cache.make({
    capacity: 128,
    timeToLive: `${COMMIT_TIME_CACHE_MS} millis`,
    lookup: (cacheKey: string) =>
      gitSem.withPermit(
        Effect.gen(function* () {
          const [cwd, headSha] = cacheKey.split("\u0000");
          if (!cwd || !headSha) return null;
          const result = yield* git
            .execute({
              operation: "WorkMapService.commitTime",
              cwd,
              args: ["show", "-s", "--format=%cI", headSha],
              allowNonZeroExit: true,
              timeoutMs: GIT_TIMEOUT_MS,
            })
            .pipe(Effect.orElseSucceed(() => null));
          const iso = result?.exitCode === 0 ? result.stdout.trim() : "";
          return iso !== "" ? iso : null;
        }),
      ),
  });

  const cherryCache = yield* Cache.make({
    capacity: 128,
    timeToLive: `${GIT_CACHE_MS * 4} millis`,
    lookup: (cacheKey: string) =>
      gitSem.withPermit(
        Effect.gen(function* () {
          const [cwd, baseSha, headSha] = cacheKey.split("\u0000");
          if (!cwd || !baseSha || !headSha) return null;
          // Fast path: merge-base ancestry check against the resolved base revision.
          const ancestor = yield* git
            .execute({
              operation: "WorkMapService.isAncestor",
              cwd,
              args: ["merge-base", "--is-ancestor", headSha, baseSha],
              allowNonZeroExit: true,
              timeoutMs: GIT_TIMEOUT_MS,
            })
            .pipe(Effect.orElseSucceed(() => null));
          if (ancestor?.exitCode === 0) return "git_ancestry" as const;

          // `git cherry` omits merge commits; skip cherry-pick equivalence when merges exist.
          const merges = yield* git
            .execute({
              operation: "WorkMapService.mergeCount",
              cwd,
              args: ["rev-list", "--merges", "--count", `${baseSha}..${headSha}`],
              allowNonZeroExit: true,
              timeoutMs: GIT_TIMEOUT_MS,
            })
            .pipe(Effect.orElseSucceed(() => null));
          if (merges?.exitCode !== 0 || (Number(merges.stdout.trim()) || 0) > 0) {
            return null;
          }

          // Cherry-pick path: every ahead commit prefixed with `-` means all patches are in base.
          const cherry = yield* git
            .execute({
              operation: "WorkMapService.gitCherry",
              cwd,
              args: ["cherry", baseSha, headSha],
              allowNonZeroExit: true,
              timeoutMs: GIT_TIMEOUT_MS,
            })
            .pipe(Effect.orElseSucceed(() => null));
          if (cherry?.exitCode !== 0) return null;
          const lines = cherry.stdout
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean);
          if (lines.length > 0 && lines.every((line) => line.startsWith("- "))) {
            return "git_cherry" as const;
          }
          return null;
        }),
      ),
  });

  const REFLOG_DISTINCT_WORK_RE =
    /^(?:commit(?::|\s|\()|cherry-pick:|am:|rebase \((?:pick|squash|fixup|reword|edit)\))/iu;

  const branchMovedCache = yield* Cache.make({
    capacity: 128,
    timeToLive: `${GIT_CACHE_MS} millis`,
    lookup: (cacheKey: string) =>
      gitSem.withPermit(
        Effect.gen(function* () {
          const [cwd, branchName] = cacheKey.split("\u0000");
          if (!cwd || !branchName) return false;
          const reflog = yield* git
            .execute({
              operation: "WorkMapService.branchReflog",
              cwd,
              args: [
                "log",
                "-g",
                "--max-count=20",
                "--format=%H%x09%gs",
                `refs/heads/${branchName}`,
              ],
              allowNonZeroExit: true,
              timeoutMs: GIT_TIMEOUT_MS,
            })
            .pipe(Effect.orElseSucceed(() => null));
          if (reflog?.exitCode !== 0) return false;
          const distinctShas = new Set<string>();
          let sawDistinctCommitAction = false;
          for (const raw of reflog.stdout.split("\n")) {
            const line = raw.trim();
            if (!line) continue;
            const tab = line.indexOf("\t");
            const sha = tab === -1 ? line : line.slice(0, tab);
            const subject = tab === -1 ? "" : line.slice(tab + 1).trim();
            if (sha) distinctShas.add(sha);
            if (REFLOG_DISTINCT_WORK_RE.test(subject)) {
              sawDistinctCommitAction = true;
            }
          }
          // Require both a reflog SHA move and a commit/cherry-pick/rebase-pick action so
          // branches that only fast-forwarded to newer `main` (`pull: Fast-forward`) stay false.
          return distinctShas.size >= 2 && sawDistinctCommitAction;
        }),
      ),
  });

  const branchStatusCache = yield* Cache.make({
    capacity: 64,
    timeToLive: `${GIT_CACHE_MS} millis`,
    lookup: (checkoutPath: string) =>
      gitSem.withPermit(
        Effect.gen(function* () {
          const status = yield* git
            .execute({
              operation: "WorkMapService.status",
              cwd: checkoutPath,
              args: ["status", "--porcelain=v2", "--branch"],
              allowNonZeroExit: true,
              timeoutMs: GIT_TIMEOUT_MS,
            })
            .pipe(Effect.orElseSucceed(() => null));
          if (status === null || status.exitCode !== 0) return null;
          const parsed = parsePorcelainV2Branch(status.stdout);
          const remote = yield* git
            .resolvePrimaryRemoteName(checkoutPath)
            .pipe(Effect.orElseSucceed(() => null));
          const defaultBranch =
            remote !== null
              ? yield* git
                  .resolveDefaultBranchName(checkoutPath, remote)
                  .pipe(Effect.orElseSucceed(() => null))
              : null;
          const remoteBase = remote && defaultBranch ? `${remote}/${defaultBranch}` : null;
          let base: string | null = null;
          let ahead = parsed.ahead;
          let behind = parsed.behind;
          // Always compare feature branches against `remoteBase` (not their upstream tracking branch)
          // and only expose `base` when the rev-list comparison actually succeeded.
          if (remoteBase && parsed.headRevision && parsed.branch !== defaultBranch) {
            const counts = yield* git
              .execute({
                operation: "WorkMapService.aheadBehind",
                cwd: checkoutPath,
                args: ["rev-list", "--left-right", "--count", `${remoteBase}...HEAD`],
                allowNonZeroExit: true,
                timeoutMs: GIT_TIMEOUT_MS,
              })
              .pipe(Effect.orElseSucceed(() => null));
            if (counts?.exitCode === 0) {
              const parts = counts.stdout.trim().split(/\s+/u);
              if (parts.length === 2) {
                base = remoteBase;
                behind = Math.max(0, Number(parts[0]) || 0);
                ahead = Math.max(0, Number(parts[1]) || 0);
              }
            }
          } else if (remoteBase && parsed.branch === defaultBranch) {
            base = remoteBase;
          }
          return {
            branch: parsed.branch,
            base,
            headRevision: parsed.headRevision,
            headCommitAt: null,
            ahead,
            behind,
            dirty: parsed.dirty,
            allCommitsInBase: null as "git_ancestry" | "git_cherry" | null,
          } satisfies WorkMapGitCheckResult;
        }),
      ),
  });

  const readDatabase = Effect.fn("WorkMapService.readDatabase")(function* (
    cutoffIso: string,
    scopedThreadId: ThreadId | undefined,
  ) {
    // 1. Select seed threads (either one thread family, or active/unsettled + recent threads).
    const seedRows = scopedThreadId
      ? yield* sql<{ readonly thread_id: string }>`
          SELECT t.thread_id
          FROM orchestration_v2_projection_threads AS t
          WHERE t.deleted_at IS NULL
            AND (
              t.thread_id = ${scopedThreadId}
              OR json_extract(t.payload_json, '$.lineage.rootThreadId') = (
                SELECT json_extract(target.payload_json, '$.lineage.rootThreadId')
                FROM orchestration_v2_projection_threads AS target
                WHERE target.thread_id = ${scopedThreadId}
              )
            )
          LIMIT ${MAX_THREADS_READ}
        `.pipe(NodeSqliteClient.readOnly)
      : yield* sql<{ readonly thread_id: string }>`
          SELECT t.thread_id
          FROM orchestration_v2_projection_threads AS t
          WHERE t.deleted_at IS NULL
            AND json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1
            AND (
              (
                t.archived_at IS NULL
                AND json_extract(t.payload_json, '$.settledAt') IS NULL
                AND json_extract(t.payload_json, '$.settledOverride') IS NOT 'settled'
              )
              OR t.updated_at >= ${cutoffIso}
            )
          ORDER BY t.updated_at DESC
          LIMIT ${MAX_THREADS_READ}
        `.pipe(NodeSqliteClient.readOnly);

    const seedIds = seedRows.map((row) => ThreadId.make(row.thread_id));
    if (seedIds.length === 0) {
      return {
        threads: [] as ReadonlyArray<WorkMapSourceThread>,
        subagents: [] as ReadonlyArray<WorkMapSourceSubagent>,
        usageRows: [] as ReadonlyArray<OrchestrationV2DevelopmentEnvironmentUsage>,
        commands: [] as ReadonlyArray<WorkMapSourceCommand>,
        latestFileChangeAtByThread: new Map<ThreadId, string>(),
        providerSessionKeysByThread: new Map<ThreadId, ReadonlySet<string>>(),
      };
    }

    // 2. Pull all subagents (active AND finished!) whose parent or child is in seedIds.
    const subagentRows = yield* sql<{
      readonly subagent_id: string;
      readonly thread_id: string;
      readonly child_thread_id: string | null;
      readonly status: string;
      readonly started_at: string | null;
      readonly completed_at: string | null;
      readonly updated_at: string;
      readonly payload_json: string;
    }>`
      SELECT subagent_id, thread_id, child_thread_id, status, started_at, completed_at, updated_at, payload_json
      FROM orchestration_v2_projection_subagents
      WHERE thread_id IN ${sql.in(seedIds)}
         OR child_thread_id IN ${sql.in(seedIds)}
      ORDER BY updated_at DESC
      LIMIT 600
    `.pipe(NodeSqliteClient.readOnly);

    const allThreadIdSet = new Set<ThreadId>(seedIds);
    const subagents: WorkMapSourceSubagent[] = [];
    for (const row of subagentRows) {
      const parentId = ThreadId.make(row.thread_id);
      const childId = row.child_thread_id ? ThreadId.make(row.child_thread_id) : null;
      allThreadIdSet.add(parentId);
      if (childId) allThreadIdSet.add(childId);
      const decoded = decodeSubagentPayload(row.payload_json);
      const rawRole = decoded._tag === "Some" ? decoded.value.delegateRole : undefined;
      const roleOpt = rawRole !== undefined ? decodeDelegateRole(rawRole) : undefined;
      subagents.push({
        subagentId: row.subagent_id,
        parentThreadId: parentId,
        childThreadId: childId,
        delegateRole: roleOpt && roleOpt._tag === "Some" ? roleOpt.value : null,
        title: decoded._tag === "Some" ? (decoded.value.title ?? null) : null,
        prompt: decoded._tag === "Some" ? (decoded.value.prompt ?? "") : "",
        status: row.status,
        startedAt: row.started_at,
        completedAt: row.completed_at,
        updatedAt: row.updated_at,
      });
    }

    const allThreadIds = [...allThreadIdSet];

    // 3. Read full thread metadata, latest/active run state, pending requests, usage, provider sessions, commands, and file changes in parallel.
    const [
      threadRows,
      runRows,
      requestRows,
      usageRowsRaw,
      providerRows,
      commandRows,
      fileChangeRows,
    ] = yield* Effect.all(
      [
        sql<{
          readonly thread_id: string;
          readonly project_id: string;
          readonly title: string;
          readonly created_at: string;
          readonly updated_at: string;
          readonly archived_at: string | null;
          readonly payload_json: string;
        }>`
          SELECT thread_id, project_id, title, created_at, updated_at, archived_at, payload_json
          FROM orchestration_v2_projection_threads
          WHERE deleted_at IS NULL AND thread_id IN ${sql.in(allThreadIds)}
        `.pipe(NodeSqliteClient.readOnly),
        sql<{
          readonly thread_id: string;
          readonly ordinal: number;
          readonly status: string;
          readonly requested_at: string;
          readonly completed_at: string | null;
          readonly started_at: string | null;
        }>`
          SELECT thread_id, ordinal, status, requested_at, completed_at,
            json_extract(payload_json, '$.startedAt') AS started_at
          FROM orchestration_v2_projection_runs
          WHERE thread_id IN ${sql.in(allThreadIds)}
          ORDER BY thread_id ASC, ordinal DESC
        `.pipe(NodeSqliteClient.readOnly),
        sql<{
          readonly thread_id: string;
          readonly count: number;
          readonly oldest_at: string | null;
        }>`
          SELECT thread_id, COUNT(*) AS count, MIN(created_at) AS oldest_at
          FROM orchestration_v2_projection_runtime_requests
          WHERE thread_id IN ${sql.in(allThreadIds)} AND status = 'pending'
          GROUP BY thread_id
        `.pipe(NodeSqliteClient.readOnly),
        sql<{
          readonly thread_id: string;
          readonly project_id: string;
          readonly xwing_environment_id: string;
          readonly repository_source: string;
          readonly checkout_path: string;
          readonly environment_number: number | null;
          readonly environment_name: string;
          readonly first_selected_at: string;
          readonly last_selected_at: string;
          readonly thread_title: string;
          readonly archived_at: string | null;
          readonly settled_at: string | null;
        }>`
          SELECT u.thread_id, t.project_id, u.xwing_environment_id, u.repository_source,
            u.checkout_path, u.environment_number, u.environment_name,
            u.first_selected_at, u.last_selected_at, t.title AS thread_title,
            t.archived_at, json_extract(t.payload_json, '$.settledAt') AS settled_at
          FROM orchestration_v2_projection_development_environment_usage AS u
          JOIN orchestration_v2_projection_threads AS t ON t.thread_id = u.thread_id
          WHERE t.deleted_at IS NULL AND u.thread_id IN ${sql.in(allThreadIds)}
          ORDER BY u.last_selected_at DESC
        `.pipe(NodeSqliteClient.readOnly),
        sql<{
          readonly thread_id: string;
          readonly driver: string | null;
          readonly payload_json: string;
        }>`
          SELECT thread_id, driver, payload_json
          FROM orchestration_v2_projection_provider_threads
          WHERE thread_id IN ${sql.in(allThreadIds)}
        `.pipe(NodeSqliteClient.readOnly),
        sql<{
          readonly thread_id: string;
          readonly status: string;
          readonly updated_at: string;
          readonly payload_json: string;
        }>`
          SELECT thread_id, status, updated_at, payload_json
          FROM orchestration_v2_projection_turn_items
          WHERE thread_id IN ${sql.in(allThreadIds)} AND type = 'command_execution'
          ORDER BY updated_at DESC
          LIMIT ${MAX_COMMANDS_PER_SNAPSHOT}
        `.pipe(NodeSqliteClient.readOnly),
        sql<{
          readonly thread_id: string;
          readonly latest_at: string | null;
        }>`
          SELECT thread_id, MAX(updated_at) AS latest_at
          FROM orchestration_v2_projection_turn_items
          WHERE thread_id IN ${sql.in(allThreadIds)} AND type = 'file_change'
          GROUP BY thread_id
        `.pipe(NodeSqliteClient.readOnly),
      ],
      { concurrency: "unbounded" },
    );

    const latestRunByThread = new Map<
      ThreadId,
      {
        readonly status: string;
        readonly startedAt: string | null;
        readonly completedAt: string | null;
      }
    >();
    const activeRunStatusByThread = new Map<ThreadId, string>();
    for (const run of runRows) {
      const id = ThreadId.make(run.thread_id);
      if (!latestRunByThread.has(id)) {
        latestRunByThread.set(id, {
          status: run.status,
          startedAt: run.started_at ?? run.requested_at,
          completedAt: run.completed_at,
        });
      }
      if (
        !activeRunStatusByThread.has(id) &&
        (run.status === "preparing" ||
          run.status === "queued" ||
          run.status === "starting" ||
          run.status === "running" ||
          run.status === "waiting")
      ) {
        activeRunStatusByThread.set(id, run.status);
      }
    }

    const pendingReqByThread = new Map<
      ThreadId,
      { readonly count: number; readonly oldestAt: string | null }
    >();
    for (const req of requestRows) {
      pendingReqByThread.set(ThreadId.make(req.thread_id), {
        count: req.count,
        oldestAt: req.oldest_at,
      });
    }

    const threads: WorkMapSourceThread[] = [];
    for (const row of threadRows) {
      const decoded = decodeThread(row.payload_json);
      if (decoded._tag !== "Some") continue;
      const t = decoded.value;
      const id = ThreadId.make(row.thread_id);
      const latestRun = latestRunByThread.get(id);
      const activeRunStatus = activeRunStatusByThread.get(id) ?? null;
      const pendingReq = pendingReqByThread.get(id);
      const waitingQuestions = (t.waitingCounts?.question ?? 0) + (t.waitingCounts?.task ?? 0);
      const waitingOnUserCount = waitingQuestions + (pendingReq?.count ?? 0);
      const blockedOnThreadWait = subagents.some(
        (sub) =>
          sub.parentThreadId === id &&
          (sub.status === "pending" || sub.status === "running" || sub.status === "waiting"),
      );
      threads.push({
        id,
        projectId: ProjectId.make(row.project_id),
        title: row.title,
        branch: t.branch ?? null,
        worktreePath: t.worktreePath ?? null,
        developmentEnvironment: t.developmentEnvironment ?? null,
        linkedDevelopmentEnvironments: t.linkedDevelopmentEnvironments ?? [],
        parentThreadId: t.lineage?.parentThreadId ?? null,
        relationshipToParent: t.lineage?.relationshipToParent ?? null,
        rootThreadId: t.lineage?.rootThreadId ?? id,
        sideChat: t.lineage?.sideChat === true,
        delegatedFrom:
          t.delegatedFrom != null
            ? {
                environmentId: EnvironmentId.make(t.delegatedFrom.environmentId),
                threadId: t.delegatedFrom.threadId,
                title: t.delegatedFrom.title,
              }
            : null,
        delegateRole: t.delegateRole ?? null,
        latestRunStatus: latestRun?.status ?? null,
        latestRunStartedAt: latestRun?.startedAt ?? null,
        latestRunCompletedAt: latestRun?.completedAt ?? null,
        activeRunStatus,
        blockedOnThreadWait,
        waitingOnUserCount,
        waitingOnUserSince: pendingReq?.oldestAt ?? row.updated_at,
        pullRequests: t.pullRequests ?? [],
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        archivedAt: row.archived_at,
        settledAt: t.settledAt ?? null,
      });
    }

    const usageRows: OrchestrationV2DevelopmentEnvironmentUsage[] = usageRowsRaw.map((row) => ({
      threadId: ThreadId.make(row.thread_id),
      projectId: ProjectId.make(row.project_id),
      xwingEnvironmentId: row.xwing_environment_id,
      repositorySource: row.repository_source,
      checkoutPath: row.checkout_path,
      number: row.environment_number,
      name: row.environment_name,
      firstSelectedAt: row.first_selected_at,
      lastSelectedAt: row.last_selected_at,
      threadTitle: row.thread_title,
      archivedAt: row.archived_at,
      settledAt: row.settled_at,
      current: true,
    }));

    const providerSessionKeysByThread = new Map<ThreadId, Set<string>>();
    for (const row of providerRows) {
      const id = ThreadId.make(row.thread_id);
      const decoded = decodeProviderThreadPayload(row.payload_json);
      const nativeId =
        decoded._tag === "Some" ? decoded.value.nativeThreadRef?.nativeId : undefined;
      const harness =
        row.driver === "codex" ? "codex" : row.driver === "claudeAgent" ? "claude-code" : null;
      if (!nativeId || !harness) continue;
      const set = providerSessionKeysByThread.get(id) ?? new Set<string>();
      set.add(`${harness}:${nativeId}`);
      providerSessionKeysByThread.set(id, set);
    }

    const commands: WorkMapSourceCommand[] = [];
    for (const row of commandRows) {
      const decoded = decodeCommandPayload(row.payload_json);
      if (decoded._tag !== "Some" || !decoded.value.input) continue;
      commands.push({
        threadId: ThreadId.make(row.thread_id),
        input: decoded.value.input,
        status: row.status,
        exitCode: decoded.value.exitCode ?? null,
        outputIndicatesFailure: decoded.value.outputIndicatesFailure === true,
        startedAt: decoded.value.startedAt ?? null,
        completedAt: decoded.value.completedAt ?? null,
        updatedAt: row.updated_at,
      });
    }

    const latestFileChangeAtByThread = new Map<ThreadId, string>();
    for (const row of fileChangeRows) {
      if (row.latest_at)
        latestFileChangeAtByThread.set(ThreadId.make(row.thread_id), row.latest_at);
    }

    return {
      threads,
      subagents,
      usageRows,
      commands,
      latestFileChangeAtByThread,
      providerSessionKeysByThread,
    };
  });

  const snapshot: WorkMapService["Service"]["snapshot"] = Effect.fn("WorkMapService.snapshot")(
    function* (input) {
      const now = yield* Clock.currentTimeMillis;
      const windowHours = input?.windowHours ?? DEFAULT_WINDOW_HOURS;
      const windowMs = windowHours * HOUR_MS;
      const cutoffIso = DateTime.formatIso(DateTime.makeUnsafe(now - windowMs));

      const compute = Effect.gen(function* () {
        const [projectShells, db, catalogResult] = yield* Effect.all(
          [
            projectsService.listShells().pipe(Effect.orElseSucceed(() => [])),
            readDatabase(cutoffIso, input?.threadId).pipe(
              Effect.orElseSucceed(() => ({
                threads: [] as ReadonlyArray<WorkMapSourceThread>,
                subagents: [] as ReadonlyArray<WorkMapSourceSubagent>,
                usageRows: [] as ReadonlyArray<OrchestrationV2DevelopmentEnvironmentUsage>,
                commands: [] as ReadonlyArray<WorkMapSourceCommand>,
                latestFileChangeAtByThread: new Map<ThreadId, string>(),
                providerSessionKeysByThread: new Map<ThreadId, ReadonlySet<string>>(),
              })),
            ),
            Cache.get(catalogCache, "catalog"),
          ],
          { concurrency: "unbounded" },
        );

        const degraded: WorkMapDegradedReason[] = [];
        if (catalogResult.degraded) degraded.push(catalogResult.degraded);

        const projects = new Map<ProjectId, WorkMapSourceProject>(
          projectShells
            .filter((project) => project.archivedAt == null)
            .map((project) => [
              project.id,
              {
                id: project.id,
                title: project.title,
                workspaceRoot: project.workspaceRoot,
                defaultBranch: null,
              },
            ]),
        );

        // Identify explicitly referenced Xwing environments first so they are prioritized under caps.
        const explicitEnvIds = new Set<XwingEnvironmentId>();
        const recentEnvIds = new Set<XwingEnvironmentId>();
        const catalogById = new Map(catalogResult.entries.map((env) => [env.id, env]));
        const addExplicitEnvById = (id: string | undefined) => {
          if (!id) return;
          const match = catalogById.get(id as XwingEnvironmentId);
          if (match) explicitEnvIds.add(match.id);
        };

        for (const thread of db.threads) {
          addExplicitEnvById(thread.developmentEnvironment?.xwingEnvironmentId);
          for (const linked of thread.linkedDevelopmentEnvironments) {
            addExplicitEnvById(linked.xwingEnvironmentId);
          }
        }
        for (const usage of db.usageRows) addExplicitEnvById(usage.xwingEnvironmentId);

        // Match command targets against the catalog so cross-project/cross-branch envs are inspected too.
        for (const cmd of db.commands) {
          for (const analyzed of analyzeWorkMapCommandOperations(cmd.input)) {
            for (const ref of analyzed.sessionRefs) {
              const match = catalogResult.entries.find(
                (env) =>
                  env.id === ref ||
                  (env.number !== undefined && String(env.number) === ref) ||
                  env.name === ref,
              );
              if (match) explicitEnvIds.add(match.id);
            }
            for (const rawPath of analyzed.paths) {
              const norm = normalizePath(rawPath);
              for (const env of catalogResult.entries) {
                const root = normalizePath(env.rootPath);
                if (norm === root || norm.startsWith(`${root}/`)) {
                  explicitEnvIds.add(env.id);
                }
              }
            }
          }
        }

        // For full-environment Work map requests (not thread-scoped Links), also include recently
        // updated environments so Xwing-event-only attribution works without scanning all 150+.
        if (input?.threadId === undefined) {
          for (const env of catalogResult.entries) {
            if (explicitEnvIds.has(env.id)) continue;
            const updatedMs = Date.parse(env.updatedAt);
            if (!Number.isNaN(updatedMs) && now - updatedMs <= windowMs) {
              recentEnvIds.add(env.id);
            }
          }
        }

        const prioritizedEnvs = [
          ...[...explicitEnvIds]
            .map((id) => catalogById.get(id)!)
            .filter(Boolean)
            .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
          ...[...recentEnvIds]
            .map((id) => catalogById.get(id)!)
            .filter(Boolean)
            .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
        ];
        const envsToInspect = prioritizedEnvs.slice(0, MAX_INSPECTED_ENVS);

        // Read events.jsonl (bounded + cached) for all referenced envs, xwing env context (bounded)
        // for active ones, and `.xwing` manifest annotations for archived/uninspected envs when catalog omits them.
        const xwingDetails = new Map<XwingEnvironmentId, XwingEnvironmentDetail>();
        const xwingEvents = new Map<XwingEnvironmentId, ReadonlyArray<XwingEnvironmentEvent>>();
        const enrichedCatalogById = new Map<XwingEnvironmentId, XwingEnvironmentSummary>();
        let inspectFailures = 0;

        const mergeManifest = (
          env: XwingEnvironmentSummary,
          manifest: {
            readonly ticket?: string;
            readonly tickets?: XwingEnvironmentSummary["tickets"];
            readonly pullRequests?: XwingEnvironmentSummary["pullRequests"];
          },
        ): XwingEnvironmentSummary => ({
          ...env,
          ...(env.ticket === undefined && manifest.ticket !== undefined
            ? { ticket: manifest.ticket }
            : {}),
          ...(env.tickets === undefined && manifest.tickets !== undefined
            ? { tickets: manifest.tickets }
            : {}),
          ...(env.pullRequests === undefined && manifest.pullRequests !== undefined
            ? { pullRequests: manifest.pullRequests }
            : {}),
        });

        const inspectCompleted = yield* Effect.forEach(
          envsToInspect,
          (env) =>
            Effect.gen(function* () {
              const needsManifestFallback =
                env.tickets === undefined || env.pullRequests === undefined;
              const [events, inspected, manifest] = yield* Effect.all(
                [
                  Cache.get(eventsCache, env.rootPath),
                  env.status === "active"
                    ? Cache.get(inspectCache, env.id)
                    : Effect.succeed({ detail: null, failed: false as const }),
                  env.status === "archived" && needsManifestFallback
                    ? Cache.get(manifestCache, env.rootPath)
                    : Effect.succeed(null),
                ],
                { concurrency: 3 },
              );
              if (events.length > 0) xwingEvents.set(env.id, events);
              if (inspected.detail) xwingDetails.set(env.id, inspected.detail);
              else if (inspected.failed) {
                inspectFailures += 1;
                if (needsManifestFallback) {
                  const fallbackManifest = yield* Cache.get(manifestCache, env.rootPath);
                  if (fallbackManifest) {
                    enrichedCatalogById.set(env.id, mergeManifest(env, fallbackManifest));
                  }
                }
              }
              if (manifest) {
                enrichedCatalogById.set(env.id, mergeManifest(env, manifest));
              }
            }),
          { concurrency: INSPECT_CONCURRENCY },
        ).pipe(Effect.timeoutOption(`${INSPECT_PHASE_BUDGET_MS} millis`));

        if (inspectCompleted._tag === "None") {
          degraded.push({
            source: "Xwing inspection",
            reason: "timed-out",
            detail: "Some Xwing environment inspections timed out; showing partial results.",
          });
        } else if (inspectFailures > 0) {
          degraded.push({
            source: "Xwing inspection",
            reason: "partial",
            detail: `Could not inspect ${inspectFailures} active Xwing environment${inspectFailures === 1 ? "" : "s"}.`,
          });
        }

        // Targeted git checks (budgeted so slow repos degrade partially without erasing the map):
        // 1. Active Xwing repos -> commit timestamp for freshness + ancestry/cherry landing check
        //    against the resolved `remoteBase ?? base` revision (even at ahead === 0).
        // 2. Non-Xwing worktree and in-place branch checkouts -> cached status + base comparison.
        const gitChecks = new Map<string, WorkMapGitCheckResult>();

        const xwingGitCandidates: Array<{
          readonly path: string;
          readonly baseTarget: string;
          readonly head: string;
          readonly branch: string;
          readonly ahead: number;
          readonly behind: number;
          readonly dirty: boolean;
          readonly checkLanding: boolean;
        }> = [];

        for (const detail of xwingDetails.values()) {
          const events = xwingEvents.get(detail.id) ?? [];
          for (const repo of detail.repositories) {
            if (!repo.headRevision) continue;
            const baseTarget = repo.remoteBase ?? repo.base;
            const hasMatchingHeadLandEvent = events.some(
              (ev) =>
                ev.type === "land" &&
                ev.details?.merged === "true" &&
                ev.details?.candidate_commit === repo.headRevision &&
                (!ev.repository || ev.repository === repo.name),
            );
            const checkLanding =
              !repo.dirty &&
              !hasMatchingHeadLandEvent &&
              baseTarget !== "" &&
              !DEFAULT_BRANCH_NAMES.has(repo.branch);
            xwingGitCandidates.push({
              path: repo.path,
              baseTarget,
              head: repo.headRevision,
              branch: repo.branch,
              ahead: repo.ahead,
              behind: repo.behind,
              dirty: repo.dirty,
              checkLanding,
            });
          }
        }

        const xwingPaths = new Set<string>(
          catalogResult.entries.flatMap((env) =>
            env.repositories.map((repo) => normalizePath(repo.path)),
          ),
        );
        const nonXwingCheckouts = new Set<string>();
        for (const thread of db.threads) {
          if (thread.developmentEnvironment) continue;
          const checkout =
            thread.worktreePath ??
            (thread.branch !== null
              ? (projects.get(thread.projectId)?.workspaceRoot ?? null)
              : null);
          if (!checkout) continue;
          const norm = normalizePath(checkout);
          if (!xwingPaths.has(norm)) nonXwingCheckouts.add(norm);
        }

        const gitPhaseCompleted = yield* Effect.all(
          [
            Effect.forEach(
              xwingGitCandidates.slice(0, MAX_GIT_CHECKS),
              (candidate) =>
                Effect.gen(function* () {
                  const headCommitAt = yield* Cache.get(
                    headCommitTimeCache,
                    `${candidate.path}\u0000${candidate.head}`,
                  );
                  let mergedBy: "git_ancestry" | "git_cherry" | null = null;
                  let branchMoved = false;
                  if (candidate.checkLanding) {
                    const baseSha = yield* Cache.get(
                      refShaCache,
                      `${candidate.path}\u0000${candidate.baseTarget}`,
                    );
                    if (baseSha) {
                      mergedBy = yield* Cache.get(
                        cherryCache,
                        `${candidate.path}\u0000${baseSha}\u0000${candidate.head}`,
                      );
                      if (mergedBy === "git_ancestry" && candidate.branch) {
                        branchMoved = yield* Cache.get(
                          branchMovedCache,
                          `${candidate.path}\u0000${candidate.branch}`,
                        );
                      }
                    }
                  }
                  if (mergedBy !== null || headCommitAt !== null) {
                    gitChecks.set(normalizePath(candidate.path), {
                      branch: candidate.branch,
                      base: candidate.baseTarget,
                      headRevision: candidate.head,
                      headCommitAt,
                      ahead: candidate.ahead,
                      behind: candidate.behind,
                      dirty: candidate.dirty,
                      allCommitsInBase: mergedBy,
                      branchMoved,
                    });
                  }
                }),
              { concurrency: GIT_CONCURRENCY },
            ),
            Effect.forEach(
              [...nonXwingCheckouts].slice(0, MAX_GIT_CHECKS),
              (checkout) =>
                Effect.gen(function* () {
                  const check = yield* Cache.get(branchStatusCache, checkout);
                  if (!check) return;
                  const headCommitAt = check.headRevision
                    ? yield* Cache.get(
                        headCommitTimeCache,
                        `${checkout}\u0000${check.headRevision}`,
                      )
                    : null;
                  let allCommitsInBase = check.allCommitsInBase;
                  let branchMoved = false;
                  if (
                    !check.dirty &&
                    check.base &&
                    check.headRevision &&
                    check.branch !== null &&
                    !DEFAULT_BRANCH_NAMES.has(check.branch)
                  ) {
                    const baseSha = yield* Cache.get(refShaCache, `${checkout}\u0000${check.base}`);
                    if (baseSha) {
                      allCommitsInBase = yield* Cache.get(
                        cherryCache,
                        `${checkout}\u0000${baseSha}\u0000${check.headRevision}`,
                      );
                      if (allCommitsInBase === "git_ancestry") {
                        branchMoved = yield* Cache.get(
                          branchMovedCache,
                          `${checkout}\u0000${check.branch}`,
                        );
                      }
                    }
                  }
                  gitChecks.set(checkout, {
                    ...check,
                    headCommitAt,
                    allCommitsInBase,
                    branchMoved,
                  });
                }),
              { concurrency: GIT_CONCURRENCY },
            ),
          ],
          { concurrency: 2 },
        ).pipe(Effect.timeoutOption(`${GIT_PHASE_BUDGET_MS} millis`));

        if (gitPhaseCompleted._tag === "None") {
          degraded.push({
            source: "Git checks",
            reason: "timed-out",
            detail: "Some Git checks timed out; showing partial results.",
          });
        }

        return deriveEnvironmentWorkMap({
          now,
          windowMs,
          includeHistorical: input?.threadId !== undefined,
          projects,
          threads: db.threads,
          subagents: db.subagents,
          usageRows: db.usageRows,
          commands: db.commands,
          latestFileChangeAtByThread: db.latestFileChangeAtByThread,
          providerSessionKeysByThread: db.providerSessionKeysByThread,
          xwingAvailable: catalogResult.available,
          xwingCatalog: catalogResult.entries.map((env) => enrichedCatalogById.get(env.id) ?? env),
          xwingDetails,
          xwingEvents,
          gitChecks,
          degraded,
        });
      });

      return yield* compute.pipe(
        Effect.timeout(`${REQUEST_DEADLINE_MS} millis`),
        Effect.orElseSucceed(
          () =>
            ({
              generatedAt: now,
              xwingAvailable: false,
              lanes: [],
              pieces: [],
              degraded: [
                {
                  source: "Work map",
                  reason: "timed-out",
                  detail: `Reading work map state took longer than ${REQUEST_DEADLINE_MS / 1000} seconds.`,
                },
              ],
            }) satisfies WorkMapEnvironmentSnapshot,
        ),
      );
    },
  );

  return WorkMapService.of({ snapshot });
});

export const layer = Layer.effect(WorkMapService, make);

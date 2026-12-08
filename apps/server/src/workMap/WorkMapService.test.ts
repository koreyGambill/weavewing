import { expect, it } from "@effect/vitest";
import {
  ProjectId,
  ThreadId,
  XwingEnvironmentId,
  XwingUnavailableError,
  type XwingEnvironmentDetail,
  type XwingEnvironmentEvent,
  type XwingEnvironmentSummary,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as XwingEnvironments from "../xwing/XwingEnvironments.ts";
import * as WorkMapService from "./WorkMapService.ts";

const ENV_ID = XwingEnvironmentId.make("aaaa111122223333");
const PROJECT_ID = ProjectId.make("proj-1");
const NOW_MS = Date.parse("2026-12-03T20:00:00.000Z");
const NOW_ISO = DateTime.formatIso(DateTime.makeUnsafe(NOW_MS));

function threadPayload(id: string, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id,
    projectId: PROJECT_ID,
    title: id,
    branch: null,
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    archivedAt: null,
    deletedAt: null,
    settledAt: null,
    ...overrides,
  });
}

it.effect(
  "reads finished subagents, usage, commands, and Xwing events from SQLite and supports threadId scoping",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const sql = yield* SqlClient.SqlClient;
      const nowIso = NOW_ISO;
      const leadId = ThreadId.make("lead-sql");
      const implId = ThreadId.make("impl-sql");
      const revId = ThreadId.make("rev-sql");
      const otherLeadId = ThreadId.make("other-lead");

      yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
        VALUES (${leadId},${PROJECT_ID},'Lead','codex','full-access','default',${nowIso},${nowIso},${threadPayload(leadId, { title: "Lead" })})`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
        VALUES (${implId},${PROJECT_ID},'Impl','codex','full-access','default',${nowIso},${nowIso},${threadPayload(
          implId,
          {
            title: "Impl piece",
            branch: "weave/sql-piece",
            delegateRole: "implementation",
            lineage: {
              parentThreadId: leadId,
              relationshipToParent: "subagent",
              rootThreadId: leadId,
            },
            developmentEnvironment: {
              xwingEnvironmentId: ENV_ID,
              repositorySource: "/code/weavewing",
              checkoutPath: "/home/dev/.xwing/envs/2250/weavewing",
              number: 2250,
              name: "sql-piece",
              selectedAt: nowIso,
            },
          },
        )})`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
        VALUES (${revId},${PROJECT_ID},'Review','codex','full-access','default',${nowIso},${nowIso},${threadPayload(
          revId,
          {
            title: "Review #2250",
            branch: "weave/sql-piece",
            delegateRole: "review",
            lineage: {
              parentThreadId: leadId,
              relationshipToParent: "subagent",
              rootThreadId: leadId,
            },
          },
        )})`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
        VALUES (${otherLeadId},${PROJECT_ID},'Unrelated','codex','full-access','default',${nowIso},${nowIso},${threadPayload(otherLeadId, { title: "Unrelated", branch: "feat/other" })})`;

      for (const [runId, threadId] of [
        ["run-impl", implId],
        ["run-rev", revId],
      ] as const) {
        yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json)
          VALUES (${runId},${threadId},1,'codex','completed',${nowIso},${nowIso},${JSON.stringify({ startedAt: nowIso })})`;
      }

      yield* sql`INSERT INTO orchestration_v2_projection_subagents (subagent_id,thread_id,parent_node_id,provider,child_thread_id,origin,status,started_at,completed_at,updated_at,payload_json)
        VALUES ('sub-impl',${leadId},'node-1','codex',${implId},'app_owned','completed',${nowIso},${nowIso},${nowIso},${JSON.stringify({ delegateRole: "implementation", title: "SQL piece", prompt: "build" })})`;
      yield* sql`INSERT INTO orchestration_v2_projection_subagents (subagent_id,thread_id,parent_node_id,provider,child_thread_id,origin,status,started_at,completed_at,updated_at,payload_json)
        VALUES ('sub-rev',${leadId},'node-1','codex',${revId},'app_owned','completed',${nowIso},${nowIso},${nowIso},${JSON.stringify({ delegateRole: "review", title: "Review #2250", prompt: "review #2250" })})`;

      yield* sql`INSERT INTO orchestration_v2_projection_development_environment_usage (thread_id,xwing_environment_id,repository_source,checkout_path,environment_number,environment_name,first_selected_at,last_selected_at)
        VALUES (${implId},${ENV_ID},'/code/weavewing','/home/dev/.xwing/envs/2250/weavewing',2250,'sql-piece',${nowIso},${nowIso})`;

      const service = yield* WorkMapService.WorkMapService;
      const scoped = yield* service.snapshot({ threadId: leadId });
      expect(scoped.xwingAvailable).toBe(true);
      expect(scoped.pieces).toHaveLength(1);
      expect(scoped.pieces[0]).toMatchObject({
        xwingNumber: 2250,
        stage: "ready_to_land",
        pullRequests: [{ url: "https://github.com/org/weavewing/pull/55", number: 55 }],
      });
    }).pipe(
      Effect.provide(
        WorkMapService.layer.pipe(
          Layer.provide(
            Layer.mock(ProjectService.ProjectService)({
              listShells: () =>
                Effect.succeed([
                  {
                    id: PROJECT_ID,
                    title: "weavewing",
                    workspaceRoot: "/code/weavewing",
                    archivedAt: null,
                    createdAt: NOW_ISO,
                    updatedAt: NOW_ISO,
                  } as never,
                ]),
            }),
          ),
          Layer.provide(
            Layer.succeed(XwingEnvironments.XwingEnvironments, {
              list: () =>
                Effect.succeed([
                  {
                    id: ENV_ID,
                    number: 2250,
                    name: "sql-piece",
                    status: "active",
                    rootPath: "/home/dev/.xwing/envs/2250",
                    createdAt: NOW_ISO,
                    updatedAt: NOW_ISO,
                    repositories: [
                      {
                        name: "weavewing",
                        sourcePath: "/code/weavewing",
                        path: "/home/dev/.xwing/envs/2250/weavewing",
                        branch: "weave/sql-piece",
                        present: true,
                      },
                    ],
                    pullRequests: [
                      {
                        value: "https://github.com/org/weavewing/pull/55",
                        title: "SQL piece PR",
                        createdAt: NOW_ISO,
                      },
                    ],
                  } satisfies XwingEnvironmentSummary,
                ]),
              inspect: () =>
                Effect.succeed({
                  id: ENV_ID,
                  number: 2250,
                  name: "sql-piece",
                  rootPath: "/home/dev/.xwing/envs/2250",
                  status: "ready",
                  createdAt: NOW_ISO,
                  updatedAt: NOW_ISO,
                  repositories: [
                    {
                      name: "weavewing",
                      sourcePath: "/code/weavewing",
                      path: "/home/dev/.xwing/envs/2250/weavewing",
                      branch: "weave/sql-piece",
                      base: "origin/main",
                      headRevision: "sha-sql",
                      ahead: 1,
                      behind: 0,
                      dirty: false,
                      published: false,
                      stale: false,
                    },
                  ],
                  health: { status: "healthy", checks: [] },
                  applications: { runs: [], truncated: false },
                  agentSessions: [],
                } satisfies XwingEnvironmentDetail),
              readEvents: () =>
                Effect.succeed([
                  {
                    id: "ev-test",
                    at: NOW_ISO,
                    type: "app.command",
                    repository: "weavewing",
                    details: {
                      verb: "test",
                      command: "test",
                      head_revision: "sha-sql",
                      dirty: "false",
                      exit_code: "0",
                    },
                  } satisfies XwingEnvironmentEvent,
                ]),
            }),
          ),
          Layer.provide(
            Layer.mock(GitVcsDriver.GitVcsDriver)({
              execute: (input) =>
                input.args[0] === "show"
                  ? Effect.succeed({
                      exitCode: 0,
                      stdout: DateTime.formatIso(DateTime.makeUnsafe(NOW_MS - 30 * 60_000)),
                      stderr: "",
                    } as never)
                  : Effect.succeed({ exitCode: 1, stdout: "", stderr: "" } as never),
            }),
          ),
          Layer.provideMerge(Sqlite.layerMemory),
        ),
      ),
    ),
);

it.effect("degrades cleanly without errors when Xwing is not installed", () =>
  Effect.gen(function* () {
    const service = yield* WorkMapService.WorkMapService;
    const result = yield* service.snapshot({});
    expect(result.xwingAvailable).toBe(false);
    expect(result.degraded).toEqual([]);
    expect(result.pieces).toEqual([]);
  }).pipe(
    Effect.provide(
      WorkMapService.layer.pipe(
        Layer.provide(
          Layer.mock(ProjectService.ProjectService)({ listShells: () => Effect.succeed([]) }),
        ),
        Layer.provide(
          Layer.succeed(XwingEnvironments.XwingEnvironments, {
            list: () =>
              Effect.fail(new XwingUnavailableError({ command: "xwing", cause: undefined })),
            inspect: () =>
              Effect.fail(new XwingUnavailableError({ command: "xwing", cause: undefined })),
          }),
        ),
        Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
        Layer.provideMerge(Sqlite.layerMemory),
      ),
    ),
  ),
);

it.effect(
  "distinguishes ordinary reflog commits from base-only fast-forwards at the service boundary",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json
      ) VALUES
        (
          'thread-ff-commit',
          ${PROJECT_ID},
          'Committed feature',
          'codex',
          'full-access',
          'default',
          ${NOW_ISO},
          ${NOW_ISO},
          ${JSON.stringify({
            branch: "feat/ordinary-commit",
            worktreePath: "/tmp/wt/ordinary-commit",
            lineage: { rootThreadId: "thread-ff-commit", sideChat: false },
          })}
        ),
        (
          'thread-ff-base-only',
          ${PROJECT_ID},
          'Base-only pull',
          'codex',
          'full-access',
          'default',
          ${NOW_ISO},
          ${NOW_ISO},
          ${JSON.stringify({
            branch: "feat/base-only",
            worktreePath: "/tmp/wt/base-only",
            lineage: { rootThreadId: "thread-ff-base-only", sideChat: false },
          })}
        )
    `;

      const service = yield* WorkMapService.WorkMapService;
      const result = yield* service.snapshot({});
      const committed = result.pieces.find((piece) => piece.branch === "feat/ordinary-commit");
      const baseOnly = result.pieces.find((piece) => piece.branch === "feat/base-only");
      expect(committed?.stage).toBe("landed");
      expect(committed?.land?.source).toBe("git_ancestry");
      expect(baseOnly?.stage).toBe("briefed");
    }).pipe(
      Effect.provide(
        WorkMapService.layer.pipe(
          Layer.provide(
            Layer.mock(ProjectService.ProjectService)({
              listShells: () =>
                Effect.succeed([
                  {
                    id: PROJECT_ID,
                    title: "weavewing",
                    workspaceRoot: "/code/weavewing",
                    archivedAt: null,
                  } as never,
                ]),
            }),
          ),
          Layer.provide(
            Layer.succeed(XwingEnvironments.XwingEnvironments, {
              list: () =>
                Effect.fail(new XwingUnavailableError({ command: "xwing", cause: undefined })),
              inspect: () =>
                Effect.fail(new XwingUnavailableError({ command: "xwing", cause: undefined })),
            }),
          ),
          Layer.provide(
            Layer.mock(GitVcsDriver.GitVcsDriver)({
              resolvePrimaryRemoteName: () => Effect.succeed("origin"),
              resolveDefaultBranchName: () => Effect.succeed("main"),
              execute: (input) => {
                const isCommitted = input.cwd === "/tmp/wt/ordinary-commit";
                const branch = isCommitted ? "feat/ordinary-commit" : "feat/base-only";
                const sha = isCommitted ? "sha-commit-2" : "sha-base-2";
                if (input.args[0] === "status") {
                  return Effect.succeed({
                    exitCode: 0,
                    stdout: `# branch.oid ${sha}\n# branch.head ${branch}\n`,
                    stderr: "",
                  } as never);
                }
                if (input.args[0] === "rev-list") {
                  return Effect.succeed({ exitCode: 0, stdout: "0\t0\n", stderr: "" } as never);
                }
                if (input.args[0] === "show") {
                  return Effect.succeed({
                    exitCode: 0,
                    stdout: `${NOW_ISO}\n`,
                    stderr: "",
                  } as never);
                }
                if (input.args[0] === "rev-parse") {
                  return Effect.succeed({ exitCode: 0, stdout: `${sha}\n`, stderr: "" } as never);
                }
                if (input.args[0] === "merge-base") {
                  return Effect.succeed({ exitCode: 0, stdout: "", stderr: "" } as never);
                }
                if (input.args[0] === "log" && input.args[1] === "-g") {
                  const stdout = isCommitted
                    ? "sha-commit-2\tcommit: implement feature\nsha-base-1\tbranch: Created from HEAD\n"
                    : "sha-base-2\tpull: Fast-forward\nsha-base-1\tbranch: Created from HEAD\n";
                  return Effect.succeed({ exitCode: 0, stdout, stderr: "" } as never);
                }
                return Effect.succeed({ exitCode: 1, stdout: "", stderr: "" } as never);
              },
            }),
          ),
          Layer.provideMerge(Sqlite.layerMemory),
        ),
      ),
    ),
);

import { EnvironmentId, ThreadId } from "@weave/contracts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- The fixture uses the persisted workspace filename hash.
import * as NodeCrypto from "node:crypto";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as SqlClient from "effect/sql/SqlClient";

import { TEST_COPY_MARKER } from "../src/environment/ServerEnvironmentLabel.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import { readGroupProjection } from "../src/orchestration-v2/groups/GroupStore.ts";
import { runMigrations } from "../src/persistence/Migrations.ts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import { runMigrateDevDb } from "./migrate-dev-db.ts";

const withDatabase = <A, E, R>(
  databasePath: string,
  effect: Effect.Effect<A, E, R | SqlClient.SqlClient>,
) => effect.pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath })));

const insertPeerLink = (sql: SqlClient.SqlClient) => sql`INSERT INTO peer_environment_links
  (environment_id, secret_name, label, urls_json, access, linked_at, expires_at)
  VALUES ('environment-box', 'peer-link-box', 'Box', '["https://box.example"]', 'auto',
    '2026-08-01', '2027-08-01')`;

const createFixtureSource = Effect.fn("createMigrateDevDbFixtureSource")(function* (
  baseDir: string,
  toMigrationInclusive?: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stateDir = path.join(baseDir, "userdata");
  const databasePath = path.join(stateDir, "statev2.sqlite");
  yield* fs.makeDirectory(stateDir, { recursive: true });
  yield* withDatabase(
    databasePath,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive });

      const scripts = JSON.stringify([
        { id: "lint", name: "Lint", command: "vp lint", icon: "lint", runOnWorktreeCreate: false },
        {
          id: "teardown",
          name: "Teardown",
          command: "./teardown",
          icon: "configure",
          runOnWorktreeCreate: false,
          runOnSettle: true,
        },
      ]);
      yield* sql`INSERT INTO projection_projects
        (project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at)
        VALUES
        ('project-kept', 'Kept', '/tmp/kept', ${scripts}, '2026-08-01', '2026-08-01', NULL),
        ('project-deleted', 'Deleted', '/tmp/deleted', '[]', '2026-08-01', '2026-08-02', '2026-08-02')`;

      const forkPayload =
        '{"lineage":{"parentThreadId":"stopped-thread","relationshipToParent":"fork","rootThreadId":"stopped-thread"}}';
      const subagentPayload =
        '{"lineage":{"parentThreadId":"subagent-parent","relationshipToParent":"subagent","rootThreadId":"subagent-parent"},"forkedFrom":{"type":"node","nodeId":"node-1"}}';
      const watchedPayload = JSON.stringify({
        pullRequests: [
          {
            host: "github.com",
            repository: "owner/repo",
            number: 7,
            url: "https://github.com/owner/repo/pull/7",
            source: "agent",
            linkedAt: "2026-08-01T00:00:00.000Z",
            snapshot: null,
            stack: null,
            watch: {
              startedAt: "2026-08-01T00:00:00.000Z",
              headSha: null,
              failedChecks: [],
              passed: false,
              passedChecks: [],
              remarksThrough: "2026-08-01T00:00:00.000Z",
              remarkIds: [],
              conflicting: false,
              wakes: 0,
            },
          },
        ],
      });
      const threads = [
        ["stopped-thread", "project-kept", "completed", watchedPayload, "2026-08-01"],
        ["fork-thread", "project-kept", "completed", forkPayload, "2026-08-02"],
        ["running-thread", "project-kept", "running", "{}", "2026-08-05"],
        ["settled-thread", "project-kept", "completed", '{"settledAt":"2026-08-01"}', "2026-08-05"],
        [
          "archived-thread",
          "project-kept",
          "completed",
          '{"archivedAt":"2026-08-01"}',
          "2026-08-05",
        ],
        [
          "limit-thread",
          "project-kept",
          "completed",
          '{"limitRecovery":{"autoResume":true}}',
          "2026-08-05",
        ],
        ["subagent-parent", "project-kept", "completed", "{}", "2026-08-05"],
        ["subagent-child", "project-kept", "completed", subagentPayload, "2026-08-05"],
        ["deleted-project-thread", "project-deleted", "completed", "{}", "2026-08-05"],
      ] as const;
      for (const [threadId, projectId, runStatus, payload, updatedAt] of threads) {
        yield* sql`INSERT INTO orchestration_v2_projection_threads
          (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
          VALUES (${threadId}, ${projectId}, ${threadId}, 'codex', 'full-access', 'default', '2026-08-01', ${updatedAt}, ${payload})`;
        yield* sql`INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
          VALUES (${`run-${threadId}`}, ${threadId}, 1, 'codex', ${runStatus}, '2026-08-01', '{}')`;
        yield* sql`INSERT INTO orchestration_events
          (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version)
          VALUES (${`event-${threadId}`}, 'thread', ${threadId}, 0, 'thread.created', '2026-08-01', 'user', '{}', '{}', 2)`;
      }
      // A V1 thread the server already imported must not trip the legacy guard.
      yield* sql`INSERT INTO projection_threads
        (thread_id, project_id, title, model_selection_json, runtime_mode, created_at, updated_at)
        VALUES ('stopped-thread', 'project-kept', 'stopped-thread',
          '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', '2026-08-01', '2026-08-01')`;
      yield* sql`INSERT INTO orchestration_v2_projection_provider_sessions
        (provider_session_id, thread_id, provider, status, updated_at, payload_json)
        VALUES ('session-shared', 'running-thread', 'codex', 'stopped', '2026-08-01', '{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_provider_session_bindings
        (provider_session_id, thread_id)
        VALUES ('session-shared', 'running-thread'), ('session-shared', 'stopped-thread')`;
      yield* sql`INSERT INTO orchestration_v2_projection_context_transfers
        (context_transfer_id, source_thread_id, target_thread_id, type, status, updated_at, payload_json)
        VALUES ('transfer-1', 'archived-thread', 'stopped-thread', 'provider_handoff', 'completed', '2026-08-01', '{}')`;
      yield* sql`INSERT INTO scheduled_tasks
        (task_id, title, prompt, enabled, schedule_json, project_id, workspace_strategy_json,
          model_selection_json, runtime_mode, interaction_mode, created_by, creation_source,
          created_at, updated_at, last_run_status, run_count)
        VALUES ('task-1', 'Nightly', 'Run it', 1, '{}', 'project-kept', '{}', '{}',
          'full-access', 'default', 'user', 'user', '2026-08-01', '2026-08-01', 'never', 0)`;
      yield* sql`INSERT INTO scheduled_task_webhook_replay_keys
        (task_id, replay_key, delivery_id, expires_at)
        VALUES ('task-1', 'replay-1', 'delivery-1', 1900000000000)`;
      yield* sql`INSERT INTO scheduled_task_webhook_pending
        (delivery_id, task_id, coalesce_key, due_at, task_json, request_json, delivery_ids_json)
        VALUES ('delivery-1', 'task-1', 'key-1', 1900000000000, '{}', '{}', '[]')`;
      yield* sql`INSERT INTO auth_sessions (session_id, subject, scopes, method, issued_at, expires_at)
        VALUES ('session-1', 'user', '[]', 'pairing', '2026-08-01', '2027-08-01')`;
      if (toMigrationInclusive === undefined) yield* insertPeerLink(sql);
    }),
  );
  return databasePath;
});

const groupPayload = (
  id: string,
  kind: "initiative" | "goal" | "group",
  fields: Record<string, unknown>,
) =>
  JSON.stringify({
    id,
    kind,
    name: "Fixture",
    parentId: null,
    order: 0,
    notes: "",
    notesEditedAt: null,
    status: kind === "initiative" ? "active" : null,
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    homeProject: { projectId: "project-kept", environmentId: "source-id" },
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ...fields,
  });

it.layer(NodeServices.layer)("migrate-dev-db", (it) => {
  it.effect("copies an inactive lead, its local groups, and only its referenced mock", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped();
      const destDir = yield* fs.makeTempDirectoryScoped();
      const source = yield* createFixtureSource(sourceDir);
      const sourceState = path.dirname(source);
      const destinationState = path.join(destDir, "userdata");
      yield* fs.makeDirectory(destinationState);
      yield* fs.writeFileString(path.join(sourceState, "environment-id"), "source-id");
      yield* fs.writeFileString(path.join(destinationState, "environment-id"), "dev-id");
      yield* withDatabase(
        source,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE orchestration_v2_projection_threads
            SET payload_json = ${JSON.stringify({
              createdBy: "user",
              creationSource: "web",
              id: "running-thread",
              projectId: "project-kept",
              title: "Active lead",
              providerInstanceId: "codex",
              modelSelection: { instanceId: "codex", model: "gpt-5.4" },
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              activeProviderThreadId: null,
              createdAt: "2026-08-01T00:00:00.000Z",
              updatedAt: "2026-08-01T00:00:00.000Z",
              archivedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
              deletedAt: null,
              waiting: [],
              waitingCounts: { question: 0, task: 0, answer: 1, owed: 1 },
            })}
            WHERE thread_id = 'running-thread'`;
          const initiative = "00000000-0000-4000-8000-000000000001";
          const goal = "00000000-0000-4000-8000-000000000002";
          const remote = "00000000-0000-4000-8000-000000000003";
          const updatedAt = "2026-08-01T00:00:00.000Z";
          const common = {
            name: "Fixture",
            parentId: null,
            order: 0,
            notes: "",
            notesEditedAt: null,
            status: "active",
            statusChangedAt: null,
            briefRef: null,
            trackerLinks: [],
            homeProject: { projectId: "project-kept", environmentId: "source-id" },
            createdAt: updatedAt,
            updatedAt,
          };
          const thread = { threadId: "running-thread", environmentId: "source-id" };
          yield* sql`INSERT INTO orchestration_group_projection (group_id, payload_json) VALUES
            (${initiative}, ${JSON.stringify({ ...common, id: initiative, kind: "initiative", leadThread: thread })}),
            (${goal}, ${JSON.stringify({ ...common, id: goal, kind: "goal", parentId: initiative, leadThread: null })}),
            (${remote}, ${JSON.stringify({ ...common, id: remote, kind: "initiative", leadThread: { ...thread, environmentId: "remote-id" } })})`;
          const membership = "00000000-0000-4000-8000-000000000004";
          yield* sql`INSERT INTO orchestration_group_membership_projection
            (membership_id, group_id, thread_id, thread_environment_id, payload_json)
            VALUES (${membership}, ${goal}, 'running-thread', 'source-id', ${JSON.stringify({
              id: membership,
              groupId: goal,
              thread,
              relation: "member",
              order: 0,
              addedBy: { kind: "user" },
              createdAt: updatedAt,
              updatedAt,
            })})`;
        }),
      );
      const workspaceName =
        NodeCrypto.createHash("sha256").update("running-thread").digest("hex") + ".json";
      const mockId = "running-thread-00000000-0000-4000-8000-000000000001-html";
      yield* fs.makeDirectory(path.join(sourceState, "thread-workspaces"));
      yield* fs.makeDirectory(path.join(sourceState, "attachments"));
      yield* fs.writeFileString(
        path.join(sourceState, "attachments", mockId + ".html"),
        "<p>Mock</p>",
      );
      const designMockId = "running-thread-00000000-0000-4000-8000-000000000002-html";
      const missingMockId = "running-thread-00000000-0000-4000-8000-000000000003-html";
      yield* fs.writeFileString(
        path.join(sourceState, "attachments", designMockId + ".html"),
        "<p>Design</p>",
      );
      yield* fs.writeFileString(
        path.join(sourceState, "attachments", "unrelated.html"),
        "<p>Other</p>",
      );
      yield* fs.writeFileString(
        path.join(sourceState, "thread-workspaces", workspaceName),
        JSON.stringify({
          formatVersion: 3,
          workspace: {
            threadId: "running-thread",
            revision: 1,
            updatedAt: null,
            questions: [
              {
                id: "Q1",
                prompt: "Which picture?",
                options: [{ id: "mock", label: "Mock", description: "" }],
                recommendedOptionIds: [],
                multiSelect: false,
                visual: { options: [{ optionId: "mock", mockAttachmentId: mockId }] },
                targetGroupId: "00000000-0000-4000-8000-000000000002",
                state: "open",
                createdAt: "2026-08-01T00:00:00.000Z",
                closedAt: null,
                answer: null,
                answeredBy: null,
                replacedBy: null,
              },
              {
                id: "Q2",
                prompt: "Which layout?",
                options: [{ id: "tabs", label: "Tabs", description: "" }],
                recommendedOptionIds: [],
                multiSelect: false,
                design: {
                  groupId: "G1",
                  options: [{ optionId: "tabs", mockAttachmentId: designMockId }],
                },
                visual: { options: [{ optionId: "tabs", mockAttachmentId: missingMockId }] },
                targetGroupId: "00000000-0000-4000-8000-000000000003",
                state: "withdrawn",
                createdAt: "2026-08-01T00:00:00.000Z",
                closedAt: null,
                answer: null,
                answeredBy: null,
                replacedBy: null,
              },
            ],
          },
        }),
      );
      const script = NodeURL.fileURLToPath(new URL("./migrate-dev-db.ts", import.meta.url));
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const output = yield* spawner.string(
        ChildProcess.make(
          process.execPath,
          [
            script,
            "--source",
            source,
            "--base-dir",
            destDir,
            "--keep-lead",
            "running-thread",
            "--threads-per-project",
            "0",
          ],
          { env: { HOME: sourceDir }, extendEnv: false },
        ),
      );
      assert.include(output, "Dev database ready");
      yield* withDatabase(
        path.join(destinationState, "statev2.sqlite"),
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(yield* sql`SELECT thread_id FROM orchestration_v2_projection_threads`, [
            { thread_id: "running-thread" },
          ]);
          const shellIndex = yield* Effect.gen(function* () {
            const projections = yield* ProjectionStore.ProjectionStoreV2;
            assert.deepEqual(
              yield* projections.getSettlementCandidates(ThreadId.make("running-thread")),
              [],
              "the copied lead stays off the automatic settlement queue even before waiting sync",
            );
            const lead = yield* projections.getThread(ThreadId.make("running-thread"));
            assert.isOk(lead.autoSettleDisabledAt);
            return yield* projections.listActiveShellIndex();
          }).pipe(Effect.provide(ProjectionStore.layer));
          assert.deepEqual(
            yield* sql`SELECT json_extract(payload_json, '$.waiting') AS waiting,
              json_extract(payload_json, '$.waitingCounts') AS counts
              FROM orchestration_v2_projection_threads WHERE thread_id = 'running-thread'`,
            [{ waiting: null, counts: null }],
          );
          assert.deepEqual(
            shellIndex.map((entry) => entry.lineage),
            [
              {
                rootThreadId: ThreadId.make("running-thread"),
                parentThreadId: null,
                relationshipToParent: null,
              },
            ],
          );
          assert.deepEqual(yield* sql`SELECT run_id FROM orchestration_v2_projection_runs`, []);
          assert.deepEqual(
            yield* sql`SELECT provider_session_id FROM orchestration_v2_projection_provider_sessions`,
            [],
          );
          const scope = {
            environmentId: EnvironmentId.make("dev-id"),
            threadId: ThreadId.make("running-thread"),
          };
          const { groups } = yield* readGroupProjection(sql);
          assert.sameMembers(
            groups.map((group) => group.kind),
            ["initiative", "goal"],
          );
          const initiative = groups.find((group) => group.kind === "initiative");
          const goal = groups.find((group) => group.kind === "goal");
          assert.deepEqual(initiative?.leadThread, scope);
          assert.equal(goal?.parentId, initiative?.id);
          assert.isTrue(
            groups.every((group) => group.homeProject.environmentId === scope.environmentId),
          );
          const { memberships } = yield* readGroupProjection(sql, scope);
          assert.deepEqual(
            memberships.map((membership) => membership.thread),
            [scope],
          );
          assert.deepEqual(yield* sql`SELECT status FROM orchestration_v2_effect_outbox`, []);
          assert.deepEqual(yield* sql`SELECT session_id FROM auth_sessions`, []);
          assert.deepEqual(yield* sql`SELECT task_id FROM scheduled_tasks`, []);
          assert.deepEqual(yield* sql`SELECT environment_id FROM peer_environment_links`, []);
        }),
      );
      const copied = yield* fs.readFileString(
        path.join(destinationState, "thread-workspaces", workspaceName),
      );
      assert.include(copied, "Which picture?");
      assert.notInclude(copied, missingMockId, "a mock whose page is missing is dropped");
      const { workspace: copiedWorkspace } = JSON.parse(copied) as {
        workspace: { questions: Array<{ id: string; targetGroupId?: string }> };
      };
      assert.deepEqual(
        copiedWorkspace.questions.map((question) => [question.id, question.targetGroupId]),
        [
          ["Q1", "00000000-0000-4000-8000-000000000002"],
          ["Q2", undefined],
        ],
        "a question keeps its tag only when the fixture kept the group",
      );
      assert.sameMembers(yield* fs.readDirectory(path.join(destinationState, "attachments")), [
        mockId + ".html",
        designMockId + ".html",
      ]);
    }),
  );

  it.effect("keeps stopped and settled thread families and clears pending work", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-src-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-dest-" });
      const source = yield* createFixtureSource(sourceDir);
      yield* withDatabase(
        source,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          for (const [threadId, messageId] of [
            ["stopped-thread", "message-kept"],
            ["archived-thread", "message-dropped"],
            ["channel:deploys", "channel-post:deploys:1"],
          ] as const)
            yield* sql`INSERT INTO message_bookmarks
              (bookmark_id, thread_id, message_id, passage_key, role, excerpt, todo, flagged_at)
              VALUES (${messageId}, ${threadId}, ${messageId}, '', 'assistant', '', 0, '2026-08-01')`;
        }),
      );

      const result = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 2 },
        { sharedHome: sourceDir },
      );

      assert.equal(result.databasePath, path.join(destDir, "userdata", "statev2.sqlite"));
      assert.deepStrictEqual(
        yield* withDatabase(
          result.databasePath,
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql<{ thread_id: string }>`
              SELECT thread_id FROM message_bookmarks ORDER BY thread_id`,
          ),
        ),
        [{ thread_id: "channel:deploys" }, { thread_id: "stopped-thread" }],
        "marks on channel messages belong to no thread and are copied with the channels",
      );
      const kept = yield* withDatabase(
        result.databasePath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const threads = yield* sql<{ thread_id: string }>`
            SELECT thread_id FROM orchestration_v2_projection_threads ORDER BY thread_id`;
          const events = yield* sql<{ stream_id: string }>`
            SELECT stream_id FROM orchestration_events ORDER BY stream_id`;
          const sessions = yield* sql<{ provider_session_id: string }>`
            SELECT provider_session_id FROM orchestration_v2_projection_provider_sessions`;
          const [pullRequest] = yield* sql<{ url: string | null; watch: string | null }>`
            SELECT
              json_extract(payload_json, '$.pullRequests[0].url') AS url,
              json_extract(payload_json, '$.pullRequests[0].watch') AS watch
            FROM orchestration_v2_projection_threads WHERE thread_id = 'stopped-thread'`;
          const [project] = yield* sql<{ scripts_json: string }>`
            SELECT scripts_json FROM projection_projects WHERE project_id = 'project-kept'`;
          const [leftovers] = yield* sql<{
            auth: number;
            tasks: number;
            webhooks: number;
            transfers: number;
            links: number;
          }>`
            SELECT
              (SELECT COUNT(*) FROM auth_sessions) AS auth,
              (SELECT COUNT(*) FROM scheduled_tasks) AS tasks,
              (SELECT COUNT(*) FROM scheduled_task_webhook_replay_keys) +
                (SELECT COUNT(*) FROM scheduled_task_webhook_pending) AS webhooks,
              (SELECT COUNT(*) FROM orchestration_v2_projection_context_transfers) AS transfers,
              (SELECT COUNT(*) FROM peer_environment_links) AS links`;
          return { threads, events, sessions, pullRequest, project, leftovers };
        }),
      );
      assert.deepStrictEqual(
        kept.threads.map((row) => row.thread_id),
        ["fork-thread", "settled-thread", "stopped-thread"],
      );
      assert.deepStrictEqual(
        kept.events.map((row) => row.stream_id),
        ["fork-thread", "settled-thread", "stopped-thread"],
      );
      assert.deepStrictEqual(
        kept.sessions.map((row) => row.provider_session_id),
        ["session-shared"],
      );
      assert.deepStrictEqual(
        kept.pullRequest,
        { url: "https://github.com/owner/repo/pull/7", watch: null },
        "copied pull request links keep their history but stop being watched",
      );
      assert.deepStrictEqual(
        JSON.parse(kept.project?.scripts_json ?? "[]"),
        [
          {
            id: "lint",
            name: "Lint",
            command: "vp lint",
            icon: "lint",
            runOnWorktreeCreate: false,
          },
          {
            id: "teardown",
            name: "Teardown",
            command: "./teardown",
            icon: "configure",
            runOnWorktreeCreate: false,
          },
        ],
        "copied project scripts stay listed but never run on settle in the original checkout",
      );
      assert.deepStrictEqual(kept.leftovers, {
        auth: 0,
        tasks: 0,
        webhooks: 0,
        transfers: 0,
        links: 0,
      });
    }),
  );

  it.effect("never copies an archived thread, and new events append after the source's", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-slice-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-slice-dest-" });
      const source = yield* createFixtureSource(sourceDir);
      const [sourceSequence] = yield* withDatabase(
        source,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql<{ seq: number }>`
            SELECT seq FROM sqlite_sequence WHERE name = 'orchestration_events'`;
        }),
      );

      const result = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 100 },
        { sharedHome: sourceDir },
      );

      const copied = yield* withDatabase(
        result.databasePath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const [archivedRows] = yield* sql<{ count: number }>`
            SELECT
              (SELECT COUNT(*) FROM orchestration_v2_projection_runs WHERE thread_id = 'archived-thread')
              + (SELECT COUNT(*) FROM orchestration_events WHERE stream_id = 'archived-thread')
              AS count`;
          const [sequence] = yield* sql<{ seq: number }>`
            SELECT seq FROM sqlite_sequence WHERE name = 'orchestration_events'`;
          return { archivedRows: archivedRows?.count, sequence: sequence?.seq };
        }),
      );
      assert.equal(copied.archivedRows, 0);
      assert.equal(copied.sequence, sourceSequence?.seq);
      // The server started on this copy reads it and says so in its name.
      assert.isTrue(yield* fs.exists(path.join(destDir, "userdata", TEST_COPY_MARKER)));
    }),
  );

  it.effect("skips a thread family larger than the per-project limit", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-family-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-family-dest-" });
      const source = yield* createFixtureSource(sourceDir);

      // stopped-thread and its fork are 2 threads; settled-thread is 1.
      const result = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 1 },
        { sharedHome: sourceDir },
      );
      const threads = yield* withDatabase(
        result.databasePath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql<{ thread_id: string }>`
            SELECT thread_id FROM orchestration_v2_projection_threads`;
        }),
      );
      assert.deepStrictEqual(
        threads.map((row) => row.thread_id),
        ["settled-thread"],
      );
    }),
  );

  it.effect("copies a table with generated columns, such as the group projection", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-group-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-group-dest-" });
      const source = yield* createFixtureSource(sourceDir);
      const payload = JSON.stringify({
        kind: "initiative",
        leadThread: { environmentId: "environment-local", threadId: "stopped-thread" },
      });
      yield* withDatabase(
        source,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO orchestration_group_projection (group_id, payload_json)
            VALUES ('group-1', ${payload})`;
        }),
      );

      const result = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 10 },
        { sharedHome: sourceDir },
      );
      const groups = yield* withDatabase(
        result.databasePath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql<{ group_id: string; kind: string; lead_thread_id: string }>`
            SELECT group_id, kind, lead_thread_id FROM orchestration_group_projection`;
        }),
      );
      assert.deepStrictEqual(groups, [
        { group_id: "group-1", kind: "initiative", lead_thread_id: "stopped-thread" },
      ]);
    }),
  );

  it.effect("upgrades a source from before the V2 thread tables", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-v1-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-v1-dest-" });
      const stateDir = path.join(sourceDir, "userdata");
      const source = path.join(stateDir, "statev2.sqlite");
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* withDatabase(source, runMigrations({ toMigrationInclusive: 54 }));

      const result = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 10 },
        { sharedHome: sourceDir },
      );
      assert.include(result.executedMigrations, "55_OrchestrationV2");
    }),
  );

  // The server imports V1 threads at boot, not in a migration, so a source can
  // reach the V2 schema with its legacy threads still unimported.
  it.effect.each([
    { name: "a pre-V2 source", migrateToLatest: false },
    { name: "a V2 source whose legacy threads were never imported", migrateToLatest: true },
  ])("refuses $name", ({ migrateToLatest }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-v1-data-" });
      const destDir = yield* fs.makeTempDirectoryScoped({
        prefix: "migrate-dev-db-v1-data-dest-",
      });
      const stateDir = path.join(sourceDir, "userdata");
      const source = path.join(stateDir, "statev2.sqlite");
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* withDatabase(
        source,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* runMigrations({ toMigrationInclusive: 54 });
          yield* sql`INSERT INTO projection_projects
            (project_id, title, workspace_root, scripts_json, created_at, updated_at)
            VALUES ('project-legacy', 'Legacy', '/tmp/legacy', '[]', '2026-08-01', '2026-08-01')`;
          yield* sql`INSERT INTO projection_threads
            (thread_id, project_id, title, model_selection_json, runtime_mode, created_at, updated_at)
            VALUES ('thread-legacy', 'project-legacy', 'Legacy thread',
              '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', '2026-08-01', '2026-08-01')`;
          if (migrateToLatest) yield* runMigrations();
        }),
      );

      // A live destination connection keeps uncheckpointed rows in the WAL;
      // the rejected run must leave those bytes alone.
      const destination = yield* createFixtureSource(destDir);
      yield* withDatabase(
        destination,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql.unsafe("PRAGMA journal_mode = WAL").unprepared;
          yield* sql`UPDATE projection_projects SET title = 'Edited' WHERE project_id = 'project-kept'`;
          const walBefore = yield* fs.readFile(`${destination}-wal`);
          assert.isAbove(walBefore.length, 0);

          const error = yield* runMigrateDevDb(
            { baseDir: destDir, source, projects: 5, threadsPerProject: 10 },
            { sharedHome: sourceDir },
          ).pipe(Effect.flip);
          assert.equal(error._tag, "MigrateDevDbLegacySourceError");
          assert.deepStrictEqual(yield* fs.readFile(`${destination}-wal`), walBefore);
        }),
      );
    }),
  );

  it.effect("seeds from a source that recorded another migration below V2", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-local-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-local-dest-" });
      const source = yield* createFixtureSource(sourceDir);
      yield* withDatabase(
        source,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE effect_sql_migrations SET name = 'SiteLocalMigration'
            WHERE migration_id = 51`;
        }),
      );

      const result = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 2 },
        { sharedHome: sourceDir },
      );
      const threads = yield* withDatabase(
        result.databasePath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql<{ thread_id: string }>`
            SELECT thread_id FROM orchestration_v2_projection_threads ORDER BY thread_id`;
        }),
      );
      assert.deepStrictEqual(
        threads.map((row) => row.thread_id),
        ["fork-thread", "settled-thread", "stopped-thread"],
      );
    }),
  );

  it.effect("refuses a source whose V2 migration history clashes with this checkout", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-clash-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-clash-dest-" });
      const source = yield* createFixtureSource(sourceDir);
      yield* withDatabase(
        source,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE effect_sql_migrations SET name = 'OtherBuildMigration'
            WHERE migration_id = 60`;
        }),
      );

      const destination = yield* createFixtureSource(destDir);
      const sourceBefore = yield* fs.readFile(source);
      const destinationBefore = yield* fs.readFile(destination);

      const error = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 2 },
        { sharedHome: sourceDir },
      ).pipe(Effect.flip);
      assert.equal(error._tag, "MigrateDevDbPhaseError");
      if (error._tag === "MigrateDevDbPhaseError") {
        assert.equal(error.phase, "migrate");
        assert.include(String(error.cause), "60_ThreadSnapshotWindowIndexes");
      }
      assert.deepStrictEqual(yield* fs.readFile(source), sourceBefore);
      assert.deepStrictEqual(yield* fs.readFile(destination), destinationBefore);
    }),
  );

  it.effect("imports a dev seed whose ids after 67 came from the peer links branch", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-peer-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-peer-dest-" });
      const source = yield* createFixtureSource(sourceDir, 67);
      // Mirrors a real ~/.weave seed written by a build whose 68-70 differ from main's.
      yield* withDatabase(
        source,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`CREATE TABLE peer_environment_links (
            environment_id TEXT PRIMARY KEY,
            secret_name TEXT NOT NULL,
            label TEXT NOT NULL,
            urls_json TEXT NOT NULL,
            access TEXT NOT NULL,
            linked_at TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            last_reached_at TEXT,
            last_error TEXT,
            fenced INTEGER NOT NULL DEFAULT 0)`;
          yield* sql`CREATE INDEX orchestration_v2_projection_turn_items_waiting_link_idx
            ON orchestration_v2_projection_turn_items(thread_id, updated_at DESC, turn_item_id DESC)
            WHERE type = 'link_request' AND status = 'waiting'`;
          yield* insertPeerLink(sql);
          yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES
            (68, 'PeerLinks'), (69, 'PeerLinkFence'), (70, 'WaitingLinkRequestIndex')`;
        }),
      );

      const result = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 2 },
        { sharedHome: sourceDir },
      );

      const imported = yield* withDatabase(
        result.databasePath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const threads = yield* sql<{ thread_id: string }>`
            SELECT thread_id FROM orchestration_v2_projection_threads ORDER BY thread_id`;
          const schema = yield* sql<{ name: string }>`
            SELECT name FROM sqlite_master WHERE name IN (
              'orchestration_v2_projection_turn_items_stop_request_idx',
              'orchestration_v2_message_search')
            ORDER BY name`;
          return { threads, schema };
        }),
      );
      assert.deepStrictEqual(
        imported.threads.map((row) => row.thread_id),
        ["fork-thread", "settled-thread", "stopped-thread"],
      );
      assert.deepStrictEqual(
        imported.schema.map((row) => row.name),
        [
          "orchestration_v2_message_search",
          "orchestration_v2_projection_turn_items_stop_request_idx",
        ],
      );
    }),
  );

  it.effect("refuses while a dev server holds the destination", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-busy-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-busy-dest-" });
      const source = yield* createFixtureSource(sourceDir);
      const stateDir = path.join(destDir, "userdata");
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(stateDir, "server-runtime.json"),
        `{"version":1,"pid":${process.pid}}`,
      );

      const error = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 10 },
        { sharedHome: sourceDir },
      ).pipe(Effect.flip);
      assert.equal(error._tag, "MigrateDevDbServerRunningError");
      if (error._tag === "MigrateDevDbServerRunningError") {
        assert.equal(error.pid, process.pid);
      }
    }),
  );

  it.effect("refuses a source that resolves to a destination path", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sharedDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-overlap-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-overlap-dest-" });
      const leftoverSnapshot = path.join(destDir, "userdata", "statev2.sqlite.migrate-dev-db-tmp");
      yield* fs.makeDirectory(path.dirname(leftoverSnapshot), { recursive: true });
      yield* fs.writeFileString(leftoverSnapshot, "not a real db");

      const error = yield* runMigrateDevDb(
        { baseDir: destDir, source: leftoverSnapshot, projects: 5, threadsPerProject: 10 },
        { sharedHome: sharedDir },
      ).pipe(Effect.flip);
      assert.equal(error._tag, "MigrateDevDbSourceIsDestinationError");
      assert.equal(yield* fs.exists(leftoverSnapshot), true);
    }),
  );

  it.effect("refuses to rebuild the shared home", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-shared-" });
      const source = yield* createFixtureSource(sourceDir);

      const error = yield* runMigrateDevDb(
        { baseDir: sourceDir, source, projects: 5, threadsPerProject: 10 },
        { sharedHome: sourceDir },
      ).pipe(Effect.flip);
      assert.equal(error._tag, "MigrateDevDbSharedHomeError");
    }),
  );

  it.effect(
    "keeps a lead in a new linked base dir beside stopped threads without its stale state",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-lead-" });
        const realParent = yield* fs.makeTempDirectoryScoped({
          prefix: "migrate-dev-db-lead-dest-",
        });
        const linkParent = path.join(sourceDir, "linked-parent");
        yield* fs.symlink(realParent, linkParent);
        const destDir = path.join(linkParent, "fresh", ".weave");
        const source = yield* createFixtureSource(sourceDir);
        yield* fs.writeFileString(path.join(path.dirname(source), "environment-id"), "source-id\n");
        const initiative = "00000000-0000-4000-8000-000000000011";
        const goal = "00000000-0000-4000-8000-000000000012";
        const leadGoal = "00000000-0000-4000-8000-000000000015";
        const subgoal = "00000000-0000-4000-8000-000000000016";
        const deepGoal = "00000000-0000-4000-8000-000000000017";
        yield* withDatabase(
          source,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = ${JSON.stringify(
              {
                pendingContextCarry: { mode: "whole" },
                developmentEnvironment: { environmentId: "xwing-1", status: "active" },
                linkedDevelopmentEnvironments: [{ environmentId: "xwing-2" }],
                trackedAsks: [{ id: "A1" }],
                forkedFrom: { type: "node", nodeId: "node-1" },
              },
            )} WHERE thread_id = 'running-thread'`;
            yield* sql`INSERT INTO thread_reply_requests
            (message_id, sender_thread_id, target_thread_id, created_at)
            VALUES ('message-1', 'running-thread', 'stopped-thread', '2026-08-01')`;
            const lead = { threadId: "running-thread", environmentId: "source-id" };
            const other = {
              kind: "thread",
              threadId: "stopped-thread",
              environmentId: "remote-id",
            };
            const folder = "00000000-0000-4000-8000-000000000010";
            const nested = "00000000-0000-4000-8000-000000000013";
            yield* sql`INSERT INTO orchestration_group_projection (group_id, payload_json) VALUES
            (${folder}, ${groupPayload(folder, "group", {})}),
            (${initiative}, ${groupPayload(initiative, "initiative", {
              parentId: folder,
              leadThread: lead,
              homeProject: { projectId: "project-remote", environmentId: "remote-id" },
            })}),
            (${goal}, ${groupPayload(goal, "goal", {
              parentId: initiative,
              confirmed: { at: "2026-08-01T00:00:00.000Z", by: other },
            })}),
            (${leadGoal}, ${groupPayload(leadGoal, "goal", {
              parentId: initiative,
              confirmed: { at: "2026-08-01T00:00:00.000Z", by: { kind: "thread", ...lead } },
            })}),
            (${subgoal}, ${groupPayload(subgoal, "goal", {
              parentId: leadGoal,
              status: "done",
              keepChecking: {
                id: "watch",
                promise: "It stays fast.",
                look: "The trace",
                until: "2027-03-01",
                state: "quiet",
                since: "2026-12-02",
                answers: [],
                days: [],
                falseAlarms: [],
              },
              homeProject: { projectId: "project-remote", environmentId: "remote-id" },
            })}),
            (${deepGoal}, ${groupPayload(deepGoal, "goal", {
              parentId: subgoal,
              homeProject: { projectId: "project-remote", environmentId: "remote-id" },
            })}),
            (${nested}, ${groupPayload(nested, "initiative", {
              parentId: initiative,
              leadThread: { threadId: "stopped-thread", environmentId: "remote-id" },
            })})`;
            const membership = "00000000-0000-4000-8000-000000000014";
            yield* sql`INSERT INTO orchestration_group_membership_projection
            (membership_id, group_id, thread_id, thread_environment_id, payload_json)
            VALUES (${membership}, ${goal}, 'running-thread', 'source-id', ${JSON.stringify({
              id: membership,
              groupId: goal,
              thread: lead,
              relation: "member",
              order: 0,
              addedBy: other,
              createdAt: "2026-08-01T00:00:00.000Z",
              updatedAt: "2026-08-01T00:00:00.000Z",
            })})`;
          }),
        );

        const result = yield* runMigrateDevDb(
          {
            baseDir: destDir,
            source,
            keepLead: "running-thread",
            projects: 5,
            threadsPerProject: 2,
          },
          { sharedHome: path.join(sourceDir, "shared") },
        );

        const devId = (yield* fs.readFileString(
          path.join(destDir, "userdata", "environment-id"),
        )).trim();
        assert.notEqual(devId, "source-id");
        yield* withDatabase(
          result.databasePath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            assert.deepEqual(
              (yield* sql<{ thread_id: string }>`
              SELECT thread_id FROM orchestration_v2_projection_threads ORDER BY thread_id`).map(
                (row) => row.thread_id,
              ),
              ["fork-thread", "running-thread", "settled-thread", "stopped-thread"],
            );
            assert.deepEqual(
              yield* sql`SELECT
                json_extract(payload_json, '$.pendingContextCarry') AS carry,
                json_extract(payload_json, '$.trackedAsks') AS asks,
                json_extract(payload_json, '$.developmentEnvironment') AS xwing,
                json_extract(payload_json, '$.linkedDevelopmentEnvironments') AS linked,
                json_extract(payload_json, '$.forkedFrom') AS forked,
                json_extract(payload_json, '$.lineage.rootThreadId') AS root
              FROM orchestration_v2_projection_threads WHERE thread_id = 'running-thread'`,
              [
                {
                  carry: null,
                  asks: null,
                  xwing: null,
                  linked: null,
                  forked: null,
                  root: "running-thread",
                },
              ],
            );
            assert.deepEqual(
              yield* sql`SELECT provider_session_id, thread_id
              FROM orchestration_v2_projection_provider_session_bindings`,
              [{ provider_session_id: "session-shared", thread_id: "stopped-thread" }],
              "a session another kept thread uses stays with it",
            );
            assert.deepEqual(yield* sql`SELECT message_id FROM thread_reply_requests`, []);

            const { groups, memberships } = yield* readGroupProjection(sql);
            assert.sameMembers(
              groups.map((group) => group.kind),
              ["initiative", "goal", "goal", "goal", "goal"],
            );
            const parents = new Map(groups.map((group) => [String(group.id), group.parentId]));
            assert.equal(parents.get(subgoal), leadGoal, "a kept goal keeps its subgoals");
            assert.equal(parents.get(deepGoal), subgoal);
            assert.isTrue(groups.every((group) => group.keepChecking === undefined));
            const kept = groups.find((group) => group.id === initiative);
            assert.equal(kept?.parentId, null);
            const home = { projectId: "project-kept", environmentId: devId };
            assert.isTrue(
              groups.every((group) => NodeUtil.isDeepStrictEqual(group.homeProject, home)),
            );
            const confirmations = new Map(
              groups.map((group) => [String(group.id), group.confirmed?.by]),
            );
            assert.isUndefined(confirmations.get(goal), "another thread's confirmation is dropped");
            assert.deepEqual(confirmations.get(leadGoal), {
              kind: "thread",
              threadId: ThreadId.make("running-thread"),
              environmentId: EnvironmentId.make(devId),
            });
            assert.deepEqual(
              memberships.map((membership) => membership.addedBy),
              [{ kind: "user" }],
            );
          }),
        );
      }),
  );

  it.effect("keeps a stopped lead without its old family beside the default stopped threads", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-stopped-" });
      const destParent = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-stopped-" });
      const source = yield* createFixtureSource(sourceDir);
      yield* fs.writeFileString(path.join(path.dirname(source), "environment-id"), "source-id");

      const result = yield* runMigrateDevDb(
        {
          baseDir: path.join(destParent, ".weave"),
          source,
          keepLead: "stopped-thread",
          projects: 5,
          threadsPerProject: 10,
        },
        { sharedHome: path.join(sourceDir, "shared") },
      );

      yield* withDatabase(
        result.databasePath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(
            yield* sql`SELECT thread_id, json_extract(payload_json, '$.lineage.rootThreadId') AS root
              FROM orchestration_v2_projection_threads ORDER BY thread_id`,
            [
              { thread_id: "settled-thread", root: null },
              { thread_id: "stopped-thread", root: "stopped-thread" },
            ],
            "the lead's fork is dropped rather than left pointing at a re-rooted lead",
          );
          assert.deepEqual(
            yield* sql`SELECT thread_id FROM orchestration_v2_projection_runs ORDER BY thread_id`,
            [{ thread_id: "settled-thread" }],
          );
        }),
      );
    }),
  );

  const openQuestion = (mockAttachmentId: string) => ({
    id: "Q1",
    prompt: "Which picture?",
    options: [{ id: "mock", label: "Mock", description: "" }],
    recommendedOptionIds: [],
    multiSelect: false,
    visual: { options: [{ optionId: "mock", mockAttachmentId }] },
    state: "open",
    createdAt: "2026-08-01T00:00:00.000Z",
    closedAt: null,
    answer: null,
    answeredBy: null,
    replacedBy: null,
  });
  const legacyQuestion = {
    id: "Q1",
    title: "Which?",
    details: "",
    options: [],
    recommendedOptionIds: [],
    multiSelect: false,
  };
  it.effect.each([
    ["the source has no environment ID", "no environment ID", { environmentId: false }],
    ["the lead is a subagent", "not a lead", { keepLead: "subagent-child" }],
    ["the lead does not exist", "is missing", { keepLead: "missing-thread" }],
    [
      "the lead workspace predates format 3",
      "workspace format 2",
      { workspace: { formatVersion: 2, workspace: { questions: [legacyQuestion] } } },
    ],
    ["the lead workspace is a broken link", "is linked", { workspace: "broken-link" }],
    [
      "an open question's mock is missing",
      "mock is missing",
      {
        workspace: {
          formatVersion: 3,
          workspace: {
            questions: [openQuestion("running-thread-00000000-0000-4000-8000-000000000009-html")],
          },
        },
      },
    ],
    ["the destination holds earlier attachments", "already holds data", { destination: "used" }],
    ["the destination workspaces are a link", "already holds data", { destination: "linked" }],
  ] as const)(
    "refuses to keep a lead when %s and leaves no database or environment ID",
    ([, reason, fixture]) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-refuse-" });
        const destParent = yield* fs.makeTempDirectoryScoped({
          prefix: "migrate-dev-db-refuse-dest-",
        });
        const destDir = path.join(destParent, ".weave");
        const userdata = path.join(destDir, "userdata");
        const source = yield* createFixtureSource(sourceDir);
        const sourceState = path.dirname(source);
        const keepLead = "keepLead" in fixture ? fixture.keepLead : "running-thread";
        if (!("environmentId" in fixture)) {
          yield* fs.writeFileString(path.join(sourceState, "environment-id"), "source-id");
        }
        if ("workspace" in fixture) {
          const name = NodeCrypto.createHash("sha256").update(keepLead).digest("hex") + ".json";
          const file = path.join(sourceState, "thread-workspaces", name);
          yield* fs.makeDirectory(path.dirname(file));
          if (fixture.workspace === "broken-link") {
            yield* fs.symlink(path.join(sourceDir, "gone.json"), file);
          } else {
            const { formatVersion, workspace } = fixture.workspace;
            yield* fs.writeFileString(
              file,
              JSON.stringify({
                formatVersion,
                workspace: { threadId: keepLead, revision: 1, updatedAt: null, ...workspace },
              }),
            );
          }
        }
        if ("destination" in fixture) {
          yield* fs.makeDirectory(userdata, { recursive: true });
          if (fixture.destination === "used") {
            yield* fs.makeDirectory(path.join(userdata, "attachments"));
            yield* fs.writeFileString(path.join(userdata, "attachments", "earlier.html"), "<p/>");
          } else {
            yield* fs.symlink(sourceDir, path.join(userdata, "thread-workspaces"));
          }
        }

        const error = yield* runMigrateDevDb(
          { baseDir: destDir, source, keepLead, projects: 5, threadsPerProject: 0 },
          { sharedHome: path.join(sourceDir, "shared") },
        ).pipe(Effect.flip);
        assert.equal(error._tag, "MigrateDevDbLeadError");
        assert.include(error.message, reason);
        const left = (yield* fs.exists(userdata)) ? yield* fs.readDirectory(userdata) : [];
        assert.notInclude(left, "statev2.sqlite");
        assert.notInclude(left, "environment-id");
      }),
  );
});

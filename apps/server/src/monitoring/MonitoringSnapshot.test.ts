import * as ContextRecords from "../threadInsights/ContextRecords.ts";
import { assert, it } from "@effect/vitest";
import {
  ProfileId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  RunId,
  MessageId,
  type MonitoringReviewOutput,
} from "@weave/contracts";
import { TestClock } from "effect/testing";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { ActsFor } from "../profiles/callerHome.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Snapshot from "./MonitoringSnapshot.ts";
import type { ReviewProfile } from "./ReviewProfile.ts";
const at = "1970-01-01T00:00:00.000Z";
const profile: ReviewProfile = {
  id: ScheduledTaskId.make("monitoring:p"),
  kind: "standards",
  turnEnd: false,
  delivery: "thread-or-alert",
  title: "Watcher",
  enabled: true,
  projectId: ProjectId.make("project"),
  modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "haiku" },
  targets: {
    state: "active",
    threadIds: [ThreadId.make("chosen")],
    includeChildren: true,
    minAgeMs: 0,
    updatedWithinMs: null,
  },
  rules: [{ id: "r", title: "Rule", instructions: "Evidence" }],
};
it.effect(
  "decodes persisted ISO timestamps, selects explicit threads and validates observed evidence",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      for (const id of ["chosen", "excluded"]) {
        const payload = JSON.stringify({
          id,
          projectId: "project",
          title: id,
          providerInstanceId: "claude",
          modelSelection: { instanceId: "claude", model: "haiku" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
          forkedFrom: null,
          createdBy: "user",
          creationSource: "web",
          createdAt: at,
          updatedAt: at,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        });
        yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES (${id},'project',${id},'claude','full-access','default',${at},${at},${payload})`;
        for (const streaming of [false, true]) {
          const mid = id + (streaming ? ":stream" : ":done");
          const message = JSON.stringify({
            id: mid,
            threadId: id,
            runId: null,
            nodeId: null,
            role: "assistant",
            text: streaming ? "partial" : "Tests 3 passed",
            attachments: [],
            streaming,
            createdAt: at,
            updatedAt: at,
            createdBy: "agent",
            creationSource: "server",
          });
          yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json) VALUES (${mid},${id},'assistant',${streaming ? 1 : 0},${at},${at},${message})`;
        }
      }
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at) VALUES ('project','Project','/workspace/project','[]',${at},${at})`;
      const before = yield* sql`SELECT count(*) AS count FROM orchestration_v2_projection_messages`;
      const snap = yield* (yield* Snapshot.MonitoringSnapshot).capture(profile);
      assert.deepEqual(
        snap.threads.map((t) => t.id),
        ["chosen"],
      );
      assert.deepEqual(
        snap.threads[0]?.messages.map((m) => m.text),
        ["Tests 3 passed"],
      );
      assert.equal(snap.truncated, false);
      const exact = yield* (yield* Snapshot.MonitoringSnapshot).capture(
        {
          ...profile,
          includeProjectAgents: true,
          targets: { ...profile.targets, state: "closed", minAgeMs: 60_000 },
        },
        ThreadId.make("excluded"),
      );
      assert.deepEqual(
        exact.threads.map((thread) => thread.id),
        ["excluded"],
      );
      assert.equal(exact.projectRoot, "/workspace/project");
      yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at=${at} WHERE thread_id='excluded'`;
      assert.deepEqual(
        (yield* (yield* Snapshot.MonitoringSnapshot).capture(profile, ThreadId.make("excluded")))
          .threads,
        [],
      );
      const context = yield* (yield* Snapshot.MonitoringSnapshot).capture({
        ...profile,
        kind: "context-review",
      });
      assert.equal(context.threads[0]?.messages[0]?.id, "context:run");
      assert.equal(context.newestContextAt, at);
      const completedAt = "1970-01-01T00:00:01.000Z";
      yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json) VALUES ('run','chosen',1,'claude','completed',${at},${completedAt},'{}')`;
      const completedContext = yield* (yield* Snapshot.MonitoringSnapshot).capture({
        ...profile,
        kind: "context-review",
      });
      assert.equal(completedContext.newestContextAt, completedAt);
      assert.include(context.threads[0]?.messages[0]?.text ?? "", '"repeatedReads":5');
      assert.notInclude(context.threads[0]?.messages[0]?.text ?? "", "Tests 3 passed");
      assert.equal(
        Snapshot.validateMonitoringEvidence(
          {
            findings: [
              {
                ruleId: "r",
                threadId: ThreadId.make("chosen"),
                summary: "Repeated reads",
                detail: "Consider a summary",
                confidence: 0.6,
                evidence: [
                  {
                    threadId: ThreadId.make("chosen"),
                    messageId: MessageId.make("context:run"),
                    excerpt: '"repeatedReads":5',
                  },
                ],
              },
            ],
          },
          profile,
          context,
        ),
        true,
      );
      assert.include(snap.coverage, "files were not inspected");
      assert.deepEqual(
        yield* sql`SELECT count(*) AS count FROM orchestration_v2_projection_messages`,
        before,
      );
      const finding: MonitoringReviewOutput["findings"][number] = {
        ruleId: "r",
        threadId: ThreadId.make("chosen"),
        summary: "Missing evidence",
        detail: "Observed",
        confidence: 0.8,
        evidence: [
          {
            threadId: ThreadId.make("chosen"),
            messageId: MessageId.make("chosen:done"),
            excerpt: "Tests 3 passed",
          },
        ],
      };
      assert.equal(
        Snapshot.validateMonitoringEvidence({ findings: [finding] }, profile, snap),
        true,
      );
      assert.equal(
        Snapshot.validateMonitoringEvidence(
          {
            findings: [
              { ...finding, evidence: [{ ...finding.evidence[0]!, excerpt: "not observed" }] },
            ],
          },
          profile,
          snap,
        ),
        false,
      );
      assert.equal(
        Snapshot.validateMonitoringEvidence(
          { findings: [{ ...finding, ruleId: "unknown" }] },
          profile,
          snap,
        ),
        false,
      );
    }).pipe(
      Effect.provide(
        Snapshot.layer.pipe(
          Layer.provide(
            Layer.mock(ContextRecords.ContextRecords)({
              get: ({ threadId }) =>
                Effect.succeed({
                  threadId,
                  records: [
                    {
                      runId: RunId.make("run"),
                      ordinal: 1,
                      model: "haiku",
                      providerInstanceId: ProviderInstanceId.make("claude"),
                      startedAt: at,
                      status: "completed",
                      cachedInputTokensStatus: "unavailable",
                      instructions: [],
                      reads: [],
                      repeatedReads: 5,
                      inputTokens: null,
                      cachedInputTokens: null,
                      outputTokens: null,
                      usageStatus: "unavailable",
                      truncated: false,
                    },
                  ],
                  nextBeforeOrdinal: null,
                  coverage: "Fixture context records",
                }),
            }),
          ),
          Layer.provideMerge(Sqlite.layerMemory),
        ),
      ),
    ),
);

it.effect("windows a turn-end snapshot to messages after each thread's watermark", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const time = (second: number) => `1970-01-01T00:00:${String(second).padStart(2, "0")}.000Z`;
    for (const id of ["root", "busy", "blank"]) {
      const payload = JSON.stringify({
        id,
        projectId: "project",
        title: id,
        providerInstanceId: "claude",
        modelSelection: { instanceId: "claude", model: "haiku" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
        forkedFrom: null,
        createdBy: "user",
        creationSource: "web",
        createdAt: at,
        updatedAt: at,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      });
      yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES (${id},'project',${id},'claude','full-access','default',${at},${at},${payload})`;
    }
    const message = (
      threadId: string,
      id: string,
      second: number,
      streaming = false,
      text = `text ${id}`,
    ) => {
      const payload = JSON.stringify({
        id,
        threadId,
        runId: null,
        nodeId: null,
        role: "assistant",
        text,
        attachments: [],
        streaming,
        createdAt: time(second),
        updatedAt: time(second),
        createdBy: "agent",
        creationSource: "server",
      });
      return sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json) VALUES (${id},${threadId},'assistant',${streaming ? 1 : 0},${time(second)},${time(second)},${payload})`;
    };
    for (const [id, second] of [
      ["root:1", 1],
      ["root:2", 2],
      ["root:3a", 3],
      ["root:3b", 3],
      ["root:4", 4],
      ["root:6", 6],
    ] as const)
      yield* message("root", id, second);
    yield* message("root", "root:5", 5, true);
    yield* message("blank", "blank:1", 1, false, "");
    yield* message("blank", "blank:2", 2, false, "");
    for (let second = 1; second <= 45; second++)
      yield* message("busy", `busy:${String(second).padStart(2, "0")}`, second);
    const snapshots = yield* Snapshot.MonitoringSnapshot;
    const turnEnd = { ...profile, targets: { ...profile.targets, threadIds: [] } };
    const mark = (id: string, second: number) => ({ createdAt: time(second), messageId: id });
    const labels = (snapshot: Snapshot.MonitoringSnapshotData) =>
      snapshot.threads.map((thread) =>
        thread.messages.map((m) => `${m.id}${m.priorContext ? " (context)" : ""}`),
      );
    // A message sharing the mark's timestamp is new; one still streaming holds back what follows it.
    const windowed = yield* snapshots.capture(turnEnd, ThreadId.make("root"), {
      root: mark("root:3a", 3),
    });
    assert.deepEqual(labels(windowed), [
      ["root:2 (context)", "root:3a (context)", "root:3b", "root:4"],
    ]);
    assert.deepEqual(windowed.reviewedThrough, { root: mark("root:4", 4) });
    // Empty finished messages still move the mark, so a run of them cannot stall the window.
    const blank = yield* snapshots.capture(turnEnd, ThreadId.make("blank"), {
      blank: mark("blank:0", 0),
    });
    assert.deepEqual(blank.reviewedThrough, { blank: mark("blank:2", 2) });
    // A streaming row untouched for an hour is a crashed turn, and no longer holds the window back.
    yield* TestClock.adjust("2 hours");
    const unstuck = yield* snapshots.capture(turnEnd, ThreadId.make("root"), {
      root: mark("root:4", 4),
    });
    assert.deepEqual(unstuck.reviewedThrough, { root: mark("root:6", 6) });
    const caughtUp = yield* snapshots.capture(turnEnd, ThreadId.make("root"), {
      root: mark("root:6", 6),
    });
    assert.isTrue(caughtUp.threads[0]?.messages.every((m) => m.priorContext));
    assert.deepEqual(caughtUp.reviewedThrough, { root: mark("root:6", 6) });
    // Past 40 new messages, the oldest 40 are reviewed and the rest wait for the next window.
    const backlog = yield* snapshots.capture(turnEnd, ThreadId.make("busy"), {
      busy: mark("busy:01", 1),
    });
    assert.equal(backlog.threads[0]?.messages.filter((m) => !m.priorContext)[0]?.id, "busy:02");
    assert.deepEqual(backlog.reviewedThrough, { busy: mark("busy:41", 41) });
    assert.isTrue(backlog.truncated);
    const full = yield* snapshots.capture(turnEnd, ThreadId.make("root"));
    assert.equal(full.reviewedThrough, undefined);
    assert.deepEqual(
      full.threads.map((thread) => thread.messages.length),
      [6],
    );
  }).pipe(
    Effect.provide(
      Snapshot.layer.pipe(
        Layer.provide(Layer.mock(ContextRecords.ContextRecords)({})),
        Layer.provideMerge(Sqlite.layerMemory),
      ),
    ),
  ),
);

it.effect("shows which turn a message belongs to and which reply ended it", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const time = (second: number) => `1970-01-01T00:00:${String(second).padStart(2, "0")}.000Z`;
    const payload = JSON.stringify({
      id: "lead",
      projectId: "project",
      title: "lead",
      providerInstanceId: "claude",
      modelSelection: { instanceId: "claude", model: "haiku" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "lead" },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: at,
      updatedAt: at,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    });
    yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES ('lead','project','lead','claude','full-access','default',${at},${at},${payload})`;
    for (const [run, ordinal, status] of [
      ["answered", 4, "completed"],
      ["woken", 5, "completed"],
      ["running", 6, "running"],
    ] as const)
      yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json) VALUES (${run},'lead',${ordinal},'claude',${status},${at},'{}')`;
    for (const [index, [id, run, type, phase]] of (
      [
        ["question", "answered", "user_message"],
        ["answer", "answered", "assistant_message"],
        ["thinking", "woken", "reasoning"],
        ["note", "woken", "assistant_message"],
        ["command", "woken", "command_execution"],
        ["report", "woken", "assistant_message"],
        ["afterthought", "woken", "assistant_message", "commentary"],
        ["checkpoint", "woken", "checkpoint"],
        ["progress", "running", "assistant_message"],
        ["outside", null, "assistant_message"],
      ] as const
    ).entries()) {
      const message = type === "user_message" || type === "assistant_message";
      if (run !== null)
        yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,run_id,ordinal,type,status,updated_at,payload_json) VALUES (${`item:${id}`},'lead',${run},${index},${type},'completed',${at},${JSON.stringify(message ? { messageId: id, phase } : {})})`;
      if (!message) continue;
      const role = type === "user_message" ? "user" : "assistant";
      const body = JSON.stringify({
        id,
        threadId: "lead",
        runId: run,
        nodeId: null,
        role,
        text: id,
        attachments: [],
        streaming: false,
        createdAt: time(index),
        updatedAt: time(index),
        createdBy: "agent",
        creationSource: "server",
      });
      yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,run_id,role,streaming,created_at,updated_at,payload_json) VALUES (${id},'lead',${run},${role},0,${time(index)},${time(index)},${body})`;
    }
    const snapshot = yield* (yield* Snapshot.MonitoringSnapshot).capture(
      { ...profile, targets: { ...profile.targets, threadIds: [] } },
      ThreadId.make("lead"),
    );
    assert.deepEqual(
      snapshot.threads[0]?.messages.map(({ role: _role, text: _text, ...message }) => message),
      [
        { id: "question", at: time(0), turn: 4 },
        { id: "answer", at: time(1), turn: 4, finalReply: true },
        { id: "note", at: time(3), turn: 5, finalReply: false },
        { id: "report", at: time(5), turn: 5, finalReply: true, toolsBefore: true },
        { id: "afterthought", at: time(6), turn: 5, finalReply: false },
        { id: "progress", at: time(8), turn: 6, finalReply: false },
        { id: "outside", at: time(9) },
      ],
    );
  }).pipe(
    Effect.provide(
      Snapshot.layer.pipe(
        Layer.provide(Layer.mock(ContextRecords.ContextRecords)({})),
        Layer.provideMerge(Sqlite.layerMemory),
      ),
    ),
  ),
);

it.effect("leaves looks-only threads out, also when a review names one", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const id of ["ordinary", "looking"]) {
      const payload = JSON.stringify({
        id,
        projectId: "project",
        title: id,
        providerInstanceId: "claude",
        modelSelection: { instanceId: "claude", model: "haiku" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        ...(id === "looking" ? { looksOnly: { readablePaths: [] } } : {}),
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
        forkedFrom: null,
        createdBy: "user",
        creationSource: "web",
        createdAt: at,
        updatedAt: at,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      });
      yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES (${id},'project',${id},'claude','full-access','default',${at},${at},${payload})`;
    }
    const snapshots = yield* Snapshot.MonitoringSnapshot;
    const every = { ...profile, targets: { ...profile.targets, threadIds: [] } };
    const ids = (snapshot: Snapshot.MonitoringSnapshotData) => snapshot.threads.map(({ id }) => id);
    assert.deepEqual(ids(yield* snapshots.capture(every)), ["ordinary"]);
    assert.deepEqual(ids(yield* snapshots.capture(every, ThreadId.make("looking"))), []);

    // A review reads only what its own profile holds.
    yield* sql`INSERT INTO profiles VALUES ('work', 'Work', 's', 'c', 0, 1, 'x', 'x'),
      ('personal', 'Personal', 's', 'c', 1, 0, 'x', 'x')`;
    const inPersonal = snapshots
      .capture(every)
      .pipe(Effect.provideService(ActsFor, { homeProfileId: ProfileId.make("personal") }));
    assert.deepEqual(ids(yield* inPersonal), []);
    yield* sql`UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.homeProfileId', 'personal')
      WHERE thread_id = 'ordinary'`;
    assert.deepEqual(ids(yield* inPersonal), ["ordinary"]);
    const inWork = snapshots
      .capture(every)
      .pipe(Effect.provideService(ActsFor, { homeProfileId: undefined }));
    assert.deepEqual(ids(yield* inWork), []);
  }).pipe(
    Effect.provide(
      Snapshot.layer.pipe(
        Layer.provide(Layer.mock(ContextRecords.ContextRecords)({})),
        Layer.provideMerge(Sqlite.layerMemory),
      ),
    ),
  ),
);

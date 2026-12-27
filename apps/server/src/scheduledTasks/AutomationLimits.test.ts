import { assert, it } from "@effect/vitest";
import { ScheduledTaskId, ThreadId } from "@weave/contracts";
import * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as RuntimePolicy from "../orchestration-v2/RuntimePolicy.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as UsageService from "../usage/UsageService.ts";
import * as AutomationLimits from "./AutomationLimits.ts";
import * as RunHistory from "./RunHistory.ts";

const now = "2026-11-14T00:00:00.000Z";
const haiku = { instanceId: "claudeAgent", model: "claude-haiku-5-5" };

const insertTask = (
  sql: SqlClient.SqlClient,
  id: string,
  threadId: string | null,
  grant: object | null,
) =>
  sql`INSERT INTO scheduled_tasks ${sql.insert({
    task_id: id,
    title: id,
    prompt: "Check",
    enabled: 1,
    schedule_json: '{"type":"interval","everyMs":3600000}',
    project_id: "project:test",
    thread_id: threadId,
    workspace_strategy_json: '{"type":"root"}',
    model_selection_json: JSON.stringify(haiku),
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_by: "user",
    creation_source: "web",
    created_at: now,
    updated_at: now,
    last_run_at: now,
    last_run_status: "running",
    run_count: 0,
    grant_json: grant === null ? null : JSON.stringify(grant),
  })}`;

const insertThread = (
  sql: SqlClient.SqlClient,
  id: string,
  parent: { readonly id: string; readonly relationship: "subagent" | "fork" } | null = null,
) =>
  sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
    thread_id: id,
    project_id: "project:test",
    title: id,
    default_provider: "claudeAgent",
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_at: now,
    updated_at: now,
    payload_json: JSON.stringify({
      lineage: {
        parentThreadId: parent?.id ?? null,
        relationshipToParent: parent?.relationship ?? null,
        rootThreadId: parent?.id ?? id,
      },
    }),
  })}`;

const insertMessage = (sql: SqlClient.SqlClient, id: string, threadId: string, payload: object) =>
  sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
    message_id: id,
    thread_id: threadId,
    role: "user",
    streaming: 0,
    created_at: now,
    updated_at: now,
    payload_json: JSON.stringify(payload),
  })}`;

const insertRun = (
  sql: SqlClient.SqlClient,
  run: {
    id: string;
    threadId: string;
    ordinal?: number;
    status?: string;
    message?: object;
    continues?: string;
  },
) =>
  Effect.gen(function* () {
    if (run.message !== undefined)
      yield* insertMessage(sql, `message:${run.id}`, run.threadId, run.message);
    yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
      run_id: run.id,
      thread_id: run.threadId,
      ordinal: run.ordinal ?? 1,
      provider: "claudeAgent",
      status: run.status ?? "running",
      requested_at: now,
      payload_json: JSON.stringify({
        startedAt: now,
        ...(run.message === undefined ? {} : { userMessageId: `message:${run.id}` }),
        ...(run.continues === undefined ? {} : { restartContinuationOfRunId: run.continues }),
      }),
    })}`;
  });

// Threads a task started have ids that name it; every turn there is limited, a person's too.
const launched = "automation-thread:task:launching:1";
const ownedEarlier = "automation-thread:task:owned:1";
const owned = "automation-thread:task:owned:2";

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A thread a person started, bound to a limited task: only the task's runs are limited.
  yield* insertTask(sql, "task:bound", "thread:bound", {
    subagents: { max: 2, models: [] },
    budget: { maxCostUsd: 0.5 },
  });
  yield* insertTask(sql, "task:launching", null, { maxRunsPerHour: 2 });
  yield* insertTask(sql, "task:owned", null, { budget: { maxTokens: 1_000_000 } });
  yield* insertTask(sql, "task:user", "thread:user", { budget: { maxTokens: 1_000_000 } });
  yield* insertTask(sql, "task:unlimited", "thread:unlimited", null);
  yield* sql`INSERT INTO scheduled_task_runs ${sql.insert({
    id: "run:bound",
    task_id: "task:bound",
    started_at: now,
    status: "running",
    trigger_json: '{"type":"schedule","summary":"On schedule"}',
    thread_id: "thread:bound",
    orchestration_run_id: "orun:bound",
  })}`;
  for (const id of ["thread:bound", launched, ownedEarlier, owned, "thread:unlimited"]) {
    yield* insertThread(sql, id);
  }
  yield* insertThread(sql, "thread:child", { id: "thread:bound", relationship: "subagent" });
  yield* insertThread(sql, "thread:grandchild", { id: "thread:child", relationship: "subagent" });
  yield* insertThread(sql, "thread:fork", { id: "thread:bound", relationship: "fork" });
  // A person's fork of a task's thread, bound to a task before anyone wrote in it.
  yield* insertThread(sql, "thread:user", { id: ownedEarlier, relationship: "fork" });
  yield* insertRun(sql, {
    id: "orun:bound",
    threadId: "thread:bound",
    message: { scheduledTaskId: "task:bound" },
  });
  yield* insertRun(sql, { id: "orun:child", threadId: "thread:child" });
  // The user chatting in a thread the task started.
  yield* insertRun(sql, { id: "orun:owned", threadId: owned, message: { createdBy: "user" } });
});

it.effect("limits a task's own threads, and only its runs in a thread a person started", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    const scopeOf = (id: string) =>
      AutomationLimits.automationForThread(ThreadId.make(id)).pipe(
        Effect.map((scope) => scope?.taskId ?? null),
      );
    assert.equal(yield* scopeOf("thread:bound"), "task:bound");
    assert.equal(yield* scopeOf("thread:grandchild"), "task:bound");
    assert.equal(yield* scopeOf(launched), "task:launching");
    assert.equal(yield* scopeOf(owned), "task:owned");
    assert.equal(yield* scopeOf("thread:fork"), null);
    assert.equal(yield* scopeOf("thread:unlimited"), null);

    // The fork's first message comes from the task, yet a person started the thread.
    yield* insertRun(sql, {
      id: "orun:user-task",
      threadId: "thread:user",
      message: { scheduledTaskId: "task:user" },
    });
    assert.equal(yield* scopeOf("thread:user"), "task:user");
    const setStatus = (runId: string, status: string) =>
      sql`UPDATE orchestration_v2_projection_runs SET status = ${status} WHERE run_id = ${runId}`;
    // A turn the person queues during the task's run owns nothing until it starts.
    yield* insertRun(sql, {
      id: "orun:user-chat",
      threadId: "thread:user",
      ordinal: 2,
      status: "queued",
      message: { createdBy: "user" },
    });
    assert.equal(yield* scopeOf("thread:user"), "task:user");
    yield* setStatus("orun:user-task", "completed");
    yield* setStatus("orun:user-chat", "running");
    assert.equal(yield* scopeOf("thread:user"), null);
    // An agent's follow-up keeps the run it follows: still the person's.
    yield* insertRun(sql, {
      id: "orun:user-follow-up",
      threadId: "thread:user",
      ordinal: 3,
      message: { senderThreadId: "thread:user" },
    });
    assert.equal(yield* scopeOf("thread:user"), null);
    // The task's next run, queued behind the person's turn, doesn't limit that turn.
    yield* insertRun(sql, {
      id: "orun:user-task-next",
      threadId: "thread:user",
      ordinal: 4,
      status: "queued",
      message: { scheduledTaskId: "task:user" },
    });
    assert.equal(yield* scopeOf("thread:user"), null);

    // In a thread the task started, a turn the person queues doesn't take over the running one.
    const ownedRun = () =>
      AutomationLimits.automationForThread(ThreadId.make(owned)).pipe(
        Effect.map((scope) => scope?.runId),
      );
    assert.equal(yield* ownedRun(), "orun:owned");
    yield* insertRun(sql, {
      id: "orun:owned-queued",
      threadId: owned,
      ordinal: 2,
      status: "queued",
      message: { createdBy: "user" },
    });
    assert.equal(yield* ownedRun(), "orun:owned");

    // A delegated thread keeps the run that spawned it: one from the task's run stays limited
    // while the person's turn runs, and so does its own delegated thread; one from the person's
    // turn is not limited.
    const delegated = (child: string, runId: string) =>
      Effect.gen(function* () {
        yield* insertThread(sql, child, { id: "thread:user", relationship: "subagent" });
        yield* sql`INSERT INTO orchestration_v2_projection_subagents ${sql.insert({
          subagent_id: `subagent:${child}`,
          thread_id: "thread:user",
          run_id: runId,
          parent_node_id: "node:root",
          provider: "claudeAgent",
          child_thread_id: child,
          origin: "app_owned",
          status: "running",
          updated_at: now,
          payload_json: "{}",
        })}`;
      });
    yield* delegated("thread:task-child", "orun:user-task");
    yield* delegated("thread:chat-child", "orun:user-chat");
    yield* insertThread(sql, "thread:task-grandchild", {
      id: "thread:task-child",
      relationship: "subagent",
    });
    for (const id of ["thread:task-child", "thread:task-grandchild"]) {
      const scope = yield* AutomationLimits.automationForThread(ThreadId.make(id));
      assert.deepEqual([scope?.taskId, scope?.runId], ["task:user", "orun:user-task"]);
    }
    assert.equal(yield* scopeOf("thread:chat-child"), null);

    const base = Layer.succeed(RuntimePolicy.RuntimePolicyV2, {
      resolve: () =>
        Effect.succeed(
          ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: "/workspace",
          }),
        ),
    });
    const resolve = (id: string) =>
      RuntimePolicy.RuntimePolicyV2.pipe(
        Effect.flatMap((policy) =>
          policy.resolve({ thread: { id } as never, modelSelection: haiku as never }),
        ),
        Effect.map((policy) => policy.disableNativeSubagents ?? false),
        Effect.provide(AutomationLimits.runtimePolicyLayer.pipe(Layer.provide(base))),
      );
    assert.isTrue(yield* resolve("thread:child"));
    assert.isTrue(yield* resolve(owned));
    assert.isFalse(yield* resolve("thread:user"));
    // Only a run cap: native subagents stay.
    assert.isFalse(yield* resolve(launched));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const failure = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.exit(effect).pipe(
    Effect.map((exit) => (Exit.isFailure(exit) ? String(exit.cause) : "allowed")),
  );

it.effect("keeps a limited automation's agents inside its limits", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    const events = yield* Queue.unbounded<never>();
    const interrupts = yield* Ref.make<Array<string>>([]);
    const cancelled = yield* Ref.make<Array<string>>([]);
    const barrier = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<void>();
    const childAgain = yield* Deferred.make<void>();
    const count = (all: ReadonlyArray<string>, id: string) =>
      all.filter((entry) => entry === id).length;
    const threads = Layer.mock(ThreadManagementService.ThreadManagementService)({
      latestDomainEventSequence: Effect.succeed(0),
      streamDomainEventsFrom: () =>
        Stream.fromQueue(events).pipe(
          Stream.map((event) => ({ event, sequence: 1_000, commandId: null })),
        ),
      dispatch: (command) =>
        Ref.update(cancelled, (all) => [...all, (command as { runId: string }).runId]).pipe(
          Effect.as({} as never),
        ),
      interruptThread: (input) =>
        Ref.updateAndGet(interrupts, (all) => [...all, input.threadId]).pipe(
          Effect.tap((all) =>
            Effect.all([
              all.includes(owned) ? Deferred.succeed(barrier, undefined) : Effect.void,
              all.includes("thread:bound") && all.includes("thread:child")
                ? Deferred.succeed(interrupted, undefined)
                : Effect.void,
              count(all, "thread:child") === 2
                ? Deferred.succeed(childAgain, undefined)
                : Effect.void,
            ]),
          ),
          Effect.as({ type: "no_active_run" } as const),
        ),
    });
    // $1 per million input tokens, $10 per million output tokens.
    const usage = Layer.mock(UsageService.UsageService)({
      priceRecords: (records) =>
        Effect.succeed(
          records.reduce(
            (total, record) =>
              total +
              (record.totals.uncachedInputTokens + record.totals.cachedInputTokens) / 1e6 +
              record.totals.outputTokens / 1e5,
            0,
          ),
        ),
    });
    yield* Effect.gen(function* () {
      const limits = yield* AutomationLimits.AutomationLimits;
      const child = ThreadId.make("thread:child");
      const admit = (models: ReadonlyArray<{ instanceId: string; model: string }>) =>
        failure(limits.admitSubagents({ callerThreadId: child, models }));
      const opus = { instanceId: "claudeAgent", model: "claude-opus-5-5" };
      assert.include(yield* admit([opus]), "only on claudeAgent/claude-haiku-5-5");
      assert.equal(yield* admit([haiku, haiku]), "allowed");
      assert.include(yield* admit([haiku]), "This automation allows 2 subagents per run.");
      const [row] = yield* sql<{ subagent_count: number }>`
        SELECT subagent_count FROM scheduled_task_runs WHERE id = 'run:bound'`;
      assert.equal(row?.subagent_count, 2);

      // Creating tasks, changing limits and running tasks now are refused in any limited thread.
      for (const id of ["thread:child", launched, owned]) {
        assert.include(
          yield* failure(limits.refuseScheduling(ThreadId.make(id))),
          "can't create tasks, change limits or run tasks now",
        );
      }
      assert.equal(
        yield* failure(limits.refuseScheduling(ThreadId.make("thread:other"))),
        "allowed",
      );
      // New threads would escape the budget, a budget-only one included.
      for (const id of ["thread:child", owned]) {
        assert.include(
          yield* failure(limits.refuseOutside(ThreadId.make(id), "start new threads")),
          "so it can't start new threads",
        );
      }
      assert.equal(
        yield* failure(limits.refuseOutside(ThreadId.make(launched), "start new threads")),
        "allowed",
      );

      const send = (from: string, to: string) =>
        failure(
          limits.admitSend({
            callerThreadId: ThreadId.make(from),
            targetThreadId: ThreadId.make(to),
          }),
        );
      assert.include(yield* send("thread:child", "thread:unlimited"), "send to threads outside it");
      assert.equal(yield* send("thread:child", "thread:bound"), "allowed");
      // A thread an earlier run of the same task started has a budget of its own.
      assert.include(yield* send(owned, ownedEarlier), "send to threads outside it");
      assert.equal(yield* send(owned, owned), "allowed");
      // A thread with no run of its own to count toward is refused.
      assert.include(yield* send(ownedEarlier, ownedEarlier), "could not be found");
      const elsewhere = (to: string) =>
        failure(
          limits.refuseOtherThread({
            callerThreadId: child,
            targetThreadId: ThreadId.make(to),
            action: "answer requests in threads outside it",
          }),
        );
      assert.include(yield* elsewhere("thread:unlimited"), "answer requests in threads outside it");
      assert.equal(yield* elsewhere("thread:bound"), "allowed");

      // Follow-ups its agents sent count toward its runs per hour, from history, so the
      // scheduler sees them too: one scheduled run plus one follow-up reach a cap of 2.
      yield* sql`INSERT INTO scheduled_task_runs ${sql.insert({
        id: "run:launched",
        task_id: "task:launching",
        started_at: now,
        status: "running",
        trigger_json: '{"type":"schedule","summary":"On schedule"}',
        thread_id: launched,
      })}`;
      yield* insertRun(sql, {
        id: "orun:launched",
        threadId: launched,
        message: { scheduledTaskId: "task:launching" },
      });
      assert.equal(yield* send(launched, launched), "allowed");
      yield* insertRun(sql, {
        id: "orun:launched-follow-up",
        threadId: launched,
        ordinal: 2,
        message: { senderThreadId: launched },
      });
      assert.include(yield* send(launched, launched), "This automation allows 2 runs per hour.");
      assert.equal(
        yield* RunHistory.countRecentRuns(
          ScheduledTaskId.make("task:launching"),
          "2026-11-13T00:00:00.000Z",
        ),
        2,
      );

      const turnUpdate = (threadId: string, turnId: string, tokenUsage: object) =>
        ({
          type: "provider-turn.updated",
          threadId: ThreadId.make(threadId),
          payload: { id: turnId, tokenUsage: { ...tokenUsage, updatedAt: now } },
        }) as never;
      // A context-size update without request counts is not a request: it would be $0.90.
      yield* Queue.offer(events, turnUpdate("thread:child", "turn:1", { usedTokens: 900_000 }));
      // 200k in + 10k out = $0.30.
      const first = { usedTokens: 200_000, inputTokens: 200_000 };
      yield* Queue.offer(
        events,
        turnUpdate("thread:child", "turn:1", { ...first, outputTokens: 1_000 }),
      );
      yield* Queue.offer(
        events,
        turnUpdate("thread:child", "turn:1", { ...first, outputTokens: 10_000 }),
      );
      // A native subagent in a limited thread stops its run; once seen, the events above are in.
      yield* Queue.offer(events, {
        type: "subagent.updated",
        threadId: ThreadId.make(owned),
        payload: { origin: "provider_native" },
      } as never);
      yield* Deferred.await(barrier);
      assert.deepEqual(yield* Ref.get(interrupts), [owned]);
      // A stopped run takes no new subagents, a budget-only one included.
      assert.include(
        yield* failure(
          limits.admitSubagents({ callerThreadId: ThreadId.make(owned), models: [haiku] }),
        ),
        "It continues at its next scheduled run.",
      );

      // However many follow-ups came before, the agent's turns share the run's budget.
      for (let ordinal = 2; ordinal < 62; ordinal++) {
        yield* insertRun(sql, {
          id: `orun:earlier-follow-up-${ordinal}`,
          threadId: "thread:bound",
          ordinal,
          status: "completed",
          message: { senderThreadId: "thread:bound" },
        });
      }
      // A turn the agent queued in its delegated thread is cancelled with the stop.
      yield* insertRun(sql, {
        id: "orun:child-queued",
        threadId: "thread:child",
        ordinal: 2,
        status: "queued",
        message: { senderThreadId: "thread:bound" },
      });
      yield* insertRun(sql, {
        id: "orun:follow-up",
        threadId: "thread:bound",
        ordinal: 100,
        message: { senderThreadId: "thread:bound" },
      });
      // $0.35 more crosses $0.50 only together with the earlier spend.
      const followUp = { usedTokens: 300_000, inputTokens: 300_000, outputTokens: 5_000 };
      yield* Queue.offer(events, turnUpdate("thread:bound", "turn:2", followUp));
      yield* Deferred.await(interrupted);
      assert.deepEqual((yield* Ref.get(interrupts)).toSorted(), [
        owned,
        "thread:bound",
        "thread:child",
      ]);
      assert.include(yield* Ref.get(cancelled), "orun:child-queued");
      const [stopped] = yield* sql<{ status: string; error: string }>`
        SELECT status, error FROM scheduled_task_runs WHERE id = 'run:bound'`;
      assert.deepEqual(stopped, {
        status: "budget_stopped",
        error:
          "Stopped at its limit of $0.50: about $0.650 counted, including helpers and work before a restart.",
      });
      const [task] = yield* sql<{ last_run_status: string; last_run_error: string }>`
        SELECT last_run_status, last_run_error FROM scheduled_tasks WHERE task_id = 'task:bound'`;
      assert.deepEqual(task, {
        last_run_status: "failed",
        last_run_error:
          "Stopped at its limit of $0.50: about $0.650 counted, including helpers and work before a restart.",
      });
      // No more follow-ups or subagents until the next scheduled run.
      assert.include(yield* send("thread:child", "thread:bound"), "Stopped at its limit of $0.50:");
      assert.include(yield* admit([haiku]), "Stopped at its limit of $0.50:");
      // Work of the stopped run that starts later stops where it runs.
      yield* Queue.offer(events, turnUpdate("thread:child", "turn:3", first));
      yield* Deferred.await(childAgain);

      // After a restart the stop and the subagent count come back from the run's history row.
      const restarted = AutomationLimits.layer.pipe(
        Layer.provide(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            latestDomainEventSequence: Effect.succeed(0),
            streamDomainEventsFrom: () => Stream.never,
          }),
        ),
      );
      const afterRestart = yield* AutomationLimits.AutomationLimits.pipe(
        Effect.flatMap((fresh) =>
          Effect.all([
            failure(fresh.admitSubagents({ callerThreadId: child, models: [haiku] })),
            failure(
              fresh.admitSend({
                callerThreadId: child,
                targetThreadId: ThreadId.make("thread:bound"),
              }),
            ),
          ]),
        ),
        Effect.provide(restarted),
      );
      for (const outcome of afterRestart) assert.include(outcome, "Stopped at its limit of $0.50:");
      yield* insertRun(sql, {
        id: "orun:next",
        threadId: "thread:bound",
        ordinal: 101,
        message: { scheduledTaskId: "task:bound" },
      });
      assert.equal(yield* send("thread:child", "thread:bound"), "allowed");
    }).pipe(
      Effect.provide(AutomationLimits.layer.pipe(Layer.provide(Layer.merge(threads, usage)))),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

// Either limit is 500k tokens, or their price; no price at all must not hide them from a token limit.
it.effect.each([
  {
    name: "cost",
    budget: { maxCostUsd: 0.5 },
    pricePerToken: 1e-6,
    line: "limit of $0.50: about $0.510 counted",
  },
  {
    name: "token",
    budget: { maxTokens: 500_000 },
    pricePerToken: null,
    line: "limit of 500,000 tokens: 510,000 counted",
  },
])(
  "counts what a run spent before a restart toward its $name limit",
  ({ budget, pricePerToken, line }) =>
    Effect.gen(function* () {
      yield* seed;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE scheduled_tasks SET grant_json = ${JSON.stringify({ budget })}
        WHERE task_id = 'task:bound'`;
      const storedTurn = (turn: {
        id: string;
        threadId: string;
        runId: string;
        status?: string;
        payload: object;
      }) =>
        Effect.gen(function* () {
          yield* sql`INSERT INTO orchestration_v2_projection_run_attempts ${sql.insert({
            attempt_id: `attempt:${turn.id}`,
            thread_id: turn.threadId,
            run_id: turn.runId,
            attempt_ordinal: 1,
            root_node_id: "node:root",
            provider: "claudeAgent",
            provider_thread_id: `session:${turn.id}`,
            status: "completed",
            payload_json: "{}",
          })}`;
          yield* sql`INSERT INTO orchestration_v2_projection_provider_turns ${sql.insert({
            provider_turn_id: turn.id,
            thread_id: turn.threadId,
            provider_thread_id: `session:${turn.id}`,
            node_id: "node:root",
            run_attempt_id: `attempt:${turn.id}`,
            ordinal: 1,
            status: turn.status ?? "completed",
            payload_json: JSON.stringify({ id: turn.id, ...turn.payload }),
          })}`;
        });
      const ledger = (inputTokens: number) => ({
        turnTokenUsage: {
          usageStatus: "complete",
          usageScope: "main_agent",
          hasSubagents: false,
          inputTokens,
          outputTokens: 0,
        },
      });
      const request = (inputTokens: number) => ({
        tokenUsage: { usedTokens: inputTokens, inputTokens, outputTokens: 0, updatedAt: now },
      });
      const delegated = (child: string, runId: string) =>
        sql`INSERT INTO orchestration_v2_projection_subagents ${sql.insert({
          subagent_id: `subagent:${child}`,
          thread_id: "thread:bound",
          run_id: runId,
          parent_node_id: "node:root",
          provider: "claudeAgent",
          child_thread_id: child,
          origin: "app_owned",
          status: "running",
          updated_at: now,
          payload_json: "{}",
        })}`;

      yield* insertRun(sql, {
        id: "orun:owned-earlier",
        threadId: ownedEarlier,
        message: { createdBy: "user" },
      });
      // An earlier run of the same thread, and its delegated thread, had budgets of their own.
      yield* insertRun(sql, {
        id: "orun:before",
        threadId: "thread:bound",
        ordinal: 0,
        status: "completed",
        message: { scheduledTaskId: "task:bound" },
      });
      yield* storedTurn({
        id: "turn:before",
        threadId: "thread:bound",
        runId: "orun:before",
        payload: ledger(450_000),
      });
      yield* insertThread(sql, "thread:child-before", {
        id: "thread:bound",
        relationship: "subagent",
      });
      yield* delegated("thread:child-before", "orun:before");
      yield* storedTurn({
        id: "turn:child-before",
        threadId: "thread:child-before",
        runId: "orun:child-before",
        payload: ledger(450_000),
      });

      // This run used 200k itself, and the restart cut off its delegated thread after 90k and 110k.
      yield* storedTurn({
        id: "turn:done",
        threadId: "thread:bound",
        runId: "orun:bound",
        payload: ledger(200_000),
      });
      yield* delegated("thread:child", "orun:bound");
      yield* storedTurn({
        id: "turn:cut-off",
        threadId: "thread:child",
        runId: "orun:child",
        status: "cancelled",
        payload: request(110_000),
      });
      const log = Effect.fnUntraced(function* (
        threadId: string,
        id: string,
        version: number,
        inputTokens: number,
      ) {
        const [row] = yield* sql<{ sequence: number }>`
        INSERT INTO orchestration_events ${sql.insert({
          event_id: `event:${id}:${version}`,
          aggregate_kind: "thread",
          stream_id: threadId,
          stream_version: version,
          event_type: "provider-turn.updated",
          occurred_at: now,
          actor_kind: "system",
          payload_json: JSON.stringify({ id, nativeTurnRef: null, ...request(inputTokens) }),
          metadata_json: "{}",
          application_event_version: 2,
        })} RETURNING sequence`;
        return row!.sequence;
      });
      yield* log("thread:child", "turn:cut-off", 1, 90_000);
      yield* log("thread:child", "turn:cut-off", 2, 110_000);

      // Someone bound another automation to a thread this run delegated: that spend is not its own.
      yield* insertThread(sql, "thread:child-bound", {
        id: "thread:bound",
        relationship: "subagent",
      });
      yield* delegated("thread:child-bound", "orun:bound");
      yield* insertTask(sql, "task:elsewhere", "thread:child-bound", { budget });
      yield* storedTurn({
        id: "turn:child-bound",
        threadId: "thread:child-bound",
        runId: "orun:child-bound",
        payload: ledger(400_000),
      });

      // The restart goes on with the run as a new one, in a turn that is still at work.
      yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'cancelled'
      WHERE run_id = 'orun:bound'`;
      yield* insertRun(sql, {
        id: "orun:continued",
        threadId: "thread:bound",
        ordinal: 2,
        continues: "orun:bound",
        message: { createdBy: "agent", creationSource: "server" },
      });
      yield* storedTurn({
        id: "turn:after",
        threadId: "thread:bound",
        runId: "orun:continued",
        status: "running",
        payload: request(30_000),
      });
      // Both updates are stored before the limits hear of the first; neither may count twice.
      const first = yield* log("thread:bound", "turn:after", 1, 80_000);
      const second = yield* log("thread:bound", "turn:after", 2, 30_000);

      const events = yield* Queue.unbounded<never>();
      const interrupts = yield* Queue.unbounded<string>();
      const threads = Layer.mock(ThreadManagementService.ThreadManagementService)({
        latestDomainEventSequence: Effect.succeed(0),
        streamDomainEventsFrom: () => Stream.fromQueue(events),
        interruptThread: (input) =>
          Queue.offer(interrupts, input.threadId).pipe(
            Effect.as({ type: "no_active_run" } as const),
          ),
      });
      const usage = Layer.mock(UsageService.UsageService)({
        priceRecords: (records) =>
          Effect.succeed(
            pricePerToken === null
              ? null
              : records.reduce(
                  (total, record) => total + record.totals.uncachedInputTokens * pricePerToken,
                  0,
                ),
          ),
      });
      yield* Effect.gen(function* () {
        yield* AutomationLimits.AutomationLimits;
        const otherStops = (threadId: string) =>
          Queue.offer(events, {
            sequence: second,
            event: {
              type: "subagent.updated",
              threadId: ThreadId.make(threadId),
              payload: { origin: "provider_native" },
            },
          } as never);
        const turn = (sequence: number, inputTokens: number) =>
          Queue.offer(events, {
            sequence,
            event: {
              type: "provider-turn.updated",
              threadId: ThreadId.make("thread:bound"),
              payload: {
                id: "turn:after",
                runAttemptId: "attempt:turn:after",
                status: "running",
                ...request(inputTokens),
              },
            },
          } as never);
        // 480k in all stays inside the limit, so the first stop is the other automation's.
        yield* turn(first, 80_000);
        yield* otherStops(owned);
        assert.equal(yield* Queue.take(interrupts), owned);
        // 30k more passes it only together with the turns from before the restart.
        yield* turn(second, 30_000);
        yield* otherStops(ownedEarlier);
        // Both the continued run and its helper stop.
        assert.deepEqual(
          [yield* Queue.take(interrupts), yield* Queue.take(interrupts)].toSorted(),
          ["thread:bound", "thread:child"],
        );
        const [row] = yield* sql<{ status: string; error: string }>`
        SELECT status, error FROM scheduled_task_runs WHERE id = 'run:bound'`;
        assert.equal(row?.status, "budget_stopped");
        assert.include(row?.error, line);
      }).pipe(
        Effect.provide(AutomationLimits.layer.pipe(Layer.provide(Layer.merge(threads, usage)))),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("counts an update that arrives late toward the run it came from", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    // The run's last update is stored, and the next run starts before the limits hear of it.
    yield* sql`INSERT INTO orchestration_v2_projection_run_attempts ${sql.insert({
      attempt_id: "attempt:last",
      thread_id: "thread:bound",
      run_id: "orun:bound",
      attempt_ordinal: 1,
      root_node_id: "node:root",
      provider: "claudeAgent",
      provider_thread_id: "session:last",
      status: "completed",
      payload_json: "{}",
    })}`;
    yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'completed'
      WHERE run_id = 'orun:bound'`;
    yield* sql`UPDATE scheduled_task_runs SET ended_at = ${now}, status = 'quiet'
      WHERE id = 'run:bound'`;
    yield* insertRun(sql, {
      id: "orun:next",
      threadId: "thread:bound",
      ordinal: 2,
      message: { scheduledTaskId: "task:bound" },
    });
    const later = "2026-11-14T01:00:00.000Z";
    yield* sql`UPDATE scheduled_tasks SET last_run_at = ${later} WHERE task_id = 'task:bound'`;
    yield* sql`INSERT INTO scheduled_task_runs ${sql.insert({
      id: "run:next",
      task_id: "task:bound",
      started_at: later,
      status: "running",
      trigger_json: '{"type":"schedule","summary":"On schedule"}',
      thread_id: "thread:bound",
      orchestration_run_id: "orun:next",
    })}`;
    // A helper of the first run is still at work.
    yield* sql`INSERT INTO orchestration_v2_projection_subagents ${sql.insert({
      subagent_id: "subagent:child",
      thread_id: "thread:bound",
      run_id: "orun:bound",
      parent_node_id: "node:root",
      provider: "claudeAgent",
      child_thread_id: "thread:child",
      origin: "app_owned",
      status: "running",
      updated_at: now,
      payload_json: "{}",
    })}`;
    const late = {
      sequence: 1,
      event: {
        type: "provider-turn.updated",
        threadId: "thread:bound",
        payload: {
          id: "turn:last",
          runAttemptId: "attempt:last",
          status: "completed",
          tokenUsage: { usedTokens: 900_000, inputTokens: 900_000, updatedAt: now },
        },
      },
    };
    const other = {
      sequence: 2,
      event: { type: "subagent.updated", threadId: owned, payload: { origin: "provider_native" } },
    };
    const interrupts = yield* Queue.unbounded<string>();
    const threads = Layer.mock(ThreadManagementService.ThreadManagementService)({
      latestDomainEventSequence: Effect.succeed(0),
      streamDomainEventsFrom: () => Stream.fromIterable([late, other] as never),
      interruptThread: (input) =>
        Queue.offer(interrupts, String(input.runId)).pipe(
          Effect.as({ type: "no_active_run" } as const),
        ),
    });
    const usage = Layer.mock(UsageService.UsageService)({
      priceRecords: () => Effect.succeed(0.9),
    });
    yield* Effect.gen(function* () {
      const limits = yield* AutomationLimits.AutomationLimits;
      // The helper stops, by its run, and the next run goes on.
      assert.equal(yield* Queue.take(interrupts), "orun:child");
      assert.equal(yield* Queue.take(interrupts), "orun:owned");
      const rows = yield* sql<{ id: string; status: string }>`
        SELECT id, status FROM scheduled_task_runs ORDER BY id`;
      assert.deepEqual(rows, [
        { id: "run:bound", status: "budget_stopped" },
        { id: "run:next", status: "running" },
      ]);
      const [task] = yield* sql<{ last_run_status: string }>`
        SELECT last_run_status FROM scheduled_tasks WHERE task_id = 'task:bound'`;
      assert.equal(task?.last_run_status, "running");
      const bound = ThreadId.make("thread:bound");
      assert.equal(
        yield* failure(limits.admitSend({ callerThreadId: bound, targetThreadId: bound })),
        "allowed",
      );
    }).pipe(
      Effect.provide(AutomationLimits.layer.pipe(Layer.provide(Layer.merge(threads, usage)))),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("puts each run under the automation that started it", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, "task:another", "thread:bound", { budget: { maxTokens: 10 } });
    yield* insertTask(sql, "task:triggered", null, { budget: { maxTokens: 20 } });
    // It runs in whichever thread triggered it, here a helper of the first automation.
    yield* sql`INSERT INTO scheduled_task_runs ${sql.insert({
      id: "run:triggered",
      task_id: "task:triggered",
      started_at: now,
      status: "running",
      trigger_json: '{"type":"event","summary":"On turn end"}',
      thread_id: "thread:child",
    })}`;
    const under = (id: string) =>
      AutomationLimits.automationForThread(ThreadId.make(id)).pipe(
        Effect.map((scope) => [String(scope?.taskId), String(scope?.runId)]),
      );
    assert.deepEqual(yield* under("thread:bound"), ["task:bound", "orun:bound"]);
    assert.deepEqual(yield* under("thread:child"), ["task:bound", "orun:bound"]);
    const start = (id: string, threadId: string, scheduledTaskId: string) =>
      insertRun(sql, { id, threadId, ordinal: 2, message: { scheduledTaskId } });
    yield* start("orun:triggered", "thread:child", "task:triggered");
    assert.deepEqual(yield* under("thread:child"), ["task:triggered", "orun:triggered"]);
    yield* start("orun:another", "thread:bound", "task:another");
    assert.deepEqual(yield* under("thread:bound"), ["task:another", "orun:another"]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("counts equal requests apart while a turn runs, and repeated reports once", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE scheduled_tasks SET grant_json = '{"budget":{"maxTokens":500000}}'
      WHERE task_id IN ('task:bound', 'task:owned')`;
    yield* insertRun(sql, {
      id: "orun:owned-earlier",
      threadId: ownedEarlier,
      message: { createdBy: "user" },
    });
    const events = yield* Queue.unbounded<never>();
    const interrupts = yield* Queue.unbounded<string>();
    const threads = Layer.mock(ThreadManagementService.ThreadManagementService)({
      latestDomainEventSequence: Effect.succeed(0),
      streamDomainEventsFrom: () => Stream.fromQueue(events),
      interruptThread: (input) =>
        Queue.offer(interrupts, input.threadId).pipe(Effect.as({ type: "no_active_run" } as const)),
    });
    let sequence = 0;
    const report = (threadId: string, driver: string, outputTokens: number, start?: string) =>
      Queue.offer(events, {
        sequence: ++sequence,
        event: {
          type: "provider-turn.updated",
          threadId,
          payload: {
            id: `turn:${threadId}`,
            runAttemptId: null,
            nativeTurnRef: { driver, nativeId: "native", strength: "strong" },
            status: "running",
            tokenUsage: {
              usedTokens: 200_000,
              inputTokens: 200_000,
              outputTokens,
              updatedAt: now,
              ...(start === undefined ? {} : { promptCacheExpiresAt: start }),
            },
          },
        },
      } as never);
    yield* Effect.gen(function* () {
      yield* AutomationLimits.AutomationLimits;
      // One Codex request reported three times, and one Claude request that grows.
      for (const _ of [1, 2, 3]) yield* report("thread:bound", "codex", 1_000);
      for (const output of [1, 2, 3]) yield* report(owned, "claudeAgent", output, "first");
      yield* report(owned, "claudeAgent", 3, "second");
      yield* report(owned, "claudeAgent", 3, "third");
      assert.equal(yield* Queue.take(interrupts), owned);
      yield* report("thread:bound", "codex", 1_001);
      yield* report("thread:bound", "codex", 1_002);
      // Another automation's stop comes next, so a missing one fails here at once.
      yield* Queue.offer(events, {
        sequence: ++sequence,
        event: {
          type: "subagent.updated",
          threadId: ownedEarlier,
          payload: { origin: "provider_native" },
        },
      } as never);
      assert.include(["thread:bound", "thread:child"], yield* Queue.take(interrupts));
    }).pipe(Effect.provide(AutomationLimits.layer.pipe(Layer.provide(threads))));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("keeps a run under its automation when a person's message restarts its turn", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    /** What a restart by a message sent into the running turn leaves of the run. */
    const restartTurn = Effect.fnUntraced(function* (
      runId: string,
      threadId: string,
      inputIntent: "steer" | "promoted_queued_to_steer" = "steer",
    ) {
      const message = `message:${runId}:into`;
      // A message that waited keeps the time it was written, before the run began.
      const createdAt =
        inputIntent === "steer" ? "2026-11-14T00:05:00.000Z" : "2026-11-13T00:00:00.000Z";
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert({
        turn_item_id: `item:${message}`,
        thread_id: threadId,
        run_id: runId,
        ordinal: 100,
        type: "user_message",
        status: "completed",
        updated_at: now,
        payload_json: JSON.stringify({ type: "user_message", messageId: message, inputIntent }),
      })}`;
      yield* insertMessage(sql, message, threadId, { createdBy: "user" });
      yield* sql`UPDATE orchestration_v2_projection_messages
        SET run_id = ${runId}, created_at = ${createdAt} WHERE message_id = ${message}`;
      yield* sql`UPDATE orchestration_v2_projection_messages SET run_id = ${runId}
        WHERE message_id = ${`message:${runId}`}`;
      yield* sql`UPDATE orchestration_v2_projection_runs
        SET payload_json = json_set(payload_json, '$.userMessageId', ${message})
        WHERE run_id = ${runId}`;
      yield* sql`INSERT INTO orchestration_v2_projection_run_attempts ${sql.insert({
        attempt_id: `attempt:${runId}:2`,
        thread_id: threadId,
        run_id: runId,
        attempt_ordinal: 2,
        root_node_id: "node:restarted",
        provider: "claudeAgent",
        provider_thread_id: "session:restarted",
        status: "running",
        payload_json: '{"reason":"steering_restart"}',
      })}`;
    });
    const under = (id: string) =>
      AutomationLimits.automationForThread(ThreadId.make(id)).pipe(
        Effect.map((scope) =>
          scope === null ? null : [String(scope.taskId), String(scope.runId)],
        ),
      );
    const followUp = { createdBy: "agent", senderThreadId: "thread:bound" };

    // In a person's thread the run keeps its limit, and so does its delegated thread, also when
    // the message had waited there since before the run, or a report joined the turn.
    yield* restartTurn("orun:bound", "thread:bound", "promoted_queued_to_steer");
    yield* insertMessage(sql, "message:report", "thread:bound", {
      createdBy: "agent",
      delegatedCompletion: {},
    });
    yield* sql`UPDATE orchestration_v2_projection_messages
      SET run_id = 'orun:bound', created_at = '2026-11-13T00:00:00.000Z'
      WHERE message_id = 'message:report'`;
    assert.deepEqual(yield* under("thread:bound"), ["task:bound", "orun:bound"]);
    assert.deepEqual(yield* under("thread:child"), ["task:bound", "orun:bound"]);
    // So does a turn the agent sent itself.
    yield* insertRun(sql, {
      id: "orun:follow-up",
      threadId: "thread:bound",
      ordinal: 2,
      message: followUp,
    });
    yield* restartTurn("orun:follow-up", "thread:bound");
    assert.deepEqual(yield* under("thread:bound"), ["task:bound", "orun:bound"]);

    // In an automation's own thread it gets no fresh budget.
    yield* insertRun(sql, {
      id: "orun:owned-task",
      threadId: launched,
      message: { createdBy: "agent", scheduledTaskId: "task:launching" },
    });
    yield* insertRun(sql, {
      id: "orun:owned-follow-up",
      threadId: launched,
      ordinal: 2,
      message: followUp,
    });
    yield* restartTurn("orun:owned-follow-up", launched);
    assert.deepEqual(yield* under(launched), ["task:launching", "orun:owned-task"]);

    // A new run a person starts is their own.
    yield* insertRun(sql, {
      id: "orun:person",
      threadId: "thread:bound",
      ordinal: 3,
      message: { createdBy: "user" },
    });
    assert.isNull(yield* under("thread:bound"));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

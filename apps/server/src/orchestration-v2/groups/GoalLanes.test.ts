import { assert, it } from "@effect/vitest";
import { EnvironmentId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as GoalLanes from "./GoalLanes.ts";

const environmentId = EnvironmentId.make("here");
const layer = GoalLanes.layer.pipe(
  Layer.provide(
    Layer.succeed(ServerEnvironmentIdentity, { getEnvironmentId: Effect.succeed(environmentId) }),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);
const idOf = (id: number) => `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const at = (minute: number) => `2026-01-01T08:${String(minute).padStart(2, "0")}:00.000Z`;
const ARC = idOf(1);
const OTHER_ARC = idOf(2);
const [PARENT, CHILD, DONE, DROPPED, MOVED] = [idOf(11), idOf(12), idOf(13), idOf(14), idOf(15)];

const [CUT, OVER, SHARED, QUEUED] = [idOf(16), idOf(17), idOf(18), idOf(19)];

const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

it.effect("reads every goal's lane and topmost threads at once", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const plan = {
      at: at(8),
      phases: [
        { name: "Build", kind: "implementation" },
        { name: "Land", kind: "landing" },
      ],
    };
    const group = (id: string, parentId: string | null, status: string | null = "active") =>
      sql`INSERT INTO orchestration_group_projection (group_id, payload_json) VALUES (${id},
        ${json({ id, kind: parentId === null ? "initiative" : "goal", parentId, status, plan })})`;
    const thread = (
      id: string,
      parent: string | null = null,
      delegateRole?: string,
      deletedAt?: string,
      relationshipToParent = parent && "subagent",
    ) =>
      sql`INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title,
          default_provider, runtime_mode, interaction_mode, created_at, updated_at, deleted_at,
          payload_json)
        VALUES (${id}, 'project', ${id}, 'codex', 'full-access', 'default', ${at(0)}, ${at(0)},
          ${deletedAt ?? null}, ${json({ delegateRole, lineage: { rootThreadId: "lead", parentThreadId: parent, relationshipToParent } })})`;
    const member = (
      goal: string,
      threadId: string,
      relation = "member",
      createdAt = at(1),
      environment = environmentId,
    ) =>
      sql`INSERT INTO orchestration_group_membership_projection VALUES (
        ${`${goal}:${threadId}`}, ${goal}, ${threadId}, ${environment},
        ${json({ relation, createdAt })})`;
    const run = (threadId: string, ordinal: number, status: string, completedAt: string | null) =>
      sql`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider,
          status, requested_at, completed_at, payload_json)
        VALUES (${`${threadId}:${ordinal}`}, ${threadId}, ${ordinal}, 'codex', ${status}, ${at(2)},
          ${completedAt}, ${json({ startedAt: at(2) })})`;
    const stop = (threadId: string, startedAt: string) =>
      sql`INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id,
          ordinal, type, status, updated_at, payload_json)
        VALUES (${`stop:${threadId}`}, ${threadId}, ${`${threadId}:1`}, 1, 'run_interrupt_request',
          'completed', ${startedAt}, ${json({ message: "Stopped by user", byUserAt: startedAt, startedAt })})`;
    const report = (sequence: number, arc: string, goalId: string, runId: string, kind: string) =>
      Effect.andThen(
        sql`INSERT INTO orchestration_group_events (sequence, event_id, event_type, occurred_at,
            actor_json, payload_json)
          VALUES (${sequence}, ${`event-${sequence}`}, 'groups.dispatched', ${at(sequence)}, '{}',
            ${json({
              evidence: { goalId, report: { kind, summary: "Said so", result: "passed" } },
              recordingTurn: { runId },
            })})`,
        sql`INSERT INTO orchestration_initiative_history VALUES (${arc}, ${sequence}, '[]')`,
      );

    yield* group(ARC, null);
    yield* group(OTHER_ARC, null);
    yield* group(PARENT, ARC);
    yield* group(CHILD, PARENT, null);
    yield* group(DONE, ARC, "done");
    yield* group(DROPPED, ARC, "dropped");
    yield* group(MOVED, OTHER_ARC);
    yield* thread("lead");
    // A fork shares the root of the thread it came from, and is a thread of its own.
    yield* thread("fork", "lead", undefined, undefined, "fork");
    yield* thread("fork-helper", "fork");
    yield* thread("builder", "lead", "implementation");
    yield* thread("reviewer", "fork-helper", "review");
    yield* thread("watcher");
    yield* thread("gone", null, "review", at(1));
    yield* member(PARENT, "builder");
    yield* member(PARENT, "reviewer");
    yield* member(PARENT, "watcher", "watches");
    yield* member(PARENT, "gone");
    yield* member(DONE, "lead");
    // Its only turn ended before it was linked, so it was not for this goal.
    yield* member(MOVED, "lead", "member", at(50));
    yield* run("lead", 1, "completed", at(20));
    yield* run("builder", 1, "completed", at(5));
    yield* run("reviewer", 1, "running", null);
    yield* run("reviewer", 2, "queued", null);
    yield* run("gone", 1, "running", null);
    yield* group(CUT, OTHER_ARC);
    yield* group(OVER, OTHER_ARC);
    yield* group(SHARED, OTHER_ARC);
    yield* group(QUEUED, OTHER_ARC);
    yield* thread("cut", "lead");
    yield* thread("over", "lead");
    yield* member(CUT, "cut");
    // One Stop also marks turns that ended long before it.
    yield* member(OVER, "over");
    yield* member(SHARED, "cut");
    yield* member(SHARED, "far", "member", at(1), EnvironmentId.make("there"));
    yield* run("cut", 1, "interrupted", at(31));
    // Its next turn waits only for its place, so someone goes on with this one.
    yield* thread("next", "lead");
    yield* member(QUEUED, "cut");
    yield* member(QUEUED, "next");
    yield* run("next", 1, "queued", null);
    yield* run("over", 1, "completed", at(10));
    yield* stop("cut", at(30));
    yield* stop("over", at(30));
    yield* report(9, ARC, CHILD, "lead:1", "landing");
    // Said in the arc the goal has left, whose history its page no longer reads.
    yield* report(10, ARC, MOVED, "lead:1", "landing");

    const lanes = yield* GoalLanes.GoalLanes;
    const off = yield* lanes.read;
    assert.notInclude(json(off), "planned");
    yield* (yield* ServerSettings.ServerSettingsService).updateSettings({ goalPlansEnabled: true });
    const { goals } = yield* lanes.read;
    assert.deepEqual(
      goals.map(({ planned, ...goal }) => [goal, planned?.map(({ name }) => name)]),
      // One landed in its present arc and one in the arc it left. Neither lane follows the plan.
      off.goals.map((goal, index) => [
        goal,
        [["Build", "Land"], ["Build"], undefined, ["Build"], ...Array(4).fill(["Build", "Land"])][
          index
        ],
      ]),
    );
    assert.deepEqual<unknown>(
      goals.map(({ goalId, lanes, running, roots }) => [goalId, lanes, running, roots.toSorted()]),
      [
        [PARENT, ["review"], [{ threadId: "reviewer", kind: "review" }], ["fork", "lead"]],
        [CHILD, ["landed"], [], ["lead"]],
        [DONE, ["done"], [], ["lead"]],
        [MOVED, [], [], ["lead"]],
        [CUT, [], [], ["lead"]],
        [OVER, [], [], ["lead"]],
        [SHARED, [], [], ["lead"]],
        [QUEUED, [], [], ["lead"]],
      ],
    );
    assert.deepEqual(
      goals.flatMap(({ goalId, stoppedAt }) => (stoppedAt ? [[goalId, stoppedAt]] : [])),
      [[CUT, at(30)]],
    );
    assert.deepEqual(goals[0]?.last, {
      kind: "implementation",
      at: at(5),
      reported: false,
    });
  }).pipe(Effect.provide(layer)),
);

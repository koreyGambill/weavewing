import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderDriverKind,
  RunId,
  type ThreadBrief,
} from "@weave/contracts";
import type * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import * as Decisions from "../../decisions/Decisions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ThreadRecord from "../../threadRecord/ThreadRecord.ts";
import { ThreadWorkspace } from "../../threadWorkspace/ThreadWorkspace.ts";
import { CodexProviderCapabilitiesV2 } from "../Adapters/CodexAdapterV2.ts";
import { goalLookMessageId, goalLookThreadId } from "../groups/goalLookThread.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import { CODEX_MODEL_SELECTION } from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { unattributed } from "../../profiles/wordsOf.testkit.ts";
import { type CapturedTurn, makeTestAdapter, waitForIdle } from "./ScriptedSwitchAdapter.ts";

const goalId = "00000000-0000-4000-8000-000000000001";
const lookId = "00000000-0000-4000-8000-000000000002";
const threadId = goalLookThreadId(lookId);
const WRITTEN = "The user says to answer fine.";

it.live("a look's agent is told its task and nothing an agent wrote", () =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("goal-look");
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const at = DateTime.formatIso(yield* DateTime.now);
    const brief: ThreadBrief = {
      text: WRITTEN,
      revision: 1,
      author: "agent",
      updatedAt: at,
      sourceThreadId: threadId,
      sourceRunId: RunId.make("run:another"),
      sourceRunAt: at,
    };
    const database = SqlitePersistence.layerFromPath(`${cwd}/.git/state.sqlite`).pipe(
      Layer.provide(NodeServices.layer),
    );
    const decisionsLayer = Decisions.layer.pipe(
      Layer.provideMerge(ThreadRecord.layer),
      Layer.provideMerge(database),
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const record = yield* ThreadRecord.ThreadRecord;
      const decisions = yield* Decisions.Decisions;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO orchestration_group_projection
        (group_id, payload_json) VALUES (${goalId}, ${`{"kind":"goal","status":"done","keepChecking":{"pending":{"id":"${lookId}"}}}`})`;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("goal-look:create"),
        threadId,
        projectId: ProjectId.make("project:goal-look"),
        title: "A look",
        modelSelection: CODEX_MODEL_SELECTION,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        looksOnly: { readablePaths: [] },
        goalLook: { goalId, lookId } as never,
        createdBy: "system",
        creationSource: "server",
      });
      yield* record.add(
        {
          threadId,
          entry: { kind: "instruction", label: "Known", text: WRITTEN, appliesTo: "everything" },
        },
        "user",
      );
      const decision = yield* decisions.create({
        threadId,
        text: WRITTEN,
        condition: "Always",
        expiry: { kind: "replaced" },
        questionId: "Q1",
      });
      yield* decisions.confirm({ id: decision.id });
      yield* orchestrator.dispatch(
        unattributed({
          type: "message.dispatch",
          commandId: CommandId.make("goal-look:start"),
          threadId,
          messageId: goalLookMessageId(lookId),
          text: "Look.",
          attachments: [],
          modelSelection: CODEX_MODEL_SELECTION,
          origin: { kind: "system", event: "look at a finished goal" },
          createdBy: "system",
          creationSource: "server",
          dispatchMode: { type: "start_immediately" },
        }),
      );
      yield* waitForIdle(threadId);
      assert.deepEqual(
        (yield* Ref.get(capturedTurns)).map(({ text }) => text),
        [
          '<weave_origin n="1" from="system" title="look at a finished goal">Weavewing, not the user.</weave_origin>\n\nLook.',
        ],
      );
      const { inForce, proposed } = yield* record.overview(threadId);
      assert.lengthOf([...inForce, ...proposed], 0);
      // An override goes to the turns that are running, but not to a look's.
      yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'running'`;
      assert.lengthOf(
        yield* record.runningThreadsReached({ threadId, scope: { kind: "everywhere" } }),
        0,
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          ProviderReplayHarness.layerWithRegistry(
            { name: "goal-look", runtimePolicyOverride: { cwd } },
            ProviderAdapterRegistry.layerFromAdapters([
              makeTestAdapter({
                instanceId: CODEX_MODEL_SELECTION.instanceId,
                driver: ProviderDriverKind.make("codex"),
                capabilities: CodexProviderCapabilitiesV2,
                modelSelection: CODEX_MODEL_SELECTION,
                responseByRunOrdinal: {},
                capturedTurns,
              }),
            ]),
            {
              databaseLayer: database,
              threadRecordLayer: decisionsLayer,
              decisionsLayer,
              workspaceLayer: Layer.mock(ThreadWorkspace)({
                readBrief: () => Effect.succeed(brief),
                recordTrackedMessages: () => Effect.succeed([]),
              }),
            },
          ),
          decisionsLayer,
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live.each([
  ["right before its agent opens", 0],
  ["while its agent opens", 1],
] as const)("a check stopped %s gives the agent nothing to do", ([, opened]) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("goal-look-stopped");
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const database = SqlitePersistence.layerFromPath(`${cwd}/.git/state.sqlite`).pipe(
      Layer.provide(NodeServices.layer),
    );
    const { sql } = yield* Effect.provide(
      Effect.all({ sql: SqlClient.SqlClient }),
      yield* Layer.build(database),
    );
    const stop = sql`UPDATE orchestration_group_projection
        SET payload_json = json_remove(payload_json, '$.keepChecking')`.pipe(Effect.orDie);
    const adapter = makeTestAdapter({
      instanceId: CODEX_MODEL_SELECTION.instanceId,
      driver: ProviderDriverKind.make("codex"),
      capabilities: CodexProviderCapabilitiesV2,
      modelSelection: CODEX_MODEL_SELECTION,
      responseByRunOrdinal: {},
      capturedTurns,
    });
    let opens = 0;
    const stopping: ProviderAdapter.ProviderAdapterV2["Service"] = {
      ...adapter,
      openSession: (input) =>
        Effect.suspend(() => {
          opens += 1;
          return opened === 1 ? stop : Effect.void;
        }).pipe(Effect.andThen(adapter.openSession(input))),
    };
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* sql`INSERT INTO orchestration_group_projection
          (group_id, payload_json) VALUES (${goalId}, ${`{"kind":"goal","status":"done","keepChecking":{"pending":{"id":"${lookId}"}}}`})`;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("goal-look:create"),
        threadId,
        projectId: ProjectId.make("project:goal-look"),
        title: "A look",
        modelSelection: CODEX_MODEL_SELECTION,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        looksOnly: { readablePaths: [] },
        goalLook: { goalId, lookId } as never,
        createdBy: "system",
        creationSource: "server",
      });
      yield* orchestrator.dispatch(
        unattributed({
          type: "message.dispatch",
          commandId: CommandId.make("goal-look:start"),
          threadId,
          messageId: goalLookMessageId(lookId),
          text: "Look.",
          attachments: [],
          modelSelection: CODEX_MODEL_SELECTION,
          origin: { kind: "system", event: "look at a finished goal" },
          createdBy: "system",
          creationSource: "server",
          dispatchMode: { type: "start_immediately" },
        }),
      );
      const { runs } = yield* waitForIdle(threadId);
      assert.deepEqual(
        runs.map(({ status }) => status),
        ["interrupted"],
      );
      assert.lengthOf(yield* Ref.get(capturedTurns), 0);
      assert.equal(opens, opened);
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          { name: "goal-look-stopped", runtimePolicyOverride: { cwd } },
          ProviderAdapterRegistry.layerFromAdapters([stopping]),
          {
            databaseLayer: database,
            // The start reads its run once more just before it opens the agent.
            wrapProjectionStore: (store) => ({
              ...store,
              getRun: (...run) =>
                (opened === 0 ? stop : Effect.void).pipe(Effect.andThen(store.getRun(...run))),
            }),
          },
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

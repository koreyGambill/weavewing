import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  type ArtifactAnswerContextRecord,
  CommandId,
  ComposerContextId,
  MessageId,
  type OrchestrationV2MessageDispatchCommand,
  ProjectId,
  ProviderDriverKind,
  THREAD_QUESTIONS_ARTIFACT_ID,
  ThreadId,
} from "@weave/contracts";
import * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "../Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "../EffectWorker.ts";
import type * as EventSink from "../EventSink.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import { CODEX_MODEL_SELECTION } from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { type CapturedTurn, makeTestAdapter, waitForIdle } from "./ScriptedSwitchAdapter.ts";

const threadId = ThreadId.make("thread:answer-once");
const contextId = ComposerContextId.make("answer_q1");

/** The answer to Q1 as a window's message box holds it; every saved change has a new revision. */
const answer = (answerRevision: number, choice = "Friday"): ArtifactAnswerContextRecord => ({
  version: 1,
  contextId,
  kind: "artifact-answer",
  label: "Q1: When do we release?",
  artifactId: THREAD_QUESTIONS_ARTIFACT_ID,
  questionId: "Q1",
  answerRevision,
  title: "Q1: When do we release?",
  artifactVersion: 1,
  question: "When do we release?",
  choice,
  note: "",
});

/** Sends `record` as one window does: its own command and message, with text the user typed. */
const send = Effect.fnUntraced(function* (
  window: string,
  record: ArtifactAnswerContextRecord,
  dispatchMode: OrchestrationV2MessageDispatchCommand["dispatchMode"] = {
    type: "queue_after_active",
  },
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  return yield* orchestrator
    .dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`command:${window}`),
      threadId,
      messageId: MessageId.make(`message:${window}`),
      text: `From ${window} [Q1](weave-context://v1/artifact-answer/${contextId})`,
      context: { version: 1, records: [record] },
      attachments: [],
      modelSelection: CODEX_MODEL_SELECTION,
      origin: { kind: "user" },
      createdBy: "user",
      creationSource: "web",
      dispatchMode,
    })
    .pipe(
      Effect.as("sent"),
      Effect.catch((error) => Effect.succeed(`refused: ${error.message}`)),
    );
});

const answersStored = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const { messages } = yield* orchestrator.getThreadProjection(threadId);
  return messages.flatMap((message) => (message.context?.records.length ? [message.id] : []));
});

const say = Effect.fnUntraced(function* (text: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`command:${text}`),
    threadId,
    messageId: MessageId.make(`message:${text}`),
    text,
    attachments: [],
    modelSelection: CODEX_MODEL_SELECTION,
    origin: { kind: "user" },
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "queue_after_active" },
  });
});

/** One server with the real orchestrator and database, and an agent that answers at once. */
const withServer = <A, E>(
  body: Effect.Effect<
    A,
    E,
    Orchestrator.OrchestratorV2 | EventSink.EventSinkV2 | EffectWorker.OrchestrationEffectWorkerV2
  >,
  /** Holds the first turn once it runs, until released, and has its agent decline every steer. */
  hold?: {
    readonly holdFirstTurn: Deferred.Deferred<void>;
    readonly releaseFirstTurn?: Deferred.Deferred<void>;
  },
) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("answer-once");
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const database = SqlitePersistence.layerFromPath(`${cwd}/.git/state.sqlite`).pipe(
      Layer.provide(NodeServices.layer),
    );
    const adapter = makeTestAdapter({
      instanceId: CODEX_MODEL_SELECTION.instanceId,
      driver: ProviderDriverKind.make("codex"),
      capabilities: CodexProviderCapabilitiesV2,
      modelSelection: CODEX_MODEL_SELECTION,
      responseByRunOrdinal: {},
      capturedTurns,
      ...hold,
    });
    return yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("command:create"),
        threadId,
        projectId: ProjectId.make("project:answer-once"),
        title: "Release",
        modelSelection: CODEX_MODEL_SELECTION,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        createdBy: "user",
        creationSource: "web",
      });
      return yield* body;
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          { name: "answer-once", runtimePolicyOverride: { cwd } },
          ProviderAdapterRegistry.layerFromAdapters([
            {
              ...adapter,
              openSession: (input) =>
                adapter.openSession(input).pipe(
                  Effect.map((session) => ({
                    ...session,
                    steerTurn: ({ providerThread, providerTurnId }) =>
                      new ProviderAdapter.ProviderAdapterSteerDeclinedError({
                        driver: session.driver,
                        providerThreadId: providerThread.id,
                        providerTurnId,
                      }),
                  })),
                ),
            },
          ]),
          { databaseLayer: database },
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("an answer that stands in two windows", () => {
  it.live("goes out once when both send it at the same moment", () =>
    withServer(
      Effect.gen(function* () {
        const results = yield* Effect.all(
          [send("window-a", answer(3)), send("window-b", answer(3))],
          { concurrency: "unbounded" },
        );
        assert.lengthOf(
          results.filter((result) => result === "sent"),
          1,
        );
        yield* waitForIdle(threadId);
        assert.lengthOf(yield* answersStored, 1);
      }),
    ),
  );

  it.live("goes out once when the second window sends it after the agent has it", () =>
    withServer(
      Effect.gen(function* () {
        assert.equal(yield* send("window-a", answer(3)), "sent");
        yield* waitForIdle(threadId);
        assert.match(
          yield* send("window-b", answer(3)),
          /^refused: Your answer to Q1 is already in another message/,
        );
        yield* waitForIdle(threadId);
        assert.deepEqual(yield* answersStored, [MessageId.make("message:window-a")]);
      }),
    ),
  );

  it.live("goes out again once the user has changed or reopened it", () =>
    withServer(
      Effect.gen(function* () {
        assert.equal(yield* send("first", answer(3)), "sent");
        yield* waitForIdle(threadId);
        assert.equal(yield* send("changed", answer(4, "Monday")), "sent");
        yield* waitForIdle(threadId);
        // Reopening the question gives the same choice a new revision.
        assert.equal(yield* send("reopened", answer(5, "Monday")), "sent");
      }),
    ),
  );

  it.live("goes out from the second window once the first one's message was cancelled", () =>
    Effect.gen(function* () {
      const holding = yield* Deferred.make<void>();
      yield* withServer(
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* say("Work on something else");
          yield* Deferred.await(holding);
          assert.equal(yield* send("window-a", answer(3)), "sent");
          // Still waiting its turn, the message can reach the agent.
          assert.match(
            yield* send("window-b", answer(3)),
            /^refused: Your answer to Q1 is already in another message/,
          );
          const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
            (run) => run.status === "queued",
          );
          yield* orchestrator.dispatch({
            type: "queued-run.cancel",
            commandId: CommandId.make("command:cancel"),
            threadId,
            runId: queued!.id,
          });
          // The very same command: a refusal must not use up its id.
          assert.equal(yield* send("window-b", answer(3)), "sent");
        }),
        { holdFirstTurn: holding },
      );
    }),
  );

  it.live("goes out again once a steer the agent declined was cancelled", () =>
    Effect.gen(function* () {
      const holdFirstTurn = yield* Deferred.make<void>();
      const releaseFirstTurn = yield* Deferred.make<void>();
      yield* withServer(
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* say("Work on something else");
          yield* Deferred.await(holdFirstTurn);
          const [working] = (yield* orchestrator.getThreadProjection(threadId)).runs;
          const steer = { type: "steer_active", targetRunId: working!.id } as const;
          assert.equal(yield* send("window-a", answer(3), steer), "sent");
          yield* worker.drain();
          const followUp = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
          assert.notEqual(followUp.id, working!.id);
          assert.match(yield* send("window-b", answer(3)), /^refused/);
          yield* orchestrator.dispatch({
            type: "queued-run.cancel",
            commandId: CommandId.make("command:cancel-follow-up"),
            threadId,
            runId: followUp.id,
          });
          // The first turn runs to its end without ever having seen the answer.
          yield* Deferred.succeed(releaseFirstTurn, undefined);
          const [ended] = (yield* waitForIdle(threadId)).runs;
          assert.equal(ended!.status, "completed");
          assert.equal(yield* send("window-b", answer(3)), "sent");
        }),
        { holdFirstTurn, releaseFirstTurn },
      );
    }),
  );

  it.live("goes out again after its message was taken back", () =>
    withServer(
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* say("Hello");
        const { checkpoints } = yield* waitForIdle(threadId);
        assert.equal(yield* send("window-a", answer(3)), "sent");
        yield* waitForIdle(threadId);
        const before = checkpoints.at(-1)!;
        yield* orchestrator.dispatch({
          type: "checkpoint.rollback",
          commandId: CommandId.make("command:take-back"),
          threadId,
          checkpointId: before.id,
          scopeId: before.scopeId,
          restoreFiles: false,
        });
        yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
        assert.deepEqual(
          (yield* orchestrator.getThreadProjection(threadId)).runs.map((run) => run.status),
          ["completed", "rolled_back"],
        );
        assert.equal(yield* send("window-a-again", answer(3)), "sent");
      }),
    ),
  );
});

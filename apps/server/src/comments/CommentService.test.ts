import {
  CommentId,
  MessageId,
  ThreadId,
  type Comment,
  type CommentEntry,
  type OrchestrationV2AppThread,
  type ThreadComments,
} from "@weave/contracts";
import { assert, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as Comments from "./CommentService.ts";
import {
  type CommentCommand,
  decideCommentCommand,
  isCommentDecisionError,
} from "./commentDecisions.ts";

const now = "2026-12-16T00:00:00.000Z";
const ownerId = ThreadId.make("thread-owner");
const forkId = ThreadId.make("thread-fork");
const claimedTurn = MessageId.make("fork-turn-claimed");
const owner = { id: ownerId, deletedAt: null } as unknown as OrchestrationV2AppThread;
const fork = { id: forkId, deletedAt: null } as unknown as OrchestrationV2AppThread;

const question = {
  commentId: CommentId.make("C1"),
  threadId: ownerId,
  ordinal: 0,
  kind: "question",
  author: { kind: "user" },
  depth: "short",
  status: "complete",
  text: "Why?",
  createdAt: now,
  updatedAt: now,
} as unknown as CommentEntry;

const claimed = {
  id: CommentId.make("C1"),
  threadId: ownerId,
  state: "open",
  note: null,
  check: {
    state: "running",
    forkThreadId: forkId,
    messageId: claimedTurn,
    ordinal: 0,
    updatedAt: now,
  },
  updatedAt: now,
} as unknown as Comment;

interface Run {
  readonly userMessageId: MessageId;
  readonly status: string;
}

/**
 * Runs the real service over stand-ins that apply comment commands with the real decisions. The
 * fork's runtime provider session id is unrelated to the MCP credential the check calls with.
 */
const withService = <A, E>(
  input: {
    readonly runs: ReadonlyArray<Run>;
    readonly recoverFork?: boolean;
  },
  test: (harness: {
    readonly service: Comments.CommentService["Service"];
    readonly check: () => Comment["check"];
    readonly dispatched: Array<CommentCommand>;
    /** The fiber running restart recovery, once it has read the claimed checks. */
    readonly recovery: Deferred.Deferred<Fiber.Fiber<unknown>>;
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    let state: ThreadComments = { comments: [claimed], entries: [question] };
    const dispatched: Array<CommentCommand> = [];
    const recovery = yield* Deferred.make<Fiber.Fiber<unknown>>();
    const running = input.runs.find((run) => run.status === "running");
    const deps = Layer.mergeAll(
      Layer.succeed(OrchestratorV2, {
        streamDomainEvents: Stream.never,
        dispatch: (command: CommentCommand) =>
          Effect.suspend(() => {
            dispatched.push(command);
            const decision = decideCommentCommand({
              command,
              thread: owner,
              state,
              message: null,
              now,
            });
            if (isCommentDecisionError(decision))
              return Effect.fail(new Comments.CommentServiceError({ reason: decision.reason }));
            state = {
              comments: decision.comments.length === 0 ? state.comments : decision.comments,
              entries: [...state.entries, ...decision.entries],
            };
            return Effect.succeed({ storedEvents: decision.comments });
          }),
      } as never),
      Layer.succeed(ProjectionStoreV2, {
        getCommentByForkThread: () => Effect.sync(() => state.comments[0] ?? null),
        getThreadComments: () => Effect.sync(() => state),
        getRunningTurnContext: () =>
          Effect.succeed({
            run: running,
            providerThread:
              running === undefined ? undefined : { providerSessionId: "runtime-session" },
          }),
      } as never),
      Layer.succeed(ThreadManagementService, {
        getThreadRecords: (threadId: ThreadId) =>
          Effect.succeed(
            threadId === forkId ? { thread: fork, runs: input.runs } : { thread: owner, runs: [] },
          ),
      } as never),
      Layer.succeed(ServerSettingsService, {
        getSettings: Effect.succeed({ commentChecks: "on-request" }),
      } as never),
      Layer.succeed(ProviderInstanceRegistry, { listInstances: Effect.succeed([]) } as never),
      Layer.succeed(SqlClient.SqlClient, ((strings: TemplateStringsArray) =>
        strings.join("").includes("$.check.forkThreadId")
          ? Effect.withFiber((fiber) =>
              Deferred.succeed(recovery, fiber as Fiber.Fiber<unknown>).pipe(
                Effect.as(input.recoverFork === true ? [{ fork_thread_id: forkId }] : []),
              ),
            )
          : Effect.succeed([])) as never),
      SecureRandom.layerWebCrypto,
    );
    const context = yield* Layer.build(Comments.layer.pipe(Layer.provide(deps)));
    const service = yield* Comments.CommentService.pipe(Effect.provide(context));
    return yield* test({
      service,
      check: () => state.comments[0]!.check,
      dispatched,
      recovery,
    });
  }).pipe(Effect.scoped);

const verdict = {
  callerThreadId: forkId,
  commentId: CommentId.make("C1"),
  verdict: "revised",
  answer: "The corrected answer.",
} as const;

it.effect("records a check's verdict for the turn its fork is running", () =>
  withService({ runs: [{ userMessageId: claimedTurn, status: "running" }] }, ({ service, check }) =>
    Effect.gen(function* () {
      const result = yield* service.recordVerdict(verdict);
      assert.equal(result.state, "revised");
      assert.equal(check().state, "revised");
      assert.equal(check().messageId, claimedTurn);
    }),
  ),
);

it.effect("refuses a verdict when the fork is running a turn other than the claimed one", () =>
  withService(
    { runs: [{ userMessageId: MessageId.make("fork-turn-other"), status: "running" }] },
    ({ service, dispatched }) =>
      Effect.gen(function* () {
        const failure = yield* service.recordVerdict(verdict).pipe(Effect.flip);
        assert.match(failure.reason, /No check/);
        assert.deepEqual(dispatched, []);
      }),
  ),
);

it.effect.each([
  {
    name: "its claimed run ended and a later run is queued",
    settled: "no-verdict",
    runs: [
      { userMessageId: claimedTurn, status: "completed" },
      { userMessageId: MessageId.make("fork-turn-later"), status: "queued" },
    ],
  },
  {
    name: "its claimed turn was never sent and another run is live",
    settled: "failed",
    runs: [{ userMessageId: MessageId.make("fork-turn-other"), status: "running" }],
  },
])("frees a check's slot after a restart when $name", ({ runs, settled }) =>
  withService({ runs, recoverFork: true }, ({ service, check, recovery }) =>
    Effect.gen(function* () {
      yield* service.start();
      yield* Fiber.join(yield* Deferred.await(recovery));
      assert.isUndefined(check().messageId);
      assert.equal(check().state, settled);
    }),
  ),
);

it.effect("keeps a check's slot after a restart while its claimed run is still live", () =>
  withService(
    { runs: [{ userMessageId: claimedTurn, status: "running" }], recoverFork: true },
    ({ service, check, recovery }) =>
      Effect.gen(function* () {
        yield* service.start();
        yield* Fiber.join(yield* Deferred.await(recovery));
        assert.equal(check().messageId, claimedTurn);
        assert.equal(check().state, "running");
      }),
  ),
);

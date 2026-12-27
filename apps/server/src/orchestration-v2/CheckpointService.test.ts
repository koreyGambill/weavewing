import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  NodeId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type OrchestrationV2CheckpointScope,
  VcsProcessExitError,
  VcsProcessTimeoutError,
  VcsUnsupportedOperationError,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";

it.effect(
  "skips unsupported baseline and turn checkpoints without swallowing capture failures",
  () =>
    Effect.gen(function* () {
      const scope: OrchestrationV2CheckpointScope = {
        id: CheckpointScopeId.make("checkpoint-scope:capture-failure"),
        threadId: ThreadId.make("thread:capture-failure"),
        runId: RunId.make("run:capture-failure:1"),
        nodeId: NodeId.make("node:capture-failure:1"),
        parentScopeId: null,
        providerThreadId: ProviderThreadId.make("provider-thread:capture-failure"),
        kind: "root_run",
        ordinalWithinParent: 0,
        advancesAppRunCount: true,
        cwd: "/repo/ignored",
        createdAt: DateTime.makeUnsafe("2026-07-28T00:00:00.000Z"),
      };
      for (const captureError of [
        new VcsProcessTimeoutError({
          operation: "test.capture",
          command: "git",
          cwd: scope.cwd,
          timeoutMs: 30000,
        }),
        new VcsUnsupportedOperationError({
          operation: "test.capture",
          kind: "git",
          detail: "The workspace directory is ignored by its Git repository.",
        }),
      ]) {
        const layerTest = CheckpointService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
              Layer.mock(CheckpointStore.CheckpointStore)({
                isGitRepository: () => Effect.succeed(true),
                hasCheckpointRef: () => Effect.succeed(false),
                captureCheckpoint: () => Effect.fail(captureError),
              }),
            ),
          ),
          Layer.provideMerge(NodeCrypto.layer),
        );
        yield* Effect.gen(function* () {
          const checkpoints = yield* CheckpointService.CheckpointServiceV2;
          const baseline = yield* Effect.result(
            checkpoints.captureBaseline({ scope, ordinalWithinScope: 0 }),
          );
          const checkpoint = yield* checkpoints.capture({
            scope,
            ordinalWithinScope: 1,
            runId: scope.runId!,
            nodeId: scope.nodeId!,
            appRunOrdinal: 1,
            capturedAt: scope.createdAt,
          });

          assert.deepEqual(
            { baseline: baseline._tag, turn: checkpoint.status, files: checkpoint.files },
            captureError._tag === "VcsUnsupportedOperationError"
              ? { baseline: "Success", turn: "missing", files: [] }
              : { baseline: "Failure", turn: "error", files: [] },
          );
          if (baseline._tag === "Failure") {
            assert.strictEqual(baseline.failure.cause, captureError);
          } else {
            const materialized = yield* checkpoints.materializeBaselineCheckpoint({
              scope,
              ordinalWithinScope: 0,
              nodeId: scope.nodeId,
              capturedAt: scope.createdAt,
            });
            assert.strictEqual(materialized.status, "missing");
          }
        }).pipe(Effect.provide(layerTest));
      }
    }),
);

it.effect(
  "bounds a slow baseline snapshot but waits for an in-flight capture of the same ref",
  () =>
    Effect.gen(function* () {
      const scope: OrchestrationV2CheckpointScope = {
        id: CheckpointScopeId.make("checkpoint-scope:slow-baseline"),
        threadId: ThreadId.make("thread:slow-baseline"),
        runId: RunId.make("run:slow-baseline:1"),
        nodeId: NodeId.make("node:slow-baseline:1"),
        parentScopeId: null,
        providerThreadId: ProviderThreadId.make("provider-thread:slow-baseline"),
        kind: "root_run",
        ordinalWithinParent: 0,
        advancesAppRunCount: true,
        cwd: "/repo/slow",
        createdAt: DateTime.makeUnsafe("2026-07-28T00:00:00.000Z"),
      };
      const refs = yield* Ref.make<ReadonlySet<string>>(new Set());
      const snapshots = yield* Ref.make(0);
      const firstSnapshotStarted = yield* Deferred.make<void>();
      const layerTest = CheckpointService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
            Layer.mock(CheckpointStore.CheckpointStore)({
              isGitRepository: () => Effect.succeed(true),
              hasCheckpointRef: ({ checkpointRef }) =>
                Ref.get(refs).pipe(Effect.map((current) => current.has(checkpointRef))),
              captureCheckpoint: ({ checkpointRef }) =>
                Effect.gen(function* () {
                  yield* Ref.update(snapshots, (count) => count + 1);
                  yield* Deferred.succeed(firstSnapshotStarted, undefined);
                  yield* Effect.sleep("10 seconds");
                  yield* Ref.update(refs, (current) => new Set([...current, checkpointRef]));
                  return null;
                }),
            }),
          ),
        ),
        Layer.provideMerge(NodeCrypto.layer),
      );

      yield* Effect.gen(function* () {
        const checkpoints = yield* CheckpointService.CheckpointServiceV2;
        // A stopped run's post-turn capture writes the next run's baseline ref while holding the lock.
        const postTurn = yield* checkpoints
          .capture({
            scope,
            ordinalWithinScope: 1,
            runId: scope.runId!,
            nodeId: scope.nodeId!,
            appRunOrdinal: 1,
            capturedAt: scope.createdAt,
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(firstSnapshotStarted);
        const waitingBaseline = yield* checkpoints
          .captureBaseline({ scope, ordinalWithinScope: 1 })
          .pipe(Effect.result, Effect.forkChild);
        yield* TestClock.adjust("10 seconds");
        assert.strictEqual((yield* Fiber.join(postTurn)).status, "ready");
        assert.strictEqual((yield* Fiber.join(waitingBaseline))._tag, "Success");

        const slowBaseline = yield* checkpoints
          .captureBaseline({ scope, ordinalWithinScope: 2 })
          .pipe(Effect.result, Effect.forkChild);
        yield* TestClock.adjust("5 seconds");
        assert.strictEqual((yield* Fiber.join(slowBaseline))._tag, "Failure");
        assert.strictEqual(yield* Ref.get(snapshots), 2);
        assert.strictEqual((yield* Ref.get(refs)).size, 1);
      }).pipe(Effect.provide(layerTest));
    }),
);

it.effect("skips a baseline behind a busy capture after repeated workspace timeouts", () =>
  Effect.gen(function* () {
    const scope: OrchestrationV2CheckpointScope = {
      id: CheckpointScopeId.make("checkpoint-scope:busy-workspace"),
      threadId: ThreadId.make("thread:busy-workspace"),
      runId: RunId.make("run:busy-workspace"),
      nodeId: NodeId.make("node:busy-workspace"),
      parentScopeId: null,
      providerThreadId: ProviderThreadId.make("provider-thread:busy-workspace"),
      kind: "root_run",
      ordinalWithinParent: 0,
      advancesAppRunCount: true,
      cwd: "/repo/busy",
      createdAt: DateTime.makeUnsafe("2026-07-28T00:00:00.000Z"),
    };
    const attempts = yield* Ref.make(0);
    const captureStarted = yield* Deferred.make<void>();
    const timeout = new VcsProcessTimeoutError({
      operation: "test.capture",
      command: "git",
      cwd: scope.cwd,
      timeoutMs: 30_000,
    });
    const testLayer = CheckpointService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          NodeCrypto.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
          Layer.mock(CheckpointStore.CheckpointStore)({
            isGitRepository: () => Effect.succeed(true),
            hasCheckpointRef: () => Effect.succeed(false),
            captureCheckpoint: () =>
              Ref.updateAndGet(attempts, (count) => count + 1).pipe(
                Effect.flatMap((count) =>
                  count < 3
                    ? Effect.fail(timeout)
                    : Deferred.succeed(captureStarted, undefined).pipe(
                        Effect.andThen(Effect.never),
                      ),
                ),
              ),
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const checkpoints = yield* CheckpointService.CheckpointServiceV2;
      const capture = checkpoints.capture({
        scope,
        ordinalWithinScope: 1,
        runId: scope.runId!,
        nodeId: scope.nodeId!,
        appRunOrdinal: 1,
        capturedAt: scope.createdAt,
      });
      assert.strictEqual((yield* capture).status, "error");
      assert.strictEqual((yield* capture).status, "error");
      yield* capture.pipe(Effect.forkChild);
      yield* Deferred.await(captureStarted);
      const baseline = yield* checkpoints
        .captureBaseline({ scope, ordinalWithinScope: 0 })
        .pipe(Effect.timeout("1 second"), Effect.result, Effect.forkChild);
      yield* TestClock.adjust("1 second");
      assert.strictEqual((yield* Fiber.join(baseline))._tag, "Success");
      assert.strictEqual(yield* Ref.get(attempts), 3);
    }).pipe(Effect.provide(testLayer));
  }),
);

it.effect("records a repository probe failure as an error checkpoint, not a missing one", () =>
  Effect.gen(function* () {
    const scope: OrchestrationV2CheckpointScope = {
      id: CheckpointScopeId.make("checkpoint-scope:probe-failure"),
      threadId: ThreadId.make("thread:probe-failure"),
      runId: RunId.make("run:probe-failure:1"),
      nodeId: NodeId.make("node:probe-failure:1"),
      parentScopeId: null,
      providerThreadId: ProviderThreadId.make("provider-thread:probe-failure"),
      kind: "root_run",
      ordinalWithinParent: 0,
      advancesAppRunCount: true,
      cwd: "/repo/bad-config",
      createdAt: DateTime.makeUnsafe("2026-07-28T00:00:00.000Z"),
    };
    const layerTest = CheckpointService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
          Layer.mock(CheckpointStore.CheckpointStore)({
            isGitRepository: () =>
              Effect.fail(
                new VcsProcessExitError({
                  operation: "GitVcsDriver.detectRepository",
                  command: "git",
                  cwd: scope.cwd,
                  exitCode: 128,
                  detail: "fatal: bad config line 1 in file .git/config",
                }),
              ),
          }),
        ),
      ),
      Layer.provideMerge(NodeCrypto.layer),
    );

    const statuses = yield* Effect.gen(function* () {
      const checkpoints = yield* CheckpointService.CheckpointServiceV2;
      const baseline = yield* checkpoints.materializeBaselineCheckpoint({
        scope,
        ordinalWithinScope: 0,
        nodeId: scope.nodeId,
        capturedAt: scope.createdAt,
      });
      const turn = yield* checkpoints.capture({
        scope,
        ordinalWithinScope: 1,
        runId: scope.runId!,
        nodeId: scope.nodeId!,
        appRunOrdinal: 1,
        capturedAt: scope.createdAt,
      });
      return { baseline: baseline.status, turn: turn.status };
    }).pipe(Effect.provide(layerTest));

    assert.deepEqual(statuses, { baseline: "error", turn: "error" });
  }),
);

const layerPlatform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const layerRealRepository = CheckpointService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(IdAllocator.layer, Layer.mock(ProjectionStore.ProjectionStoreV2)({})),
  ),
  Layer.provideMerge(CheckpointStore.layer),
  Layer.provideMerge(VcsDriverRegistry.layer),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "weave-checkpoint-reuse-" })),
  Layer.provideMerge(layerPlatform),
);

type StoredRun = Parameters<typeof CheckpointService.skippedBaselineOrdinal>[0][number];
const startedAt = DateTime.makeUnsafe("2026-07-28T00:00:00.000Z");
const ran = (ordinal: number, status: StoredRun["status"] = "completed"): StoredRun => ({
  ordinal,
  status,
  startedAt,
});
/** A message the user cancelled, or that was merged into the next one, before it started. */
const skipped = (ordinal: number): StoredRun => ({ ordinal, status: "cancelled", startedAt: null });

it.each([
  ["after an ordinary turn", [ran(1)], 2, undefined],
  ["after a skipped message", [ran(1), skipped(2)], 3, 1],
  ["after two skipped messages in a row", [ran(1), skipped(2), skipped(3)], 4, 1],
  ["after a stopped turn and a skipped message", [ran(1, "interrupted"), skipped(2)], 3, 1],
  ["after a turn that was cancelled while it ran", [ran(1), ran(2, "cancelled")], 3, undefined],
  ["when no message ever started", [skipped(1), skipped(2)], 3, undefined],
  ["on a thread's first turn", [], 1, undefined],
  ["after a rollback", [ran(1), ran(2, "rolled_back")], 3, undefined],
  [
    "after a rollback and a skipped message",
    [ran(1), ran(2, "rolled_back"), skipped(3)],
    4,
    undefined,
  ],
] as const)("which checkpoint a turn starts from %s", (_name, runs, ordinal, expected) => {
  assert.strictEqual(CheckpointService.skippedBaselineOrdinal(runs, ordinal), expected);
});

it.effect.each([
  { copy: "has no copy to use", fails: false, checkpoints: 1 },
  { copy: "cannot take a failed copy back", fails: true, checkpoints: 0 },
])("takes $checkpoints new checkpoints when it $copy", ({ fails, checkpoints: expected }) =>
  Effect.gen(function* () {
    const captured: string[] = [];
    const failed = new VcsProcessTimeoutError({
      operation: "test.copy",
      command: "git",
      cwd: "/repo",
      timeoutMs: 30000,
    });
    const layerTest = CheckpointService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
          Layer.mock(CheckpointStore.CheckpointStore)({
            isGitRepository: () => Effect.succeed(true),
            hasCheckpointRef: () => Effect.succeed(false),
            copyCheckpointRef: () => (fails ? Effect.fail(failed) : Effect.succeed(false)),
            captureCheckpoint: ({ checkpointRef }) =>
              Effect.sync(() => {
                captured.push(checkpointRef);
                return null;
              }),
          }),
        ),
      ),
      Layer.provideMerge(NodeCrypto.layer),
    );
    yield* Effect.gen(function* () {
      const checkpoints = yield* CheckpointService.CheckpointServiceV2;
      const baseline = checkpoints.captureBaseline({
        scope: {
          id: CheckpointScopeId.make("checkpoint-scope:copy-fails"),
          threadId: ThreadId.make("thread:copy-fails"),
          runId: RunId.make("run:copy-fails:1"),
          nodeId: NodeId.make("node:copy-fails:1"),
          parentScopeId: null,
          providerThreadId: ProviderThreadId.make("provider-thread:copy-fails"),
          kind: "root_run",
          ordinalWithinParent: 0,
          advancesAppRunCount: true,
          cwd: "/repo",
          createdAt: startedAt,
        },
        ordinalWithinScope: 2,
        reuseOrdinalWithinScope: 1,
      });
      assert.strictEqual((yield* Effect.exit(baseline))._tag, fails ? "Failure" : "Success");
    }).pipe(Effect.provide(layerTest));
    assert.lengthOf(captured, expected);
  }),
);

it.layer(layerRealRepository)("a turn after a skipped message", (it) => {
  /** A repository with one finished turn, then an edit of the user's own. */
  const setup = Effect.fn("setup")(function* (name: string) {
    const fs = yield* FileSystem.FileSystem;
    const process = yield* VcsProcess.VcsProcess;
    const checkpoints = yield* CheckpointService.CheckpointServiceV2;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "checkpoint-reuse-" });
    const git = (...args: ReadonlyArray<string>) =>
      process
        .run({ operation: "test.git", command: "git", cwd, args, allowNonZeroExit: true })
        .pipe(Effect.map((result) => result.stdout.trim()));
    yield* git("init");
    yield* git("config", "user.email", "test@example.com");
    yield* git("config", "user.name", "Test");
    const write = (file: string, text: string) => fs.writeFileString(`${cwd}/${file}`, text);
    yield* write("README.md", "start\n");
    yield* git("add", ".");
    yield* git("commit", "-m", "start");
    const scope: OrchestrationV2CheckpointScope = {
      id: CheckpointScopeId.make(`checkpoint-scope:${name}`),
      threadId: ThreadId.make(`thread:${name}`),
      runId: RunId.make(`run:${name}:1`),
      nodeId: NodeId.make(`node:${name}:1`),
      parentScopeId: null,
      providerThreadId: ProviderThreadId.make(`provider-thread:${name}`),
      kind: "root_run",
      ordinalWithinParent: 0,
      advancesAppRunCount: true,
      cwd,
      createdAt: startedAt,
    };
    /** Runs a turn as the app does: the baseline, the agent's edit, then the capture. */
    const turn = Effect.fn("turn")(function* (
      runs: ReadonlyArray<StoredRun>,
      ordinal: number,
      edit: ReturnType<FileSystem.FileSystem["writeFileString"]>,
      inScope = scope,
    ) {
      yield* checkpoints.captureBaseline({
        scope: inScope,
        ordinalWithinScope: ordinal - 1,
        reuseOrdinalWithinScope: CheckpointService.skippedBaselineOrdinal(runs, ordinal),
      });
      yield* edit;
      const checkpoint = yield* checkpoints.capture({
        scope: inScope,
        ordinalWithinScope: ordinal,
        runId: inScope.runId!,
        nodeId: inScope.nodeId!,
        appRunOrdinal: ordinal,
        capturedAt: startedAt,
      });
      assert.strictEqual(checkpoint.status, "ready");
      return checkpoint.files.map((file) => file.path).toSorted();
    });
    /** Undoes to before the turn, and returns every file and its text. */
    const undoTo = Effect.fn("undoTo")(function* (ordinal: number) {
      const checkpoint = yield* checkpoints.materializeBaselineCheckpoint({
        scope,
        ordinalWithinScope: ordinal,
        nodeId: scope.nodeId!,
        capturedAt: startedAt,
      });
      assert.strictEqual(checkpoint.status, "ready");
      yield* checkpoints.restore({ scope, checkpoint });
      const files = (yield* fs.readDirectory(cwd)).filter((file) => file !== ".git").toSorted();
      return yield* Effect.forEach(files, (file) =>
        fs.readFileString(`${cwd}/${file}`).pipe(Effect.map((text) => `${file}: ${text.trim()}`)),
      );
    });
    assert.deepEqual(yield* turn([], 1, write("first.txt", "first\n")), ["first.txt"]);
    yield* write("mine.txt", "the user's own\n");
    return { git, write, scope, turn, undoTo, checkpoints };
  });

  // The user's edit between the turns counts as the later turn's: on purpose, because it already
  // does after every ordinary turn.
  it.effect(
    "shows and undoes the user's edit before it, as the turn after an ordinary one does",
    () =>
      Effect.gen(function* () {
        const outcomes = yield* Effect.forEach(
          [[ran(1)], [ran(1), skipped(2)], [ran(1), skipped(2), skipped(3)]],
          (runs) =>
            Effect.gen(function* () {
              const { git, write, turn, undoTo } = yield* setup(`skipped-${runs.length}`);
              const ordinal = runs.length + 1;
              const changes = yield* turn(runs, ordinal, write("agent.txt", "by the agent\n"));
              const refs = (yield* git(
                "for-each-ref",
                "--format=%(objectname)",
                "refs/weave",
              )).split("\n");
              // The thread's start, the first turn and this one, whatever was skipped between them.
              assert.strictEqual(new Set(refs).size, 3);
              assert.lengthOf(refs, ordinal + (runs.length === 3 ? 0 : 1));
              return { changes, undone: yield* undoTo(ordinal - 1) };
            }),
        );
        assert.deepEqual(outcomes[0], {
          changes: ["agent.txt", "mine.txt"],
          undone: ["README.md: start", "first.txt: first"],
        });
        assert.deepEqual(outcomes[1], outcomes[0]);
        assert.deepEqual(outcomes[2], outcomes[0]);
      }),
  );

  it.effect("starts from the folder as it is after a rollback", () =>
    Effect.gen(function* () {
      const { write, scope, turn, undoTo, checkpoints } = yield* setup("rolled-back");
      yield* turn([ran(1)], 2, write("second.txt", "second\n"));
      yield* undoTo(1);
      const second = yield* checkpoints.materializeBaselineCheckpoint({
        scope,
        ordinalWithinScope: 2,
        nodeId: scope.nodeId!,
        capturedAt: startedAt,
      });
      yield* checkpoints.deleteStaleRefs({ scope, checkpoints: [second] });
      yield* write("after.txt", "written after the rollback\n");
      const runs = [ran(1), ran(2, "rolled_back"), skipped(3)];
      assert.deepEqual(yield* turn(runs, 4, write("agent.txt", "by the agent\n")), ["agent.txt"]);
      assert.deepEqual(yield* undoTo(3), [
        "README.md: start",
        "after.txt: written after the rollback",
        "first.txt: first",
      ]);
    }),
  );

  it.effect("takes a checkpoint when this folder has none to reuse", () =>
    Effect.gen(function* () {
      const { write, scope, turn } = yield* setup("moved");
      const moved = { ...scope, id: CheckpointScopeId.make("checkpoint-scope:moved:later") };
      const runs = [ran(1), skipped(2)];
      assert.deepEqual(yield* turn(runs, 3, write("agent.txt", "by the agent\n"), moved), [
        "agent.txt",
      ]);
    }),
  );
});

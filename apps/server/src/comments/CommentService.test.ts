import { oneProfileSettings } from "../profiles/ProfileSettings.ts";
import {
  CommentBaseId,
  CheckpointRef,
  CheckpointScopeId,
  RunId,
  commentEventType,
  CommentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type Comment,
  type CommentBase,
  type CommentEntry,
  type OrchestrationV2AppThread,
  type ThreadComments,
  GitCommandError,
} from "@weave/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { assert, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import {
  type ProjectionCheckpointContext,
  ProjectionStoreV2,
} from "../orchestration-v2/ProjectionStore.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { PullRequestReviewGuideRepository } from "../persistence/PullRequestReviewGuides.ts";
import { RepositoryIdentityResolver } from "../project/RepositoryIdentityResolver.ts";
import * as ServerConfig from "../config.ts";
import * as GitDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { resolveDiffCommentAnchor, fileSideLines } from "@weave/shared/commentAnchors";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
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
const owner = {
  id: ownerId,
  deletedAt: null,
  projectId: "project-1",
  modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "claude-haiku-5-5" },
  worktreePath: "/workspace",
  pullRequests: [{ host: "github.com", repository: "acme/app", number: 412 }],
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ownerId },
} as unknown as OrchestrationV2AppThread;
const fork = {
  id: forkId,
  deletedAt: null,
  lineage: {
    parentThreadId: ownerId,
    relationshipToParent: "fork",
    rootThreadId: ownerId,
    sideChat: true,
    comment: { commentId: CommentId.make("C1") },
  },
} as unknown as OrchestrationV2AppThread;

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
  anchor: { kind: "message", messageId: claimedTurn, text: "Claimed comment" },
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
  readonly id?: string;
  readonly queueHeld?: boolean;
  readonly inputMessageIds?: ReadonlyArray<MessageId>;
}

/**
 * Runs the real service over stand-ins that apply comment commands with the real decisions. The
 * fork's runtime provider session id is unrelated to the MCP credential the check calls with.
 */
const withService = <A, E>(
  input: {
    readonly runs: ReadonlyArray<Run>;
    readonly recoverFork?: boolean;
    /** The check belongs to another profile than the commented thread. */
    readonly forkMoved?: boolean;
    readonly base?: CommentBase;
    readonly git?: object;
    readonly checkpointContext?: ProjectionCheckpointContext;
    readonly worktreePath?: string;
    readonly identities?: object;
    readonly state?: ThreadComments;
    readonly settings?: object;
    /** Check and rebuild turns started today; absent reads as unknown, which counts as over the cap. */
    readonly todayCount?: number;
    readonly sql?: SqlClient.SqlClient;
    readonly noToolFreeProvider?: boolean;
  },
  test: (harness: {
    readonly service: Comments.CommentService["Service"];
    readonly check: () => Comment["check"];
    readonly base: () => CommentBase | undefined;
    readonly dispatched: Array<CommentCommand>;
    /** The fiber running restart recovery, once it has read the claimed checks. */
    readonly recovery: Deferred.Deferred<Fiber.Fiber<unknown>>;
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    let state: ThreadComments = input.state ?? {
      comments: [claimed],
      entries: [question],
      ...(input.base === undefined ? {} : { bases: [input.base] }),
    };
    const dispatched: Array<CommentCommand> = [];
    const events = yield* PubSub.unbounded<object>();
    const recovery = yield* Deferred.make<Fiber.Fiber<unknown>>();
    const running = input.runs.find((run) => run.status === "running");
    const deps = Layer.mergeAll(
      Layer.succeed(OrchestratorV2, {
        streamDomainEvents: Stream.fromPubSub(events),
        dispatch: (command: CommentCommand) =>
          Effect.suspend(() => {
            dispatched.push(command);
            if ((command as { readonly type: string }).type === "queued-run.cancel")
              return PubSub.publish(events, {
                type: "run.updated",
                threadId: forkId,
                payload: { status: "cancelled", userMessageId: claimedTurn },
              }).pipe(Effect.as({ storedEvents: [] }));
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
              comments: state.comments.map(
                (comment) => decision.comments.find(({ id }) => id === comment.id) ?? comment,
              ),
              entries: [...state.entries, ...decision.entries],
              bases:
                decision.bases === undefined || decision.bases.length === 0
                  ? (state.bases ?? [])
                  : decision.bases,
            };
            return Effect.succeed({
              storedEvents: [
                ...decision.comments.map((payload) => ({
                  event: { type: commentEventType(payload.anchor), payload },
                })),
                ...(decision.bases ?? []).map((payload) => ({
                  event: { type: "comment-base.updated", payload },
                })),
              ],
            });
          }),
      } as never),
      Layer.succeed(ProjectionStoreV2, {
        getCommentByForkThread: () => Effect.sync(() => state.comments[0] ?? null),
        getThreadComments: () => Effect.sync(() => state),
        getThreadHome: (id: ThreadId) =>
          Effect.succeed({
            id,
            ...(id === forkId && input.forkMoved === true ? { homeProfileId: "personal" } : {}),
          }),
        getCheckpointContext: () => Effect.succeed(input.checkpointContext),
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
            threadId === forkId
              ? { thread: fork, runs: input.runs }
              : {
                  thread: { ...owner, worktreePath: input.worktreePath ?? owner.worktreePath },
                  runs: [],
                },
          ),
      } as never),
      Layer.succeed(ServerSettingsService, {
        ...oneProfileSettings(
          Effect.succeed({
            withheldProviderInstances: [],
            ...(input.settings ?? { commentChecks: "on-request" }),
          } as never),
        ),
        getSettings: Effect.succeed(input.settings ?? { commentChecks: "on-request" }),
      } as never),
      Layer.succeed(ProviderInstanceRegistry, {
        listInstances: Effect.succeed(
          input.noToolFreeProvider
            ? []
            : [
                {
                  instanceId: owner.modelSelection.instanceId,
                  enabled: true,
                  driverKind: "claudeAgent",
                  textGeneration: { generateToolFreeText: () => Effect.never },
                },
              ],
        ),
      } as never),
      Layer.succeed(
        SqlClient.SqlClient,
        input.sql ??
          (((strings: TemplateStringsArray) =>
            strings.join("").includes("DISTINCT thread_id") && input.base !== undefined
              ? Effect.succeed([{ thread_id: ownerId }])
              : strings.join("").includes("$.check.forkThreadId")
                ? Effect.withFiber((fiber) =>
                    Deferred.succeed(recovery, fiber as Fiber.Fiber<unknown>).pipe(
                      Effect.as(input.recoverFork === true ? [{ fork_thread_id: forkId }] : []),
                    ),
                  )
                : strings.join("").includes("COUNT(*)") && input.todayCount !== undefined
                  ? Effect.succeed([{ count: input.todayCount }])
                  : Effect.succeed([])) as never),
      ),
      SecureRandom.layerWebCrypto,
      Layer.succeed(ProjectStoreV2, { getShell: () => Effect.succeedNone } as never),
      Layer.succeed(RepositoryIdentityResolver, (input.identities ?? {}) as never),
      Layer.succeed(PullRequestReviewGuideRepository, {
        get: () => Effect.succeedNone,
        hasProfiles: Effect.succeed(false),
      } as never),
      Layer.succeed(GitVcsDriver, (input.git ?? {}) as never),
    );
    const context = yield* Layer.build(
      Comments.layer.pipe(Layer.provide(deps), Layer.provide(NodeServices.layer)),
    );
    const service = yield* Comments.CommentService.pipe(Effect.provide(context));
    return yield* test({
      service,
      check: () => state.comments[0]!.check,
      base: () => state.bases?.[0],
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

it.effect.each([false, true])(
  "a check reads and answers its comment only within one profile (moved: %s)",
  (forkMoved) =>
    withService(
      { runs: [{ userMessageId: claimedTurn, status: "running" }], forkMoved },
      ({ service, dispatched }) =>
        Effect.gen(function* () {
          const read = yield* Effect.exit(service.read({ callerThreadId: forkId }));
          const answered = yield* Effect.exit(service.recordVerdict(verdict));
          const expected = forkMoved ? "Failure" : "Success";
          assert.deepEqual([read._tag, answered._tag], [expected, expected]);
          assert.equal(JSON.stringify(read).includes("Claimed comment"), !forkMoved);
          assert.lengthOf(dispatched, forkMoved ? 0 : 1);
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

it.effect("starts nothing after a restart held a check back, and leaves the user's messages", () =>
  withService(
    {
      // A follow-up waits for the held check, and another comment's check for its slot.
      state: {
        comments: [
          { ...claimed, check: { ...claimed.check, next: { ordinal: 1, requested: true } } },
          {
            ...claimed,
            id: CommentId.make("C2"),
            check: { state: "queued", forkThreadId: null, ordinal: 0, updatedAt: now },
          },
        ],
        entries: [question],
      },
      settings: { commentChecks: "always" },
      todayCount: 0,
      runs: [
        { id: "run-check", userMessageId: claimedTurn, status: "queued", queueHeld: true },
        {
          id: "run-user",
          userMessageId: MessageId.make("message-user"),
          status: "queued",
          queueHeld: true,
        },
      ],
      recoverFork: true,
    },
    ({ service, check, dispatched, recovery }) =>
      Effect.gen(function* () {
        yield* service.start();
        yield* Fiber.join(yield* Deferred.await(recovery));
        // The cancelled run's own event comes back to the service.
        yield* TestClock.adjust("1 second");
        assert.isUndefined(check().messageId);
        assert.isUndefined(check().next);
        assert.equal(check().state, "failed");
        assert.deepEqual(
          (dispatched as ReadonlyArray<{ readonly type: string; readonly runId?: string }>).map(
            ({ type, runId }) => [type, runId],
          ),
          [
            ["comment.check.settle", undefined],
            ["queued-run.cancel", "run-check"],
          ],
        );
      }),
  ),
);

it.effect("keeps a held turn into which an earlier version put a message of the user", () =>
  withService(
    {
      runs: [
        {
          id: "run-check",
          userMessageId: claimedTurn,
          inputMessageIds: [claimedTurn, MessageId.make("message-user")],
          status: "queued",
          queueHeld: true,
        },
      ],
      recoverFork: true,
    },
    ({ service, check, dispatched, recovery }) =>
      Effect.gen(function* () {
        yield* service.start();
        yield* Fiber.join(yield* Deferred.await(recovery));
        assert.equal(check().state, "failed");
        assert.deepEqual(
          dispatched.map(({ type }) => type),
          ["comment.check.settle"],
        );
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

const rebuilding = {
  id: CommentBaseId.make("B1"),
  threadId: ownerId,
  status: "rebuilding",
  digest: "",
  absorbing: [{ commentId: CommentId.make("C1"), through: 0 }],
  attempts: 1,
  createdAt: now,
  updatedAt: now,
} as unknown as CommentBase;

it.effect("marks an unfinished rebuild failed on startup without consuming any entries", () =>
  withService({ runs: [], base: rebuilding }, ({ service, base, dispatched }) =>
    Effect.gen(function* () {
      yield* service.start();
      assert.equal(base()?.status, "failed");
      assert.include(base()?.reason, "restarted");
      assert.deepEqual(base()?.absorbing, rebuilding.absorbing);
      assert.isFalse(
        dispatched.some((command) => command.type === "comment-base.rebuild.complete"),
      );
    }),
  ),
);

it.effect("refuses agent posts from hidden threads and paths outside the repository", () =>
  withService({ runs: [{ userMessageId: claimedTurn, status: "running" }] }, ({ service }) =>
    Effect.gen(function* () {
      const hidden = yield* service
        .post({
          target: { type: "head" },
          callerThreadId: forkId,
          path: "src/a.ts",
          start: 1,
          end: 1,
          lines: "x",
          text: "x",
        })
        .pipe(Effect.flip);
      assert.include(hidden.reason, "Only a main thread can post comments");
      for (const path of ["../secrets.txt", "/etc/passwd", "src/../../x", ".git/config"]) {
        const escaped = yield* service
          .post({
            target: { type: "head" },
            callerThreadId: ownerId,
            path,
            start: 1,
            end: 1,
            lines: "x",
            text: "x",
          })
          .pipe(Effect.flip);
        assert.match(escaped.reason, /relative to the repository root|stay inside|inside \.git/);
      }
    }),
  ),
);

const layerGitFixture = VcsProcess.layer.pipe(
  Layer.provideMerge(
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "weave-comment-post-test-" }),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.live("reads HEAD, a local branch and the latest turn checkpoint from real Git objects", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "comment-post-" });
    const git = yield* GitDriver.make;
    const vcs = yield* GitDriver.makeVcsDriverShape();
    const runGit = Effect.fn("CommentService.testGit")(function* (...args: string[]) {
      const result = yield* git.execute({ operation: "comment-post-test", cwd, args });
      return result.stdout.trim();
    });
    const commit = runGit.bind(
      null,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "-qm",
    );
    const source = path.join(cwd, "sample.ts");
    yield* runGit("init", "-q", "-b", "main");
    yield* fs.writeFileString(path.join(cwd, ".gitignore"), "ignored.txt\n");
    yield* fs.writeFileString(source, "branch line\n");
    yield* runGit("add", ".");
    yield* commit("Branch snapshot");
    yield* runGit("branch", "review");
    const branchSha = yield* runGit("rev-parse", "HEAD");
    yield* fs.writeFileString(source, "head line\n");
    // A symlink in HEAD must not be mistaken for an ordinary text blob.
    const blob = yield* runGit("hash-object", "-w", "sample.ts");
    yield* runGit("update-index", "--add", "--cacheinfo", `120000,${blob},link.ts`);
    yield* runGit("add", "sample.ts");
    yield* commit("Head snapshot");
    const headSha = yield* runGit("rev-parse", "HEAD");
    yield* fs.writeFileString(source, "checkpoint line \r\nfollowing line\n");
    yield* fs.writeFileString(path.join(cwd, "ignored.txt"), "synthetic ignored data\n");
    const checkpointRef = CheckpointRef.make("refs/weave/checkpoints/comment-post/turn/1");
    yield* vcs.checkpoints!.captureCheckpoint({ cwd, checkpointRef });
    const checkpointSha = yield* runGit("rev-parse", checkpointRef);
    yield* fs.writeFileString(source, "mid-turn line\n");
    yield* fs.writeFileString(path.join(cwd, "new.ts"), "a new mid-turn file\n");

    const runId = RunId.make("previous-run");
    const scopeId = CheckpointScopeId.make("checkpoint-scope");
    yield* withService(
      {
        runs: [{ userMessageId: claimedTurn, status: "running" }],
        worktreePath: cwd,
        git,
        checkpointContext: {
          runs: [{ id: runId, status: "completed", ordinal: 1 }],
          checkpointScopes: [{ id: scopeId, runId, kind: "root_run", cwd: cwd + path.sep + "." }],
          checkpoints: [
            {
              scopeId,
              runId,
              ref: checkpointRef,
              status: "ready",
              appRunOrdinal: 1,
              ordinalWithinScope: 1,
            },
            {
              scopeId,
              runId,
              ref: CheckpointRef.make("refs/weave/checkpoints/missing"),
              status: "missing",
              appRunOrdinal: 2,
              ordinalWithinScope: 2,
            },
          ],
        },
      },
      ({ service, dispatched }) =>
        Effect.gen(function* () {
          const selection = {
            callerThreadId: ownerId,
            path: "sample.ts",
            start: 1,
            end: 1,
            text: "Review finding.",
          };
          yield* service.post({ ...selection, target: { type: "head" } });
          yield* service.post({
            ...selection,
            target: { type: "branch", name: "review" },
            lines: "branch line",
          });
          yield* service.post({
            ...selection,
            target: { type: "checkpoint" },
            lines: "checkpoint line ",
          });
          const posts = dispatched.filter((command) => command.type === "comment.agent-post");
          assert.deepEqual(
            posts.map(({ anchor }) => anchor.lines),
            ["head line", "branch line", "checkpoint line \r"],
          );
          assert.deepEqual(
            posts.map(({ anchor }) => anchor.target.type === "workspace" && anchor.target.revision),
            [
              { commitSha: headSha },
              { commitSha: branchSha },
              { commitSha: checkpointSha, checkpointRunId: runId },
            ],
          );
          const checkpointAnchor = posts[2]!.anchor;
          assert.equal(checkpointAnchor.after, "following line");
          assert.equal(checkpointAnchor.clipped, false);
          assert.equal(
            resolveDiffCommentAnchor(checkpointAnchor, fileSideLines("mid-turn line\n")).status,
            "outdated",
          );
          for (const rejected of [
            { path: "sample.ts", lines: "mid-turn line" },
            { path: "sample.ts", lines: "checkpoint line" },
            { path: "new.ts", lines: "a new mid-turn file" },
            { path: "ignored.txt", lines: "synthetic ignored data" },
          ]) {
            const error = yield* service
              .post({ ...selection, ...rejected, target: { type: "checkpoint" } })
              .pipe(Effect.flip);
            assert.include(error.reason, "latest checkpoint");
            assert.notInclude(error.reason, "synthetic ignored data");
          }
          const symlink = yield* service
            .post({ ...selection, path: "link.ts", target: { type: "head" } })
            .pipe(Effect.flip);
          assert.include(symlink.reason, "not in commit");
          const missingBranch = yield* service
            .post({ ...selection, target: { type: "branch", name: "review~0" } })
            .pipe(Effect.flip);
          assert.include(missingBranch.reason, "valid local branch");
          assert.lengthOf(
            dispatched.filter((command) => command.type === "comment.agent-post"),
            3,
          );
        }),
    );
  }).pipe(Effect.scoped, Effect.provide(layerGitFixture)),
);

it.effect(
  "refuses to fall back to an earlier checkpoint after the thread changes checkouts",
  () => {
    const first = RunId.make("first");
    const latest = RunId.make("latest");
    const currentScope = CheckpointScopeId.make("current");
    const otherScope = CheckpointScopeId.make("other");
    return withService(
      {
        runs: [{ userMessageId: claimedTurn, status: "running" }],
        checkpointContext: {
          runs: [
            { id: first, status: "completed", ordinal: 1 },
            { id: latest, status: "completed", ordinal: 2 },
          ],
          checkpointScopes: [
            { id: currentScope, runId: first, kind: "root_run", cwd: "/workspace" },
            { id: otherScope, runId: latest, kind: "root_run", cwd: "/other" },
          ],
          checkpoints: [
            {
              scopeId: currentScope,
              runId: first,
              status: "ready",
              ref: CheckpointRef.make("refs/weave/first"),
              appRunOrdinal: 1,
              ordinalWithinScope: 1,
            },
            {
              scopeId: otherScope,
              runId: latest,
              status: "ready",
              ref: CheckpointRef.make("refs/weave/latest"),
              appRunOrdinal: 2,
              ordinalWithinScope: 1,
            },
          ],
        },
      },
      ({ service }) =>
        Effect.gen(function* () {
          const refused = yield* service
            .post({
              callerThreadId: ownerId,
              target: { type: "checkpoint" },
              path: "sample.ts",
              start: 1,
              end: 1,
              lines: "line",
              text: "Review finding.",
            })
            .pipe(Effect.flip);
          assert.include(refused.reason, "latest checkpoint is from a different checkout");
        }),
    );
  },
);

const head = "0123456789abcdef0123456789abcdef01234567";
/**
 * A git stand-in for a pull request head fetch, recording every command it ran. `failing` names a
 * command that fails, and `stalled` one that never finishes.
 */
function pullRequestGit(
  remotes: string,
  options: {
    readonly file?: string;
    readonly failing?: string;
    readonly stalled?: { readonly command: string; readonly started: Deferred.Deferred<void> };
  } = {},
) {
  const calls: Array<ReadonlyArray<string>> = [];
  const git = {
    execute: (input: { readonly args: ReadonlyArray<string> }) =>
      Effect.suspend(() => {
        calls.push(input.args);
        const args = input.args[0] === "--no-replace-objects" ? input.args.slice(1) : input.args;
        const [command, flag] = args;
        if (command === options.failing)
          return Effect.fail(
            new GitCommandError({
              operation: "test",
              command: "git",
              cwd: "/repo",
              detail: `${command} failed`,
              exitCode: 1,
            }),
          );
        const stalled = options.stalled;
        if (stalled !== undefined && command === stalled.command)
          return Deferred.succeed(stalled.started, undefined).pipe(Effect.andThen(Effect.never));
        const stdout =
          command === "remote"
            ? remotes
            : command === "rev-parse"
              ? `${head}\n`
              : command === "ls-tree"
                ? `100644 blob ${head}\tsrc/a.ts\0`
                : command === "cat-file" && flag === "-s"
                  ? "24\n"
                  : command === "cat-file"
                    ? (options.file ?? "line one\nline two at head\nline three\n")
                    : "";
        return Effect.succeed({
          exitCode: 0,
          stdout,
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
        });
      }),
  };
  return { calls, git };
}
const identities = { resolve: () => Effect.succeed({ provider: "github" }) };
const remotes = [
  "origin\tgit@github.com:someone/fork.git (fetch)",
  "upstream\thttps://github.com/acme/app.git (fetch)",
].join("\n");

it.effect(
  "reads a pull request post at its head through a private ref from the repository's remote",
  () => {
    const { calls, git } = pullRequestGit(remotes);
    return withService(
      { runs: [{ userMessageId: claimedTurn, status: "running" }], git, identities },
      ({ service, dispatched }) =>
        Effect.gen(function* () {
          yield* service.post({
            callerThreadId: ownerId,
            path: "src/a.ts",
            start: 2,
            end: 2,
            lines: "line two at head",
            text: "This line changed.",
            target: { type: "pullRequest", number: 412 },
          });
          const fetch = calls.find((args) => args[0] === "fetch")!;
          const privateRef = fetch.at(-1)!.split(":")[1]!;
          assert.match(privateRef, /^refs\/weave\/comment-post\//);
          assert.deepStrictEqual(fetch, [
            "fetch",
            "--no-tags",
            "--quiet",
            "--end-of-options",
            "upstream",
            `+refs/pull/412/head:${privateRef}`,
          ]);
          assert.deepStrictEqual(
            calls.find((args) => args.includes("rev-parse")),
            [
              "--no-replace-objects",
              "rev-parse",
              "--verify",
              "--end-of-options",
              `${privateRef}^{commit}`,
            ],
          );
          assert.deepStrictEqual(
            calls.find((args) => args[0] === "update-ref"),
            ["update-ref", "-d", privateRef],
          );
          const posted = dispatched.find((command) => command.type === "comment.agent-post");
          assert.deepStrictEqual(
            posted?.type === "comment.agent-post"
              ? { head: posted.anchor.target, lines: posted.anchor.lines }
              : null,
            {
              head: {
                type: "pullRequest",
                projectId: ProjectId.make("project-1"),
                host: "github.com",
                repository: "acme/app",
                number: 412,
                headSha: head,
              },
              lines: "line two at head",
            },
          );
        }),
    );
  },
);

it.effect("fetches from a remote whose name reads like an option as a remote", () => {
  const { calls, git } = pullRequestGit("--upload-pack=x\thttps://github.com/acme/app.git (fetch)");
  return withService(
    { runs: [{ userMessageId: claimedTurn, status: "running" }], git, identities },
    ({ service }) =>
      Effect.gen(function* () {
        yield* service.post({
          callerThreadId: ownerId,
          path: "src/a.ts",
          start: 2,
          end: 2,
          lines: "line two at head",
          text: "x",
          target: { type: "pullRequest", number: 412 },
        });
        const fetch = calls.find((args) => args[0] === "fetch")!;
        assert.deepStrictEqual(fetch.slice(3, 5), ["--end-of-options", "--upload-pack=x"]);
      }),
  );
});

it.effect.each(["fetch", "rev-parse"])("deletes the private head ref when %s fails", (failing) => {
  const { calls, git } = pullRequestGit(remotes, { failing });
  return withService(
    { runs: [{ userMessageId: claimedTurn, status: "running" }], git, identities },
    ({ service }) =>
      Effect.gen(function* () {
        yield* service
          .post({
            callerThreadId: ownerId,
            path: "src/a.ts",
            start: 2,
            end: 2,
            lines: "line two at head",
            text: "x",
            target: { type: "pullRequest", number: 412 },
          })
          .pipe(Effect.flip);
        const privateRef = calls
          .find((args) => args[0] === "fetch")!
          .at(-1)!
          .split(":")[1]!;
        assert.deepStrictEqual(calls.at(-1), ["update-ref", "-d", privateRef]);
      }),
  );
});

it.effect("deletes the private head ref when the post is interrupted mid-fetch", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const { calls, git } = pullRequestGit(remotes, { stalled: { command: "fetch", started } });
    yield* withService(
      { runs: [{ userMessageId: claimedTurn, status: "running" }], git, identities },
      ({ service }) =>
        Effect.gen(function* () {
          const posting = yield* service
            .post({
              callerThreadId: ownerId,
              path: "src/a.ts",
              start: 2,
              end: 2,
              lines: "line two at head",
              text: "x",
              target: { type: "pullRequest", number: 412 },
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(started);
          yield* Fiber.interrupt(posting);
          const privateRef = calls
            .find((args) => args[0] === "fetch")!
            .at(-1)!
            .split(":")[1]!;
          assert.deepStrictEqual(calls.at(-1), ["update-ref", "-d", privateRef]);
        }),
    );
  }),
);

it.effect(
  "rejects a partial quote but records an explicitly clipped excerpt without a quote",
  () => {
    const long = "a".repeat(8_001);
    const { git } = pullRequestGit(remotes, { file: `${long}\n` });
    return withService(
      { runs: [{ userMessageId: claimedTurn, status: "running" }], git, identities },
      ({ service, dispatched }) =>
        Effect.gen(function* () {
          const refused = yield* service
            .post({
              callerThreadId: ownerId,
              path: "src/a.ts",
              start: 1,
              end: 1,
              lines: long.slice(0, 8_000),
              text: "x",
              target: { type: "pullRequest", number: 412 },
            })
            .pipe(Effect.flip);
          assert.include(refused.reason, "differ from commit");
          assert.isFalse(dispatched.some((command) => command.type === "comment.agent-post"));
          yield* service.post({
            callerThreadId: ownerId,
            path: "src/a.ts",
            start: 1,
            end: 1,
            text: "x",
            target: { type: "pullRequest", number: 412 },
          });
          const posted = dispatched.find((command) => command.type === "comment.agent-post");
          assert.equal(posted?.anchor.lines, long.slice(0, 8_000));
          assert.isTrue(posted?.anchor.clipped);
        }),
    );
  },
);

it.effect("refuses a pull request post whose lines differ from the head", () => {
  const { git } = pullRequestGit(remotes);
  return withService(
    { runs: [{ userMessageId: claimedTurn, status: "running" }], git, identities },
    ({ service, dispatched }) =>
      Effect.gen(function* () {
        const refused = yield* service
          .post({
            callerThreadId: ownerId,
            path: "src/a.ts",
            start: 2,
            end: 2,
            lines: "line two in my working copy",
            text: "x",
            target: { type: "pullRequest", number: 412 },
          })
          .pipe(Effect.flip);
        assert.include(refused.reason, "differ from commit");
        assert.notInclude(refused.reason, "line two at head");
        const spaced = yield* service
          .post({
            callerThreadId: ownerId,
            path: "src/a.ts",
            start: 2,
            end: 2,
            lines: "line two at head  ",
            text: "x",
            target: { type: "pullRequest", number: 412 },
          })
          .pipe(Effect.flip);
        assert.include(spaced.reason, "Pass them exactly as lines.");
        assert.isFalse(dispatched.some((command) => command.type === "comment.agent-post"));
      }),
  );
});

it.effect(
  "refuses a pull request post when no remote fetches from the pull request's repository",
  () => {
    const { calls, git } = pullRequestGit("origin\tgit@github.com:someone/fork.git (fetch)");
    return withService(
      { runs: [{ userMessageId: claimedTurn, status: "running" }], git, identities },
      ({ service }) =>
        Effect.gen(function* () {
          const refused = yield* service
            .post({
              callerThreadId: ownerId,
              path: "src/a.ts",
              start: 2,
              end: 2,
              lines: "line two at head",
              text: "x",
              target: { type: "pullRequest", number: 412 },
            })
            .pipe(Effect.flip);
          assert.include(
            refused.reason,
            "No remote of this workspace fetches from github.com/acme/app",
          );
          assert.isFalse(calls.some((args) => args[0] === "fetch"));
        }),
    );
  },
);

it.effect("requires an exact local branch ref before peeling the commit", () => {
  const { calls, git } = pullRequestGit("", { failing: "show-ref" });
  return withService(
    { runs: [{ userMessageId: claimedTurn, status: "running" }], git },
    ({ service, dispatched }) =>
      Effect.gen(function* () {
        const refused = yield* service
          .post({
            callerThreadId: ownerId,
            target: { type: "branch", name: "review" },
            path: "src/a.ts",
            start: 1,
            end: 1,
            text: "Review finding.",
          })
          .pipe(Effect.flip);
        assert.include(refused.reason, "local branch does not exist");
        assert.deepEqual(calls.at(-1), [
          "show-ref",
          "--verify",
          "--hash",
          "--",
          "refs/heads/review",
        ]);
        assert.isFalse(calls.some((args) => args.includes("rev-parse")));
        assert.isEmpty(dispatched);
      }),
  );
});

// Five comments whose checks settled, enough for a rebuild at the lowest threshold.
const settled: ThreadComments = {
  comments: [1, 2, 3, 4, 5].map(
    (number) =>
      ({
        ...claimed,
        id: CommentId.make(`C${number}`),
        anchor: {
          kind: "message",
          messageId: MessageId.make("message-1"),
          text: "the passage",
          start: 0,
          end: 11,
          prefix: "",
          suffix: "",
        },
        check: { state: "confirmed", forkThreadId: null, updatedAt: now },
      }) as unknown as Comment,
  ),
  entries: [1, 2, 3, 4, 5].map((number) => ({
    ...question,
    commentId: CommentId.make(`C${number}`),
  })),
};
const startedRebuild = (dispatched: ReadonlyArray<CommentCommand>) =>
  dispatched.some((command) => command.type === "comment-base.rebuild.start");

it.effect("starts no automatic rebuild while checks run on request", () =>
  withService(
    {
      runs: [],
      state: settled,
      settings: { commentChecks: "on-request", commentRebuildAfter: 5 },
    },
    ({ service, dispatched }) =>
      Effect.gen(function* () {
        yield* service.startChecks({ threadId: ownerId });
        assert.isFalse(startedRebuild(dispatched));
      }),
  ),
);

it.effect("starts an automatic rebuild when checks always run and the cap has room", () =>
  withService(
    {
      runs: [],
      state: settled,
      settings: { commentChecks: "always", commentRebuildAfter: 5 },
      todayCount: 0,
    },
    ({ service, dispatched }) =>
      Effect.gen(function* () {
        yield* service.startChecks({ threadId: ownerId });
        assert.isTrue(startedRebuild(dispatched));
      }),
  ),
);

it.effect("starts no automatic rebuild once the thread reached its daily cap", () =>
  // The stubbed count query returns no row, which reads as over the cap.
  withService(
    { runs: [], state: settled, settings: { commentChecks: "always", commentRebuildAfter: 5 } },
    ({ service, dispatched }) =>
      Effect.gen(function* () {
        yield* service.startChecks({ threadId: ownerId });
        assert.isFalse(startedRebuild(dispatched));
      }),
  ),
);

it.effect.each([
  ["on-request", 0],
  ["off", 0],
  ["always", 50],
] as const)(
  "honors manual Retry with checks %s and %d starts today",
  ([commentChecks, todayCount]) =>
    withService(
      {
        runs: [],
        base: { ...rebuilding, status: "failed" },
        settings: { commentChecks, commentRebuildAfter: 5 },
        todayCount,
      },
      ({ service, dispatched, base }) =>
        Effect.gen(function* () {
          yield* service.rebuild({ threadId: ownerId, requested: true });
          assert.isTrue(startedRebuild(dispatched));
          assert.equal(base()?.attempts, 2);
        }),
    ),
);

it.effect("does not claim a rebuild without a capable provider and explains manual Retry", () =>
  Effect.gen(function* () {
    yield* withService(
      {
        runs: [],
        state: settled,
        noToolFreeProvider: true,
        todayCount: 0,
        settings: { commentChecks: "always", commentRebuildAfter: 5 },
      },
      ({ service, dispatched }) =>
        Effect.gen(function* () {
          yield* service.rebuild({ threadId: ownerId, requested: false });
          assert.isFalse(startedRebuild(dispatched));
        }),
    );
    yield* withService(
      {
        runs: [],
        base: { ...rebuilding, status: "failed" },
        noToolFreeProvider: true,
        settings: { commentChecks: "always", commentRebuildAfter: 5 },
        todayCount: 0,
      },
      ({ service, dispatched, base }) =>
        Effect.gen(function* () {
          yield* service.rebuild({ threadId: ownerId, requested: true });
          assert.isFalse(startedRebuild(dispatched));
          assert.equal(base()?.status, "failed");
          assert.equal(base()?.attempts, 1);
          assert.include(base()?.reason ?? "", "Enable a provider");
        }),
    );
  }),
);

it.effect("rebuilds nothing on an account that the thread's profile doesn't offer", () =>
  withService(
    {
      runs: [],
      base: { ...rebuilding, status: "failed" },
      todayCount: 0,
      settings: {
        commentChecks: "always",
        commentRebuildAfter: 5,
        withheldProviderInstances: [owner.modelSelection.instanceId],
      },
    },
    ({ service, dispatched, base }) =>
      Effect.gen(function* () {
        yield* service.rebuild({ threadId: ownerId, requested: true });
        assert.isFalse(startedRebuild(dispatched));
        assert.include(base()?.reason ?? "", "Enable a provider");
      }),
  ),
);

it.effect("creates a rebuild projection without columns or indexes for forks", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const columns = yield* sql<{
      name: string;
    }>`PRAGMA table_info(orchestration_v2_projection_comment_bases)`;
    const indexes = yield* sql<{
      name: string;
    }>`PRAGMA index_list(orchestration_v2_projection_comment_bases)`;
    assert.include(
      columns.map(({ name }) => name),
      "base_id",
    );
    assert.notInclude(
      columns.map(({ name }) => name),
      "fork_thread_id",
    );
    assert.notInclude(
      indexes.map(({ name }) => name),
      "orchestration_v2_projection_comment_bases_fork_idx",
    );
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("counts accepted rebuild starts from today's owner receipts in real SQLite", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const acceptedAt = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      WITH RECURSIVE attempts(n) AS (
        SELECT 1 UNION ALL SELECT n + 1 FROM attempts WHERE n < 40
      )
      INSERT INTO orchestration_command_receipts
        (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence, status, error)
      SELECT 'rebuild-' || n, 'thread', ${ownerId}, 'comment-base.rebuild.start', ${acceptedAt}, 1, 'accepted', NULL
      FROM attempts
    `;
    yield* sql`
      INSERT INTO orchestration_command_receipts
        (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence, status, error)
      VALUES ('another-owner', 'thread', 'other-thread', 'comment-base.rebuild.start', ${acceptedAt}, 1, 'accepted', NULL),
        ('another-aggregate', 'project', ${ownerId}, 'comment-base.rebuild.start', ${acceptedAt}, 1, 'accepted', NULL),
        ('yesterday', 'thread', ${ownerId}, 'comment-base.rebuild.start', '0001-01-01T00:00:00.000Z', 1, 'accepted', NULL),
        ('rejected', 'thread', ${ownerId}, 'comment-base.rebuild.start', ${acceptedAt}, 1, 'rejected', 'rejected'),
        ('completed', 'thread', ${ownerId}, 'comment-base.rebuild.complete', ${acceptedAt}, 1, 'accepted', NULL)
    `;
    const rebuild = (expected: boolean) =>
      withService(
        {
          runs: [],
          state: settled,
          sql,
          settings: { commentChecks: "always", commentRebuildAfter: 5 },
        },
        ({ service, dispatched }) =>
          Effect.gen(function* () {
            yield* service.rebuild({ threadId: ownerId, requested: false });
            assert.equal(startedRebuild(dispatched), expected);
          }),
      );
    yield* rebuild(false);
    yield* sql`DELETE FROM orchestration_command_receipts WHERE command_id = 'rebuild-40'`;
    yield* rebuild(true);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

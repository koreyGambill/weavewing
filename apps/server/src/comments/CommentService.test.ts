import {
  CommentBaseId,
  CommentId,
  MessageId,
  ProjectId,
  ThreadId,
  type Comment,
  type CommentBase,
  type CommentEntry,
  type OrchestrationV2AppThread,
  type ThreadComments,
  GitCommandError,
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
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { PullRequestReviewGuideRepository } from "../persistence/PullRequestReviewGuides.ts";
import { RepositoryIdentityResolver } from "../project/RepositoryIdentityResolver.ts";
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
    /** The rebuild the fork runs, when the fork is a rebuild rather than a check. */
    readonly base?: CommentBase;
    readonly git?: object;
    readonly identities?: object;
    readonly state?: ThreadComments;
    readonly settings?: object;
    /** Check and rebuild turns started today; absent reads as unknown, which counts as over the cap. */
    readonly todayCount?: number;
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
    let state: ThreadComments = input.state ?? {
      comments: [claimed],
      entries: [question],
      ...(input.base === undefined ? {} : { bases: [input.base] }),
    };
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
              bases:
                decision.bases === undefined || decision.bases.length === 0
                  ? (state.bases ?? [])
                  : decision.bases,
            };
            return Effect.succeed({
              storedEvents: decision.comments.map((payload) => ({
                event: { type: "comment.updated", payload },
              })),
            });
          }),
      } as never),
      Layer.succeed(ProjectionStoreV2, {
        getCommentByForkThread: () => Effect.sync(() => state.comments[0] ?? null),
        getCommentBaseByForkThread: () =>
          Effect.sync(() => state.bases?.find((base) => base.forkThreadId === forkId) ?? null),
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
        getSettings: Effect.succeed(input.settings ?? { commentChecks: "on-request" }),
      } as never),
      Layer.succeed(ProviderInstanceRegistry, { listInstances: Effect.succeed([]) } as never),
      Layer.succeed(SqlClient.SqlClient, ((strings: TemplateStringsArray) =>
        strings.join("").includes("$.check.forkThreadId")
          ? Effect.withFiber((fiber) =>
              Deferred.succeed(recovery, fiber as Fiber.Fiber<unknown>).pipe(
                Effect.as(input.recoverFork === true ? [{ fork_thread_id: forkId }] : []),
              ),
            )
          : strings.join("").includes("COUNT(*)") && input.todayCount !== undefined
            ? Effect.succeed([{ count: input.todayCount }])
            : Effect.succeed([])) as never),
      SecureRandom.layerWebCrypto,
      Layer.succeed(ProjectStoreV2, {} as never),
      Layer.succeed(RepositoryIdentityResolver, (input.identities ?? {}) as never),
      Layer.succeed(PullRequestReviewGuideRepository, {} as never),
      Layer.succeed(GitVcsDriver, (input.git ?? {}) as never),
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

const rebuilding = {
  id: CommentBaseId.make("B1"),
  threadId: ownerId,
  status: "rebuilding",
  digest: "",
  absorbing: [{ commentId: CommentId.make("C1"), through: 0 }],
  forkThreadId: forkId,
  messageId: claimedTurn,
  guides: [],
  attempts: 1,
  createdAt: now,
  updatedAt: now,
} as unknown as CommentBase;

it.effect("records a rebuild only from the turn that claimed it", () =>
  withService(
    {
      runs: [{ userMessageId: MessageId.make("another turn"), status: "running" }],
      base: rebuilding,
    },
    ({ service, dispatched }) =>
      Effect.gen(function* () {
        const refused = yield* service
          .completeRebuild({
            callerThreadId: forkId,
            absorbed: [CommentId.make("C1")],
            digest: "C1 established the refresh is single-flight.",
            guideEdits: [],
          })
          .pipe(Effect.flip);
        assert.include(refused.reason, "not running rebuild B1");
        assert.isFalse(
          dispatched.some((command) => command.type === "comment-base.rebuild.complete"),
        );
      }),
  ),
);

it.effect("names missing and extra ids before recording anything", () =>
  withService(
    { runs: [{ userMessageId: claimedTurn, status: "running" }], base: rebuilding },
    ({ service, dispatched }) =>
      Effect.gen(function* () {
        const refused = yield* service
          .completeRebuild({
            callerThreadId: forkId,
            absorbed: [CommentId.make("C2")],
            digest: "x",
            guideEdits: [],
          })
          .pipe(Effect.flip);
        assert.strictEqual(
          refused.reason,
          "absorbed must list exactly the 1 comments in this rebuild. Missing: C1. Not in this rebuild: C2.",
        );
        const done = yield* service.completeRebuild({
          callerThreadId: forkId,
          absorbed: [CommentId.make("C1")],
          digest: "C1 established the refresh is single-flight.",
          guideEdits: [],
        });
        assert.deepStrictEqual(done, { baseId: "B1", absorbed: 1, guides: [] });
        assert.isTrue(
          dispatched.some((command) => command.type === "comment-base.rebuild.complete"),
        );
      }),
  ),
);

it.effect("refuses agent posts from hidden threads and paths outside the repository", () =>
  withService({ runs: [{ userMessageId: claimedTurn, status: "running" }] }, ({ service }) =>
    Effect.gen(function* () {
      const hidden = yield* service
        .post({ callerThreadId: forkId, path: "src/a.ts", start: 1, end: 1, lines: "x", text: "x" })
        .pipe(Effect.flip);
      assert.include(hidden.reason, "Only a main thread can post comments");
      for (const path of ["../secrets.txt", "/etc/passwd", "src/../../x", ".git/config"]) {
        const escaped = yield* service
          .post({ callerThreadId: ownerId, path, start: 1, end: 1, lines: "x", text: "x" })
          .pipe(Effect.flip);
        assert.match(escaped.reason, /relative to the repository root|stay inside|inside \.git/);
      }
    }),
  ),
);

it.effect("keeps a workspace post's lines as the agent gave them and reads no file", () =>
  // Git and the project store are empty stubs, so any read of a file or a commit would fail.
  withService(
    { runs: [{ userMessageId: claimedTurn, status: "running" }] },
    ({ service, dispatched }) =>
      Effect.gen(function* () {
        yield* service.post({
          callerThreadId: ownerId,
          path: "src/a.ts",
          start: 12,
          end: 13,
          lines: 'const parts = input.split(",");\nreturn parts;',
          text: "Empty ids survive.",
        });
        const posted = dispatched.find((command) => command.type === "comment.agent-post");
        assert.deepStrictEqual(posted?.type === "comment.agent-post" ? posted.anchor : null, {
          kind: "diff",
          target: { type: "workspace", scope: "workspace" },
          path: "src/a.ts",
          side: "new",
          start: 12,
          end: 13,
          lines: 'const parts = input.split(",");\nreturn parts;',
          before: "",
          after: "",
          linesFrom: "agent",
        });
        const miscounted = yield* service
          .post({
            callerThreadId: ownerId,
            path: "src/a.ts",
            start: 12,
            end: 12,
            lines: "a\nb",
            text: "x",
          })
          .pipe(Effect.flip);
        assert.include(miscounted.reason, "lines must hold the 1 line from 12 to 12");
      }),
  ),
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
        const [command, flag] = input.args;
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
              : command === "cat-file" && flag === "-t"
                ? "blob\n"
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
            pullRequest: 412,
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
            calls.find((args) => args[0] === "rev-parse"),
            ["rev-parse", "--verify", `${privateRef}^{commit}`],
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
          pullRequest: 412,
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
            pullRequest: 412,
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
              pullRequest: 412,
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

it.effect("refuses a pull request post whose lines are only the start of a longer line", () => {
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
            pullRequest: 412,
          })
          .pipe(Effect.flip);
        assert.include(refused.reason, "longer than 8000 characters");
        assert.isFalse(dispatched.some((command) => command.type === "comment.agent-post"));
      }),
  );
});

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
            pullRequest: 412,
          })
          .pipe(Effect.flip);
        assert.include(refused.reason, "line two at head");
        const spaced = yield* service
          .post({
            callerThreadId: ownerId,
            path: "src/a.ts",
            start: 2,
            end: 2,
            lines: "line two at head  ",
            text: "x",
            pullRequest: 412,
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
              pullRequest: 412,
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

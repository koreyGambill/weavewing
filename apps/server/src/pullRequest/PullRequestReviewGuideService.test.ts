import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Queue from "effect/Queue";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/sql/SqlClient";
import {
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  GitCommandError,
  type PullRequestActivity,
  type PullRequestDetail,
  type PullRequestStack,
  type PullRequestRef,
} from "@weave/contracts";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PullRequestReviewGuides from "../persistence/PullRequestReviewGuides.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as PullRequestReviewGuideService from "./PullRequestReviewGuideService.ts";
import * as PullRequestService from "./PullRequestService.ts";

const projectId = ProjectId.make("project-1");
const ACME_APP = {
  canonicalKey: "github.com/acme/app",
  locator: {
    source: "git-remote" as const,
    remoteName: "origin",
    remoteUrl: "https://github.com/acme/app.git",
  },
  provider: "github",
  displayName: "acme/app",
  owner: "acme",
  name: "app",
};

const reference = {
  projectId,
  host: "github.com",
  repository: "acme/app",
  number: 7,
} satisfies PullRequestRef;

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({ operation: "test.git", cwd, args, timeoutMs: 10_000 });
    return result.stdout.trim();
  });

const makeRepositories = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "weave-review-guide-" });
  const remote = `${root}/remote`;
  const workspace = `${root}/workspace`;
  yield* fs.makeDirectory(remote);
  yield* git(remote, ["init", "--quiet", "--initial-branch=main"]);
  yield* git(remote, ["config", "user.email", "test@example.com"]);
  yield* git(remote, ["config", "user.name", "Test"]);
  const commit = (path: string, message: string, contents = message) =>
    fs
      .writeFileString(`${remote}/${path}`, contents)
      .pipe(
        Effect.andThen(git(remote, ["add", path])),
        Effect.andThen(git(remote, ["commit", "--quiet", "-m", message])),
        Effect.andThen(git(remote, ["rev-parse", "HEAD"])),
      );
  yield* commit("base.txt", "base");
  yield* git(remote, ["checkout", "--quiet", "-b", "stack-base"]);
  const lowerSha = yield* commit("lower.txt", "lower layer");
  yield* git(remote, ["checkout", "--quiet", "-b", "feature"]);
  const headSha = yield* commit(
    "feature.txt",
    "the change",
    Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n") + "\n",
  );
  yield* git(remote, ["checkout", "--quiet", "-b", "upper"]);
  const upperSha = yield* commit("upper.txt", "upper layer");
  yield* git(remote, ["checkout", "--quiet", "main"]);
  yield* commit("unrelated.txt", "main moved on");
  yield* git(root, ["clone", "--quiet", remote, workspace]);
  return { root, remote, workspace, headSha, lowerSha, upperSha };
});

const detail = (workspaceRoot: string, headSha: string): PullRequestDetail =>
  ({
    provider: "github",
    state: "open",
    number: 7,
    title: "Add the feature",
    body: "Adds the feature.",
    baseBranch: "stack-base",
    headBranch: "feature",
    headSha,
    workspaceRoot,
  }) as PullRequestDetail;

const activity: PullRequestActivity = {
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreads: [],
  commits: [],
};

const stack = (repositories: {
  readonly headSha: string;
  readonly lowerSha: string;
  readonly upperSha: string;
}): PullRequestStack => ({
  id: "stack",
  number: 1,
  url: "https://example.com/stack/1",
  base: "main",
  layers: [
    {
      number: 6,
      title: "Lower",
      headSha: repositories.lowerSha,
      headBranch: "stack-base",
      state: "open",
    },
    {
      number: 7,
      title: "Add the feature",
      headSha: repositories.headSha,
      headBranch: "feature",
      state: "open",
    },
    {
      number: 8,
      title: "Upper",
      headSha: repositories.upperSha.slice(0, 12),
      headBranch: "upper",
      state: "open",
    },
    { number: 9, title: "Unpushed", headSha: "f".repeat(40), headBranch: "gone", state: "open" },
  ],
});

const makeLayer = (input: {
  readonly root: string;
  readonly remote: string;
  readonly workspace: string;
  readonly headSha: string;
  readonly lowerSha: string;
  readonly upperSha: string;
  readonly generate: TextGeneration.TextGeneration["Service"]["generateReviewGuide"];
  readonly stored: Deferred.Deferred<void>;
  readonly enabled?: boolean;
  readonly currentHead?: Ref.Ref<string>;
  readonly detailFields?: Partial<PullRequestDetail>;
  readonly identity?: typeof ACME_APP;
  readonly serverSettings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly threadModel?: {
    readonly threadId: ThreadId;
    readonly instanceId: string;
    readonly model: string;
  };
}) =>
  PullRequestReviewGuideService.layer.pipe(
    Layer.provide(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThreadShell: (threadId) =>
          Effect.succeed(
            input.threadModel?.threadId === threadId
              ? ({
                  projectId,
                  modelSelection: {
                    instanceId: ProviderInstanceId.make(input.threadModel.instanceId),
                    model: input.threadModel.model,
                  },
                } as never)
              : null,
          ),
      }),
    ),
    Layer.provide(
      Layer.effect(
        PullRequestReviewGuides.PullRequestReviewGuideRepository,
        Effect.gen(function* () {
          const repository = yield* PullRequestReviewGuides.PullRequestReviewGuideRepository;
          return {
            get: repository.get,
            hasProfiles: repository.hasProfiles,
            put: (key, guide) =>
              repository
                .put(key, guide)
                .pipe(Effect.tap(() => Deferred.succeed(input.stored, undefined))),
          } satisfies PullRequestReviewGuides.PullRequestReviewGuideRepository["Service"];
        }),
      ).pipe(Layer.provide(PullRequestReviewGuides.layer)),
    ),
    Layer.provide(
      Layer.succeed(PullRequestService.PullRequestService, {
        detail: () =>
          (input.currentHead === undefined
            ? Effect.succeed(input.headSha)
            : Ref.get(input.currentHead)
          ).pipe(
            Effect.map((head) => ({ ...detail(input.workspace, head), ...input.detailFields })),
          ),
        activity: () => Effect.succeed(activity),
        invalidate: () => Effect.void,
        stack: () => Effect.succeed(stack(input)),
      } as unknown as PullRequestService.PullRequestService["Service"]),
    ),
    Layer.provide(
      Layer.succeed(ProjectService.ProjectService, {
        getShell: () =>
          Effect.succeedSome({
            id: projectId,
            workspaceRoot: input.workspace,
            repositoryIdentity: {
              ...(input.identity ?? ACME_APP),
              locator: { ...ACME_APP.locator, remoteUrl: input.remote },
            },
          }),
      } as unknown as ProjectService.ProjectService["Service"]),
    ),
    Layer.provide(
      Layer.succeed(ProviderRegistry.ProviderRegistry, {
        getProviders: Effect.succeed([]),
      } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
    ),
    Layer.provide(
      Layer.succeed(TextGeneration.TextGeneration, {
        generateReviewGuide: input.generate,
      } as unknown as TextGeneration.TextGeneration["Service"]),
    ),
    Layer.provide(
      ServerSettings.layerTest({
        reviewGuidesEnabled: input.enabled ?? true,
        ...input.serverSettings,
      }),
    ),
    Layer.provide(ServerConfig.layerTest(input.root, { prefix: "weave-review-guide-config-" })),
  );

const layerBase = Layer.mergeAll(
  GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "weave-review-guide-git-" })),
    Layer.provideMerge(VcsProcess.layer),
  ),
  PullRequestReviewGuides.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

type Repositories = Effect.Success<typeof makeRepositories>;

// A run forks into the service's scope, so a test learns it settled when the run's `write` span
// ends; the run records its outcome synchronously right after.
const watchRuns = Effect.gen(function* () {
  const ended = yield* Queue.unbounded<void>();
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      if (options.name !== "PullRequestReviewGuideService.write") return span;
      const end = span.end.bind(span);
      span.end = (endTime, exit) => {
        end(endTime, exit);
        Queue.offerUnsafe(ended, undefined);
      };
      return span;
    },
  });
  return {
    generate: (
      service: PullRequestReviewGuideService.PullRequestReviewGuideService["Service"],
      input: Parameters<
        PullRequestReviewGuideService.PullRequestReviewGuideService["Service"]["generate"]
      >[0],
    ) => service.generate(input).pipe(Effect.withTracer(tracer)),
    settled: (
      service: PullRequestReviewGuideService.PullRequestReviewGuideService["Service"],
      input: PullRequestRef,
    ) => Queue.take(ended).pipe(Effect.andThen(service.get(input))),
  };
});

const startSingleBranchRun = (input: {
  readonly repositoryName: string;
  readonly reportedHead: (repositories: Repositories) => string;
  readonly refuseCommitFetch: boolean;
  readonly prepare: (
    repositories: Repositories,
    workspace: string,
  ) => Effect.Effect<void, GitCommandError, GitVcsDriver.GitVcsDriver>;
  readonly onBranchFetch?:
    | ((
        repositories: Repositories,
      ) => Effect.Effect<void, GitCommandError, GitVcsDriver.GitVcsDriver>)
    | undefined;
}) =>
  Effect.gen(function* () {
    const repositories = yield* makeRepositories;
    const workspace = `${repositories.root}/single-branch`;
    yield* git(repositories.root, [
      "clone",
      "--quiet",
      "--no-local",
      "--single-branch",
      "--branch",
      "main",
      `${repositories.root}/remote`,
      workspace,
    ]);
    yield* input.prepare(repositories, workspace);
    const reportedHead = input.reportedHead(repositories);
    const stored = yield* Deferred.make<void>();
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const fetchedRefs: Array<string> = [];
    const observed: Array<{ cwd: string; head: string; changed: string }> = [];
    const onBranchFetch = input.onBranchFetch;
    const observedDriver = {
      ...driver,
      execute: (call: GitVcsDriver.ExecuteGitInput) =>
        Effect.gen(function* () {
          const ref = call.args.at(-1);
          if (call.args[0] !== "fetch" || ref === undefined) return yield* driver.execute(call);
          fetchedRefs.push(ref);
          if (input.refuseCommitFetch && ref === repositories.headSha) {
            return yield* new GitCommandError({
              operation: call.operation,
              command: "git",
              cwd: call.cwd,
              detail: "The test remote refuses fetches by commit.",
              exitCode: 128,
            });
          }
          if (ref === "refs/heads/feature" && onBranchFetch !== undefined) {
            yield* onBranchFetch(repositories).pipe(
              Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
            );
          }
          return yield* driver.execute(call);
        }),
    };
    const readCheckout = (cwd: string, args: ReadonlyArray<string>) =>
      driver
        .execute({ operation: "test.readCheckout", cwd, args })
        .pipe(Effect.map((result) => result.stdout.trim()));
    const context = yield* Layer.build(
      makeLayer({
        ...repositories,
        headSha: reportedHead,
        workspace,
        stored,
        identity: {
          ...ACME_APP,
          canonicalKey: `github.com/acme/${input.repositoryName}`,
          displayName: `acme/${input.repositoryName}`,
          name: input.repositoryName,
        },
        generate: (generation) =>
          Effect.gen(function* () {
            if (!("baseCommit" in generation)) return yield* Effect.die("Expected a PR guide");
            observed.push({
              cwd: generation.cwd,
              head: yield* readCheckout(generation.cwd, ["rev-parse", "HEAD"]),
              changed: yield* readCheckout(generation.cwd, [
                "diff",
                "--name-only",
                `${generation.baseCommit}...HEAD`,
              ]),
            });
            return { stops: [] };
          }).pipe(Effect.orDie),
      }).pipe(Layer.provide(Layer.succeed(GitVcsDriver.GitVcsDriver, observedDriver))),
    );
    const service = Context.get(
      context,
      PullRequestReviewGuideService.PullRequestReviewGuideService,
    );
    const guideReference = { ...reference, repository: `acme/${input.repositoryName}` };
    const runs = yield* watchRuns;
    yield* runs.generate(service, guideReference);
    return {
      repositories,
      reportedHead,
      service,
      reference: guideReference,
      stored,
      fetchedRefs,
      observed,
      settled: runs.settled(service, guideReference),
    };
  });

it.layer(layerBase, { excludeTestServices: true })("PullRequestReviewGuideService", (it) => {
  it.effect("guides a single commit, a commit range, and the whole worktree", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const { workspace, lowerSha, headSha, upperSha } = repositories;
      yield* git(workspace, ["checkout", "--quiet", "--detach", headSha]);
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(`${workspace}/draft.txt`, "unsaved work");
      yield* fs.writeFileString(`${workspace}/.git/info/exclude`, "ignored.txt\n");
      yield* fs.writeFileString(`${workspace}/ignored.txt`, "ignored content");
      const threadId = ThreadId.make("thread:git-guide");
      const context = yield* Layer.build(
        makeLayer({
          ...repositories,
          stored: yield* Deferred.make<void>(),
          threadModel: { threadId, instanceId: "codex", model: "gpt-6-astra" },
          generate: (input) =>
            Effect.sync(() => {
              assert.notEqual(input.cwd, workspace);
              assert.isTrue("patch" in input);
              return { stops: [] };
            }),
        }),
      );
      const service = Context.get(
        context,
        PullRequestReviewGuideService.PullRequestReviewGuideService,
      );
      const commit = yield* service.generateDiff({
        threadId,
        source: { _tag: "Commit", commitSha: "HEAD" },
      });
      assert.include(commit.patch, "feature.txt");
      assert.notInclude(commit.patch, "draft.txt");
      const range = yield* service.generateDiff({
        threadId,
        source: { _tag: "CommitRange", baseRef: lowerSha, headRef: upperSha },
      });
      assert.include(range.patch, "feature.txt");
      assert.include(range.patch, "upper.txt");
      assert.notInclude(range.patch, "draft.txt");
      const worktree = yield* service.generateDiff({
        threadId,
        source: { _tag: "Worktree", baseRef: lowerSha },
      });
      assert.include(worktree.patch, "feature.txt");
      assert.include(worktree.patch, "draft.txt");
      assert.notInclude(worktree.patch, "ignored.txt");
      const dirty = yield* service.generateDiff({ threadId, source: { _tag: "Uncommitted" } });
      assert.include(dirty.patch, "draft.txt");
      assert.notInclude(dirty.patch, "feature.txt");
    }),
  );

  it.effect.each([
    { mergeMode: "--no-ff", recordedBase: true, canTour: true, state: "merged" as const },
    {
      mergeMode: "--no-ff",
      recordedBase: true,
      canTour: true,
      state: "closed" as const,
      deleteBase: true,
    },
    { mergeMode: "--ff-only", recordedBase: true, canTour: true, state: "merged" as const },
    { mergeMode: "--squash", recordedBase: false, canTour: true, state: "merged" as const },
    { mergeMode: "--ff-only", recordedBase: false, canTour: false, state: "merged" as const },
  ])(
    "confirms a $state guide after git merge $mergeMode with recorded base $recordedBase",
    ({ mergeMode, recordedBase, canTour, state, deleteBase }) =>
      Effect.gen(function* () {
        const repositories = yield* makeRepositories;
        const { remote, upperSha } = repositories;
        yield* git(remote, ["checkout", "--quiet", "stack-base"]);
        if (mergeMode !== "--ff-only") yield* git(remote, ["cherry-pick", "main"]);
        const baseSha = yield* git(remote, ["rev-parse", "HEAD"]);
        yield* git(remote, ["merge", mergeMode, "--message=Integrate feature", upperSha]);
        if (mergeMode === "--squash") yield* git(remote, ["commit", "-m", "Squash feature"]);
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(`${remote}/post-merge.txt`, "later base branch changes\n");
        yield* git(remote, ["add", "post-merge.txt"]);
        yield* git(remote, ["commit", "-m", "Advance base after merge"]);
        if (deleteBase) {
          yield* git(remote, ["checkout", "--quiet", "main"]);
          yield* git(remote, ["branch", "-D", "stack-base"]);
        }
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const guideInputFiles = yield* Deferred.make<string>();
        const context = yield* Layer.build(
          makeLayer({
            ...repositories,
            headSha: upperSha,
            detailFields: {
              state,
              changedFiles: 2,
              ...(recordedBase ? { baseSha } : {}),
            },
            stored: yield* Deferred.make<void>(),
            generate: (input) =>
              !("baseCommit" in input)
                ? Effect.die("Expected a PR guide")
                : git(input.cwd, ["diff", "--name-only", `${input.baseCommit}...HEAD`]).pipe(
                    Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
                    Effect.orDie,
                    Effect.tap((files) => Deferred.succeed(guideInputFiles, files)),
                    Effect.as({ stops: [] }),
                  ),
          }),
        );
        const service = Context.get(
          context,
          PullRequestReviewGuideService.PullRequestReviewGuideService,
        );
        const guides = yield* PullRequestReviewGuides.PullRequestReviewGuideRepository;
        yield* guides.put(reference, {
          headSha: upperSha,
          generatedAt: "2026-01-01T00:00:00.000Z",
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6-astra" },
          stops: [],
        });
        const cached = yield* service.get(reference);
        const runs = yield* watchRuns;
        const pending = yield* service.generate(reference);
        assert.isFalse(pending.started);
        assert.isNull(pending.run);
        assert.strictEqual(pending.confirmHistoricalHeadSha, upperSha);
        const staleApproval = yield* service.generate({
          ...reference,
          confirmedHistoricalHeadSha: baseSha,
        });
        assert.isFalse(staleApproval.started);
        assert.strictEqual(staleApproval.confirmHistoricalHeadSha, upperSha);
        assert.isFalse(yield* Deferred.isDone(guideInputFiles));
        yield* runs.generate(service, { ...reference, confirmedHistoricalHeadSha: upperSha });
        const result = yield* runs.settled(service, reference);
        assert.isNull(cached.guide);
        if (!canTour) {
          assert.isFalse(yield* Deferred.isDone(guideInputFiles));
          assert.isNull(result.guide);
          assert.strictEqual(result.run?._tag, "Failed");
          return;
        }
        assert.isNull(result.run);
        assert.strictEqual(yield* Deferred.await(guideInputFiles), "feature.txt\nupper.txt");
        assert.deepStrictEqual(
          result.guide?.stops.flatMap((stop) => stop.files.map(({ path }) => path)),
          ["feature.txt", "upper.txt"],
        );
      }),
  );

  it.effect.each([
    {
      name: "a branch named like the short head",
      reportedHead: (repositories: Repositories) => repositories.headSha.slice(0, 12),
      shadow: "branch",
      expected: ["a branch or tag rather than the commit"],
    },
    {
      name: "a tag named like the short head",
      reportedHead: (repositories: Repositories) => repositories.headSha.slice(0, 12),
      shadow: "tag",
      expected: ["a branch or tag rather than the commit"],
    },
    {
      name: "a head that is not a commit hash",
      reportedHead: (repositories: Repositories) =>
        `--upload-pack=touch ${repositories.root}/injected`,
      shadow: "none",
      expected: ["not a commit hash"],
    },
    {
      name: "a head no source has",
      reportedHead: () => "e".repeat(40),
      shadow: "none",
      expected: ["local objects:", "the commit:", "branch feature:", "refs/pull/7/head:"],
    },
  ])("refuses to write a guide for $name", ({ reportedHead, shadow, expected }) =>
    Effect.gen(function* () {
      const run = yield* startSingleBranchRun({
        repositoryName: "refused-head",
        reportedHead,
        refuseCommitFetch: false,
        prepare: (repositories, workspace) =>
          git(workspace, ["fetch", "--quiet", "origin", "feature"]).pipe(
            Effect.andThen(
              shadow === "none"
                ? Effect.void
                : git(workspace, [shadow, repositories.headSha.slice(0, 12), "HEAD"]),
            ),
            Effect.asVoid,
          ),
      });
      const result = yield* run.settled;
      assert.isFalse(yield* Deferred.isDone(run.stored), "a guide was written");
      assert.strictEqual(result.run?._tag, "Failed");
      const detail = result.run?._tag === "Failed" ? result.run.detail : "";
      for (const part of expected) assert.include(detail, part);
      // Only the host's own head ref is tried.
      assert.notInclude(detail, "refs/merge-requests/");
      assert.deepStrictEqual(run.observed, []);
      assert.isFalse(run.fetchedRefs.some((ref) => ref.startsWith("-")));
      const fs = yield* FileSystem.FileSystem;
      assert.isFalse(yield* fs.exists(`${run.repositories.root}/injected`));
    }),
  );

  it.effect("writes a guide on the model of the thread it was requested from", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const threadId = ThreadId.make("thread:guide");
      const used = yield* Deferred.make<string>();
      const stored = yield* Deferred.make<void>();
      const context = yield* Layer.build(
        makeLayer({
          ...repositories,
          stored,
          serverSettings: {
            defaultModelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-6-astra",
            },
          },
          threadModel: { threadId, instanceId: "claudeAgent", model: "claude-opus-5-5" },
          generate: (input) =>
            Deferred.succeed(used, input.modelSelection.instanceId).pipe(Effect.as({ stops: [] })),
        }),
      );
      const service = Context.get(
        context,
        PullRequestReviewGuideService.PullRequestReviewGuideService,
      );
      yield* service.generate({ ...reference, threadId });
      assert.strictEqual(yield* Deferred.await(used), "claudeAgent");
      yield* Deferred.await(stored);
      // Without a thread the project's default thread model serves.
      const second = yield* Deferred.make<string>();
      const secondContext = yield* Layer.build(
        makeLayer({
          ...repositories,
          stored: yield* Deferred.make<void>(),
          serverSettings: {
            defaultModelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-6-astra",
            },
          },
          generate: (input) =>
            Deferred.succeed(second, input.modelSelection.instanceId).pipe(
              Effect.as({ stops: [] }),
            ),
        }),
      );
      yield* Context.get(
        secondContext,
        PullRequestReviewGuideService.PullRequestReviewGuideService,
      ).generate(reference);
      assert.strictEqual(yield* Deferred.await(second), "codex");
    }),
  );

  it.effect("refuses a guide requested from a thread that cannot be found", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const generated = yield* Ref.make(0);
      const context = yield* Layer.build(
        makeLayer({
          ...repositories,
          stored: yield* Deferred.make<void>(),
          serverSettings: {
            defaultModelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-6-astra",
            },
          },
          generate: () =>
            Ref.update(generated, (count) => count + 1).pipe(Effect.as({ stops: [] })),
        }),
      );
      const service = Context.get(
        context,
        PullRequestReviewGuideService.PullRequestReviewGuideService,
      );
      const failure = yield* Effect.flip(
        service.generate({ ...reference, threadId: ThreadId.make("thread:deleted") }),
      );
      assert.match(failure.message, /thread/i);
      assert.strictEqual(yield* Ref.get(generated), 0);
    }),
  );

  it.effect("refuses a guide before checking anything out when worktreeProvider is off", () =>
    Effect.gen(function* () {
      const worktreeProvider = "off";
      const repositories = yield* makeRepositories;
      const generated = yield* Ref.make(0);
      const context = yield* Layer.build(
        makeLayer({
          ...repositories,
          stored: yield* Deferred.make<void>(),
          serverSettings: { worktreeProvider },
          generate: () =>
            Ref.update(generated, (count) => count + 1).pipe(Effect.as({ stops: [] })),
        }),
      );
      const service = Context.get(
        context,
        PullRequestReviewGuideService.PullRequestReviewGuideService,
      );
      const failure = yield* Effect.flip(service.generate(reference));
      assert.include(failure.message, `\`worktreeProvider\` server setting (${worktreeProvider})`);
      assert.include(failure.message, "temporary checkout");
      assert.notInclude(failure.message, "need a Weave worktree");
      assert.strictEqual(yield* Ref.get(generated), 0);
      const worktrees = yield* git(repositories.workspace, ["worktree", "list", "--porcelain"]);
      assert.strictEqual(worktrees.match(/^worktree /gm)?.length, 1);
    }),
  );

  it.effect.each([
    { worktreeProvider: "weave", inWorktreesDir: true },
    { worktreeProvider: "xwing", inWorktreesDir: false },
  ] as const)(
    "reads the change from a scratch checkout removed afterwards under worktreeProvider $worktreeProvider",
    ({ worktreeProvider, inWorktreesDir }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const repositories = yield* makeRepositories;
        const checkout = yield* Deferred.make<string>();
        const stored = yield* Deferred.make<void>();
        const context = yield* Layer.build(
          makeLayer({
            ...repositories,
            stored,
            serverSettings: { worktreeProvider },
            generate: (input) =>
              Deferred.succeed(checkout, input.cwd).pipe(Effect.as({ stops: [] })),
          }),
        );
        yield* Context.get(
          context,
          PullRequestReviewGuideService.PullRequestReviewGuideService,
        ).generate(reference);
        const cwd = yield* Deferred.await(checkout);
        yield* Deferred.await(stored);
        // Weave worktrees live in `<base>/worktrees`; Xwing machines keep that folder free of them.
        const scratch = cwd.slice(0, cwd.lastIndexOf("/"));
        const parent = scratch.slice(0, scratch.lastIndexOf("/"));
        assert.strictEqual(parent.endsWith("/worktrees"), inWorktreesDir);
        assert.isFalse(yield* fs.exists(scratch));
        const worktrees = yield* git(repositories.workspace, ["worktree", "list", "--porcelain"]);
        assert.strictEqual(worktrees.match(/^worktree /gm)?.length, 1);
      }),
  );

  it.effect("measures only the PR change using the renamed verified remote's fetch URL", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const fork = `${repositories.root}/fork`;
      yield* git(repositories.root, ["clone", "--quiet", repositories.remote, fork]);
      yield* git(fork, ["branch", "stack-base", "main~1"]);
      // The cached identity still names origin, which now belongs to the stale fork.
      yield* git(repositories.workspace, ["remote", "rename", "origin", "upstream"]);
      yield* git(repositories.workspace, ["remote", "add", "origin", fork]);
      yield* git(repositories.workspace, [
        "config",
        `url.${repositories.remote}.insteadOf`,
        "review-upstream:",
      ]);
      yield* git(repositories.workspace, ["remote", "set-url", "upstream", "review-upstream:"]);
      const changed = yield* Deferred.make<string>();
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const stored = yield* Deferred.make<void>();
      const context = yield* Layer.build(
        makeLayer({
          ...repositories,
          stored,
          generate: (input) =>
            !("baseCommit" in input)
              ? Effect.die("Expected a PR guide")
              : git(input.cwd, ["diff", "--name-only", `${input.baseCommit}...HEAD`]).pipe(
                  Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
                  Effect.orDie,
                  Effect.flatMap((names) => Deferred.succeed(changed, names)),
                  Effect.as({ stops: [] }),
                ),
        }),
      );
      const service = Context.get(
        context,
        PullRequestReviewGuideService.PullRequestReviewGuideService,
      );
      yield* service.generate(reference);
      assert.strictEqual(yield* Deferred.await(changed), "feature.txt");
      yield* Deferred.await(stored);
      const result = yield* service.get(reference);
      assert.strictEqual(result.guide?.headSha, repositories.headSha);
      assert.deepStrictEqual(result.guide?.stops[0]?.files, [{ path: "feature.txt" }]);
    }),
  );

  it.effect("keeps excerpts despite the checkout's diff driver and a failing hook", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(
        `${repositories.workspace}/.git/info/attributes`,
        "feature.txt diff=blank\n",
      );
      yield* git(repositories.workspace, ["config", "diff.blank.textconv", "true"]);
      const hook = `${repositories.workspace}/.git/hooks/post-checkout`;
      yield* fs.writeFileString(hook, "#!/bin/sh\nexit 1\n");
      yield* fs.chmod(hook, 0o755);
      const stored = yield* Deferred.make<void>();
      const context = yield* Layer.build(
        makeLayer({
          ...repositories,
          stored,
          generate: () =>
            Effect.succeed({
              stops: [
                {
                  title: "The feature",
                  summary: "The change.",
                  attention: null,
                  excerpts: [{ path: "feature.txt", side: "new", start: 1, end: 3, caption: "" }],
                  files: [],
                  notes: [],
                  questions: [],
                },
              ],
            }),
        }),
      );
      const service = Context.get(
        context,
        PullRequestReviewGuideService.PullRequestReviewGuideService,
      );
      const runs = yield* watchRuns;
      yield* runs.generate(service, reference);
      const result = yield* runs.settled(service, reference);
      assert.notStrictEqual(result.run?._tag, "Failed", JSON.stringify(result.run));
      assert.deepStrictEqual(result.guide?.stops[0]?.excerpts, [
        { path: "feature.txt", side: "new", start: 1, end: 3, caption: "" },
      ]);
    }),
  );

  it.effect("refuses generation when the verified remote disappeared despite a usable origin", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const fork = `${repositories.root}/fork`;
      yield* git(repositories.root, ["clone", "--quiet", repositories.remote, fork]);
      yield* git(fork, ["branch", "stack-base", repositories.lowerSha]);
      yield* git(repositories.workspace, ["remote", "set-url", "origin", fork]);
      const started = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
      const stored = yield* Deferred.make<void>();
      const generated = yield* Ref.make(false);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const context = yield* Layer.build(
        makeLayer({
          ...repositories,
          stored,
          generate: () => Ref.set(generated, true).pipe(Effect.as({ stops: [] })),
        }).pipe(
          Layer.provide(
            Layer.succeed(GitVcsDriver.GitVcsDriver, {
              ...driver,
              execute: (call) =>
                Effect.withFiber((fiber) =>
                  Deferred.succeed(started, fiber).pipe(Effect.andThen(driver.execute(call))),
                ),
            }),
          ),
        ),
      );
      const service = Context.get(
        context,
        PullRequestReviewGuideService.PullRequestReviewGuideService,
      );
      const before = yield* service.get(reference);
      yield* service.generate(reference);
      // Join the background run so its failure is visible without polling service state.
      yield* Fiber.await(yield* Deferred.await(started));
      const result = yield* service.get(reference);
      assert.strictEqual(result.run?._tag, "Failed");
      assert.include(
        result.run?._tag === "Failed" ? result.run.detail : "",
        "no longer has a remote for the pull request's repository",
      );
      assert.deepStrictEqual(result.guide, before.guide);
      assert.isFalse(yield* Deferred.isDone(stored));
      assert.isFalse(yield* Ref.get(generated));
    }),
  );

  it.effect("refuses a pull request from a repository the project is not a checkout of", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const stored = yield* Deferred.make<void>();
      const context = yield* Layer.build(
        makeLayer({
          ...repositories,
          stored,
          identity: {
            ...ACME_APP,
            canonicalKey: "github.com/acme/other",
            displayName: "acme/other",
            name: "other",
          },
          generate: () =>
            Effect.die("a guide must not be written from another repository's checkout"),
        }),
      );
      const service = Context.get(
        context,
        PullRequestReviewGuideService.PullRequestReviewGuideService,
      );
      const result = yield* Effect.flip(service.generate(reference));
      assert.include(result.message, "in another repository");
    }),
  );

  it.effect("says that every profile reads a guide only once there is a second one", () =>
    Effect.gen(function* () {
      const repositories = yield* makeRepositories;
      const sql = yield* SqlClient.SqlClient;
      const context = yield* Layer.build(
        makeLayer({
          ...repositories,
          stored: yield* Deferred.make<void>(),
          generate: () => Effect.succeed({ stops: [] }),
        }),
      );
      const service = Context.get(
        context,
        PullRequestReviewGuideService.PullRequestReviewGuideService,
      );
      assert.notProperty(yield* service.get(reference), "readByEveryProfile");
      yield* Effect.acquireUseRelease(
        sql`INSERT INTO profiles VALUES ('work', 'Work', 's', 'c', 0, 1, 'x', 'x'),
          ('personal', 'Personal', 's', 'c', 1, 0, 'x', 'x')`,
        () =>
          Effect.gen(function* () {
            assert.isTrue((yield* service.get(reference)).readByEveryProfile);
            assert.isTrue((yield* service.generate(reference)).readByEveryProfile);
          }),
        // The tests here share one database.
        () => sql`DELETE FROM profiles`.pipe(Effect.orDie),
      );
    }),
  );
});

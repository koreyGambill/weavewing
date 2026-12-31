import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";

import {
  type ThreadId,
  PullRequestOperationError,
  type PullRequestDetail,
  type DiffReviewGuide,
  type GenerateDiffReviewGuideInput,
  type ModelSelection,
  type PullRequestGenerateReviewGuideInput,
  type PullRequestRef,
  type PullRequestReviewGuide,
  type PullRequestReviewGuideResult,
  type PullRequestReviewGuideRun,
  type PullRequestStack,
  ProjectId,
  type RepositoryIdentity,
  type ThreadPullRequestKey,
} from "@weave/contracts";
import type { ReviewGuideStackLayer } from "@weave/provider-core/server/textGeneration";
import { resolveProjectSettings } from "@weave/shared/projectSettings";
import { settingsForThread } from "@weave/shared/serverSettings";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as PullRequestReviewGuides from "../persistence/PullRequestReviewGuides.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { readWorktreeProvider } from "../git/worktreeProvider.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { REVIEW_DIFF_ARGS, REVIEW_DIFF_PATCH_MAX_OUTPUT_BYTES } from "../vcs/GitVcsDriverCore.ts";
import * as PullRequestService from "./PullRequestService.ts";
import { pullRequestSyncKey } from "./pullRequestSyncKey.ts";
import { reviewGuideInputFromPullRequest } from "./pullRequestReviewGuideInput.ts";
import { normalizeReviewGuide, parseReviewGuideChange } from "./pullRequestReviewGuideNormalize.ts";

const COMMIT_HASH_PATTERN = /^[0-9a-f]{7,64}$/;

export class PullRequestReviewGuideService extends Context.Service<
  PullRequestReviewGuideService,
  {
    readonly generateDiff: (
      input: GenerateDiffReviewGuideInput,
    ) => Effect.Effect<DiffReviewGuide, PullRequestService.PullRequestError>;
    readonly get: (
      input: PullRequestRef,
    ) => Effect.Effect<PullRequestReviewGuideResult, PullRequestService.PullRequestError>;
    readonly generate: (
      input: PullRequestGenerateReviewGuideInput,
    ) => Effect.Effect<
      PullRequestReviewGuideResult & { readonly started: boolean },
      PullRequestService.PullRequestError
    >;
  }
>()("weave/pullRequest/PullRequestReviewGuideService") {}

const keyString = (key: ThreadPullRequestKey) => `${key.host}/${key.repository}#${key.number}`;

const usableGuide = (guide: PullRequestReviewGuide | null, detail: PullRequestDetail) =>
  detail.state !== "open" && detail.changedFiles > 0 && guide?.stops.length === 0 ? null : guide;

const nowIso = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => DateTime.formatIso(DateTime.makeUnsafe(millis))),
);

const make = Effect.gen(function* () {
  const pullRequests = yield* PullRequestService.PullRequestService;
  const guides = yield* PullRequestReviewGuides.PullRequestReviewGuideRepository;
  const projects = yield* ProjectService.ProjectService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const threads = yield* ProjectionStore.ProjectionStoreV2;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const serviceScope = yield* Effect.scope;
  const runs = yield* Ref.make<ReadonlyMap<string, PullRequestReviewGuideRun>>(new Map());
  let runCounter = 0;
  // Serialize claims and guide writes so a newer claim cannot steal ownership between checking and storing.
  const ownership = yield* Semaphore.make(1);

  const keyFor = Effect.fn("PullRequestReviewGuideService.keyFor")(function* (
    input: PullRequestRef,
  ) {
    const project = Option.getOrUndefined(
      yield* projects.getShell(input.projectId).pipe(Effect.orElseSucceed(() => Option.none())),
    );
    const key = pullRequestSyncKey(input, project?.repositoryIdentity ?? undefined);
    if (key === null || project === undefined) {
      return yield* new PullRequestOperationError({
        operation: "reviewGuide",
        detail: "Could not identify this pull request's host.",
      });
    }
    return { key, workspaceRoot: project.workspaceRoot, identity: project.repositoryIdentity };
  });

  const requireOwnRepository = Effect.fn("PullRequestReviewGuideService.requireOwnRepository")(
    function* (key: ThreadPullRequestKey, identity: RepositoryIdentity | null | undefined) {
      const own =
        identity == null
          ? null
          : pullRequestSyncKey(
              {
                projectId: ProjectId.make("own"),
                number: key.number,
                repository: sourceControlDefinitions.repositorySelector(identity) ?? "",
              },
              identity,
            );
      if (
        identity == null ||
        own === null ||
        own.host !== key.host ||
        own.repository !== key.repository
      ) {
        return yield* new PullRequestOperationError({
          operation: "generateReviewGuide",
          detail:
            "Guides are written from this project's checkout, and this pull request is in another repository. Write it from a project that is a checkout of that repository.",
        });
      }
      return identity.locator;
    },
  );

  const readStored = (key: ThreadPullRequestKey) =>
    guides.get(key).pipe(
      Effect.mapError(
        (cause) =>
          new PullRequestOperationError({
            operation: "reviewGuide",
            detail: "Could not read the stored review guide.",
            cause,
          }),
      ),
      Effect.map(Option.getOrNull),
    );

  /** Said only once there is a second profile, since before that nobody has heard of any. */
  const readers = guides.hasProfiles.pipe(
    Effect.orElseSucceed(() => false),
    Effect.map((shared) => (shared ? { readByEveryProfile: true as const } : {})),
  );

  const get: PullRequestReviewGuideService["Service"]["get"] = Effect.fn(
    "PullRequestReviewGuideService.get",
  )(function* (input) {
    const { key } = yield* keyFor(input);
    const [guide, detail, current] = yield* Effect.all(
      [readStored(key), pullRequests.detail(input), Ref.get(runs)],
      { concurrency: "unbounded" },
    );
    return {
      guide: usableGuide(guide, detail),
      run: current.get(keyString(key)) ?? null,
      currentHeadSha: detail.headSha ?? null,
      ...(yield* readers),
    };
  });

  const checkoutHead = Effect.fn("PullRequestReviewGuideService.checkoutHead")(function* (
    workspaceRoot: string,
    locator: RepositoryIdentity["locator"],
    detail: PullRequestDetail,
    headSha: string,
    stack: PullRequestStack | null,
    runId: string,
  ) {
    // Identity names can be stale; match effective fetch URLs, including insteadOf rewrites.
    const names = yield* git
      .execute({
        operation: "PullRequestReviewGuideService.listRemotes",
        cwd: workspaceRoot,
        args: ["remote"],
      })
      .pipe(Effect.map((result) => result.stdout.split("\n").filter((name) => name.length > 0)));
    const remote = yield* Effect.findFirst(
      [locator.remoteName, ...names.filter((name) => name !== locator.remoteName)],
      (name) =>
        git
          .execute({
            operation: "PullRequestReviewGuideService.remoteUrl",
            cwd: workspaceRoot,
            args: ["remote", "get-url", "--", name],
          })
          .pipe(
            Effect.map((result) => result.stdout.trim() === locator.remoteUrl),
            Effect.orElseSucceed(() => false),
          ),
    ).pipe(Effect.map(Option.getOrUndefined));
    if (remote === undefined) {
      return yield* new PullRequestOperationError({
        operation: "generateReviewGuide",
        detail: "This project's checkout no longer has a remote for the pull request's repository.",
      });
    }
    const fetch = (args: ReadonlyArray<string>) =>
      git.execute({
        operation: "PullRequestReviewGuideService.fetch",
        cwd: workspaceRoot,
        args: ["fetch", "--quiet", "--no-tags", "--", remote, ...args],
        timeoutMs: 5 * 60_000,
      });
    // Reject invalid branch names and refspec operators before fetching host-provided names.
    yield* git
      .execute({
        operation: "PullRequestReviewGuideService.checkBaseBranch",
        cwd: workspaceRoot,
        args: ["check-ref-format", "--branch", detail.baseBranch],
      })
      .pipe(
        Effect.filterOrFail(
          () => !detail.baseBranch.startsWith("+") && !detail.baseBranch.includes(":"),
          () =>
            new PullRequestOperationError({
              operation: "generateReviewGuide",
              detail: "The pull request's base branch name is not one git can fetch.",
            }),
        ),
      );
    // FETCH_HEAD is workspace-global; isolate this run's base from concurrent fetches.
    const baseRef = `refs/weave/review-guide/${runId}/base`;
    yield* Effect.addFinalizer(() =>
      git
        .execute({
          operation: "PullRequestReviewGuideService.dropBaseRef",
          cwd: workspaceRoot,
          args: ["update-ref", "-d", baseRef],
        })
        .pipe(Effect.ignore({ log: true })),
    );
    const fetchBase = (source: string) =>
      fetch([`+${source}:${baseRef}`]).pipe(
        Effect.andThen(git.resolveCommit({ cwd: workspaceRoot, revision: baseRef })),
      );
    const fetchHead = Effect.fn("PullRequestReviewGuideService.fetchHead")(function* (
      number: number,
      reportedSha: string,
      branch: string,
    ) {
      const sha = reportedSha.toLowerCase();
      if (!COMMIT_HASH_PATTERN.test(sha)) {
        return yield* new PullRequestOperationError({
          operation: "generateReviewGuide",
          detail: `The host reported a head for #${number} that is not a commit hash.`,
        });
      }
      // rev-parse prefers same-named branches/tags over short hashes.
      const resolveHead = git.resolveCommit({ cwd: workspaceRoot, revision: sha }).pipe(
        Effect.filterOrFail(
          ({ commitSha }) => commitSha.startsWith(sha),
          ({ commitSha }) =>
            new PullRequestOperationError({
              operation: "generateReviewGuide",
              detail: `${sha} names ${commitSha} here, a branch or tag rather than the commit.`,
            }),
        ),
      );
      const fetchAndResolve = (ref: string) => fetch([ref]).pipe(Effect.andThen(resolveHead));
      const headRef = sourceControlDefinitions.get(detail.provider).changeRequestHeadRef?.(number);
      const branchRef = `refs/heads/${branch}`;
      const checkBranch = git.execute({
        operation: "PullRequestReviewGuideService.checkHeadBranch",
        cwd: workspaceRoot,
        args: ["check-ref-format", branchRef],
      });
      const sources = [
        { source: "local objects", head: resolveHead },
        ...(sha.length === 40 || sha.length === 64
          ? [{ source: "the commit", head: fetchAndResolve(sha) }]
          : []),
        {
          source: `branch ${branch}`,
          head: checkBranch.pipe(Effect.andThen(fetchAndResolve(branchRef))),
        },
        ...(headRef === undefined ? [] : [{ source: headRef, head: fetchAndResolve(headRef) }]),
      ];
      const failures: Array<string> = [];
      for (const { source, head } of sources) {
        const result = yield* Effect.result(head);
        if (Result.isSuccess(result)) return result.success;
        failures.push(`${source}: ${result.failure.detail}`);
      }
      return yield* new PullRequestOperationError({
        operation: "generateReviewGuide",
        detail: `Could not find head ${sha} of #${number}. ${failures.join(" ")}`,
      });
    });
    const resolvedHead = yield* fetchHead(detail.number, headSha, detail.headBranch);
    const layers: ReadonlyArray<ReviewGuideStackLayer> = yield* Effect.forEach(
      stack?.layers ?? [],
      (layer) => {
        const described = { number: layer.number, title: layer.title ?? null, state: layer.state };
        if (layer.number === detail.number) return Effect.succeed({ ...described, headSha });
        const sha = layer.headSha;
        if (sha === undefined) return Effect.succeed({ ...described, headSha: null });
        return fetchHead(layer.number, sha, layer.headBranch).pipe(
          Effect.map(({ commitSha }) => ({ ...described, headSha: commitSha })),
          Effect.catch((error) =>
            Effect.logInfo("Review guide could not read a stack layer's head", {
              layer: layer.number,
              detail: error.detail,
            }).pipe(Effect.as({ ...described, headSha: null })),
          ),
        );
      },
      { concurrency: 4 },
    );
    // Under Xwing the Weave worktrees folder stays empty; the system temp folder holds the checkout.
    const weaveWorktrees = (yield* readWorktreeProvider(serverSettings)) === "weave";
    const directory = yield* fileSystem.makeTempDirectoryScoped({
      ...(weaveWorktrees ? { directory: config.worktreesDir } : {}),
      prefix: weaveWorktrees ? "review-guide-" : "weave-review-guide-",
    });
    const path = `${directory}/checkout`;
    yield* git.execute({
      operation: "PullRequestReviewGuideService.addWorktree",
      cwd: workspaceRoot,
      // Scratch checkout for reading the change: repository hooks (installs, LFS) only slow or fail it.
      args: [
        "-c",
        "core.hooksPath=/dev/null",
        "worktree",
        "add",
        "--detach",
        "--quiet",
        path,
        resolvedHead.commitSha,
      ],
      timeoutMs: 5 * 60_000,
    });
    yield* Effect.addFinalizer(() =>
      git
        .removeWorktree({ cwd: workspaceRoot, path, force: true })
        .pipe(Effect.ignore({ log: true })),
    );
    const mergeBase = (base: string) =>
      git
        .execute({
          operation: "PullRequestReviewGuideService.mergeBase",
          cwd: path,
          args: ["merge-base", base, "HEAD"],
        })
        .pipe(Effect.map((result) => result.stdout.trim()));
    // After integration the current base can already contain the PR's head.
    const recordedBase = detail.state === "open" ? undefined : detail.baseSha?.toLowerCase();
    const historicalBase =
      recordedBase !== undefined && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(recordedBase)
        ? yield* mergeBase(recordedBase).pipe(
            Effect.catch(() =>
              fetchBase(recordedBase).pipe(Effect.flatMap(({ commitSha }) => mergeBase(commitSha))),
            ),
            Effect.orElseSucceed(() => undefined),
          )
        : undefined;
    const baseCommit =
      historicalBase !== undefined && historicalBase !== resolvedHead.commitSha
        ? historicalBase
        : yield* fetchBase(`refs/heads/${detail.baseBranch}`).pipe(
            Effect.flatMap(({ commitSha }) => mergeBase(commitSha)),
          );
    if (
      detail.state !== "open" &&
      detail.changedFiles > 0 &&
      baseCommit === resolvedHead.commitSha
    ) {
      return yield* new PullRequestOperationError({
        operation: "generateReviewGuide",
        detail:
          "The pull request is already in the base branch and its original base commit is unavailable.",
      });
    }
    return { path, baseCommit, stack: layers };
  });

  const readChange = Effect.fn("PullRequestReviewGuideService.readChange")(function* (
    cwd: string,
    revision: string,
    comparison = false,
  ) {
    const diff = (args: ReadonlyArray<string>) =>
      git.execute({
        operation: "PullRequestReviewGuideService.readChange",
        cwd,
        // Override user diff prefixes so the parser can find headers.
        args: ["-c", "core.quotePath=false", ...REVIEW_DIFF_ARGS, ...args, revision, "--"],
        timeoutMs: 60_000,
        maxOutputBytes: comparison ? REVIEW_DIFF_PATCH_MAX_OUTPUT_BYTES : 64 * 1024 * 1024,
      });
    const [names, diffPatch] = yield* Effect.all(
      [diff(["--name-only", "-z"]), diff([comparison ? "--unified=3" : "--unified=0"])],
      { concurrency: "unbounded" },
    );
    return {
      change: parseReviewGuideChange(names.stdout, diffPatch.stdout),
      patch: diffPatch.stdout,
      truncated: names.stdoutTruncated || diffPatch.stdoutTruncated,
    };
  });

  const settingsFor = Effect.fnUntraced(function* (threadId: ThreadId | undefined) {
    const homeProfileId = yield* threadId === undefined
      ? serverSettings.homeOfCaller
      : serverSettings.homeOfThread(threadId);
    return { homeProfileId, settings: yield* serverSettings.settingsOfHome({ homeProfileId }) };
  });

  const write = Effect.fn("PullRequestReviewGuideService.write")(function* (
    input: PullRequestRef,
    threadId: ThreadId | undefined,
    threadModel: ModelSelection | undefined,
    key: ThreadPullRequestKey,
    workspaceRoot: string,
    locator: RepositoryIdentity["locator"],
    detail: PullRequestDetail,
    headSha: string,
    runId: string,
    owns: Effect.Effect<boolean>,
  ) {
    const [activity, { settings, homeProfileId }, providers, stack] = yield* Effect.all(
      [
        pullRequests.activity(input),
        settingsFor(threadId),
        providerRegistry.getProviders,
        pullRequests.stack(input).pipe(Effect.orElseSucceed(() => null)),
      ],
      { concurrency: "unbounded" },
    );
    const projectSettings = settingsForThread(
      resolveProjectSettings(settings, input.projectId).settings,
      threadModel,
    );
    const modelSelection = ServerSettings.resolveReviewGuideModelSelection(
      projectSettings,
      providers,
      input.projectId,
    );
    const { generated, change } = yield* checkoutHead(
      workspaceRoot,
      locator,
      detail,
      headSha,
      stack,
      runId,
    ).pipe(
      Effect.flatMap((checkout) =>
        Effect.all(
          {
            generated: textGeneration.generateReviewGuide({
              ...reviewGuideInputFromPullRequest(detail, activity, checkout.baseCommit),
              cwd: checkout.path,
              modelSelection,
              homeProfileId,
              projectId: input.projectId,
              instructions: projectSettings.reviewGuideInstructions,
              stack: checkout.stack,
            }),
            change: readChange(checkout.path, `${checkout.baseCommit}...HEAD`).pipe(
              Effect.map(({ change }) => change),
            ),
          },
          { concurrency: "unbounded" },
        ),
      ),
      Effect.scoped,
    );
    const guide: PullRequestReviewGuide = {
      headSha,
      generatedAt: yield* nowIso,
      modelSelection,
      ...normalizeReviewGuide(generated, change),
    };
    yield* ownership.withPermits(1)(
      Effect.gen(function* () {
        if (yield* owns) yield* guides.put(key, guide);
      }),
    );
  });

  const failureDetail = (cause: Cause.Cause<unknown>): string => {
    const error = Cause.squash(cause);
    if (error instanceof Error && "detail" in error && typeof error.detail === "string") {
      return error.detail;
    }
    return "The review guide could not be written.";
  };

  const generate: PullRequestReviewGuideService["Service"]["generate"] = Effect.fn(
    "PullRequestReviewGuideService.generate",
  )(function* (input) {
    const { settings } = yield* settingsFor(input.threadId).pipe(
      Effect.mapError(
        (cause) =>
          new PullRequestOperationError({
            operation: "generateReviewGuide",
            detail: "Could not read the server settings.",
            cause,
          }),
      ),
    );
    if (!settings.reviewGuidesEnabled) {
      return yield* new PullRequestOperationError({
        operation: "generateReviewGuide",
        detail: "Review guides are off. Turn them on in Settings → Source Control.",
      });
    }
    // The guide's agent reads a scratch worktree of the head.
    if ((yield* readWorktreeProvider(serverSettings)) === "off") {
      return yield* new PullRequestOperationError({
        operation: "generateReviewGuide",
        detail:
          "Review guides read the pull request in a temporary checkout, which the `worktreeProvider` server setting (off) does not allow. To write a guide, choose Weave worktrees or Xwing environments in Settings → Worktrees.",
      });
    }
    // A supplied thread that cannot be read fails the request: guessing a model could send the
    // pull request to a different provider.
    const thread =
      input.threadId === undefined
        ? null
        : yield* threads.getThreadShell(input.threadId).pipe(
            Effect.mapError(
              (cause) =>
                new PullRequestOperationError({
                  operation: "generateReviewGuide",
                  detail: "Could not read the thread this guide was requested from.",
                  cause,
                }),
            ),
            Effect.filterOrFail(
              (shell): shell is NonNullable<typeof shell> => shell !== null,
              () =>
                new PullRequestOperationError({
                  operation: "generateReviewGuide",
                  detail: "The thread this guide was requested from no longer exists.",
                }),
            ),
          );
    const { key, workspaceRoot, identity } = yield* keyFor(input);
    const locator = yield* requireOwnRepository(key, identity);
    const runKey = keyString(key);
    yield* pullRequests.invalidate({ reference: input });
    const [detail, guide] = yield* Effect.all([pullRequests.detail(input), readStored(key)], {
      concurrency: "unbounded",
    });
    const stored = usableGuide(guide, detail);
    const currentHeadSha = detail.headSha ?? null;
    if (currentHeadSha === null) {
      return yield* new PullRequestOperationError({
        operation: "generateReviewGuide",
        detail: "This host did not report the pull request's head commit.",
      });
    }
    if (detail.state !== "open" && input.confirmedHistoricalHeadSha !== currentHeadSha) {
      return {
        guide: stored,
        run: (yield* Ref.get(runs)).get(runKey) ?? null,
        currentHeadSha,
        confirmHistoricalHeadSha: currentHeadSha,
        started: false,
        ...(yield* readers),
      };
    }
    const running: PullRequestReviewGuideRun = {
      _tag: "Running",
      headSha: currentHeadSha,
      startedAt: yield* nowIso,
    };
    // Claim atomically and re-read the head so stale clicks cannot replace a newer head's run.
    const claimed = yield* ownership.withPermits(1)(
      pullRequests.detail(input).pipe(
        Effect.flatMap((latest) =>
          (latest.headSha ?? null) !== currentHeadSha || latest.state !== detail.state
            ? Effect.fail(
                new PullRequestOperationError({
                  operation: "generateReviewGuide",
                  detail: "The pull request changed while the guide was starting. Try again.",
                }),
              )
            : Ref.modify(runs, (current) => {
                const existing = current.get(runKey);
                if (existing?._tag === "Running" && existing.headSha === currentHeadSha) {
                  return [existing, current] as const;
                }
                return [running, new Map(current).set(runKey, running)] as const;
              }),
        ),
      ),
    );
    const shared = yield* readers;
    if (claimed !== running)
      return { guide: stored, run: claimed, currentHeadSha, started: false, ...shared };

    const owns = Ref.get(runs).pipe(Effect.map((current) => current.get(runKey) === running));
    const finish = (next: PullRequestReviewGuideRun | null) =>
      Ref.update(runs, (current) => {
        if (current.get(runKey) !== running) return current;
        const updated = new Map(current);
        if (next === null) updated.delete(runKey);
        else updated.set(runKey, next);
        return updated;
      });
    const runId = `${runCounter++}`;
    yield* write(
      input,
      input.threadId,
      thread?.modelSelection,
      key,
      workspaceRoot,
      locator,
      detail,
      currentHeadSha,
      runId,
      owns,
    ).pipe(
      Effect.andThen(finish(null)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? finish(null)
          : Effect.logWarning("Review guide generation failed", {
              key: runKey,
              cause: Cause.pretty(cause),
            }).pipe(
              Effect.andThen(nowIso),
              Effect.flatMap((failedAt) =>
                finish({
                  _tag: "Failed",
                  headSha: currentHeadSha,
                  failedAt,
                  detail: failureDetail(cause),
                }),
              ),
            ),
      ),
      Effect.forkIn(serviceScope),
    );
    return { guide: stored, run: running, currentHeadSha, started: true, ...shared };
  });

  const generateDiff: PullRequestReviewGuideService["Service"]["generateDiff"] = Effect.fn(
    "PullRequestReviewGuideService.generateDiff",
  )(function* ({ threadId, source }) {
    const operation = "generateReviewGuide";
    const [thread, settings, providers] = yield* Effect.all([
      threads.getThreadShell(threadId),
      serverSettings.settingsOfThread(threadId),
      providerRegistry.getProviders,
    ]).pipe(
      Effect.mapError(
        (cause) =>
          new PullRequestOperationError({
            operation,
            detail: "Could not load the thread's review guide settings.",
            cause,
          }),
      ),
    );
    if (!settings.reviewGuidesEnabled) {
      return yield* new PullRequestOperationError({
        operation,
        detail: "Review guides are off. Turn them on in Settings → Source Control.",
      });
    }
    const project =
      thread === null
        ? Option.none()
        : yield* projects
            .getShell(thread.projectId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
    if (thread === null || Option.isNone(project)) {
      return yield* new PullRequestOperationError({
        operation,
        detail: "Open a thread in the repository to write a guide for its changes.",
      });
    }
    const cwd = thread.worktreePath ?? project.value.workspaceRoot;
    const captureChange = Effect.gen(function* () {
      const tooLarge = () =>
        new PullRequestOperationError({
          operation,
          detail: "The diff is too large to write a complete guide. Choose a smaller comparison.",
        });
      if (source._tag === "CommitRange") {
        const [base, head] = yield* Effect.all([
          git.resolveCommit({ cwd, revision: source.baseRef }),
          git.resolveCommit({ cwd, revision: source.headRef }),
        ]);
        const { change, patch, truncated } = yield* readChange(
          cwd,
          `${base.commitSha}..${head.commitSha}`,
          true,
        );
        if (truncated) return yield* tooLarge();
        return {
          title: `${base.commitSha.slice(0, 7)} to ${head.commitSha.slice(0, 7)}`,
          change,
          patch,
        };
      }
      const commit =
        source._tag === "Commit"
          ? yield* git.resolveCommit({ cwd, revision: source.commitSha })
          : null;
      const preview = yield* git.getReviewDiffPreview({
        cwd,
        ...(commit !== null
          ? { commitSha: commit.commitSha }
          : source._tag === "Uncommitted"
            ? { sourceKind: "working-tree" as const }
            : {
                sourceKind: "branch-range" as const,
                ...(source._tag !== "Worktree" || source.baseRef === undefined
                  ? {}
                  : { baseRef: source.baseRef }),
              }),
      });
      const diff = preview.sources[0];
      if (diff === undefined) return null;
      if (diff.truncated || diff.files === undefined) return yield* tooLarge();
      const change = parseReviewGuideChange(
        diff.files.map(({ path }) => path).join("\0"),
        diff.diff,
      );
      return { change, title: diff.commitSubject ?? diff.title, patch: diff.diff };
    });
    const captured = yield* captureChange.pipe(
      Effect.mapError((cause) =>
        cause._tag === "PullRequestOperationError"
          ? cause
          : new PullRequestOperationError({
              operation,
              detail: "Could not read the Git comparison.",
              cause,
            }),
      ),
    );
    if (captured === null || captured.change.files.length === 0) {
      return yield* new PullRequestOperationError({
        operation,
        detail: "This comparison has no changes to guide.",
      });
    }
    const projectSettings = settingsForThread(
      resolveProjectSettings(settings, thread.projectId).settings,
      thread.modelSelection,
    );
    const modelSelection = ServerSettings.resolveReviewGuideModelSelection(
      projectSettings,
      providers,
      thread.projectId,
    );
    const generated = yield* Effect.scoped(
      Effect.gen(function* () {
        const scratch = yield* fileSystem.makeTempDirectoryScoped();
        return yield* textGeneration.generateReviewGuide({
          cwd: scratch,
          title: captured.title,
          patch: captured.patch,
          modelSelection,
          homeProfileId: thread.homeProfileId,
          projectId: thread.projectId,
          instructions: projectSettings.reviewGuideInstructions,
        });
      }),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new PullRequestOperationError({
            operation,
            detail: failureDetail(Cause.fail(cause)),
            cause,
          }),
      ),
    );
    return {
      title: captured.title,
      patch: captured.patch,
      ...normalizeReviewGuide(generated, captured.change),
    };
  });

  return PullRequestReviewGuideService.of({ get, generate, generateDiff });
});

export const layer = Layer.effect(PullRequestReviewGuideService, make);

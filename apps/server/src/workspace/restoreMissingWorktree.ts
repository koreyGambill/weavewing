import { ThreadId, type ProjectId, TerminalCwdNotFoundError } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as DevelopmentEnvironmentCheckouts from "../developmentEnvironments/DevelopmentEnvironmentCheckouts.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import { scratchFolderRoot } from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { makeIsManagedWorktreePath } from "../worktreesDirectory.ts";
import {
  refuseUnlessWeaveWorktrees,
  type WorktreeProviderDisabledError,
} from "../git/worktreeProvider.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isWithinRoot } from "./KnownWorkspaces.ts";
import { withWorkspaceLease } from "./workspaceLease.ts";
import { TerminalCwdRecovery } from "../terminal/Manager.ts";

export class WorktreeRecreateError extends Schema.TaggedError<WorktreeRecreateError>()(
  "WorktreeRecreateError",
  {
    worktreePath: Schema.String,
    branch: Schema.String,
    /** The commit a detached worktree stood on, when the repository no longer has it. */
    missingCommit: Schema.optionalKey(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return this.missingCommit === undefined
      ? `Could not recreate the worktree for branch '${this.branch}' at ${this.worktreePath}.`
      : `Could not bring back ${this.worktreePath}: it stood on commit ${this.missingCommit}, which the repository no longer has. To continue on its branch, run \`git worktree add ${this.worktreePath} ${this.branch}\` in the project.`;
  }
}

class WorktreeRecreateNoBaseError extends Schema.TaggedError<WorktreeRecreateNoBaseError>()(
  "WorktreeRecreateNoBaseError",
  { worktreePath: Schema.String, branch: Schema.String },
) {
  override get message(): string {
    return `Could not recreate branch '${this.branch}' at ${this.worktreePath}: the project workspace has no commit to start it from.`;
  }
}

// `git worktree remove` skips pnpm junctions on Windows, leaving these behind without a checkout.
const LEFTOVER_WORKTREE_ENTRIES = new Set(["node_modules", ".next"]);

interface WorktreeThread {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly developmentEnvironment?:
    | {
        readonly xwingEnvironmentId: string;
        readonly repositorySource: string;
      }
    | null
    | undefined;
}

export const makeRestoreMissingWorktree = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const projects = yield* ProjectService.ProjectService;
  const isManagedWorktreePath = yield* makeIsManagedWorktreePath;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const sql = yield* SqlClient.SqlClient;
  const checkouts = yield* Effect.serviceOption(
    DevelopmentEnvironmentCheckouts.DevelopmentEnvironmentCheckouts,
  );

  // Storage cleanup prunes idle No project folders, which have no branch to restore from.
  // An empty folder, only directly inside the No project's own root, lets the thread run again.
  const recreateScratchFolder = Effect.fn("restoreMissingWorktree.recreateScratchFolder")(
    function* (thread: WorktreeThread, folder: string) {
      if (path.resolve(folder) !== folder || (yield* fileSystem.exists(folder))) return;
      const project = Option.getOrUndefined(yield* projects.getById(thread.projectId));
      if (project === undefined || path.dirname(folder) !== path.resolve(project.workspaceRoot))
        return;
      const root = scratchFolderRoot(serverConfig.baseDir, path);
      const realRoot = yield* fileSystem.realPath(root).pipe(Effect.orElseSucceed(() => root));
      if (path.dirname(folder) !== root && path.dirname(folder) !== realRoot) return;
      yield* Effect.logWarning("recreating missing scratch folder", {
        threadId: thread.id,
        folder,
      });
      yield* fileSystem.makeDirectory(folder, { recursive: true });
    },
    // Turn start reports a folder that is still missing.
    Effect.orElseSucceed(() => undefined),
  );

  // Only folders holding nothing but leftovers are cleared, never user files.
  const isLeftoverFolder = (worktreePath: string) =>
    fileSystem.exists(path.join(worktreePath, ".git")).pipe(
      Effect.flatMap((hasGit) =>
        hasGit
          ? Effect.succeed(false)
          : fileSystem.readDirectory(worktreePath).pipe(
              Effect.flatMap((entries) =>
                Effect.forEach(entries, (entry) =>
                  LEFTOVER_WORKTREE_ENTRIES.has(entry)
                    ? fileSystem
                        .stat(path.join(worktreePath, entry))
                        .pipe(Effect.map((info) => info.type === "Directory"))
                    : Effect.succeed(false),
                ),
              ),
              Effect.map((leftovers) => leftovers.every(Boolean)),
            ),
      ),
      Effect.orElseSucceed(() => false),
    );

  const resolveRecreateBase = Effect.fn("restoreMissingWorktree.resolveRecreateBase")(function* (
    cwd: string,
    remoteName: string | null,
  ) {
    // Recovery can follow an external checkout, before the status cache expires.
    yield* gitWorkflow.invalidateLocalStatus(cwd);
    const { refName: currentBranch } = yield* gitWorkflow.localStatus({ cwd });
    if (currentBranch !== null) {
      const refName = `refs/heads/${currentBranch}`;
      return { refName, baseRefName: refName };
    }
    const remoteHead = `refs/remotes/${remoteName}/HEAD`;
    if (remoteName !== null && (yield* gitWorkflow.hasCommit({ cwd, refName: remoteHead }))) {
      const { commitSha } = yield* gitWorkflow.resolveRemoteTrackingCommit({
        cwd,
        refName: "HEAD",
        fallbackRemoteName: remoteName,
      });
      // Start from the commit so the thread branch does not track the default branch.
      return { refName: commitSha, baseRefName: remoteHead };
    }
    if (yield* gitWorkflow.hasCommit({ cwd, refName: "HEAD" })) {
      return { refName: "HEAD", baseRefName: undefined };
    }
    return null;
  });

  const recreateMissingWorktree = Effect.fn("restoreMissingWorktree.recreate")(function* (input: {
    readonly cwd: string;
    readonly worktreePath: string;
    readonly branch: string;
    readonly detachedAt: string | null;
  }) {
    const { cwd, worktreePath, branch, detachedAt } = input;
    yield* gitWorkflow.pruneWorktrees({ cwd });
    if (detachedAt !== null) {
      if (!(yield* gitWorkflow.hasCommit({ cwd, refName: detachedAt })))
        return yield* new WorktreeRecreateError({
          worktreePath,
          branch,
          missingCommit: detachedAt,
          cause: new Error("The recorded commit is gone."),
        });
      yield* gitWorkflow.createWorktree({ cwd, refName: detachedAt, path: worktreePath });
      // Used once: later deletions by hand say nothing about the commit.
      yield* sql`UPDATE storage_cleanup_removals SET detached = 0 WHERE path = ${worktreePath}`;
      return;
    }
    const localBranchNames = yield* gitWorkflow.listLocalBranchNames(cwd);
    if (localBranchNames.includes(branch)) {
      yield* gitWorkflow.createWorktree({ cwd, refName: branch, path: worktreePath });
      return;
    }
    const remoteName = yield* gitWorkflow
      .resolvePrimaryRemoteName(cwd)
      .pipe(Effect.orElseSucceed(() => null));
    // Push keeps the tracking ref current, so recovery reads it without fetching.
    const pushedRef = remoteName === null ? null : `refs/remotes/${remoteName}/${branch}`;
    if (pushedRef !== null && (yield* gitWorkflow.hasCommit({ cwd, refName: pushedRef }))) {
      yield* gitWorkflow.createWorktree({
        cwd,
        refName: pushedRef,
        newRefName: branch,
        path: worktreePath,
      });
      return;
    }
    const base = yield* resolveRecreateBase(cwd, remoteName);
    if (base === null) {
      return yield* new WorktreeRecreateNoBaseError({ worktreePath, branch });
    }
    yield* gitWorkflow.createWorktree({
      cwd,
      refName: base.refName,
      newRefName: branch,
      ...(base.baseRefName === undefined ? {} : { baseRefName: base.baseRefName }),
      path: worktreePath,
    });
  });

  // Xwing owns a bound thread's checkout, so only Xwing brings it back, under every provider setting.
  const recoverEnvironmentCheckout = Effect.fn("restoreMissingWorktree.recoverEnvironmentCheckout")(
    function* (
      thread: WorktreeThread,
      worktreePath: string,
      environment: NonNullable<WorktreeThread["developmentEnvironment"]>,
    ) {
      if (Option.isNone(checkouts)) return;
      if (yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => true))) return;
      const project = yield* projects.getById(thread.projectId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
      if (project === undefined) return;
      yield* Effect.logWarning("recovering a missing Xwing checkout", {
        threadId: thread.id,
        worktreePath,
        xwingEnvironmentId: environment.xwingEnvironmentId,
      });
      yield* checkouts.value.recover({
        xwingEnvironmentId: environment.xwingEnvironmentId,
        repositorySource: environment.repositorySource,
        workspaceRoot: project.workspaceRoot,
        checkoutPath: worktreePath,
        branch: thread.branch,
      });
    },
  );

  return Effect.fn("restoreMissingWorktree")(function* (thread: WorktreeThread) {
    const { worktreePath, branch } = thread;
    if (worktreePath === null) return;
    if (thread.developmentEnvironment != null) {
      return yield* recoverEnvironmentCheckout(thread, worktreePath, thread.developmentEnvironment);
    }
    if (branch === null) return yield* recreateScratchFolder(thread, worktreePath);
    const exists = yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => true));
    const refused = (cause: unknown) => new WorktreeRecreateError({ worktreePath, branch, cause });
    const [deleted] = yield* sql<{ commit: string; detached: number }>`
      SELECT commit_sha AS "commit", detached FROM storage_cleanup_removals
      WHERE path = ${worktreePath} AND state != 'pending' ORDER BY removal_id DESC LIMIT 1
    `.pipe(Effect.mapError(refused));
    // What is at the path of a worktree that cleanup deleted came later, so it isn't replaced.
    if (exists && deleted !== undefined) {
      const git = fileSystem.exists(path.join(worktreePath, ".git"));
      if (!(yield* git.pipe(Effect.mapError(refused))))
        return yield* refused(new Error("Something else is in this folder now."));
    }
    const leftover = exists && (yield* isLeftoverFolder(worktreePath));
    if ((exists && !leftover) || !(yield* isManagedWorktreePath(worktreePath))) return;
    const project = yield* projects.getById(thread.projectId).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );
    if (project === undefined) return;
    yield* refuseUnlessWeaveWorktrees(serverSettings, "restoreMissingWorktree", branch);
    yield* Effect.logWarning("recreating missing worktree", {
      threadId: thread.id,
      worktreePath,
      branch,
    });
    // `git worktree add` refuses a non-empty target.
    yield* (leftover ? fileSystem.remove(worktreePath, { recursive: true }) : Effect.void).pipe(
      Effect.andThen(
        recreateMissingWorktree({
          cwd: project.workspaceRoot,
          worktreePath,
          branch,
          detachedAt: deleted?.detached === 1 ? deleted.commit : null,
        }),
      ),
      Effect.mapError((cause) =>
        cause._tag === "WorktreeRecreateNoBaseError" || cause._tag === "WorktreeRecreateError"
          ? cause
          : new WorktreeRecreateError({ worktreePath, branch, cause }),
      ),
    );
  });
});

export class ThreadWorktreeRestore extends Context.Service<
  ThreadWorktreeRestore,
  {
    readonly restore: (
      thread: WorktreeThread,
    ) => Effect.Effect<
      void,
      | WorktreeRecreateError
      | WorktreeRecreateNoBaseError
      | WorktreeProviderDisabledError
      | DevelopmentEnvironmentCheckouts.DevelopmentEnvironmentCheckoutRecoveryError
    >;
  }
>()("weave/workspace/restoreMissingWorktree/ThreadWorktreeRestore") {}

// Turn start restores under the same lease, so concurrent restores see each other's worktree.
export const layerThreadWorktreeRestore = Layer.effect(
  ThreadWorktreeRestore,
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const restore = yield* makeRestoreMissingWorktree;
    return {
      restore: Effect.fn("ThreadWorktreeRestore.restore")(function* (thread: WorktreeThread) {
        return yield* thread.worktreePath === null
          ? restore(thread)
          : withWorkspaceLease(path.resolve(thread.worktreePath), restore(thread));
      }),
    };
  }),
);

// Worktree setup uses terminals, so recovery must stay outside TerminalManager.
export const makePrepareTerminalLaunch = Effect.fn(
  "restoreMissingWorktree.makePrepareTerminalLaunch",
)(function* <LookupError>(
  getThreadShell: (threadId: ThreadId) => Effect.Effect<WorktreeThread | null, LookupError>,
) {
  const path = yield* Path.Path;
  const restoreMissingWorktree = yield* makeRestoreMissingWorktree;
  return Effect.fn("restoreMissingWorktree.prepareTerminalLaunch")(function* <
    Input extends {
      readonly threadId: string;
      readonly cwd?: string | undefined;
      readonly worktreePath?: string | null | undefined;
    },
  >(input: Input) {
    const thread = yield* getThreadShell(ThreadId.make(input.threadId)).pipe(
      Effect.orElseSucceed(() => null),
    );
    const worktreePath = thread?.worktreePath ?? null;
    if (
      thread === null ||
      worktreePath === null ||
      !isWithinRoot(path, path.resolve(input.cwd ?? worktreePath), worktreePath)
    ) {
      return { input, recover: TerminalCwdRecovery.defaultValue() };
    }
    const recover = (error: TerminalCwdNotFoundError) =>
      restoreMissingWorktree(thread).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("failed to recreate missing worktree", {
            threadId: thread.id,
            worktreePath,
            cause,
          }).pipe(
            // Restore errors carry fixed, client-safe messages, such as the branch that survives;
            // a long path or branch is cut to the wire limit rather than failing the error itself.
            Effect.andThen(
              Effect.fail(
                new TerminalCwdNotFoundError({
                  cwd: error.cwd,
                  restoreFailure: cause.message.slice(0, 2_000),
                }),
              ),
            ),
          ),
        ),
      );
    // The lease must cover the worktree root, even when the terminal opens in a subdirectory.
    return { input: { ...input, worktreePath }, recover };
  });
});

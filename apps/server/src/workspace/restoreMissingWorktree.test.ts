import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { makeRestoreMissingWorktree } from "./restoreMissingWorktree.ts";

const layerTest = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "restore-worktree-" })),
  Layer.provideMerge(
    Layer.mergeAll(
      NodeServices.layer,
      NodeCrypto.layer,
      Sqlite.layerMemory,
      ServerSettings.layerTest(),
    ),
  ),
);

/** A repository whose worktree was deleted at a detached commit behind its branch. */
const deletedWorktree = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const sql = yield* SqlClient.SqlClient;
  const { worktreesDir } = yield* ServerConfig.ServerConfig;
  const repo = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "restore-repo-" }));
  const command = (cwd: string, args: string[]) =>
    git
      .execute({ operation: "restore-test", cwd, args })
      .pipe(Effect.map(({ stdout }) => stdout.trim()));
  yield* command(repo, ["init", "-b", "main"]);
  yield* command(repo, ["config", "user.email", "restore@example.test"]);
  yield* command(repo, ["config", "user.name", "Restore test"]);
  yield* command(repo, ["commit", "--allow-empty", "-m", "first"]);
  const commit = yield* command(repo, ["rev-parse", "HEAD"]);
  yield* command(repo, ["commit", "--allow-empty", "-m", "second"]);
  yield* command(repo, ["branch", "feature"]);
  const worktree = `${worktreesDir}/repo/feature`;
  yield* sql`
    INSERT INTO storage_cleanup_removals (removed_at, state, path, aside_path, project_path,
      thread_id, thread_title, branch, commit_sha, detached, bytes, reason, git_directory)
    VALUES ('2026-12-01T00:00:00.000Z', 'completed', ${worktree}, '', ${repo}, 'thread-1',
      'Thread', 'feature', ${commit}, 1, 0, 'Merged', '')
  `;
  const restore = yield* makeRestoreMissingWorktree.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(ProjectService.ProjectService)({
          getById: () => Effect.succeedSome({ workspaceRoot: repo } as never),
        }),
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          pruneWorktrees: git.pruneWorktrees,
          createWorktree: git.createWorktree,
          hasCommit: (input: { cwd: string; refName: string }) =>
            git
              .execute({
                operation: "restore-test",
                cwd: input.cwd,
                args: ["cat-file", "-e", `${input.refName}^{commit}`],
                allowNonZeroExit: true,
              })
              .pipe(Effect.map(({ exitCode }) => exitCode === 0)),
          listLocalBranchNames: git.listLocalBranchNames,
        } as never),
      ),
    ),
  );
  const thread = {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    worktreePath: worktree,
    branch: "feature",
  };
  return { fs, sql, repo, commit, worktree, command, restore: restore(thread) };
});

describe("a worktree that cleanup deleted", () => {
  it.live("comes back once at its detached commit, and later on its branch", () =>
    Effect.gen(function* () {
      const { repo, commit, worktree, command, restore } = yield* deletedWorktree;
      yield* restore;
      expect(yield* command(worktree, ["rev-parse", "HEAD"])).toBe(commit);
      expect(yield* command(worktree, ["branch", "--show-current"])).toBe("");
      yield* command(repo, ["worktree", "remove", worktree]);
      yield* restore;
      expect(yield* command(worktree, ["branch", "--show-current"])).toBe("feature");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("names a recorded commit that is gone instead of taking the branch", () =>
    Effect.gen(function* () {
      const { fs, sql, worktree, restore } = yield* deletedWorktree;
      const gone = "0123456789abcdef0123456789abcdef01234567";
      yield* sql`UPDATE storage_cleanup_removals SET commit_sha = ${gone}`;
      const error = yield* Effect.flip(restore);
      expect(error.message).toContain(gone);
      expect(yield* fs.exists(worktree)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("doesn't replace a folder that is at its path by now", () =>
    Effect.gen(function* () {
      const { fs, worktree, restore } = yield* deletedWorktree;
      const file = `${worktree}/node_modules/mine.txt`;
      yield* fs.makeDirectory(`${worktree}/node_modules`, { recursive: true });
      yield* fs.writeFileString(file, "mine\n");
      expect(yield* Effect.flip(restore)).toMatchObject({ _tag: "WorktreeRecreateError" });
      expect(yield* fs.readFileString(file)).toBe("mine\n");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

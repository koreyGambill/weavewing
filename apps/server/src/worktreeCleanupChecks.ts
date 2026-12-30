import { GitCommandError } from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ProcessRunner from "./processRunner.ts";
import type * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import { WORKTREE_MARKER_FILE } from "./vcs/worktreeRemoval.ts";

const MAX_REFLOG_COMMITS = 500;

/** Reads Git in one worktree. A failed, cut or undecodable answer is an error, never "nothing found". */
const makeReader = (git: Pick<GitVcsDriver.GitVcsDriver["Service"], "execute">, cwd: string) => {
  const fail = (args: ReadonlyArray<string>, detail: string) =>
    new GitCommandError({
      operation: "StorageCleanup.worktreeWork",
      command: `git ${args[0]}`,
      cwd,
      detail,
    });
  const run = Effect.fnUntraced(function* (
    args: ReadonlyArray<string>,
    options: { readonly stdin?: string; readonly allowedExitCode?: number } = {},
  ) {
    const result = yield* git.execute({
      operation: "StorageCleanup.worktreeWork",
      cwd,
      args,
      // Replacement objects can make unmerged work look merged.
      env: { LC_ALL: "C", GIT_NO_REPLACE_OBJECTS: "1" },
      allowNonZeroExit: true,
      maxOutputBytes: 8 * 1024 * 1024,
      timeoutMs: 60_000,
      ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    });
    if (result.stdoutTruncated) return yield* fail(args, "answered with too much to check");
    if (result.exitCode !== 0 && result.exitCode !== options.allowedExitCode)
      return yield* fail(args, result.stderr.trim().split(/\r?\n/)[0] || "command failed");
    return { ok: result.exitCode === 0, stdout: result.stdout };
  });
  const lines = (args: ReadonlyArray<string>, stdin?: string) =>
    run(args, stdin === undefined ? {} : { stdin }).pipe(
      Effect.map(({ stdout }) => stdout.split("\n").filter(Boolean)),
    );
  return { run, lines };
};
type Reader = ReturnType<typeof makeReader>;

const readDirectoryOf = (reader: Reader) =>
  reader
    .run(["rev-parse", "--absolute-git-dir"])
    .pipe(Effect.map(({ stdout }) => stdout.replace(/\r?\n$/, "")));

/** The folder that the repository itself has on record for a worktree's private Git directory. */
export const registeredWorktree = Effect.fn("worktreeCleanupChecks.registeredWorktree")(function* (
  gitDirectory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const recorded = yield* fs.readFileString(path.join(gitDirectory, "gitdir"));
  return path.dirname(path.resolve(gitDirectory, recorded.trim()));
});

export const readGitDirectory = (
  git: Pick<GitVcsDriver.GitVcsDriver["Service"], "execute">,
  cwd: string,
) => readDirectoryOf(makeReader(git, cwd));

export const gitCommonDirectory = Effect.fn("worktreeCleanupChecks.gitCommonDirectory")(function* (
  git: Pick<GitVcsDriver.GitVcsDriver["Service"], "execute">,
  cwd: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const { stdout } = yield* makeReader(git, cwd).run([
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  return yield* fs.realPath(stdout.replace(/\r?\n$/, ""));
});

/** Whether this server's home created the worktree. Only the marker written then can tell. */
export const createdByHome = Effect.fn("worktreeCleanupChecks.createdByHome")(function* (
  git: Pick<GitVcsDriver.GitVcsDriver["Service"], "execute">,
  cwd: string,
  home: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const marker = path.join(yield* readDirectoryOf(makeReader(git, cwd)), WORKTREE_MARKER_FILE);
  return (yield* fs.exists(marker)) && (yield* fs.readFileString(marker)).trim() === home;
});

/** Whether merging the commit into the default branch would change nothing there. */
const isMerged = Effect.fn("worktreeCleanupChecks.isMerged")(function* (
  reader: Reader,
  commit: string,
  base: string,
) {
  const exits = { allowedExitCode: 1 };
  if ((yield* reader.run(["merge-base", "--is-ancestor", commit, base], exits)).ok) return true;
  // A driver such as `merge=ours` can drop the branch's changes and call that a merge.
  if ((yield* reader.run(["config", "--get-regexp", "^merge\\..*\\.driver$"], exits)).ok)
    return false;
  const fork = yield* reader.run(["merge-base", base, commit], exits);
  if (!fork.ok) return false;
  const tree = (revision: string) =>
    reader
      .run(["rev-parse", "--verify", `${revision}^{tree}`])
      .pipe(Effect.map(({ stdout }) => stdout.trim()));
  // Commits that cancel each other out merge without a trace, but were never merged.
  if ((yield* tree(commit)) === (yield* tree(fork.stdout.trim()))) return false;
  const merged = yield* reader.run(
    ["-c", "merge.renormalize=false", "merge-tree", "--write-tree", "--no-messages", base, commit],
    exits,
  );
  return merged.ok && merged.stdout.trim() === (yield* tree(base));
});

export interface WorktreeWork {
  readonly head: string;
  readonly detached: boolean;
  readonly branchCommit: string;
  /** The worktree's private directory in its repository. */
  readonly gitDirectory: string;
  /** What stops its work from counting as merged, or null when all of it is. */
  readonly keep: string | null;
}

/** Decides whether all commits a worktree holds are in the default branch, without changing anything. */
export const inspectWorktreeWork = Effect.fn("worktreeCleanupChecks.inspectWorktreeWork")(
  function* (input: {
    readonly git: Pick<GitVcsDriver.GitVcsDriver["Service"], "execute">;
    readonly worktreePath: string;
    readonly branch: string;
    readonly baseRef: string;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const reader = makeReader(input.git, input.worktreePath);
    const commitOf = (revision: string) =>
      reader
        .run(["rev-parse", "--verify", "--quiet", `${revision}^{commit}`], { allowedExitCode: 1 })
        .pipe(Effect.map(({ ok, stdout }) => (ok ? stdout.trim() : null)));
    const head = yield* commitOf("HEAD");
    const branchCommit = yield* commitOf(`refs/heads/${input.branch}`);
    const directory = yield* readDirectoryOf(reader);
    const attached = yield* reader.run(["symbolic-ref", "--quiet", "HEAD"], { allowedExitCode: 1 });
    const result = (keep: string | null): WorktreeWork => ({
      detached: !attached.ok,
      head: head ?? "",
      branchCommit: branchCommit ?? "",
      gitDirectory: directory,
      keep,
    });
    if (head === null) return result("has no commit checked out");
    if (branchCommit === null) return result(`branch ${input.branch} no longer exists`);
    for (const [entry, reason] of [
      ["locked", "worktree is locked"],
      ["modules", "has submodules"],
      ["rebase-merge", "a rebase is in progress"],
      ["rebase-apply", "a rebase is in progress"],
      ["MERGE_HEAD", "a merge is in progress"],
      ["CHERRY_PICK_HEAD", "a cherry-pick is in progress"],
      ["REVERT_HEAD", "a revert is in progress"],
      ["BISECT_LOG", "a bisect is in progress"],
    ] as const) {
      if (yield* fs.exists(path.join(directory, entry))) return result(reason);
    }
    // Git deletes these refs and HEAD's reflog with the worktree, so nothing else may depend on them.
    const privateRefs = yield* reader.lines([
      "for-each-ref",
      "--count=1",
      "--format=%(refname)",
      "refs/worktree",
      "refs/bisect",
      "refs/rewritten",
    ]);
    if (privateRefs.length > 0) return result(`has a private ref (${privateRefs[0]})`);
    const reflog = (ref: string) => reader.lines(["log", "-g", "--format=%H", ref, "--"]);
    const kept = new Set(yield* reflog(`refs/heads/${input.branch}`));
    const held = [...new Set([head, ...(yield* reflog("HEAD"))])].filter((id) => !kept.has(id));
    if (held.length > MAX_REFLOG_COMMITS) return result("history is too long to check");
    if (held.length > 0 || head !== branchCommit) {
      const lost = yield* reader.lines([
        "rev-list",
        "--max-count=1",
        head,
        ...held,
        "--not",
        "--branches",
        "--tags",
        "--remotes",
      ]);
      if (lost.length > 0)
        return result(`holds a commit that no branch has (${lost[0]!.slice(0, 12)})`);
    }
    const base = yield* commitOf(input.baseRef);
    const baseName = input.baseRef.replace(/^refs\/remotes\//, "");
    if (base === null) return result(`${baseName} is unavailable`);
    for (const [commit, name] of [
      [head, "checked-out commit"],
      [branchCommit, "branch"],
    ] as const) {
      if (commit === branchCommit && name !== "branch") continue;
      if (!(yield* isMerged(reader, commit, base)))
        return result(`${name} isn't merged into ${baseName}`);
    }
    return result(null);
  },
);

/**
 * Whether any program works inside the folder or has a file there open. On Windows this answers
 * false: cleanup renames the folder first, which Windows refuses while a program uses anything in it.
 */
export const processWorksInside = Effect.fn("worktreeCleanupChecks.processWorksInside")(function* (
  inside: (target: string) => boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  if (platform === "win32") return false;
  let used: ReadonlyArray<string>;
  if (platform === "linux") {
    const ids = (yield* fs.readDirectory("/proc")).filter((name) => /^\d+$/.test(name));
    // Processes come and go, and those of other users can't be read.
    const read = (link: string) => fs.readLink(link).pipe(Effect.orElseSucceed(() => ""));
    used = (yield* Effect.forEach(
      ids,
      Effect.fnUntraced(function* (id) {
        const files = yield* fs
          .readDirectory(`/proc/${id}/fd`)
          .pipe(Effect.orElseSucceed((): string[] => []));
        return yield* Effect.forEach(
          [`/proc/${id}/cwd`, ...files.map((file) => `/proc/${id}/fd/${file}`)],
          read,
        );
      }),
      { concurrency: 16 },
    ))
      .flat()
      .filter(Boolean);
  } else {
    const runner = yield* ProcessRunner.ProcessRunner;
    const listed = yield* runner.run({
      command: "lsof",
      args: ["-w", "-n", "-P", "-Fn0"],
      timeout: "20 seconds",
      maxOutputBytes: 32 * 1024 * 1024,
    });
    used = listed.stdout
      .split(/[\0\n]/)
      .flatMap((field) => (field.startsWith("n/") ? [field.slice(1)] : []));
  }
  // This server always runs somewhere, so an empty list means that the check didn't work.
  return used.length === 0 || used.some(inside);
});

/**
 * Whether anything is mounted in the folder, or the system's list of mounts can't tell. A bind mount
 * can have the folder's own device number.
 */
export const isMountedInside = Effect.fn("worktreeCleanupChecks.isMountedInside")(function* (
  inside: (target: string) => boolean,
) {
  const platform = yield* HostProcess.Platform;
  if (platform === "win32") return false;
  let mounted: ReadonlyArray<string>;
  if (platform === "linux") {
    const fs = yield* FileSystem.FileSystem;
    const list = yield* fs
      .readFileString("/proc/self/mountinfo")
      .pipe(Effect.orElseSucceed(() => ""));
    const unescape = (_: string, code: string) => String.fromCharCode(parseInt(code, 8));
    mounted = list
      .split("\n")
      .filter(Boolean)
      .map((line) => (line.split(" ")[4] ?? "").replace(/\\([0-7]{3})/g, unescape));
  } else {
    const runner = yield* ProcessRunner.ProcessRunner;
    const list = yield* runner
      .run({ command: "/sbin/mount", args: [], timeout: "10 seconds" })
      .pipe(
        // The runner reports a failed command as a result, not as an error.
        Effect.map(({ code, stdout }) => (code === 0 ? stdout : "")),
        Effect.orElseSucceed(() => ""),
      );
    mounted = list
      .split("\n")
      .filter(Boolean)
      .map((line) => / on (.+) \(.*\)$/.exec(line)?.[1] ?? "");
  }
  // Something is always mounted at the root, and every mount point is absolute. A list that says
  // otherwise wasn't understood.
  return (
    !mounted.includes("/") ||
    mounted.some((target) => !target.startsWith("/")) ||
    mounted.some(inside)
  );
});

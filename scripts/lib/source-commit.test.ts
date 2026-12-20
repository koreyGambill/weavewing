// @effect-diagnostics nodeBuiltinImport:off - Exercises real git archives and checkouts in temporary directories.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { resolveSourceCommit, SOURCE_COMMIT_STAMP } from "./source-commit.ts";

const repoRoot = NodePath.join(import.meta.dirname, "../..");

function git(cwd: string, ...args: ReadonlyArray<string>) {
  return NodeChildProcess.execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    { cwd, encoding: "utf8", stdio: "pipe" },
  ).trim();
}

/** A repository carrying this checkout's real stamp and attributes, with one commit. */
function makeSourceRepo() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "source-commit-"));
  const repo = NodePath.join(root, "repo");
  for (const file of [SOURCE_COMMIT_STAMP, ".gitattributes"]) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(repo, file)), { recursive: true });
    NodeFS.copyFileSync(NodePath.join(repoRoot, file), NodePath.join(repo, file));
  }
  git(repo, "init", "--quiet");
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "--no-gpg-sign", "-m", "source");
  return {
    root,
    repo,
    head: git(repo, "rev-parse", "HEAD"),
    /** Extracts `git archive <treeish>` into a new directory, as release builds do. */
    extract: (treeish: string, destination: string) => {
      NodeFS.mkdirSync(destination, { recursive: true });
      const tar = NodeChildProcess.execFileSync("git", ["archive", treeish], { cwd: repo });
      NodeChildProcess.execFileSync("tar", ["-x", "-C", destination], { input: tar });
      return destination;
    },
    [Symbol.dispose]: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

it("reads the full archived commit from a source archive without Git metadata", () => {
  using source = makeSourceRepo();
  const extracted = source.extract(source.head, NodePath.join(source.root, "archive"));

  expect(NodeFS.existsSync(NodePath.join(extracted, ".git"))).toBe(false);
  expect(resolveSourceCommit(extracted)).toBe(source.head);
});

it("prefers the archive stamp over the HEAD of a repository it was extracted into", () => {
  using source = makeSourceRepo();
  git(source.repo, "commit", "--quiet", "--no-gpg-sign", "--allow-empty", "-m", "later");
  const archived = git(source.repo, "rev-parse", "HEAD~1");
  const extracted = source.extract(archived, NodePath.join(source.repo, "nested"));

  expect(resolveSourceCommit(extracted)).toBe(archived);
});

it("reads HEAD in a direct checkout, where the stamp stays unexpanded", () => {
  using source = makeSourceRepo();

  expect(NodeFS.readFileSync(NodePath.join(source.repo, SOURCE_COMMIT_STAMP), "utf8")).toContain(
    "$Format:",
  );
  expect(resolveSourceCommit(source.repo)).toBe(source.head);
});

it("reports no commit for an unexpanded stamp outside its own checkout", () => {
  using source = makeSourceRepo();
  // A tree has no commit to substitute, so the placeholder survives like an unstamped copy.
  const outside = source.extract("HEAD^{tree}", NodePath.join(source.root, "tree-archive"));
  const nested = source.extract("HEAD^{tree}", NodePath.join(source.repo, "nested"));

  expect(resolveSourceCommit(outside)).toBeUndefined();
  expect(resolveSourceCommit(nested)).toBeUndefined();
});

it("ignores GIT_DIR and GIT_WORK_TREE inherited from the build environment", () => {
  using source = makeSourceRepo();
  const outside = source.extract("HEAD^{tree}", NodePath.join(source.root, "tree-archive"));
  vi.stubEnv("GIT_DIR", NodePath.join(source.repo, ".git"));
  vi.stubEnv("GIT_WORK_TREE", outside);

  expect(resolveSourceCommit(outside)).toBeUndefined();
});

it("reports no commit for a malformed or missing stamp, even inside a checkout", () => {
  using source = makeSourceRepo();
  const stamp = NodePath.join(source.repo, SOURCE_COMMIT_STAMP);

  for (const malformed of [source.head.slice(0, 12), `${source.head}x`, "", "unknown"]) {
    NodeFS.writeFileSync(stamp, `${malformed}\n`);
    expect(resolveSourceCommit(source.repo)).toBeUndefined();
  }
  NodeFS.rmSync(stamp);
  expect(resolveSourceCommit(source.repo)).toBeUndefined();
});

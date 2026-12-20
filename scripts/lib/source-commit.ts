// @effect-diagnostics-next-line nodeBuiltinImport:off -- Build configs resolve the commit before an Effect runtime exists.
import * as NodeChildProcess from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Build configs resolve the commit before an Effect runtime exists.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Build configs resolve the commit before an Effect runtime exists.
import * as NodePath from "node:path";

/** Relative to the repository root; `.gitattributes` marks it `export-subst`. */
export const SOURCE_COMMIT_STAMP = "scripts/lib/source-commit.txt";
const UNEXPANDED_STAMP = "$Format:%H$";
const FULL_COMMIT = /^[0-9a-f]{40}$/;

/**
 * The full commit the source at repoRoot was built from, or undefined when it cannot be proven.
 * `git archive <commit>` expands the stamp; a checkout keeps the placeholder, so only then is Git
 * asked, and only at its own top level, never a repository an archive was extracted into.
 */
export function resolveSourceCommit(repoRoot: string): string | undefined {
  let stamp: string;
  try {
    stamp = NodeFS.readFileSync(NodePath.join(repoRoot, SOURCE_COMMIT_STAMP), "utf8").trim();
  } catch {
    return undefined;
  }
  if (FULL_COMMIT.test(stamp)) return stamp;
  if (stamp !== UNEXPANDED_STAMP) return undefined;

  // Inherited GIT_DIR or GIT_WORK_TREE would point Git at a different repository.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith("GIT_")),
  );
  const git = (...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      env,
      stdio: "pipe",
    }).trim();
  try {
    const topLevel = git("rev-parse", "--show-toplevel");
    if (NodeFS.realpathSync(topLevel) !== NodeFS.realpathSync(repoRoot)) return undefined;
    const head = git("rev-parse", "--verify", "HEAD^{commit}");
    return FULL_COMMIT.test(head) ? head : undefined;
  } catch {
    return undefined;
  }
}

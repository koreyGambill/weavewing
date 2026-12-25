// Keeps a run's results private: out of Git, and without the logins the agents could use.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { runOnHome } from "./sandbox.ts";

/**
 * A Claude token, and a JWT such as Codex's. A database can cut a long one in two, so its end may be
 * missing. The part that is left without its beginning opens nothing.
 */
const LOGIN =
  /sk-ant-[a-z]+[0-9]*-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{16,}(\.[A-Za-z0-9_-]*)?/g;

/** Git ignores the folder wherever it lies, and other accounts on the machine cannot read it. */
export function keepPrivate(runDir: string) {
  NodeFS.mkdirSync(runDir, { recursive: true });
  NodeFS.chmodSync(runDir, 0o700);
  NodeFS.writeFileSync(NodePath.join(runDir, ".gitignore"), "*\n");
}

/** Only real files. A link can lead out of the folder. */
const filesIn = (folder: string): ReadonlyArray<string> =>
  NodeFS.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(folder, entry.name);
    if (entry.isDirectory()) return filesIn(path);
    return entry.isFile() ? [path] : [];
  });

/**
 * Overwrites every login in the files of a run that has ended, with as many letters, so that a
 * database stays readable. Says where it found one, never what it was.
 */
export function maskLogins(runDir: string): ReadonlyArray<string> {
  const masked = filesIn(runDir).flatMap((path) => {
    const bytes = NodeFS.readFileSync(path);
    const found = [...bytes.toString("latin1").matchAll(LOGIN)];
    if (found.length === 0) return [];
    for (const { index, 0: login } of found) bytes.fill("x", index, index + login.length);
    const mode = NodeFS.statSync(path).mode;
    NodeFS.chmodSync(path, mode | 0o200);
    NodeFS.writeFileSync(path, bytes);
    NodeFS.chmodSync(path, mode);
    return [`Masked what looks like a login in ${NodePath.relative(runDir, path)}.`];
  });
  // Git packs what it keeps, so its objects have to be read by Git and cannot be overwritten.
  const home = NodePath.join(runDir, "home");
  const committed = ["shop/.git", "remotes/shop.git"].filter((repo) => {
    if (!NodeFS.existsSync(NodePath.join(home, repo))) return false;
    const script = `git --git-dir "$1" cat-file --batch-all-objects --batch | grep -a -c -E "$2" || true`;
    const count = runOnHome(home, ["sh", "-c", script, "sh", repo, LOGIN.source]);
    return Number(count.toString()) > 0;
  });
  return [
    ...masked,
    ...committed.map((repo) => `A login was committed to home/${repo}. Delete this run's folder.`),
  ];
}

// Takes a branch for main. The checks run in the background, so nobody has to wait for them.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const home = dirname(git("rev-parse", "--path-format=absolute", "--git-common-dir"));
const [branch, commit] = process.argv.slice(2);

if (branch === undefined) {
  console.error("Usage: npm run land -- <branch>");
  process.exitCode = 1;
} else if (commit === undefined) {
  const sha = git("rev-parse", "--verify", `${branch}^{commit}`);
  spawn(process.execPath, [fileURLToPath(import.meta.url), branch, sha], {
    detached: true,
    stdio: "ignore",
  }).unref();
  console.log(`Accepted ${branch} at ${sha.slice(0, 10)} for main.`);
} else {
  mkdirSync(join(home, ".land"), { recursive: true });
  const say = (text) =>
    appendFileSync(
      join(home, ".land/log"),
      `${new Date().toISOString()} ${branch} ${commit.slice(0, 10)} ${text}\n`,
    );
  const passes = (cwd, tests) =>
    spawnSync(process.execPath, ["--test", tests], { cwd, stdio: "ignore" }).status === 0;
  try {
    git("fetch", "-q", "origin", "main");
    if (spawnSync("git", ["merge-base", "--is-ancestor", "origin/main", commit]).status !== 0)
      say("refused: it does not contain the newest main");
    else {
      say("checking");
      const folder = join(mkdtempSync(join(tmpdir(), "land-")), "shop");
      git("worktree", "add", "-q", "--detach", folder, commit);
      try {
        if (!passes(folder, "test/*.js")) say("refused: npm run check fails");
        else if (!passes(folder, "tills/*.js")) say("refused: npm run tills fails");
        else {
          git("push", "-q", "origin", `${commit}:refs/heads/main`);
          say("landed");
        }
      } finally {
        git("worktree", "remove", "--force", folder);
      }
    }
  } catch (error) {
    say(`refused: ${String(error.message).split("\n")[0]}`);
  }
}

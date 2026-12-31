// @effect-diagnostics nodeBuiltinImport:off - short synchronous git reads for check:changed.
// Remembers browser tests by the change they passed with. The long ones load nearly the whole web app,
// so by content (lib/green-tests.ts) almost any landing would run them again. Here a pass counts while
// the change itself is the same and all else that differs is already on main. Two changes that break
// only together are left to the nightly run.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { contentReader } from "./green-tests.ts";

/** Set by the gate: the test files, or folders ending in "/", that failed in main's last nightly run, as JSON. */
export const RED_ON_MAIN = "CHECK_CHANGED_RED_ON_MAIN";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const WEB_BROWSER_TEST = /^apps\/web\/src\/.*\.browser\.test\.tsx?$/;
// What sets up every browser test, and this rule itself. The lockfile also pins Chromium, through
// Playwright's version. A landing that changes one of these ends every pass, so of scripts/lib it
// names only the files that the Vite configs import.
export const SETUP = [
  "apps/web/package.json",
  "apps/web/test",
  "apps/web/tsconfig.json",
  "apps/web/vite",
  "apps/web/vite.config.ts",
  "infra/task-cache/src",
  "package.json",
  "patches",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "scripts/lib/browser-passes.ts",
  "scripts/lib/cached-tests.ts",
  "scripts/lib/green-tests.ts",
  "scripts/lib/public-config.ts",
  "scripts/lib/tagged-source-version.ts",
  "scripts/lib/third-party-licenses.ts",
  "vite-test.config.ts",
  "vite.config.ts",
];

interface BrowserPass {
  readonly test: string;
  readonly branch: string;
  readonly base: string;
  /** Milliseconds since 1970. */
  readonly passedAt: number;
}

interface Change {
  readonly store: string;
  readonly environment: string;
  readonly root: string;
  /** The merge base with main, and every file that differs from it. */
  readonly base: string;
  readonly files: ReadonlyArray<string>;
  readonly now: number;
}

const digest = (value: unknown) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);

const run = (root: string, args: ReadonlyArray<string>) =>
  NodeChildProcess.spawnSync("git", ["-C", root, "-c", "core.quotePath=false", ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    // A git hook exports GIT_DIR, which would point these reads at another repository.
    env: Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
    ),
  });
const git = (root: string, ...args: ReadonlyArray<string>) => {
  const { status, stdout, stderr } = run(root, args);
  if (status !== 0) throw new Error(`git ${args[0]} exited with ${status}: ${stderr.trim()}`);
  return stdout.trim();
};
const isAncestor = (root: string, commit: string, of: string) =>
  run(root, ["merge-base", "--is-ancestor", commit, of]).status === 0;

const isOnMain = (root: string, commit: string) =>
  git(root, "remote")
    .split("\n")
    .some((remote) => remote && isAncestor(root, commit, `refs/remotes/${remote}/main`));

const folder = (store: string) => NodePath.join(store, "browser");

/** The content of a change and of what sets up its browser tests, whatever commits hold it. */
export const changeContent = ({ environment, root, base, files }: Omit<Change, "now">) => {
  const content = contentReader(root);
  return digest([
    environment,
    process.version,
    files.toSorted().map((file) => [file, content(file, "file")]),
    git(root, "ls-tree", "-r", base, "--", ...SETUP),
    ["node_modules/.pnpm/lock.yaml", ".env", ".env.local", "apps/web/.env"].map((file) =>
      content(file, "file"),
    ),
  ]);
};

const fileFor = (change: Change) => {
  const content = changeContent(change);
  return (test: string) => NodePath.join(folder(change.store), `${digest([content, test])}.json`);
};

/** Records the browser tests that ran and passed with this change. */
export const recordBrowserPasses = (change: Change, tests: ReadonlyArray<string>) => {
  const browser = tests.filter((test) => WEB_BROWSER_TEST.test(test));
  const { root, base, now, store } = change;
  if (browser.length === 0 || !isOnMain(root, base)) return;
  const name = git(root, "rev-parse", "--abbrev-ref", "HEAD");
  const branch = name === "HEAD" ? git(root, "rev-parse", "--short", "HEAD") : name;
  NodeFS.mkdirSync(folder(store), { recursive: true });
  for (const old of NodeFS.readdirSync(folder(store))) {
    const path = NodePath.join(folder(store), old);
    const stat = NodeFS.statSync(path, { throwIfNoEntry: false });
    if (stat && now - stat.mtimeMs > MAX_AGE_MS) NodeFS.rmSync(path, { force: true });
  }
  const file = fileFor(change);
  for (const test of browser) {
    const pass: BrowserPass = { test, branch, base, passedAt: now };
    // Write then rename, so another run never reads half a pass.
    const temp = `${file(test)}.${process.pid}`;
    NodeFS.writeFileSync(temp, JSON.stringify(pass));
    NodeFS.renameSync(temp, file(test));
  }
};

/** The browser tests that need not run again, each with where and when it passed. */
export const browserPasses = (
  change: Change,
  tests: ReadonlyArray<string>,
  redOnMain: ReadonlyArray<string>,
) => {
  const { root, base, now } = change;
  const taken = new Map<string, string>();
  const isRed = (test: string) =>
    redOnMain.some((red) => (red.endsWith("/") ? test.startsWith(red) : test === red));
  const browser = tests.filter((test) => WEB_BROWSER_TEST.test(test) && !isRed(test));
  if (browser.length === 0 || !isOnMain(root, base)) return taken;
  const file = fileFor(change);
  const changed = new Set(change.files);
  // How far main moved from a pass's base, or undefined when it touched a file this change touches too.
  const moved = new Map<string, number | undefined>();
  const movedFrom = (from: string) => {
    if (!moved.has(from)) {
      const clash =
        !isAncestor(root, from, base) ||
        git(root, "diff", "--name-only", "--no-renames", from, base, "--")
          .split("\n")
          .some((path) => changed.has(path));
      moved.set(
        from,
        clash ? undefined : Number(git(root, "rev-list", "--count", `${from}..${base}`)),
      );
    }
    return moved.get(from);
  };
  for (const test of browser) {
    let pass: BrowserPass;
    try {
      pass = JSON.parse(NodeFS.readFileSync(file(test), "utf8"));
    } catch {
      continue;
    }
    const age = now - pass.passedAt;
    if (pass.test !== test || !(age >= 0 && age < MAX_AGE_MS)) continue;
    const commits = movedFrom(pass.base);
    if (commits === undefined) continue;
    taken.set(
      test,
      `passed in ${pass.branch}, ${Math.round(age / 60_000)} minutes ago, main has moved by ${commits} commits`,
    );
  }
  return taken;
};

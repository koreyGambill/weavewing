import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { ArgSpec, Context } from "@sparkwing/sdk";

export const checkoutArgs: ArgSpec[] = [
  {
    name: "worktree",
    type: "string",
    required: true,
    description: "Absolute path of the checkout to run in",
  },
  {
    name: "evidence",
    type: "string",
    description:
      "Absolute directory for command logs (default ~/.xwing/evidence/projects/weavewing/sparkwing/runs/<pipeline>/<run id>)",
  },
];

export interface Checkout {
  readonly root: string;
  readonly evidence: string;
  readonly nodeVersion: string;
  readonly env: Readonly<Record<string, string>>;
}

/** Resolves --worktree and --evidence, and the Node runtime the checkout's engines.node pins. */
export function checkout(ctx: Context): Checkout {
  return checkoutAt(ctx, ctx.args.worktree ?? "");
}

/** --evidence, or ~/.xwing/evidence/projects/weavewing/sparkwing/runs/<pipeline>/<run id>, created. */
export function evidenceDir(ctx: Context): string {
  const evidence = evidencePath(ctx);
  NodeFS.mkdirSync(evidence, { recursive: true });
  return evidence;
}

/** --evidence, or ~/.xwing/evidence/projects/weavewing/sparkwing/runs/<pipeline>/<run id>, not yet created. */
export function evidencePath(ctx: Context): string {
  const evidence =
    ctx.args.evidence ||
    NodePath.join(
      NodeOS.homedir(),
      ".xwing/evidence/projects/weavewing/sparkwing/runs",
      ctx.run.pipeline,
      ctx.run.id,
    );
  if (!NodePath.isAbsolute(evidence)) throw new Error(`--evidence must be absolute: ${evidence}`);
  return evidence;
}

/** The checkout at root, whose dependencies `vp i` has installed. */
export function checkoutAt(ctx: Context, root: string): Checkout {
  if (!NodePath.isAbsolute(root)) throw new Error(`--worktree must be absolute, got "${root}"`);
  if (!NodeFS.existsSync(NodePath.join(root, ".git")))
    throw new Error(`--worktree ${root} is not the root of a git checkout`);
  const manifest = JSON.parse(NodeFS.readFileSync(NodePath.join(root, "package.json"), "utf8"));
  const nodeVersion: unknown = manifest.engines?.node;
  if (typeof nodeVersion !== "string") throw new Error(`${root}/package.json has no engines.node`);
  const home = NodeOS.homedir();
  const viteHomes = [NodePath.join(home, ".vite-plus"), NodePath.join(home, ".local/share/vite-plus")];
  const nodeBins = viteHomes.map((dir) => NodePath.join(dir, "js_runtime/node", nodeVersion, "bin"));
  const nodeBin = nodeBins.find((dir) => NodeFS.existsSync(NodePath.join(dir, "node")));
  if (!nodeBin)
    throw new Error(`Node ${nodeVersion} (engines.node) is missing from ${viteHomes.join(" or ")}; run vp i first`);

  return {
    root,
    evidence: evidenceDir(ctx),
    nodeVersion,
    env: {
      PATH: [nodeBin, ...viteHomes.map((dir) => NodePath.join(dir, "bin")), process.env.PATH ?? ""].join(":"),
      PLAYWRIGHT_BROWSERS_PATH:
        process.env.PLAYWRIGHT_BROWSERS_PATH ||
        NodePath.join(home, process.platform === "darwin" ? "Library/Caches" : ".cache", "ms-playwright"),
      VITEST_MAX_WORKERS: "2",
    },
  };
}

export const landingArg: ArgSpec = {
  name: "landing",
  type: "bool",
  description: "Refuse a change to the database or permissions until the server suite passed on its tree; xwing env land passes this",
};

/**
 * Where test runs of any checkout on this machine remember the files that passed, which check:changed
 * then takes over (scripts/lib/green-tests.ts).
 */
export function greenTestsEnv(env: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  const hash = NodeCrypto.createHash("sha256").update(`${process.platform} ${process.arch}\n`);
  for (const [name, value] of Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1)))
    if (value && CHECK_ENV.test(name) && !SAME_RESULT_ENV.has(name) && !name.startsWith("CHECK_CHANGED_")) hash.update(`${JSON.stringify([name, value])}\n`);
  return {
    CHECK_CHANGED_GREEN_TESTS: NodePath.join(NodeOS.homedir(), ".xwing/evidence/projects/weavewing/sparkwing/green-tests"),
    CHECK_CHANGED_GREEN_TESTS_ENV: hash.digest("hex"),
  };
}

// The calling agent, which test setup clears, and how many files run at once. CHECK_CHANGED_ variables,
// such as a time limit, decide which checks run and for how long, never whether a test passes.
const SAME_RESULT_ENV = new Set(["WEAVE_THREAD_ID", "WEAVE_DESKTOP_HOST_SCOPE", "NODE_COMPILE_CACHE", "VITEST_MAX_WORKERS"]);

const MOST_TEST_FILES_AT_ONCE = 4;

export const testWorkersArg: ArgSpec = {
  name: "workers",
  type: "string",
  description: `Test files to run at once, 1 to ${MOST_TEST_FILES_AT_ONCE} (default 2 in a gate that is no landing, else ${MOST_TEST_FILES_AT_ONCE}); lower it on a crowded computer`,
};

/**
 * The environment that lets Vitest run --workers test files at once. Vitest reads this variable last,
 * so it overrides --maxWorkers and the server's fileParallelism: false.
 */
export function testWorkersEnv(args: { readonly workers?: string }): Record<string, string> {
  const workers = args.workers || String(MOST_TEST_FILES_AT_ONCE);
  if (!/^\d+$/.test(workers) || Number(workers) < 1 || Number(workers) > MOST_TEST_FILES_AT_ONCE)
    throw new Error(`--workers must be 1 to ${MOST_TEST_FILES_AT_ONCE}, got "${workers}"`);
  return { VITEST_MAX_WORKERS: workers };
}

/** Runs argv under nice in the checkout, teeing combined output to <evidence>/<name>.log. */
export async function logged(
  ctx: Context,
  co: Checkout,
  name: string,
  argv: readonly [string, ...string[]],
  env: Readonly<Record<string, string>> = {},
): Promise<string> {
  const log = NodePath.join(co.evidence, `${name}.log`);
  ctx.log.info(`${name}: ${argv.join(" ")}`, { log });
  try {
    await ctx
      .exec(
        ["bash", "-c", 'set -o pipefail; nice -n 10 "$@" 2>&1 | tee "$SW_LOG"', "bash", ...argv],
        { cwd: co.root, env: { ...co.env, ...env, SW_LOG: log } },
      )
      .run();
  } catch (error) {
    throw new Error(`${name} failed; log: ${log}`, { cause: error });
  }
  return log;
}

/**
 * Whether dir is a checkout Sparkwing made for a committed source, such as a child run on a branch:
 * `<home>/workspaces/revision-*\/checkout` or a run's `<home>/runs/<run id>/committed-source/checkout`,
 * inside private directories this user owns, with a detached HEAD and a clean tree. A developer's
 * checkout never has that shape.
 */
export function isCommittedCheckout(dir: string): boolean {
  const real = NodeFS.realpathSync(dir);
  if (!/\/(workspaces\/revision-[^/]+|runs\/run-[^/]+\/committed-source)\/checkout$/.test(real)) return false;
  const revision = NodePath.dirname(real);
  for (const path of [revision, NodePath.dirname(revision)]) {
    const stat = NodeFS.lstatSync(path);
    const owned = typeof process.getuid !== "function" || stat.uid === process.getuid();
    if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || !owned) return false;
  }
  try {
    git(real, "symbolic-ref", "--quiet", "HEAD");
    return false;
  } catch {
    return git(real, "status", "--porcelain", "--untracked-files=all") === "";
  }
}

export function git(root: string, ...args: string[]): string {
  // Unquoted paths, as check:changed reads them, so non-ASCII names hash and stat correctly.
  return NodeChildProcess.execFileSync("git", ["-C", root, "-c", "core.quotePath=false", ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

/** check:changed's base: the merge base with ref, or the closest merge base with any remote's main. */
export function comparisonBase(root: string, ref?: string): string {
  const candidates = ref
    ? [ref]
    : git(root, "remote")
        .split("\n")
        .filter(Boolean)
        .map((remote) => `refs/remotes/${remote}/main`);
  let closest: { base: string; ahead: number } | undefined;
  for (const candidate of candidates) {
    let base: string;
    try {
      base = git(root, "merge-base", "HEAD", candidate);
    } catch {
      continue;
    }
    const ahead = Number(git(root, "rev-list", "--count", `${base}..HEAD`));
    if (!closest || ahead < closest.ahead) closest = { base, ahead };
  }
  if (!closest) throw new Error(`No merge base with ${candidates.join(", ") || "a remote main"}`);
  return closest.base;
}

/** NUL-separated paths from git, so no name is quoted or split by a newline. */
function gitPaths(root: string, command: string, ...args: string[]): string[] {
  return NodeChildProcess.execFileSync("git", ["-C", root, command, "-z", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter(Boolean);
}

/** Changed and untracked paths against base, as check:changed and CI see them. */
export function changedFiles(root: string, base: string): string[] {
  return [
    ...new Set([
      ...gitPaths(root, "diff", "--name-only", "--no-renames", base, "--"),
      ...gitPaths(root, "ls-files", "--others", "--exclude-standard"),
    ]),
  ].sort();
}

/** Whether a change touches only docs/ and the Markdown files at the root, where the gate checks little but format. */
export function onlyDocuments(files: readonly string[]): boolean {
  return files.length > 0 && files.every((file) => /^(?:docs\/.+|[^/]+\.md)$/.test(file));
}

export interface CheckChangedInputs {
  /** Sources, selection, environment and install state: anything an edit during a gate can change. */
  readonly sources: string;
  /** Ignored files, which the checks may regenerate themselves (astro check, mobile generators). */
  readonly generated: string;
  /** False when a tracked symlink leads where the key cannot see: outside the checkout or under IGNORED_SKIP. */
  readonly memoizable: boolean;
}

// Ignored dependencies, build outputs, caches, dev state and the fetched reference repos. They are
// not inputs: installed packages count through the lockfile and install metadata, the reference
// repos through the versions that pin them, and a check that reads a file under the others needs
// `--no-memo`.
const IGNORED_SKIP = /(^|\/)(node_modules|dist|dist-[^/]+|target|\.weave|\.alchemy|\.turbo|\.cache|\.repos)(\/|$)|\.tsbuildinfo$/;
// Variables that the checks, their configs or the tests read to decide behaviour, and the locale
// and time zone that date and text tests format with. Node's compile cache location changes no
// result, since Node checks each entry against the source it compiles.
const CHECK_ENV = /^(CI|CHECK_CHANGED_\w+|NODE_\w+|VITE_\w+|VITEST_\w+|WEAVE_\w+|WEAVE_\w+|EFFECT_\w+|PLAYWRIGHT_\w+|VERCEL_\w+|GITHUB_REPOSITORY|APP_VERSION|PORT|HOST|TZ|LANG|LC_\w+)$/;
const CACHE_LOCATIONS = new Set(["NODE_COMPILE_CACHE"]);

/**
 * The content check:changed reads, never where it sits, so checkouts of one tree share a pass:
 * - base: the commit check:changed compares against, which fixes every unchanged tracked file;
 * - the selection: the changed and untracked paths check:changed itself will check;
 * - the binary diff against base and the bytes of changed and untracked files, including files
 *   only a local exclude rule hides, since typecheck and tests read them;
 * - ignored files outside IGNORED_SKIP, and .env files, which checks read. Files under
 *   IGNORED_SKIP are not inputs, so a check that reads one must run with `--no-memo`;
 * - install state, without pnpm's prune timestamp, which differs per install of one lockfile.
 *   Installed package files themselves are not hashed: an edit inside node_modules that keeps
 *   the lockfile and install metadata goes unseen, and `vp i` or `--no-memo` is the remedy;
 * - the CHECK_ENV variables of `env`, and the host platform.
 * A tracked symlink that resolves outside the checkout or under IGNORED_SKIP makes it unmemoizable.
 * Every path and content is a length-prefixed record, so no two input sets hash alike.
 */
export function checkChangedInputs(
  root: string,
  base: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): CheckChangedInputs {
  const sources = NodeCrypto.createHash("sha256");
  const generated = NodeCrypto.createHash("sha256");
  const record = (hash: NodeCrypto.Hash, value: string | Buffer) => {
    const bytes = typeof value === "string" ? Buffer.from(value) : value;
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(bytes.length));
    hash.update(length).update(bytes);
  };
  const add = (hash: NodeCrypto.Hash, file: string) => {
    record(hash, file);
    const path = NodePath.join(root, file);
    const link = NodeFS.lstatSync(path, { throwIfNoEntry: false });
    if (link?.isSymbolicLink()) record(hash, `link:${NodeFS.readlinkSync(path)}`);
    if (!NodeFS.statSync(path, { throwIfNoEntry: false })?.isFile()) return record(hash, link ? "other" : "missing");
    const bytes = NodeFS.readFileSync(path);
    record(hash, file === MODULES_YAML ? bytes.toString("utf8").replace(/^\s*"prunedAt":.*$/m, "") : bytes);
  };

  for (const part of [base, process.platform, process.arch]) record(sources, part);
  for (const [name, value] of Object.entries(env)
    .filter(([name]) => CHECK_ENV.test(name) && !CACHE_LOCATIONS.has(name))
    .sort())
    record(sources, `${name}=${value}`);
  const selected = changedFiles(root, base);
  record(sources, `selected:${selected.length}`);
  for (const file of selected) record(sources, file);
  record(
    sources,
    NodeChildProcess.execFileSync(
      "git",
      ["-C", root, "diff", "--binary", "--no-renames", "--no-ext-diff", "--no-textconv", base, "--"],
      { maxBuffer: 1024 * 1024 * 1024 },
    ),
  );
  const untracked = gitPaths(root, "ls-files", "--others", "--exclude-per-directory=.gitignore");
  const files = [...new Set([...selected, ...untracked])].sort();
  record(sources, `files:${files.length}`);
  for (const file of files) add(sources, file);
  for (const file of [MODULES_YAML, "node_modules/.pnpm/lock.yaml"]) add(sources, file);

  const ignored = gitPaths(root, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory")
    .filter((entry) => !IGNORED_SKIP.test(entry))
    .flatMap((entry) =>
      entry.endsWith("/")
        ? NodeFS.readdirSync(NodePath.join(root, entry), { recursive: true, withFileTypes: true })
            .filter((dirent) => !dirent.isDirectory())
            .map((dirent) => NodePath.relative(root, NodePath.join(dirent.parentPath, dirent.name)))
        : [entry],
    )
    .filter((file) => !IGNORED_SKIP.test(file))
    .sort();
  for (const file of ignored) add(/(^|\/)\.env[^/]*$/.test(file) ? sources : generated, file);

  const realRoot = NodeFS.realpathSync(root);
  const memoizable = NodeChildProcess.execFileSync("git", ["-C", root, "ls-files", "-s", "-z"], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  })
    .split("\0")
    .filter((entry) => entry.startsWith("120000 "))
    .map((entry) => entry.slice(entry.indexOf("\t") + 1))
    .every((file) => {
      const link = NodePath.join(realRoot, file);
      if (!NodeFS.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) return true;
      let target = NodePath.resolve(NodePath.dirname(link), NodeFS.readlinkSync(link));
      try {
        target = NodeFS.realpathSync(link);
      } catch {
        // A dangling link is judged by where it points.
      }
      const inside = NodePath.relative(realRoot, target);
      const outside = inside === ".." || inside.startsWith(`..${NodePath.sep}`) || NodePath.isAbsolute(inside);
      return !outside && !IGNORED_SKIP.test(inside.split(NodePath.sep).join("/"));
    });
  return { sources: sources.digest("hex"), generated: generated.digest("hex"), memoizable };
}

const MODULES_YAML = "node_modules/.modules.yaml";

/** `vp --version` in the checkout: the global and local Vite+, its bundled tools, pnpm and Node. */
export function toolchainVersions(co: Checkout): string {
  return NodeChildProcess.execFileSync("vp", ["--version"], {
    cwd: co.root,
    env: { ...process.env, ...co.env },
    encoding: "utf8",
  }).trim();
}

/** Hash of a pipeline directory's own files, so a changed definition never reuses older passes. */
export function definitionDigest(dir: string): string {
  const hash = NodeCrypto.createHash("sha256");
  const files = NodeFS.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => NodePath.relative(dir, NodePath.join(entry.parentPath, entry.name)))
    .filter((file) => !file.split(NodePath.sep).includes("node_modules"))
    .sort();
  for (const file of files) hash.update(`\0${file}\0`).update(NodeFS.readFileSync(NodePath.join(dir, file)));
  return hash.digest("hex");
}

interface WorkspacePackage {
  readonly name: string;
  readonly dir: string;
  readonly hasTest: boolean;
  readonly deps: readonly string[];
}

export interface Changes {
  readonly affected: string[];
  readonly outputs: {
    readonly typecheck: boolean;
    readonly build: boolean;
    readonly desktop_launch: boolean;
    readonly test: boolean;
    readonly test_packages: string;
    readonly test_web: boolean;
    readonly test_server: boolean;
    readonly rust: boolean;
    readonly release_smoke: boolean;
    readonly mobile_native: boolean;
  };
}

function ciChanges(root: string) {
  const require = NodeModule.createRequire(NodePath.join(root, "package.json"));
  return require("./.github/scripts/ci-changes.cjs") as {
    readWorkspace(): WorkspacePackage[];
    decide(files: readonly string[] | null, packages: WorkspacePackage[], full: boolean): Changes;
  };
}

/** CI's job decisions from the checkout's own .github/scripts/ci-changes.cjs. */
export function decideChanges(root: string, files: readonly string[] | null, full: boolean): Changes {
  const changes = ciChanges(root);
  return changes.decide(files, changes.readWorkspace(), full);
}

export const CODE = /\.(?:[cm]?[jt]sx?|astro)$/;

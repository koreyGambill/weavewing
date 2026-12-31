import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { Context } from "@sparkwing/sdk";

import { type Checkout, git, greenTestsEnv, isCommittedCheckout, logged, testWorkersEnv } from "./checkout.ts";

/**
 * The workspace's own tasks, from the `  [package#]task: command` lines `vp run` prints without a
 * terminal. A line in any other shape fails, so a changed format cannot silently drop packages.
 */
export function parseTaskList(list: string, task: string): string[] {
  const lines = list.split("\n").filter((line) => line.trim());
  const ids = lines.map((line) => /^ {2}(\S+): /.exec(line)?.[1]);
  const unread = lines.find((_, index) => ids[index] === undefined);
  if (lines.length === 0 || unread !== undefined)
    throw new Error(`vp run printed a task list this pipeline cannot read: ${JSON.stringify(unread ?? "")}`);
  return ids
    .map((id) => id!.split("#"))
    .filter(([name, found]) => found === task && name !== "@weave/monorepo")
    .map(([name]) => name!);
}

/** Packages that define `task` as Vite+ itself resolves them: manifest scripts and vite.config tasks. */
export function packagesWithTask(co: Checkout, task: string): string[] {
  const list = NodeChildProcess.execFileSync("vp", ["run"], {
    cwd: co.root,
    env: { ...process.env, ...co.env },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return parseTaskList(list, task);
}

/** The package test suite: every package with a test task except the server and web, which run alone. */
export function packageTestNames(co: Checkout): string[] {
  return packagesWithTask(co, "test").filter((name) => name !== "weave" && name !== "@weave/web");
}

/** The log name eachPackage writes for one package. */
export const packageLog = (label: string, name: string) => `${label}-${name.replace(/[^\w.-]+/g, "-")}`;

/**
 * Runs `vp run --filter <name> <script...>` for each package, then fails naming
 * every package that failed. One recursive vp run would stop every remaining package after the
 * first failure. An empty selection, or a name vp does not know, fails instead of passing.
 */
export async function eachPackage(
  ctx: Context,
  co: Checkout,
  label: string,
  names: readonly string[],
  script: readonly string[],
  parallelism: number,
): Promise<void> {
  if (names.length === 0) throw new Error(`${label}: no packages selected`);
  const queue = [...names];
  const failed: string[] = [];
  const worker = async () => {
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
      const log = packageLog(label, name);
      await logged(ctx, co, log, ["vp", "run", "--fail-if-no-match", "--filter", name, ...script]).catch(() => failed.push(name));
    }
  };
  await Promise.all(Array.from({ length: parallelism }, worker));
  if (failed.length > 0) throw new Error(`${label} failed in: ${failed.sort().join(", ")}`);
}

interface Suite {
  /** Admission cores for the whole workload, including runners and subprocesses. */
  readonly cores: number;
  readonly run: (ctx: Context, co: Checkout) => Promise<void>;
}

// Naming a reporter drops Vitest's own, which "agent" prints like.
export const testReporters = (co: Checkout) => [
  "--reporter=agent",
  ...["test-progress-reporter.ts", "green-tests-reporter.ts"].map((file) => `--reporter=${NodePath.join(co.root, "scripts/lib", file)}`),
];

/** Runs the package tests selected by CI, or the full package suite when no selection is given. */
export function testPackages(ctx: Context, co: Checkout, names = packageTestNames(co)): Promise<void> {
  return eachPackage(ctx, co, "packages", names, ["test"], 2);
}

// Reads as one of the package suite's logs.
const KNIP_LOG = "packages-knip";

/** The full suites ci runs, each reporting every failing file or package in one pass. */
export const SUITES = {
  // Vite and Chromium run beside Vitest in the browser project.
  web: {
    cores: 8,
    run: async (ctx, co) => {
      const web = await logged(ctx, co, "test-web", ["vp", "run", "--filter", "@weave/web", "test", ...testReporters(co)], { ...testWorkersEnv(ctx.args), ...greenTestsEnv() })
        .then(() => undefined, (error: unknown) => ({ error }));
      // The web test script leaves out the render scenarios, which need this script's report directory.
      await logged(ctx, co, "test-renders", ["node", "scripts/render-metrics.ts", "run", "--runs", "1"]);
      if (web) throw web.error;
    },
  },
  // One vitest run; test:cached runs a vp task per file, and vp run stops the rest after a failure.
  server: {
    cores: 6,
    run: async (ctx, co) => {
      await logged(ctx, co, "test-server", ["vp", "run", "--filter", "weave", "test", ...testReporters(co)], { ...testWorkersEnv(ctx.args), ...greenTestsEnv() });
    },
  },
  packages: {
    // Each package uses CPU in its launcher and runner as well as its two Vitest workers.
    cores: 7,
    run: async (ctx, co) => {
      // Named like a failed file, so a night reports it and no second try can hide it.
      const knip = await logged(ctx, co, KNIP_LOG, ["bash", "-c", `vp run knip:check || { echo; echo " FAIL  knip:check"; exit 1; }`])
        .then(() => undefined, (error: unknown) => ({ error }));
      await testPackages(ctx, co);
      if (knip) throw knip.error;
    },
  },
} satisfies Record<string, Suite>;

export type SuiteName = keyof typeof SUITES;

/** passed or failed once vitest reported its test files; not-run when it never got that far. */
export type SuiteResult = "passed" | "failed" | "not-run";

// Vitest prints this summary only after it has collected and run test files.
const TEST_FILES_SUMMARY = /^\s*Test Files\s.*\((\d+)\)\s*$/m;

/**
 * Whether vitest ran at least one test file in each of a suite's logs in dir: the web and render
 * logs, the server log, or the log of every named package. dir must hold only this run's logs.
 */
export function suiteRan(dir: string, suite: SuiteName, packages: readonly string[] = []): boolean {
  const logs = {
    web: ["test-web.log", "test-renders.log"],
    server: ["test-server.log"],
    packages: packages.map((name) => `${packageLog("packages", name)}.log`),
  }[suite];
  return (
    logs.length > 0 &&
    logs.every((log) => {
      const path = NodePath.join(dir, log);
      const total = NodeFS.existsSync(path) && TEST_FILES_SUMMARY.exec(NodeFS.readFileSync(path, "utf8"))?.[1];
      return Number(total) > 0;
    })
  );
}

/**
 * Admission cores for everySuite. Web and server together use about seven cores of their fourteen
 * admitted ones, and a 16-core host never has fourteen free beside its reserve.
 */
export const EVERY_SUITE_CORES = 10;

/** One test file of a suite, by the name of the log that reports it. */
export interface TestFile {
  readonly log: string;
  readonly file: string;
}

export interface CompleteRun {
  readonly results: Record<SuiteName, SuiteResult>;
  /** Files that failed in their suite and passed once more on their own. Their suite counts as passed. */
  readonly passedAgain: readonly TestFile[];
}

// More failures than this are a broken tree, not tests that fail by chance.
const MOST_FILES_AGAIN = 10;
// Vitest's count of errors outside any test, which no file can answer for.
const ERRORS_SUMMARY = /^\s*Errors\s+\d+ errors?\s*$/m;

const suiteOf = (log: string): SuiteName =>
  log === "test-server" ? "server" : log.startsWith("packages-") ? "packages" : "web";

/** Runs one file on its own, or all render scenarios, and says whether it passed. */
async function passesAlone(ctx: Context, co: Checkout, { log, file }: TestFile, packages: readonly string[]): Promise<boolean> {
  const name =
    log === "test-web" ? "@weave/web" : log === "test-server" ? "weave" : packages.find((each) => packageLog("packages", each) === log);
  if (log !== "test-renders" && !name) return false;
  // A folder of its own, because failures are read from the logs beside the suites'.
  const evidence = NodePath.join(co.evidence, "again");
  NodeFS.mkdirSync(evidence, { recursive: true });
  const own = `${log}-${file.replace(/[^\w.-]+/g, "-")}`;
  const passed = await logged(
    ctx,
    { ...co, evidence },
    own,
    log === "test-renders" ? ["node", "scripts/render-metrics.ts", "run", "--runs", "1"] : ["vp", "run", "--filter", name!, "test", file],
  ).then(() => true, () => false);
  const path = NodePath.join(evidence, `${own}.log`);
  // The web script passes when a filter matches no file.
  return passed && NodeFS.existsSync(path) && Number(TEST_FILES_SUMMARY.exec(NodeFS.readFileSync(path, "utf8"))?.[1]) > 0;
}

async function resultOf(ctx: Context, co: Checkout, name: SuiteName, suite: Suite, packages: readonly string[]): Promise<SuiteResult> {
  const passed = await suite.run(ctx, co).then(
    () => true,
    (error: unknown) => {
      ctx.log.error(`${name} failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    },
  );
  return !suiteRan(co.evidence, name, packages) ? "not-run" : passed ? "passed" : "failed";
}

/** Runs the server suite, then each failed file once more on its own, as everySuite does. */
export async function serverSuite(
  ctx: Context,
  co: Checkout,
  suite: Suite = SUITES.server,
  again: (file: TestFile) => Promise<boolean> = (file) => passesAlone(ctx, co, file, []),
): Promise<{ readonly server: SuiteResult; readonly passedAgain: readonly TestFile[] }> {
  const { results, passedAgain } = await retryFailures(co, { server: await resultOf(ctx, co, "server", suite, []) }, again);
  return { server: results.server, passedAgain };
}

/**
 * Runs web and server side by side, then the packages, then each failed file once more on its own.
 * A suite whose failed files all pass then counts as passed, and those files are named.
 */
export async function everySuite(
  ctx: Context,
  co: Checkout,
  suites: Record<SuiteName, Suite> = SUITES,
  packageNames = packageTestNames,
  again: (file: TestFile) => Promise<boolean> = (file) => passesAlone(ctx, co, file, packageNames(co)),
): Promise<CompleteRun> {
  const result = (name: SuiteName) => resultOf(ctx, co, name, suites[name], name === "packages" ? packageNames(co) : []);
  const [web, server] = await Promise.all([result("web"), result("server")]);
  return retryFailures(co, { web, server, packages: await result("packages") }, again);
}

async function retryFailures<Name extends SuiteName>(
  co: Checkout,
  first: Readonly<Record<Name, SuiteResult>>,
  again: (file: TestFile) => Promise<boolean>,
): Promise<{ readonly results: Record<Name, SuiteResult>; readonly passedAgain: readonly TestFile[] }> {
  const results: Record<Name, SuiteResult> = { ...first };
  const failures = failingTestFiles(co.evidence);
  const withErrors = new Set(
    NodeFS.readdirSync(co.evidence)
      .filter((entry) => entry.endsWith(".log") && ERRORS_SUMMARY.test(NodeFS.readFileSync(NodePath.join(co.evidence, entry), "utf8")))
      .map((entry) => suiteOf(entry.replace(/\.log$/, ""))),
  );
  if (failures.length > MOST_FILES_AGAIN) return { results, passedAgain: [] };
  const passedAgain: TestFile[] = [];
  for (const name of Object.keys(results) as Name[]) {
    const files = failures.filter(({ log }) => suiteOf(log) === name);
    if (results[name] !== "failed" || files.length === 0 || withErrors.has(name)) continue;
    const passed: TestFile[] = [];
    for (const file of files) if (await again(file)) passed.push(file);
    if (passed.length < files.length) continue;
    results[name] = "passed";
    passedAgain.push(...passed);
  }
  return { results, passedAgain };
}

/** Evidence that every suite ran to a result against one committed tree. */
export interface SuiteReceipt {
  readonly commit: string;
  readonly tree: string;
  readonly results: Record<SuiteName, "passed" | "failed">;
  /** The Sparkwing run that tested it. */
  readonly run?: string;
  /** Files that passed only when run once more on their own. */
  readonly passedAgain?: readonly TestFile[];
  readonly finishedAt: string;
}

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Where `suite --full` keeps its receipts on this machine. */
export function receiptsDir(): string {
  const home = NodeOS.homedir();
  if (!NodePath.isAbsolute(home)) throw new Error(`The home directory must be absolute, got "${home}"`);
  return NodePath.join(home, ".xwing/evidence/projects/weavewing/sparkwing/full-suites");
}

/** Where `suite --suite server --install` keeps its receipts, apart from those of complete runs. */
export function serverReceiptsDir(): string {
  return NodePath.join(NodePath.dirname(receiptsDir()), "server-suites");
}

/** The full commit and tree ids of a checkout with no uncommitted or untracked files, else undefined. */
export function testedTree(root: string): { commit: string; tree: string } | undefined {
  if (git(root, "status", "--porcelain", "--untracked-files=all")) return undefined;
  return { commit: git(root, "rev-parse", "HEAD"), tree: git(root, "rev-parse", "HEAD^{tree}") };
}

/** Evidence that the server suite alone ran to a result against one committed tree. */
export interface ServerReceipt {
  readonly commit: string;
  readonly tree: string;
  readonly server: "passed" | "failed";
  /** The Sparkwing run that tested it. */
  readonly run?: string;
  readonly passedAgain: readonly TestFile[];
  readonly finishedAt: string;
}

export function writeReceipt(dir: string, receipt: SuiteReceipt | ServerReceipt): void {
  if (!OBJECT_ID.test(receipt.tree) || !OBJECT_ID.test(receipt.commit)) throw new Error("Receipts need full object ids");
  NodeFS.mkdirSync(dir, { recursive: true });
  const file = NodePath.join(dir, `${receipt.tree}.json`);
  const temporary = `${file}.${process.pid}.tmp`;
  NodeFS.writeFileSync(temporary, JSON.stringify(receipt, null, 2));
  NodeFS.renameSync(temporary, file);
}

/**
 * Writes the receipt for a `suite --full` run and returns whether it did. Like Sparkwing's own rule
 * that only a host-made checkout of the sealed commit proves that commit passed, only a run in a
 * Sparkwing branch checkout counts: a clean developer checkout can still hold ignored files that
 * change a build. Every suite must have reached its tests and the tree must not have moved. The
 * host runs as the same user as any agent, so this guards against accidents, not forgery.
 */
export function recordReceipt(
  dir: string,
  root: string,
  results: Record<SuiteName, SuiteResult>,
  before: { commit: string; tree: string } | undefined,
  after: { commit: string; tree: string } | undefined,
  passedAgain: readonly TestFile[] = [],
  run?: string,
): boolean {
  const ran = Object.values(results).every((result) => result !== "not-run");
  if (!ran || !provesTree(root, before, after)) return false;
  writeReceipt(dir, { ...before, results: results as SuiteReceipt["results"], ...(run && { run }), passedAgain, finishedAt: new Date().toISOString() });
  return true;
}

type Tested = { readonly commit: string; readonly tree: string } | undefined;

const provesTree = (root: string, before: Tested, after: Tested): before is NonNullable<Tested> =>
  before !== undefined && after?.commit === before.commit && after.tree === before.tree && isCommittedCheckout(root);

/** Writes the receipt for the server suite alone, by the same rules as recordReceipt. */
export function recordServerReceipt(
  dir: string,
  root: string,
  server: SuiteResult,
  before: Tested,
  after: Tested,
  passedAgain: readonly TestFile[] = [],
  run?: string,
): boolean {
  if (server === "not-run" || !provesTree(root, before, after)) return false;
  writeReceipt(dir, { ...before, server, ...(run && { run }), passedAgain, finishedAt: new Date().toISOString() });
  return true;
}

/** The receipt of a server suite run of its own on exactly this tree, or undefined when it cannot be read. */
export function serverReceiptFor(dir: string, tree: string): ServerReceipt | undefined {
  try {
    const receipt: ServerReceipt = JSON.parse(NodeFS.readFileSync(NodePath.join(dir, `${tree}.json`), "utf8"));
    return receipt.tree === tree && ["passed", "failed"].includes(receipt.server) ? receipt : undefined;
  } catch {
    return undefined;
  }
}

/** The server suite's result on exactly this tree, from a run of its own. */
export const serverResultFor = (dir: string, tree: string) => serverReceiptFor(dir, tree)?.server;

/** The receipt whose full commit or tree id equals the one given, compared exactly. */
export function receiptFor(dir: string, match: { commit?: string; tree?: string }): SuiteReceipt | undefined {
  if (!NodeFS.existsSync(dir)) return undefined;
  for (const name of NodeFS.readdirSync(dir).filter((entry) => entry.endsWith(".json"))) {
    let receipt: SuiteReceipt;
    try {
      receipt = JSON.parse(NodeFS.readFileSync(NodePath.join(dir, name), "utf8"));
    } catch {
      continue;
    }
    const complete =
      OBJECT_ID.test(receipt.commit) &&
      OBJECT_ID.test(receipt.tree) &&
      name === `${receipt.tree}.json` &&
      Object.keys(SUITES).every((suite) => ["passed", "failed"].includes(receipt.results?.[suite as SuiteName]));
    if (complete && (receipt.commit === match.commit || receipt.tree === match.tree)) return receipt;
  }
  return undefined;
}

export function isSuiteName(name: string): name is SuiteName {
  return Object.hasOwn(SUITES, name);
}

/** Each test file vitest reports as failed in a directory of suite logs, by log name. */
export function failingTestFiles(dir: string): TestFile[] {
  if (!NodeFS.existsSync(dir)) return [];
  const found = new Map<string, { log: string; file: string }>();
  for (const name of NodeFS.readdirSync(dir).filter((entry) => entry.endsWith(".log")).sort()) {
    const log = name.replace(/\.log$/, "");
    for (const [, file] of NodeFS.readFileSync(NodePath.join(dir, name), "utf8").matchAll(/^ FAIL {2}(?:\|[^|]+\| )?(\S+)/gm))
      found.set(`${log}\0${file}`, { log, file: file! });
  }
  return [...found.values()];
}

/**
 * The checkout to test: --worktree as it is, or with --install this run's own checkout, which must
 * be one Sparkwing made for a branch. Nothing else is ever installed into. Never set install as a
 * default argument in .sparkwing/sparkwing.yaml: only the run that asks for it may install.
 */
export function suiteRoot(args: { worktree?: string; install?: string }, own: string): string {
  if (args.install !== "true") {
    if (!args.worktree) throw new Error("Pass --worktree <checkout>, or --install in a Sparkwing branch checkout");
    return args.worktree;
  }
  if (args.worktree) throw new Error("--install tests this run's own checkout, so it cannot take --worktree");
  if (!isCommittedCheckout(own))
    throw new Error(`--install refused: ${own} is not a checkout Sparkwing made for a branch`);
  return own;
}

/**
 * Creates dir for this run alone, failing if it already exists, so results come from this run's
 * logs only; an exclusive mkdir also settles two runs that are given the same directory at once.
 */
export function claimEvidence(dir: string): void {
  NodeFS.mkdirSync(NodePath.dirname(dir), { recursive: true });
  try {
    NodeFS.mkdirSync(dir);
  } catch (error) {
    throw new Error(`${dir} already exists; each suite run needs a new evidence directory`, { cause: error });
  }
}

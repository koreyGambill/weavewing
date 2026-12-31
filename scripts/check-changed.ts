// @effect-diagnostics nodeBuiltinImport:off - uses Node helpers for hashing, machine capacity and terminal output.
// Runs CI's fast checks for this branch's changes: format and lint of the
// changed files, knip, generated GraphQL operations, typecheck of the affected
// packages and their dependents, the test files beside the changed files, importing them or
// importing a module that does, and the cross-file checks those miss (agent
// context budget, React Compiler coverage of the changed client files).
// A dependency change also gets the unused-patch install check below. CI still
// runs the full test suites and the jobs listed in the summary.
//
//   vp run check:changed                  compare against the closest merge base with any remote main
//   vp run check:changed <ref>            compare against the merge base with <ref>
//   vp run check:changed --concurrency 1  run the steps one at a time
//
// Uncommitted and untracked files count. Affected packages come from
// .github/scripts/ci-changes.cjs, the same mapping CI uses to gate its jobs.
// The steps run side by side within a budget derived from the machine's cores
// and available memory, and each prints its output when it finishes. A step
// running past the timeout is killed with its process group and reported as
// TIMEOUT. The main test step may take longer, as long as test files keep
// finishing. A rerun on exactly the files of the last passing run prints that
// run's summary.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodeUtil from "node:util";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { Argument, Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { decide, readWorkspace } from "../.github/scripts/ci-changes.cjs";
import { importingTests } from "./lib/importing-tests.ts";
import {
  browserPasses,
  changeContent,
  RED_ON_MAIN,
  recordBrowserPasses,
} from "./lib/browser-passes.ts";
import { GREEN_TESTS_DIR, GREEN_TESTS_ENV, greenTests } from "./lib/green-tests.ts";
import slowTests from "./lib/slow-tests.json" with { type: "json" };
import { vitePlusCommand } from "./check-changed-command.ts";

const GiB = 1024 ** 3;

// A typecheck or test step can take several cores and gigabytes of memory, so
// allow one step per two cores and per 6 GiB of available memory.
export const defaultConcurrency = (cores: number, availableBytes: number) =>
  Math.max(1, Math.min(Math.floor(cores / 2), Math.floor(availableBytes / (6 * GiB))));

export type Outcome = "pass" | "FAIL" | "TIMEOUT";

// Keeps the end of a step's output, the part that shows where it stalled, so a
// noisy step killed at its timeout cannot exhaust memory.
export const makeOutputTail = (limit = 64 * 1024) => {
  let text = "";
  let dropped = 0;
  return {
    append: (chunk: string) => {
      text += chunk;
      if (text.length > limit) {
        dropped += text.length - limit;
        text = text.slice(-limit);
      }
    },
    read: () => (dropped > 0 ? `[${dropped} earlier characters dropped]\n${text}` : text),
  };
};
export type OutputTail = ReturnType<typeof makeOutputTail>;

export interface Step<R> {
  readonly name: string;
  // Writes its output to the tail as it runs, which is printed if the timeout kills it.
  readonly run: (
    tail: OutputTail,
  ) => Effect.Effect<{ readonly ok: boolean; readonly output: string }, never, R>;
  // Budget slots the step holds: one per worker it runs in parallel.
  readonly weight?: number;
  // Replaces the timeout for a step whose length grows with the change.
  readonly progress?: TestProgress;
}

export interface TestProgress {
  // Lines of lib/test-progress-reporter.ts: "start <file> [<project>]", then "end ..." alike.
  readonly read: Effect.Effect<string>;
  readonly stallSeconds: number;
  readonly maxSeconds: number;
}

// The last line may still be being written.
const progressLines = (progress: string) => progress.split("\n").slice(0, -1);

export const unfinishedTestFiles = (progress: string) => {
  const running = new Set<string>();
  for (const line of progressLines(progress)) {
    if (line.startsWith("start ")) running.add(line.slice("start ".length));
    else if (line.startsWith("end ")) running.delete(line.slice("end ".length));
  }
  return [...running];
};

// Vitest passes over a file that no project includes, and exits 0 if any other file ran.
export const testFilesNotRun = (root: string, chosen: ReadonlyArray<string>, progress: string) => {
  // As Vitest writes paths, on Windows too.
  const base = root.replaceAll("\\", "/").replace(/\/$/, "");
  const ended = progressLines(progress).filter((line) => line.startsWith("end "));
  return chosen.filter((file) => !ended.some((line) => line.startsWith(`end ${base}/${file} [`)));
};

// Ends with the reason once no test file has finished for `stallSeconds`, or at `maxSeconds`.
const watchProgress = Effect.fnUntraced(function* (progress: TestProgress) {
  const now = Clock.currentTimeMillis.pipe(Effect.map((millis) => millis / 1000));
  const started = yield* now;
  let finished = 0;
  let last = started;
  while (true) {
    yield* Effect.sleep("5 seconds");
    const text = yield* progress.read;
    const count = progressLines(text).filter((line) => line.startsWith("end ")).length;
    const time = yield* now;
    if (count > finished) last = time;
    finished = count;
    const reason =
      time - last >= progress.stallSeconds
        ? `killed: no test file finished for ${progress.stallSeconds}s`
        : time - started >= progress.maxSeconds
          ? `killed after ${progress.maxSeconds}s`
          : undefined;
    if (reason !== undefined) {
      const files = unfinishedTestFiles(text).map((file) => `\n  ${file}`);
      return {
        reason,
        note: `${finished} test files finished. Still running:${files.join("") || " none, or Vitest never got to a file"}`,
      };
    }
  }
});

// Interrupting a step at its timeout closes the scopes of the processes it
// spawned, which kills each one's process group.
export const runSteps = Effect.fn("checkChanged.runSteps")(function* <R>(
  steps: ReadonlyArray<Step<R>>,
  options: { readonly concurrency: number; readonly timeoutSeconds: number },
) {
  const budget = yield* Semaphore.make(options.concurrency);
  // Steps claim budget one at a time, in order: Semaphore lets a light request
  // take free slots ahead of a waiting heavier one, which would delay typecheck.
  const admission = yield* Semaphore.make(1);
  return yield* Effect.forEach(
    steps,
    (step) => {
      const timed = Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis;
        const tail = makeOutputTail();
        const run = step.run(tail).pipe(Effect.map((finished) => ({ finished })));
        const ended = yield* step.progress === undefined
          ? Effect.timeoutOption(run, `${options.timeoutSeconds} seconds`).pipe(
              Effect.map(
                Option.getOrElse(() => ({
                  reason: `killed after ${options.timeoutSeconds}s`,
                  note: "",
                })),
              ),
            )
          : Effect.raceFirst(run, watchProgress(step.progress));
        const seconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
        const killed = "reason" in ended ? ended : undefined;
        const outcome: Outcome =
          "reason" in ended ? "TIMEOUT" : ended.finished.ok ? "pass" : "FAIL";
        const time = killed?.reason ?? `${seconds.toFixed(1)}s`;
        yield* Console.log(`\n> vp ${step.name}  ${outcome}  ${time}`);
        const output = (
          "reason" in ended ? `${tail.read()}\n${ended.note}` : ended.finished.output
        ).trimEnd();
        if (output) yield* Console.log(output);
        return { name: step.name, outcome, time };
      });
      const slots = Math.min(step.weight ?? 1, options.concurrency);
      return Effect.acquireUseRelease(
        admission.withPermit(budget.take(slots)),
        () => timed,
        () => budget.release(slots),
      );
    },
    { concurrency: "unbounded" },
  );
});

const CacheEntry = Schema.fromJsonString(
  Schema.Struct({ key: Schema.String, summary: Schema.Array(Schema.String) }),
);
const decodeRedOnMain = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeCacheEntry = Schema.decodeEffect(CacheEntry);
const encodeCacheEntry = Schema.encodeEffect(CacheEntry);
const decodeRootPackageJson = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      scripts: Schema.Struct({
        "knip:check:files": Schema.String,
        "knip:check:exports": Schema.String,
      }),
    }),
  ),
);

const collectBytes = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
  Stream.runCollect(stream).pipe(Effect.map((chunks) => Buffer.concat(chunks)));

// Fails on a nonzero exit: an empty file list from a broken index would
// otherwise pass as "no changes". quotePath=false keeps non-ASCII paths as real
// paths instead of quoted escapes.
export const git = Effect.fn("checkChanged.git")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make("git", ["-c", "core.quotePath=false", ...args], { cwd }),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [collectBytes(handle.stdout), collectBytes(handle.stderr), handle.exitCode],
        { concurrency: "unbounded" },
      );
      if (exitCode !== 0) {
        return yield* Effect.fail(
          `check:changed: git ${args.join(" ")} exited with ${exitCode}: ${stderr.toString().trim()}`,
        );
      }
      return stdout;
    }),
  );
});
export const gitLines = (cwd: string, args: ReadonlyArray<string>) =>
  git(cwd, args).pipe(Effect.map((stdout) => stdout.toString().split("\n").filter(Boolean)));

// Ignored files that checks read: generated sources, declarations, and env files.
const checkInput = /(^|\/)\.(generated|astro)\/|\.d\.ts$|(^|\/)\.env[^/]*$/;
const inNodeModules = /(^|\/)node_modules\//;

// Pathspecs don't stop git from walking an ignored directory, and on Windows it follows pnpm's
// junctions in node_modules until MAX_PATH. `--directory` lists one without entering it.
export const ignoredCheckInputs = Effect.fn("checkChanged.ignoredCheckInputs")(function* (
  root: string,
) {
  const list = (args: ReadonlyArray<string>) =>
    git(root, ["ls-files", "-z", ...args]).pipe(
      Effect.map((stdout) => stdout.toString().split("\0").filter(Boolean)),
    );
  const ignored = ["--others", "--ignored", "--exclude-standard"];
  // `--directory` hides a directory where the index has a file; `-k` lists those.
  const [listed, replaced] = yield* Effect.all(
    [list([...ignored, "--directory"]), list(["-k", "--directory"])],
    { concurrency: 2 },
  );
  const entries = [...new Set([...listed, ...replaced])].sort();
  // git lists an untracked directory whose contents are all ignored together with them;
  // listing it again would walk its node_modules.
  const directories = entries.filter(
    (entry, index) =>
      entry.endsWith("/") && !inNodeModules.test(entry) && !entries[index + 1]?.startsWith(entry),
  );
  const files = entries.filter((entry) => !entry.endsWith("/"));
  // Calls fit Windows' 32,767-character command line: 16 covers `:(literal)`, quotes, a space.
  // `.git/` matches nothing; it stops git starting its walk inside a nested repository.
  const longest = directories.reduce((max, dir) => Math.max(max, dir.length), 0);
  const size = Math.max(1, Math.floor(30_000 / (longest + 16)));
  for (let start = 0; start < directories.length; start += size) {
    const batch = directories.slice(start, start + size).map((dir) => `:(literal)${dir}`);
    files.push(...(yield* list([...ignored, "--", ":(literal).git/", ...batch])));
  }
  // A nested repository is listed by its directory, as the old pathspecs listed it.
  return files
    .filter((file) => !inNodeModules.test(file) && (file.endsWith("/") || checkInput.test(file)))
    .sort();
});

export const comparisonBase = Effect.fn("checkChanged.comparisonBase")(function* (
  root: string,
  explicitRef: Option.Option<string>,
) {
  const candidates = Option.isSome(explicitRef)
    ? [{ ref: explicitRef.value, rev: explicitRef.value }]
    : (yield* gitLines(root, ["remote"])).map((name) => ({
        ref: name + "/main",
        rev: "refs/remotes/" + name + "/main",
      }));
  let closest: { ref: string; base: string; ahead: number } | undefined;
  for (const { ref, rev } of candidates) {
    const base = yield* git(root, ["merge-base", "HEAD", rev]).pipe(
      Effect.map((stdout) => stdout.toString().trim()),
      Effect.orElseSucceed(() => undefined),
    );
    if (!base) continue;
    const ahead = Number((yield* git(root, ["rev-list", "--count", base + "..HEAD"])).toString());
    if (!closest || ahead < closest.ahead) closest = { ref, base, ahead };
  }
  if (!closest) {
    const tried = candidates.map(({ ref }) => ref).join(", ") || "a remote main";
    return yield* Effect.fail(
      "check:changed: no merge base with " + tried + ". Run git fetch or pass a ref.",
    );
  }
  return closest;
});

// A changed module or package entry that would select more tests than this adds only the nearest few.
// Of the modules changed in 100 recent commits, 95% selected 24 or fewer through direct importers.
const IMPORTING_TEST_LIMIT = 30;
const TESTS_OVER_LIMIT = 5;

// A large change selects hundreds of test files, so the test step has no limit by its length:
// it is stopped when it stands still. One file took up to 213 s in the full web run.
const TEST_STALL_SECONDS = 600;
const TEST_MAX_SECONDS = 3600;

// CI's lint and knip also read Astro components' frontmatter.
const CODE = /\.(?:[cm]?[jt]sx?|astro)$/;
const TEST = /\.test\.[cm]?[jt]sx?$/;
const BROWSER_TEST = /\.browser\.test\.[cm]?[jt]sx?$/;
// A test file that took at least this long, as lib/slow-tests.json records, is slow.
const SLOW_TEST_SECONDS = 10;
// Slow tests that guard the user's data still run when the code they guard changes.
const DATA_GUARDS: ReadonlyArray<readonly [guarded: RegExp, tests: RegExp]> = [
  // Moving a thread, its files and its evidence to another computer.
  [
    /^apps\/server\/src\/peer\/(?:Handoff\w+|\w+Transfer|ThreadHandoff|XwingEnvironmentPull)\.ts$/,
    /^apps\/server\/src\/peer\/(?:\w+Transfer|ThreadHandoff\w*|XwingEnvironmentPull)\.test\.ts$/,
  ],
  // Deleting worktrees.
  [
    /^apps\/server\/src\/(?:storageCleanup|vcs\/worktreeRemoval)\.ts$/,
    /^apps\/server\/src\/(?:storageCleanup|vcs\/GitVcsDriverCore)\.test\.ts$/,
  ],
];
/**
 * A landing runs slow tests, and browser tests, which start a page or the whole app, only when they
 * changed or sit beside a changed file. The ones that merely import it wait for the nightly full run.
 */
export const splitImportingTests = (
  importing: Iterable<string>,
  chosen: ReadonlySet<string>,
  changed: ReadonlyArray<string>,
) => {
  const seconds: Readonly<Record<string, number>> = slowTests;
  const guardsChange = (test: string) =>
    DATA_GUARDS.some(
      ([guarded, tests]) => tests.test(test) && changed.some((file) => guarded.test(file)),
    );
  const all = [...importing];
  const waits = (file: string) =>
    !chosen.has(file) &&
    (BROWSER_TEST.test(file) || ((seconds[file] ?? 0) >= SLOW_TEST_SECONDS && !guardsChange(file)));
  return { now: all.filter((file) => !waits(file)), tonight: all.filter(waits) };
};
// The .github/scripts and .sparkwing tests use node:test, which vitest either passes when they fail or
// refuses as a file without tests.
const NODE_TEST = /^(?:\.github[/\\]scripts|\.sparkwing)[/\\]/;
export const splitTests = (tests: Iterable<string>) => {
  const all = [...tests];
  return {
    vitestTests: all.filter((file) => !NODE_TEST.test(file)),
    nodeTests: all.filter((file) => NODE_TEST.test(file)),
  };
};
// Tests the import scan cannot select for a change. The agent context budget reads
// files other than the ones beside it. Migrations.ts has more importing tests than
// IMPORTING_TEST_LIMIT, so a migration change would otherwise leave to CI these
// two, which migrate to the latest migration.
const MIGRATION = /^apps\/server\/src\/persistence\/Migrations(?:\.ts$|\/)/;
// Guards that read files the import scan cannot see, by what they read. A test that lists a folder of
// the repository belongs here, or a new file in that folder breaks it unnoticed.
const SOURCE_GUARDS: ReadonlyArray<readonly [reads: RegExp, test: string]> = [
  [
    /(?:^|\/)(?:package\.json|(?:vite|vitest)\.config\.[cm]?[jt]s)$|^(?:pnpm-workspace\.yaml|vite-test\.config\.ts|\.github\/scripts\/ci-changes\.cjs)$/,
    "scripts/vite-test-config.test.ts",
  ],
  [
    /^(?:apps\/web|packages\/(?:client-runtime|shared))\/src\/.*\.tsx?$/,
    "apps/web/src/weavewingOutbound.test.ts",
  ],
  [/^apps\/web\/src\/.*\.(?:tsx?|css)$/, "apps/web/src/themeCssHooks.test.ts"],
  [/^apps\/web\/src\/.*\.(?:tsx?|css)$/, "apps/web/src/cssHasSelectors.browser.test.ts"],
  [/^apps\/server\/src\/.*\.ts$/, "apps/server/src/telemetry/WeavewingAnalytics.test.ts"],
  [/^apps\/server\/src\/.*\.ts$/, "apps/server/src/profiles/callers.test.ts"],
  // A migration that Migrations.ts does not import yet.
  [
    /^apps\/server\/src\/persistence\/Migrations\/.*\.ts$/,
    "apps/server/src/persistence/Migrations.test.ts",
  ],
  [/^apps\/mobile\/(?:babel|metro)\.config\.js$/, "apps/mobile/src/reactCompilerCoverage.test.ts"],
  [/^apps\/mobile\/src\/.*\.tsx?$/, "apps/mobile/src/dependency-graph.test.ts"],
  [/^apps\/mobile\/src\/.*\.tsx?$/, "apps/mobile/src/features/threads/remoteMediaWiring.test.ts"],
];
export const unscannedTests = (files: ReadonlyArray<string>, affected: ReadonlyArray<string>) => [
  ...(affected.includes("weave") ? ["apps/server/src/provider/AgentContextBudget.test.ts"] : []),
  ...(files.some((file) => MIGRATION.test(file))
    ? [
        "apps/server/src/persistence/reconcileV2PreviewMigration.test.ts",
        "apps/server/scripts/migrate-dev-db.test.ts",
      ]
    : []),
  ...SOURCE_GUARDS.filter(([reads]) => files.some((file) => reads.test(file))).map(
    ([, test]) => test,
  ),
];
/**
 * Whether node_modules holds what the lockfile names, patches included, from the copy pnpm leaves of
 * what it installed. The lockfile puts pnpm's own packages in a first document that the copy lacks.
 */
export const installMatchesLockfile = (lockfile: string, installed: string) => {
  const plain = (text: string) => text.replaceAll("\r\n", "\n");
  return (
    plain(lockfile)
      .split(/^---\n/m)
      .at(-1) === plain(installed)
  );
};
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A flag wins over its environment variable; either must be a positive integer.
const override = Effect.fn("checkChanged.override")(function* (
  flagName: string,
  flag: Option.Option<number>,
  envName: string,
) {
  const [name, value] = Option.isSome(flag)
    ? [`--${flagName}`, flag]
    : [envName, yield* Config.option(Config.Int(envName))];
  if (Option.isSome(value) && value.value < 1) {
    return yield* Effect.fail(`check:changed: ${name} must be a positive integer.`);
  }
  return value;
});

const diagnosticLine =
  /^\s*(?:.*(?::\d+:\d+ - |\(\d+,\d+\): ))?(suggestion|error|warning|message) (TS\d+):/u;
const numberedSourceLine = /^\s*\d+[ \t]/u;
const sourceUnderline = /^\s*~+\s*$/u;

export const summarizeTypecheck = (output: string) => {
  const kept: Array<string> = [];
  let suggestions = 0;
  let errors = 0;
  let afterBrandSuggestion = false;
  const lines = output.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const plainLine = NodeUtil.stripVTControlCharacters(line);
    const diagnostic = diagnosticLine.exec(plainLine);
    if (diagnostic?.[1] === "suggestion" && diagnostic[2] === "TS377141") {
      suggestions++;
      afterBrandSuggestion = true;
      continue;
    }
    if (afterBrandSuggestion) {
      if (plainLine.trim() === "") continue;
      // Only skip a source line paired with the diagnostic's underline.
      const nextLine = lines[index + 1];
      if (
        numberedSourceLine.test(plainLine) &&
        nextLine !== undefined &&
        sourceUnderline.test(NodeUtil.stripVTControlCharacters(nextLine))
      ) {
        index++;
        continue;
      }
    }
    afterBrandSuggestion = false;
    if (diagnostic?.[1] === "error") errors++;
    kept.push(line);
  }
  return { display: kept.join("\n").trimEnd(), suggestions, errors };
};

const checkChanged = Effect.fn("checkChanged")(function* (input: {
  readonly ref: Option.Option<string>;
  readonly concurrency: Option.Option<number>;
  readonly timeout: Option.Option<number>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const root = yield* path.fromFileUrl(new URL("..", import.meta.url));
  const inRoot = (file: string) => path.join(root, file);

  // macOS counts its file cache as used, so available memory there would
  // starve a large Mac. Elsewhere availableMemory() honors a cgroup limit.
  const platform = yield* HostProcess.Platform;
  const concurrency = Option.getOrElse(
    yield* override("concurrency", input.concurrency, "CHECK_CHANGED_CONCURRENCY"),
    () =>
      defaultConcurrency(
        NodeOS.availableParallelism(),
        platform === "darwin" ? NodeOS.totalmem() : process.availableMemory(),
      ),
  );
  const timeoutSeconds = Option.getOrElse(
    yield* override("timeout", input.timeout, "CHECK_CHANGED_TIMEOUT"),
    () => 900,
  );

  const lines = (...args: Array<string>) => gitLines(root, args);

  const { ref, base } = yield* comparisonBase(root, input.ref);
  // --no-renames lists a rename as its old and new path, as CI does.
  const changedFiles = lines("diff", "--name-only", "--no-renames", base, "--");
  const untrackedFiles = lines("ls-files", "--others", "--exclude-standard");
  const files = [...new Set([...(yield* changedFiles), ...(yield* untrackedFiles)])].sort();

  if (files.length === 0) {
    yield* Console.log(`check:changed: no changes since ${base.slice(0, 12)} (${ref}).`);
    return true;
  }

  const installed = yield* fs
    .readFileString(inRoot("node_modules/.pnpm/lock.yaml"))
    .pipe(Effect.option);
  const wanted = yield* fs.readFileString(inRoot("pnpm-lock.yaml")).pipe(Effect.option);
  if (
    files.some((file) => !file.endsWith(".md")) &&
    Option.isSome(installed) &&
    Option.isSome(wanted) &&
    !installMatchesLockfile(wanted.value, installed.value)
  ) {
    return yield* Effect.fail(
      "check:changed: the installed packages are not those of pnpm-lock.yaml. Run `vp i`, then this check again.",
    );
  }
  yield* Console.log(`check:changed: ${files.length} files since ${base.slice(0, 12)} (${ref})`);

  // Ignored generated sources, declarations, env files, and install state affect check results.
  // Include them in the key, but skip large ignored folders that no check reads.
  // Recompute after a passing run so edits made during it are never cached as passing.
  const ci = Option.getOrElse(yield* Config.option(Config.String("CI")), () => "");
  const inputKey = Effect.gen(function* () {
    const hash = NodeCrypto.createHash("sha256");
    // CI changes test behavior (vite.config.ts rejects .only under CI).
    hash.update(`${process.version}\0${base}\0${ci}\0`);
    hash.update(
      yield* git(root, [
        "diff",
        "--binary",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        base,
        "--",
      ]),
    );
    const ignored = yield* ignoredCheckInputs(root);
    for (const file of [
      // Raw bytes of changed files too: .gitattributes normalizes line endings in
      // the diff, but the formatter reads the file as it is on disk.
      ...(yield* changedFiles),
      ...(yield* untrackedFiles),
      ...ignored,
      "node_modules/.modules.yaml",
      "node_modules/.pnpm/lock.yaml",
    ]) {
      hash.update(`\0${file}\0`);
      // Untracked nested repositories are listed as directories.
      const info = yield* Effect.option(fs.stat(inRoot(file)));
      if (Option.isSome(info) && info.value.type === "File") {
        hash.update(yield* fs.readFile(inRoot(file)));
      }
    }
    return hash.digest("hex");
  });
  const key = yield* inputKey;
  const cachePath = inRoot("node_modules/.cache/check-changed.json");
  // A missing or unreadable cache is a miss, never a failure.
  const cached = yield* fs
    .readFileString(cachePath)
    .pipe(Effect.flatMap(decodeCacheEntry), Effect.option);
  // The landing gate turns this off: it keeps passes of its own, under a key that covers more.
  const cache = yield* Config.option(Config.String("CHECK_CHANGED_CACHE"));
  if (Option.getOrUndefined(cache) !== "off" && Option.isSome(cached) && cached.value.key === key) {
    yield* Console.log("Nothing changed since the last passing run.\n");
    for (const line of cached.value.summary) yield* Console.log(line);
    return true;
  }

  const present = yield* Effect.filter(files, (file) => fs.exists(inRoot(file)));
  const code = present.filter((file) => CODE.test(file));
  const packages = readWorkspace();
  const { affected, outputs } = decide(files, packages, false);

  // Changed tests, tests beside a changed file (foo.ts -> foo.test.ts), and tests
  // that import it or one of its direct importers (lib/importing-tests.ts). Vitest's
  // `related` follows the whole graph: one leaf server file pulled in 252 of 406
  // server test files and took 7 minutes. The nightly full run covers the rest.
  const tests = new Set(code.filter((file) => TEST.test(file)));
  for (const file of code) {
    const dir = path.dirname(file);
    const prefix = `${path.basename(file).replace(CODE, "")}.`;
    for (const entry of yield* fs.readDirectory(inRoot(dir))) {
      if (entry.startsWith(prefix) && TEST.test(entry)) tests.add(path.join(dir, entry));
    }
  }
  // Deleted and renamed modules count: their old importers are the tests most likely to break.
  const importers = yield* Effect.try({
    try: () =>
      importingTests({
        root,
        packageDirs: packages.map((pkg) => pkg.dir),
        changed: files,
        limit: IMPORTING_TEST_LIMIT,
        overLimit: TESTS_OVER_LIMIT,
        alreadyChosen: tests,
      }),
    catch: (error) => `check:changed: import scan failed: ${String(error)}`,
  });
  const { now, tonight } = splitImportingTests(importers.tests, tests, files);
  for (const test of now) tests.add(test);
  if (tonight.length > 0)
    yield* Console.log(
      `Left to the nightly run, ${tonight.length} browser or slow test files that only import a change:\n  ${tonight.toSorted().join("\n  ")}`,
    );
  for (const test of unscannedTests(files, affected)) tests.add(test);
  // A moved file can be one that .sparkwing/lib/server-run.ts names.
  if (present.length < files.length) tests.add(".sparkwing/lib/server-run.test.ts");
  const { vitestTests: allChosenTests, nodeTests } = splitTests(tests);
  // Only the landing gate sets this, once a receipt shows that every server test passed on this tree.
  const serverSuite = Option.getOrElse(
    yield* Config.option(Config.String("CHECK_CHANGED_SERVER_SUITE")),
    () => "",
  );
  const chosenTests = allChosenTests.filter(
    (test) => serverSuite === "" || !test.startsWith("apps/server/"),
  );
  if (chosenTests.length < allChosenTests.length)
    yield* Console.log(
      `Left out ${allChosenTests.length - chosenTests.length} server test files: the whole server suite passed on exactly this tree in ${serverSuite}.`,
    );
  const store = Option.getOrUndefined(yield* Config.option(Config.String(GREEN_TESTS_DIR)));
  const environment = Option.getOrUndefined(yield* Config.option(Config.String(GREEN_TESTS_ENV)));
  const time = yield* Clock.currentTimeMillis;
  const green =
    store && environment
      ? greenTests({ store, root, tests: chosenTests, environment, now: time })
      : new Map<string, number>();
  const change = store && environment ? { store, environment, root, base, files } : undefined;
  const content = change && changeContent(change);
  const red = Option.getOrElse(yield* Config.option(Config.String(RED_ON_MAIN)), () => "[]");
  const redOnMain = yield* decodeRedOnMain(red).pipe(Effect.orDie);
  const passedWithChange = change
    ? browserPasses(
        { ...change, now: time },
        chosenTests.filter((test) => !green.has(test)),
        redOnMain,
      )
    : new Map<string, string>();
  const vitestTests = chosenTests.filter((test) => !green.has(test) && !passedWithChange.has(test));
  if (passedWithChange.size > 0)
    yield* Console.log(
      `Taken over, ${passedWithChange.size} browser test files that passed with exactly this change:\n  ${[
        ...passedWithChange,
      ]
        .map(([test, how]) => `${test} (${how})`)
        .toSorted()
        .join("\n  ")}`,
    );
  if (green.size > 0)
    yield* Console.log(
      `Taken over, ${green.size} test files that already passed with exactly this content:\n  ${[
        ...green,
      ]
        .map(
          ([test, passedAt]) => `${test} (${Math.round((time - passedAt) / 60_000)} minutes ago)`,
        )
        .toSorted()
        .join("\n  ")}`,
    );

  // React Compiler coverage compiles every client source file, so run only the
  // changed files' cases, in one extra step: a -t filter in the main test step
  // would drop every other test. An app is skipped when the main step already
  // runs its coverage file unfiltered. File filters mirror each coverage test.
  const compilerApps = [
    {
      test: "apps/web/src/reactCompilerCoverage.test.ts",
      root: "apps/web/src/",
      // Test names keep the repo-relative path.
      name: (file: string) => file,
      compiled: (file: string) =>
        /\.tsx?$/.test(file) && !/\.(test|browser)\.tsx?$/.test(file) && !file.endsWith(".gen.ts"),
      // Web has only per-file cases.
      always: [],
    },
    {
      test: "apps/mobile/src/reactCompilerCoverage.test.ts",
      root: "apps/mobile/src/",
      name: (file: string) => file.slice("apps/mobile/".length),
      compiled: (file: string) => /\.tsx?$/.test(file) && !/\.(test\.tsx?|d\.ts)$/.test(file),
      // Notices a deleted file that the list of known bailouts still names.
      always: ["lists only files that exist"],
    },
  ].flatMap(({ test, root: appRoot, name, compiled, always }) => {
    const changed = files.filter((file) => file.startsWith(appRoot) && compiled(file));
    if (changed.length === 0 || tests.has(test)) return [];
    const names = changed
      .filter((file) => present.includes(file))
      .map((file) => ` ${escapeRegExp(name(file))}$`);
    const pattern = [...names, ...always];
    return pattern.length > 0 ? [{ test, names, pattern }] : [];
  });

  // knip:check cannot be scoped to a package. Any code change can leave a file,
  // export, or dependency unused (removing the last import of a helper does), so
  // it runs whenever code or a manifest changes.
  const needsKnip = files.some(
    (file) => CODE.test(file) || path.basename(file) === "package.json" || file === "knip.jsonc",
  );
  // The landing gate turns it off: it takes 26 to 35 s, the commit hook runs it too, and the nightly
  // run repeats it on main.
  const knip = yield* Config.option(Config.String("CHECK_CHANGED_KNIP"));
  const runKnip = needsKnip && Option.getOrUndefined(knip) !== "off";
  // CI runs knip:check as a task that depends on one script per pass. The passes
  // do not depend on each other, so they run side by side here.
  const rootPackage = yield* fs
    .readFileString(inRoot("package.json"))
    .pipe(Effect.flatMap(decodeRootPackageJson), Effect.orDie);
  const knipPasses: Array<Array<string>> = [];
  for (const command of [
    rootPackage.scripts["knip:check:files"],
    rootPackage.scripts["knip:check:exports"],
  ]) {
    const [bin, ...args] = command.trim().split(/\s+/);
    if (bin !== "knip" || /["'$\\|;&<>]/.test(command)) {
      return yield* Effect.fail(`check:changed cannot split knip:check: ${command}`);
    }
    knipPasses.push(["exec", "knip", ...args]);
  }

  // A version bump can leave a patch unused, causing pnpm to reject the install
  // with ERR_PNPM_UNUSED_PATCH. Check it here as Release Smoke does in CI.
  const runPatchCheck = files.some(
    (file) =>
      file === "pnpm-workspace.yaml" ||
      file === "pnpm-lock.yaml" ||
      file === ".pnpmfile.cjs" ||
      file.startsWith("patches/") ||
      file.startsWith("apps/mobile/deps/") ||
      file.startsWith("apps/web/deps/") ||
      path.basename(file) === "package.json",
  );

  // Output is piped, so keep the colors a terminal would get.
  const env = process.stdout.isTTY ? { FORCE_COLOR: "1" } : {};
  const vp = (
    args: ReadonlyArray<string>,
    cwd: string,
    tail: OutputTail,
    extraEnv: Readonly<Record<string, string>> = {},
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const [command, commandArgs] = vitePlusCommand(args, platform);
        const handle = yield* spawner.spawn(
          ChildProcess.make(command, commandArgs, {
            cwd,
            env: { ...env, ...extraEnv },
            extendEnv: true,
            forceKillAfter: "5 seconds",
          }),
        );
        const chunks: Array<string> = [];
        const [, exitCode] = yield* Effect.all(
          [
            Stream.runForEach(Stream.decodeText(handle.all), (text) =>
              Effect.sync(() => {
                chunks.push(text);
                tail.append(text);
              }),
            ),
            handle.exitCode,
          ],
          { concurrency: 2 },
        );
        return { ok: exitCode === 0, output: chunks.join("") };
      }),
    ).pipe(Effect.catch((error) => Effect.succeed({ ok: false, output: error.message })));

  // The gate tees check:changed to SW_LOG; save the unfiltered typecheck output
  // beside it so the suggestions the summary hides stay recoverable. A local run
  // has no gate log, so keep it with the other build state under node_modules.
  const swLog = yield* Config.option(Config.String("SW_LOG"));
  const typecheckRawPath = Option.match(swLog, {
    onSome: (log) => path.join(path.dirname(log), "check-changed-typecheck.log"),
    onNone: () => inRoot("node_modules/.cache/check-changed-typecheck.log"),
  });
  const runTypecheck = (args: ReadonlyArray<string>) => (tail: OutputTail) =>
    vp(args, root, tail).pipe(
      Effect.flatMap(({ ok, output }) => {
        const { display, suggestions, errors } = summarizeTypecheck(output);
        const notes: Array<string> = [];
        if (suggestions > 0) {
          notes.push(`${suggestions} brand suggestion${suggestions === 1 ? "" : "s"} hidden`);
        }
        if (!ok && errors === 0) {
          notes.push("typecheck failed but printed no error diagnostics in TypeScript format.");
        }
        if (!ok || suggestions > 0)
          notes.push(`Full typecheck output saved to ${typecheckRawPath}.`);
        const trailer = notes.length > 0 ? `\n\n${notes.join("\n")}` : "";
        return fs.makeDirectory(path.dirname(typecheckRawPath), { recursive: true }).pipe(
          Effect.andThen(fs.writeFileString(typecheckRawPath, output)),
          Effect.as({ ok, output: `${display}${trailer}` }),
          Effect.catch((error) =>
            Effect.succeed({
              ok,
              output: `Could not save full typecheck output to ${typecheckRawPath}. ${error.message}\n\n${output}`,
            }),
          ),
        );
      }),
    );

  // Resolve without the lockfile in a temp copy to preserve the working tree and lockfile.
  // Copy mobile modules too: they are file: dependencies, not workspace packages.
  // Cached registry metadata limits this to patches stranded by local changes, not registry drift.
  const checkPatches = (tail: OutputTail) =>
    Effect.scoped(
      Effect.gen(function* () {
        const temp = yield* fs.makeTempDirectoryScoped({ prefix: "weave-patch-check-" });
        const copy = Effect.fnUntraced(function* (relative: string) {
          const dest = path.join(temp, relative);
          yield* fs.makeDirectory(path.dirname(dest), { recursive: true });
          yield* fs.copy(inRoot(relative), dest);
        });
        yield* copy("package.json");
        yield* copy("pnpm-workspace.yaml");
        for (const pkg of packages) yield* copy(`${pkg.dir}/package.json`);
        const modulesDir = "apps/mobile/modules";
        if (yield* fs.exists(inRoot(modulesDir))) {
          for (const entry of yield* fs.readDirectory(inRoot(modulesDir))) {
            const manifest = `${modulesDir}/${entry}/package.json`;
            if (yield* fs.exists(inRoot(manifest))) yield* copy(manifest);
          }
        }
        for (const extra of ["apps/mobile/deps", "apps/web/deps", "patches", ".pnpmfile.cjs"]) {
          if (yield* fs.exists(inRoot(extra))) yield* copy(extra);
        }
        const result = yield* vp(["install", "--lockfile-only", "--ignore-scripts"], temp, tail);
        if (result.ok || !result.output.includes("ERR_PNPM_UNUSED_PATCH")) return result;
        return {
          ok: false,
          output:
            `${result.output}\nUnused dependency patches: remove each patch named above from ` +
            "patchedDependencies in pnpm-workspace.yaml and from patches/, " +
            "update it to the version the install resolves, " +
            "or pin the dependency that pulls it in to the patched version.",
        };
      }),
    ).pipe(Effect.catch((error) => Effect.succeed({ ok: false, output: error.message })));

  // CI's Lint job checks that generated GraphQL operations match their sources.
  const graphql = ["apps/server", "packages/source-control-github"].filter((dir) =>
    files.some((file) => file.startsWith(`${dir}/`)),
  );
  const filters = (names: ReadonlyArray<string>) => names.flatMap((name) => ["--filter", name]);
  const typecheckWorkers = Math.min(concurrency, affected.length);
  const command = (name: string, args: ReadonlyArray<string>) => ({
    name,
    run: (tail: OutputTail) => vp(args, root, tail),
  });
  const progressPath = inRoot(`node_modules/.cache/check-changed-tests.${process.pid}`);
  yield* fs.makeDirectory(path.dirname(progressPath), { recursive: true });
  // A killed gate can leave its file, and a later one can get the same process id.
  yield* fs.remove(progressPath, { force: true });
  const readProgress = fs.readFileString(progressPath).pipe(Effect.orElseSucceed(() => ""));
  const compilerFiles = compilerApps.reduce((count, app) => count + app.names.length, 0);

  const steps: Array<Step<never>> = [
    ...(runPatchCheck ? [{ name: "unused patches", run: checkPatches }] : []),
    ...(present.length > 0
      ? [command("format", ["fmt", "--check", "--no-error-on-unmatched-pattern", ...present])]
      : []),
    ...(code.length > 0
      ? [command("lint", ["lint", "--no-error-on-unmatched-pattern", ...code])]
      : []),
    ...(runKnip
      ? knipPasses.map((args, index) => command(`knip ${index + 1}/${knipPasses.length}`, args))
      : []),
    ...graphql.map((dir) =>
      command(`graphql (${dir})`, ["run", "--filter", `./${dir}`, "generate", "--check"]),
    ),
    ...(affected.length > 0
      ? [
          {
            // `effect-tsgo tsrs --noEmit` writes nothing another package reads, so dependency order
            // only made dependents wait: --parallel cut a contracts change from 13 s to 9 s.
            name: `typecheck (${affected.length} packages)`,
            run: runTypecheck([
              "run",
              "--cache",
              "--parallel",
              "--concurrency-limit",
              String(typecheckWorkers),
              ...filters(affected),
              "typecheck",
            ]),
            weight: typecheckWorkers,
          },
        ]
      : []),
    // From the repo root, the root vite.config.ts hands each file to its package's config.
    ...(vitestTests.length > 0
      ? [
          {
            name: `test (${vitestTests.length} files)`,
            run: (tail: OutputTail) =>
              vp(
                [
                  "test",
                  "run",
                  // Naming a reporter drops Vitest's own, which this prints like.
                  "--reporter=agent",
                  "--reporter=./scripts/lib/test-progress-reporter.ts",
                  "--reporter=./scripts/lib/green-tests-reporter.ts",
                  ...vitestTests,
                ],
                root,
                tail,
                { CHECK_CHANGED_PROGRESS: progressPath },
              ).pipe(
                Effect.flatMap((result) =>
                  Effect.map(readProgress, (progress) => {
                    const missing = testFilesNotRun(root, vitestTests, progress);
                    if (!result.ok || missing.length === 0) return result;
                    const list = missing.map((file) => `\n  ${file}`).join("");
                    return { ok: false, output: `${result.output}\nVitest never ran:${list}` };
                  }),
                ),
                Effect.ensuring(Effect.ignore(fs.remove(progressPath, { force: true }))),
              ),
            progress: {
              read: readProgress,
              stallSeconds: TEST_STALL_SECONDS,
              maxSeconds: TEST_MAX_SECONDS,
            },
          },
        ]
      : []),
    ...(nodeTests.length > 0
      ? [
          command(`node --test (${nodeTests.length} files)`, [
            "exec",
            "node",
            "--test",
            ...nodeTests,
          ]),
        ]
      : []),
    ...(compilerApps.length > 0
      ? [
          {
            ...command(`react compiler (${compilerFiles} files)`, [
              "test",
              "run",
              // Runs beside the tests; two Vitest runs that share a cache race to rebuild it (ENOTEMPTY).
              "--fsModuleCachePath=node_modules/.vitest-cache-compiler",
              ...compilerApps.map((app) => app.test),
              "-t",
              compilerApps.flatMap((app) => app.pattern).join("|"),
            ]),
          },
        ]
      : []),
  ];

  const results = yield* runSteps(steps, { concurrency, timeoutSeconds });

  const summary = ["check:changed summary"];
  for (const result of results) {
    summary.push(`  ${result.outcome}  ${result.name}  ${result.time}`);
  }
  if (results.some((result) => result.outcome === "TIMEOUT")) {
    summary.push(
      "  TIMEOUT: a step was killed at its limit; its output before the kill is above. " +
        "A test that stopped reporting may hang; otherwise raise --timeout or lower --concurrency.",
    );
  }
  const ciOnly = Object.entries({
    "full test suites": outputs.test || outputs.test_web || outputs.test_server,
    build: outputs.build,
    rust: outputs.rust,
    "mobile native lint": outputs.mobile_native,
    "release smoke": outputs.release_smoke,
  }).flatMap(([job, runs]) => (runs ? [job] : []));
  if (ciOnly.length > 0) summary.push(`  CI also runs: ${ciOnly.join(", ")}`);
  const takenOver = green.size + passedWithChange.size;
  if (takenOver > 0) summary.push(`  ${takenOver} test files taken over from earlier passes`);
  if (!runPatchCheck) summary.push("  unused patch check skipped: no dependency files changed");
  if (!needsKnip) summary.push("  knip skipped: no code or manifest changed");
  else if (!runKnip)
    summary.push("  knip left to the nightly run: the commit hook has checked each commit");
  for (const { module, specifier, tests: count, throughImporters } of importers.skipped) {
    const through = specifier ? ` (${specifier})` : "";
    const selected = throughImporters ? "more tests one import away from" : "tests importing";
    summary.push(`  ${count} ${selected} ${module}${through} skipped: CI runs them`);
  }
  yield* Console.log(`\n${summary.join("\n")}`);

  if (results.some((result) => result.outcome !== "pass")) return false;
  // The checks may regenerate ignored files, which is no edit to the change.
  if (change && changeContent(change) === content)
    recordBrowserPasses({ ...change, now: yield* Clock.currentTimeMillis }, vitestTests);
  if ((yield* inputKey) !== key) {
    yield* Console.log("  pass not cached: files changed during the run");
    return true;
  }
  // Write then rename, so a concurrent run never reads half a file.
  const temp = `${cachePath}.${process.pid}`;
  yield* Effect.gen(function* () {
    yield* fs.makeDirectory(path.dirname(cachePath), { recursive: true });
    yield* fs.writeFileString(temp, yield* encodeCacheEntry({ key, summary }));
    yield* fs.rename(temp, cachePath);
  }).pipe(Effect.catch((error) => Console.warn(`  pass not cached: ${error.message}`)));
  return true;
});

export const checkChangedCommand = Command.make(
  "check-changed",
  {
    ref: Argument.String("ref").pipe(
      Argument.withDescription("Compare against the merge base with this ref."),
      Argument.optional,
    ),
    concurrency: Flag.Int("concurrency").pipe(
      Flag.withDescription(
        "Budget of parallel steps and typecheck workers; also CHECK_CHANGED_CONCURRENCY. Defaults to one per two cores and per 6 GiB of available memory.",
      ),
      Flag.optional,
    ),
    timeout: Flag.Int("timeout").pipe(
      Flag.withDescription(
        "Seconds before a step is killed; also CHECK_CHANGED_TIMEOUT. Defaults to 900.",
      ),
      Flag.optional,
    ),
  },
  (input) =>
    checkChanged(input).pipe(
      Effect.catch((message) => Console.error(message).pipe(Effect.as(false))),
      // exitCode, not a failed exit: runMain calls process.exit() on failure, and
      // piped stdout is asynchronous on macOS, so it would cut off step output.
      Effect.flatMap((ok) =>
        Effect.sync(() => {
          if (!ok) process.exitCode = 1;
        }),
      ),
    ),
).pipe(Command.withDescription("Run CI's fast checks for this branch's changes."));

if (import.meta.main) {
  Command.run(checkChangedCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}

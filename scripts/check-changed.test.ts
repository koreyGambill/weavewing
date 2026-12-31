// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect } from "vite-plus/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Option from "effect/Option";
import { afterAll, assert, describe, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";

import {
  comparisonBase,
  defaultConcurrency,
  gitLines,
  ignoredCheckInputs,
  makeOutputTail,
  runSteps,
  splitImportingTests,
  splitTests,
  summarizeTypecheck,
  unfinishedTestFiles,
  installMatchesLockfile,
  unscannedTests,
  type Step,
} from "./check-changed.ts";
import { decide, readWorkspace } from "../.github/scripts/ci-changes.cjs";

const GiB = 1024 ** 3;

describe("check:changed", () => {
  it("bounds the default concurrency by the scarcer of cores and available memory", () => {
    assert.strictEqual(defaultConcurrency(32, 128 * GiB), 16);
    assert.strictEqual(defaultConcurrency(32, 20 * GiB), 3);
    assert.strictEqual(defaultConcurrency(4, 15 * GiB), 2);
    assert.strictEqual(defaultConcurrency(4, 2 * GiB), 1);
    assert.strictEqual(defaultConcurrency(1, 64 * GiB), 1);
  });

  it("leaves docs and Sparkwing jobs inert", () => {
    const packages = readWorkspace();
    assert.deepStrictEqual(decide(["docs/user/install.md"], packages, false).affected, []);
    assert.deepStrictEqual(decide([".sparkwing/jobs/gate.ts"], packages, false).affected, []);
  });

  it.effect("keeps weighted steps within the budget, in order", () =>
    Effect.gen(function* () {
      const startedAt: Record<string, number> = {};
      let active = 0;
      let maxActive = 0;
      const step = (name: string, options: { weight?: number } = {}): Step<never> => {
        const slots = Math.min(options.weight ?? 1, 3);
        return {
          name,
          ...options,
          run: () =>
            Effect.gen(function* () {
              startedAt[name] = (yield* Clock.currentTimeMillis) / 1000;
              active += slots;
              maxActive = Math.max(maxActive, active);
              yield* Effect.sleep("1 second");
              active -= slots;
              return { ok: true, output: "" };
            }),
        };
      };
      const fiber = yield* runSteps(
        [
          step("light 1"),
          // Above the budget, so it holds every slot rather than never starting.
          step("heavy", { weight: 5 }),
          step("pair", { weight: 2 }),
          step("light 2"),
        ],
        { concurrency: 3, timeoutSeconds: 60 },
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("10 seconds");
      const results = yield* Fiber.join(fiber);

      assert.deepStrictEqual(
        results.map((result) => result.outcome),
        ["pass", "pass", "pass", "pass"],
      );
      assert.strictEqual(maxActive, 3);
      // Lighter steps queued behind the heavy one never start ahead of it.
      assert.deepStrictEqual(startedAt, {
        "light 1": 0,
        heavy: 1,
        pair: 2,
        "light 2": 2,
      });
    }),
  );

  it.effect("lets a test step run on while files finish, and names what stands still", () =>
    Effect.gen(function* () {
      const lines = ["start a.test.ts [web]", "start b.test.ts [web]", "start b.test.ts [node]"];
      let killedAt = 0;
      const step = (name: string, seconds: number, read: () => string): Step<never> => ({
        name,
        run: () =>
          Effect.sleep(`${seconds} seconds`).pipe(
            Effect.as({ ok: true, output: "done" }),
            Effect.onInterrupt(() =>
              Effect.map(Clock.currentTimeMillis, (now) => {
                if (name === "hangs") killedAt = now / 1000;
              }),
            ),
          ),
        progress: { read: Effect.sync(read), stallSeconds: 600, maxSeconds: 3600 },
      });
      let files = 0;
      const fiber = yield* runSteps(
        [
          // One file every 5 seconds: long past the other steps' timeout, and past 600 s.
          step("grows", 1500, () => "end x.test.ts\n".repeat(++files)),
          step("hangs", 1e6, () => `${lines.join("\n")}\n`),
          step("endless", 1e6, () => "end x.test.ts\n".repeat(++files)),
        ],
        { concurrency: 3, timeoutSeconds: 10 },
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("500 seconds");
      lines.push("end a.test.ts [web]", "end b.test.ts [node]");
      yield* TestClock.adjust("4000 seconds");
      const results = yield* Fiber.join(fiber);
      assert.deepStrictEqual(
        results.map(({ outcome, time }) => [outcome, time]),
        [
          ["pass", "1500.0s"],
          ["TIMEOUT", "killed: no test file finished for 600s"],
          ["TIMEOUT", "killed after 3600s"],
        ],
      );
      // 600 s after the check that saw the first file finished.
      assert.strictEqual(killedAt, 1105);
      // The last line is cut off, so it doesn't count.
      const progress = `${lines.join("\n")}\nend b.test.ts [we`;
      assert.deepStrictEqual(unfinishedTestFiles(progress), ["b.test.ts [web]"]);
    }),
  );

  it.effect("interrupts a step at its timeout and reports TIMEOUT, apart from FAIL", () =>
    Effect.gen(function* () {
      let interrupted = false;
      const fiber = yield* runSteps(
        [
          {
            name: "hangs",
            run: () =>
              Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => (interrupted = true)))),
          },
          { name: "fails", run: () => Effect.succeed({ ok: false, output: "error" }) },
          { name: "passes", run: () => Effect.succeed({ ok: true, output: "" }) },
        ],
        { concurrency: 3, timeoutSeconds: 10 },
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("9 seconds");
      assert.isFalse(interrupted);
      yield* TestClock.adjust("1 second");
      const results = yield* Fiber.join(fiber);

      assert.isTrue(interrupted);
      assert.deepStrictEqual(
        results.map(({ name, outcome, time }) => [name, outcome, time]),
        [
          ["hangs", "TIMEOUT", "killed after 10s"],
          ["fails", "FAIL", "0.0s"],
          ["passes", "pass", "0.0s"],
        ],
      );
    }),
  );

  it.effect("prints what a step wrote to its tail before the timeout killed it", () =>
    Effect.gen(function* () {
      const printed: Array<string> = [];
      const testConsole = {
        ...globalThis.console,
        log: (...args: ReadonlyArray<unknown>) => {
          printed.push(args.join(" "));
        },
      } satisfies Console.Console;
      const fiber = yield* runSteps(
        [
          {
            name: "test (2 files)",
            run: (tail) =>
              Effect.sync(() => tail.append(" ✓ src/finished.test.ts (3 tests) 40ms\n")).pipe(
                Effect.andThen(Effect.never),
              ),
          },
        ],
        { concurrency: 1, timeoutSeconds: 10 },
      ).pipe(Effect.provideService(Console.Console, testConsole), Effect.forkChild);
      yield* TestClock.adjust("10 seconds");
      yield* Fiber.join(fiber);

      assert.deepStrictEqual(printed, [
        "\n> vp test (2 files)  TIMEOUT  killed after 10s",
        " ✓ src/finished.test.ts (3 tests) 40ms",
      ]);
    }),
  );

  it("keeps only the end of a step's output and says how much it dropped", () => {
    const tail = makeOutputTail(8);
    tail.append("abcd");
    assert.strictEqual(tail.read(), "abcd");
    tail.append("efghij");
    assert.strictEqual(tail.read(), "[2 earlier characters dropped]\ncdefghij");
  });

  it("leaves browser tests that only import a change to the nightly run", () => {
    const changed = "apps/web/src/components/ChatView.browser.test.tsx";
    const unit = "apps/web/src/session-logic.test.ts";
    const importing = "apps/web/src/components/library/LibraryList.browser.test.tsx";
    assert.deepStrictEqual(
      splitImportingTests([changed, unit, importing], new Set([changed]), []),
      {
        now: [changed, unit],
        tonight: [importing],
      },
    );
  });

  it("leaves slow importing tests to the night, except where they guard the user's data", () => {
    const slow = "apps/server/src/git/GitManager.test.ts";
    const handoff = "apps/server/src/peer/ThreadHandoffWorkspace.test.ts";
    const removal = "apps/server/src/vcs/GitVcsDriverCore.test.ts";
    const quick = "apps/server/src/peer/PeerLinksHealth.test.ts";
    const all = [slow, handoff, removal, quick];
    const now = (changed: string, chosen: ReadonlyArray<string> = []) =>
      splitImportingTests(all, new Set(chosen), [changed]).now;
    assert.deepStrictEqual(now("packages/shared/src/threadLinks.ts"), [quick]);
    assert.deepStrictEqual(now("packages/shared/src/threadLinks.ts", [slow]), [slow, quick]);
    assert.deepStrictEqual(now("apps/server/src/peer/ThreadHandoff.ts"), [handoff, quick]);
    assert.deepStrictEqual(now("apps/server/src/peer/PeerForwarding.ts"), [quick]);
    assert.deepStrictEqual(now("apps/server/src/vcs/worktreeRemoval.ts"), [removal, quick]);
  });

  it("runs node:test files with node --test, not vitest", () => {
    assert.deepStrictEqual(
      splitTests([
        "apps/server/src/ws.test.ts",
        ".github/scripts/ci-changes.test.cjs",
        ".github\\scripts\\thread-transfer-report.test.cjs",
        ".sparkwing/lib/suites.test.ts",
        "scripts/check-changed.test.ts",
      ]),
      {
        vitestTests: ["apps/server/src/ws.test.ts", "scripts/check-changed.test.ts"],
        nodeTests: [
          ".github/scripts/ci-changes.test.cjs",
          ".github\\scripts\\thread-transfer-report.test.cjs",
          ".sparkwing/lib/suites.test.ts",
        ],
      },
    );
  });

  it("runs the tests that migrate to the latest migration when a migration changes", () => {
    const migrationTests = [
      "apps/server/src/persistence/reconcileV2PreviewMigration.test.ts",
      "apps/server/scripts/migrate-dev-db.test.ts",
    ];
    for (const file of [
      "apps/server/src/persistence/Migrations.ts",
      "apps/server/src/persistence/Migrations/142_ConnectionAttempts.ts",
    ]) {
      assert.includeMembers(unscannedTests([file], []), migrationTests);
    }
    // One that Migrations.ts does not import yet is still noticed.
    const unregistered = "apps/server/src/persistence/Migrations/999_BrandNew.ts";
    assert.include(
      unscannedTests([unregistered], []),
      "apps/server/src/persistence/Migrations.test.ts",
    );
    const other = unscannedTests(["apps/server/src/persistence/Sqlite.ts"], []);
    for (const test of migrationTests) assert.notInclude(other, test);
    for (const test of migrationTests) {
      assert.isTrue(NodeFS.existsSync(NodePath.join(import.meta.dirname, "..", test)), test);
    }
  });

  it("runs the guards that scan a source tree when a file in it changes", () => {
    const outbound = "apps/web/src/weavewingOutbound.test.ts";
    const css = [
      "apps/web/src/themeCssHooks.test.ts",
      "apps/web/src/cssHasSelectors.browser.test.ts",
    ];
    const server = [
      "apps/server/src/telemetry/WeavewingAnalytics.test.ts",
      "apps/server/src/profiles/callers.test.ts",
    ];
    const cases: Record<string, ReadonlyArray<string>> = {
      "apps/web/src/components/chat/NewImage.tsx": [outbound, ...css],
      "apps/web/src/index.css": css,
      "packages/shared/src/htmlRender.ts": [outbound],
      "packages/client-runtime/src/environment.ts": [outbound],
      "apps/server/src/profiles/brandNewFile.ts": server,
      "apps/mobile/src/features/feed/FeedPostBody.tsx": [
        "apps/mobile/src/dependency-graph.test.ts",
        "apps/mobile/src/features/threads/remoteMediaWiring.test.ts",
      ],
      "apps/mobile/package.json": ["scripts/vite-test-config.test.ts"],
      "packages/example/vite.config.ts": ["scripts/vite-test-config.test.ts"],
      "pnpm-workspace.yaml": ["scripts/vite-test-config.test.ts"],
    };
    for (const [file, guards] of Object.entries(cases)) {
      assert.deepStrictEqual(unscannedTests([file], []), guards, file);
      for (const guard of guards)
        assert.isTrue(NodeFS.existsSync(NodePath.join(import.meta.dirname, "..", guard)), guard);
    }
  });

  it("notices packages that were not installed again after the lockfile changed", () => {
    const packages = "lockfileVersion: '9.0'\n\npatchedDependencies:\n  list@3.7.2: aaa\n";
    const lockfile = `---\nlockfileVersion: '9.0'\npnpm: 12.14.0\n\n---\n${packages}`;
    assert.isTrue(installMatchesLockfile(lockfile, packages));
    assert.isTrue(installMatchesLockfile(packages, packages), "without pnpm's own packages");
    assert.isTrue(installMatchesLockfile(lockfile.replaceAll("\n", "\r\n"), packages));
    assert.isFalse(installMatchesLockfile(lockfile.replace("aaa", "bbb"), packages), "a patch");
  });

  it("hides brand suggestions but keeps the error that failed the typecheck step", () => {
    const output = [
      "~/apps/desktop$ effect-tsgo tsrs --noEmit ◉ cache hit, replaying",
      "src/app/DesktopApp.ts:61:76 - suggestion TS377141: Add a brand. effect(schemaClassMissingBrand)",
      "",
      "61 export class DesktopBackendPortUnavailableError extends Schema.TaggedError<DesktopBackendPortUnavailableError>()(",
      "                                                                             ~~~~~~~~~~~~~~~",
      "",
      "src/app/DesktopApp.ts:74:84 - suggestion TS377141: Add a brand. effect(schemaClassMissingBrand)",
      "",
      "74 export class DesktopDevelopmentBackendPortRequiredError extends Schema.TaggedError<Desktop>()(",
      "                                                                   ~~~~~~~~~~~~~~~",
      "",
      "~/apps/server$ effect-tsgo tsrs --noEmit",
      "src/ws.ts:12:7 - error TS2322: Type 'string' is not assignable to type 'number'.",
      "",
      "12   const port: number = host;",
      "           ~~~~",
      "",
      "vp run: 36/37 cache hit (97%), 36/37 successful",
    ].join("\n");
    const { display, suggestions, errors } = summarizeTypecheck(output);
    assert.strictEqual(suggestions, 2);
    assert.strictEqual(errors, 1);
    assert.notInclude(display, "suggestion TS377141");
    assert.notInclude(display, "DesktopBackendPortUnavailableError");
    assert.include(display, "error TS2322: Type 'string' is not assignable to type 'number'.");
    assert.include(display, "const port: number = host;");
    assert.include(display, "~/apps/server$ effect-tsgo tsrs --noEmit");
    assert.include(display, "vp run: 36/37 cache hit (97%), 36/37 successful");
  });

  it("counts zero errors when a package fails printing only suggestions, keeping the summary", () => {
    // The real failure: apps/server exited nonzero without a diagnostic, so the
    // one actionable fact is the run summary, not the 1000 suggestions above it.
    const output = [
      "~/apps/server$ effect-tsgo tsrs --noEmit",
      "~/packages/contracts$ effect-tsgo tsrs --noEmit ◉ cache hit, replaying",
      "src/peerLink.ts(20,54): suggestion TS377141: Add a brand. effect(schemaClassMissingBrand)",
      "src/peerLink.ts(33,10): suggestion TS377141: Add a brand. effect(schemaClassMissingBrand)",
      "vp run: 36/37 cache hit (97%), 36/37 successful",
    ].join("\n");
    const { display, suggestions, errors } = summarizeTypecheck(output);
    assert.strictEqual(suggestions, 2);
    assert.strictEqual(errors, 0);
    assert.notInclude(display, "suggestion TS377141");
    assert.include(display, "~/apps/server$ effect-tsgo tsrs --noEmit");
    assert.include(display, "vp run: 36/37 cache hit (97%), 36/37 successful");
  });

  it.effect("fails instead of returning an empty file list when git exits nonzero", () => {
    const spawner = (exitCode: number) =>
      ChildProcessSpawner.make(() =>
        Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.encodeText(Stream.make(exitCode === 0 ? "a.ts\nb.ts\n" : "")),
            stderr: Stream.encodeText(
              Stream.make(exitCode === 0 ? "" : "fatal: index file corrupt"),
            ),
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        ),
      );
    return Effect.gen(function* () {
      const listed = yield* gitLines("/repo", ["ls-files"]).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner(0)),
      );
      assert.deepStrictEqual(listed, ["a.ts", "b.ts"]);
      const error = yield* gitLines("/repo", ["ls-files"]).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner(128)),
        Effect.flip,
      );
      assert.strictEqual(
        error,
        "check:changed: git ls-files exited with 128: fatal: index file corrupt",
      );
    });
  });

  it("opens the built desktop app only for startup, settlement, and sidebar changes", () => {
    const packages = readWorkspace();
    const launches = (file: string) => decide([file], packages, false).outputs.desktop_launch;
    for (const file of [
      "apps/server/src/orchestration-v2/ThreadSettlementService.ts",
      "apps/server/src/persistence/Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts",
      "apps/web/src/components/sidebar/SidebarThreadRow.tsx",
      "apps/desktop/src/backend/DesktopBackendManager.ts",
      "apps/desktop/src/electron/ElectronProtocol.ts",
      "packages/contracts/src/settings.ts",
      "scripts/fixtures/desktop-launch/statev2.sqlite",
    ]) {
      assert.isTrue(launches(file), file);
    }
    for (const file of [
      "apps/server/src/orchestration-v2/ThreadSettlementService.test.ts",
      "apps/web/src/components/chat/ChatView.tsx",
      "apps/desktop/src/updates/DesktopRemoteUpdates.ts",
      "packages/contracts/src/orchestration.ts",
    ]) {
      assert.isFalse(launches(file), file);
    }
    // A script-only change still builds the app it opens.
    assert.isTrue(decide(["scripts/smoke-desktop-app.ts"], packages, false).outputs.build);
  });

  it.each([
    "packages/shared/src/testing/longTempDir.ts",
    "packages/shared/src/testing/providerEnv.ts",
    "packages/shared/src/testing/realDataGuard.ts",
  ])("tests every package when the shared test setup file %s changes", (file) => {
    assert.strictEqual(decide([file], readWorkspace(), false).outputs.test_packages, "");
  });
});

// Hooks export GIT_DIR and GIT_INDEX_FILE, and user config or the default
// ~/.config/git/ignore can ignore or sign fixture files.
// Git for Windows rejects the null device as a config path, so use an empty file.
const emptyConfigDir = NodeFS.mkdtempSync(
  NodePath.join(NodeOS.tmpdir(), "weave-check-changed-config-"),
);
const emptyConfig = NodePath.join(emptyConfigDir, "empty.gitconfig");
NodeFS.writeFileSync(emptyConfig, "");
afterAll(() => NodeFS.rmSync(emptyConfigDir, { recursive: true, force: true }));
const fixtureConfig = {
  "core.excludesFile": emptyConfig,
  "user.name": "Fixture",
  "user.email": "fixture@example.invalid",
};
const env = {
  // The landing gate runs this file with settings of its own.
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(?:GIT|CHECK_CHANGED)_/.test(name)),
  ),
  GIT_CONFIG_GLOBAL: emptyConfig,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_COUNT: String(Object.keys(fixtureConfig).length),
  ...Object.fromEntries(
    Object.entries(fixtureConfig).flatMap(([key, value], index) => [
      [`GIT_CONFIG_KEY_${index}`, key],
      [`GIT_CONFIG_VALUE_${index}`, value],
    ]),
  ),
};

// History A -> B -> C, with HEAD at C. Each remote's main points at A or B.
function fixture(remotes: Record<string, "A" | "B">) {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "weave-check-changed-")),
  );
  const commits: Record<string, string> = {};
  try {
    const write = (file: string, content: string) => {
      const path = NodePath.join(root, file);
      NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
      NodeFS.writeFileSync(path, content);
    };
    const git = (...args: Array<string>) =>
      NodeChildProcess.execFileSync("git", args, { cwd: root, encoding: "utf8", env }).trim();
    git("init");
    for (const name of ["A", "B", "C"]) {
      write(`${name}.txt`, name);
      git("add", ".");
      git("commit", "-m", name);
      commits[name] = git("rev-parse", "HEAD");
    }
    for (const [remote, commit] of Object.entries(remotes)) {
      git("remote", "add", remote, NodePath.join(root, "missing"));
      git("update-ref", `refs/remotes/${remote}/main`, commits[commit]!);
    }
  } catch (error) {
    NodeFS.rmSync(root, { recursive: true, force: true });
    throw error;
  }
  return {
    commits,
    root,
    [Symbol.dispose]() {
      NodeFS.rmSync(root, { recursive: true, force: true });
    },
  };
}

const inFixture = <A, E>(effect: Effect.Effect<A, E, ChildProcessSpawner.ChildProcessSpawner>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return yield* effect.pipe(
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make((command) => spawner.spawn(ChildProcess.setEnv(command, env))),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.runPromise);
const compare = (root: string, ref: Option.Option<string>) => inFixture(comparisonBase(root, ref));

it.each(["upstream", "team/upstream"])(
  "compares against %s/main when the fork's origin/main lags it",
  async (remote) => {
    using project = fixture({ origin: "A", [remote]: "B" });
    const result = await compare(project.root, Option.none());
    assert.strictEqual(result.base, project.commits.B);
    assert.strictEqual(result.ref, remote + "/main");
  },
);

it("compares against an explicit ref instead of the closest remote main", async () => {
  using project = fixture({ origin: "A", upstream: "B" });
  const result = await compare(project.root, Option.some("origin/main"));
  assert.strictEqual(result.base, project.commits.A);
  assert.strictEqual(result.ref, "origin/main");
});

it("lists the ignored inputs that main's pathspecs list, without entering node_modules", async () => {
  using project = fixture({});
  const git = (...args: Array<string>) =>
    NodeChildProcess.execFileSync("git", args, { cwd: project.root, encoding: "utf8", env });
  const write = (file: string, content = "") => {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(project.root, file)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(project.root, file), content);
  };
  write(".gitignore", "node_modules/\ndist/\n.generated/\n.env*\n*.gen.d.ts\nreplaced/\nskipped/");
  for (const file of ["replaced", "skipped"]) write(file);
  git("add", ".");
  git("commit", "-m", "files that directories replace");
  git("update-index", "--skip-worktree", "skipped");
  for (const file of ["replaced", "skipped"]) NodeFS.rmSync(NodePath.join(project.root, file));
  for (const file of [
    ".env.local",
    "src/types.gen.d.ts",
    "src/.generated/routes.ts",
    "dist/index.d.ts",
    "dist/node_modules/pkg/index.d.ts",
    "node_modules/pkg/index.d.ts",
    // A package folder left behind by a branch switch.
    "old/dist/a.d.ts",
    "old/node_modules/pkg/index.d.ts",
    "replaced/sub/a.d.ts",
    "skipped/a.d.ts",
  ])
    write(file);
  const command =
    "ls-files -o -i --exclude-standard -- :(glob)**/.generated/** :(glob)**/.astro/** :(glob)**/*.d.ts :(glob)**/.env* :(exclude,glob)**/node_modules/**";
  const old = git(...command.split(" "))
    .split("\n")
    .filter(Boolean)
    .sort();
  assert.includeMembers(old, ["old/dist/a.d.ts", "replaced/sub/a.d.ts", "skipped/a.d.ts"]);
  assert.deepStrictEqual(await inFixture(ignoredCheckInputs(project.root)), old);
});

function launcherFixture(committed: Record<string, string> = {}) {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "weave checks & (fixture) ")),
  );
  const write = (file: string, content: string) => {
    const path = NodePath.join(root, file);
    NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
    NodeFS.writeFileSync(path, content);
  };
  for (const file of [
    "scripts/check-changed.ts",
    "scripts/check-changed-command.ts",
    "scripts/lib/browser-passes.ts",
    "scripts/lib/green-tests-reporter.ts",
    "scripts/lib/green-tests.ts",
    "scripts/lib/importing-tests.ts",
    "scripts/lib/slow-tests.json",
    "scripts/lib/test-progress-reporter.ts",
    ".github/scripts/ci-changes.cjs",
  ]) {
    write(file, NodeFS.readFileSync(NodePath.join(import.meta.dirname, "..", file), "utf8"));
  }
  write(".gitignore", "node_modules/\nrecords/\n");
  write("pnpm-workspace.yaml", "packages:\n  - packages/*\n");
  write(
    "package.json",
    JSON.stringify({
      type: "module",
      scripts: {
        "knip:check:files": "knip --include files",
        "knip:check:exports": "knip --exports",
      },
    }),
  );
  write("packages/example/package.json", JSON.stringify({ name: "example" }));
  const source = "packages/example/space & (draft) %PATH% ! 研究.ts";
  write(source, "export const value = 1;\n");
  write(
    "node_modules/vite-plus/package.json",
    JSON.stringify({ type: "module", exports: { "./bin": "./cli.js" } }),
  );
  write(
    "node_modules/vite-plus/cli.js",
    `
    import fs from 'node:fs';
    import path from 'node:path';
    import { spawnSync } from 'node:child_process';
    const args = process.argv.slice(2);
    fs.writeFileSync(path.join(process.env.RECORDS, process.pid + '.json'), JSON.stringify({ args, cwd: process.cwd() }));
    if (args[0] === 'test' && process.env.FIXTURE_VITEST) {
      const test = spawnSync(process.execPath, [process.env.FIXTURE_VITEST, ...args.slice(1), '--maxWorkers=2'], { stdio: 'inherit' });
      if (test.error) throw test.error;
      process.exit(test.status ?? 1);
    }
    if (process.env.CHECK_CHANGED_PROGRESS)
      for (const file of args.filter((arg) => arg.includes('.test.')))
        fs.appendFileSync(process.env.CHECK_CHANGED_PROGRESS, 'end ' + process.cwd() + '/' + file + ' []\\n');
    console.log('fixture stdout: ' + args[0]);
    console.error('fixture stderr: ' + args[0]);
    if (args[0] === 'run' && args.includes('typecheck')) {
      console.log('~/packages/example$ effect-tsgo tsrs --noEmit');
      console.log('src/example.ts:1:40 - suggestion TS377141: Add a brand. effect(schemaClassMissingBrand)');
      console.log('');
      console.log('1 export class ExampleError extends Schema.TaggedError<ExampleError>()(');
      console.log('                                     ~~~~~~~~~~~~');
      console.log('');
      if (process.env.TYPECHECK_EMIT === 'error') {
        console.log('Compiler worker stopped unexpectedly.');
        console.log('\\x1b[31merror\\x1b[0m TS5058: The specified path does not exist.');
        console.log('');
      }
      console.log('vp run: 0/1 successful');
    }
    if (args[0] === 'lint' && process.env.WRITES) fs.appendFileSync(process.env.WRITES, '// written');
    if (args[0] === process.env.HANG_STEP) setInterval(() => {}, 1000);
    else process.exit(args[0] === process.env.FAIL_STEP ? 23 : 0);
  `,
  );
  // Select the Windows launcher without changing the Effect runtime's host platform.
  write(
    "scripts/check-changed.ts",
    NodeFS.readFileSync(NodePath.join(import.meta.dirname, "check-changed.ts"), "utf8").replace(
      "vitePlusCommand(args, platform)",
      'vitePlusCommand(args, "win32")',
    ),
  );
  for (const name of ["effect", "@effect/platform-node", "@weave/shared"]) {
    const dest = NodePath.join(root, "node_modules", name);
    NodeFS.mkdirSync(NodePath.dirname(dest), { recursive: true });
    NodeFS.symlinkSync(
      NodeFS.realpathSync(NodePath.join(import.meta.dirname, "node_modules", name)),
      dest,
      "junction",
    );
  }
  for (const [file, content] of Object.entries(committed)) write(file, content);
  const git = (...args: Array<string>) =>
    NodeChildProcess.execFileSync("git", args, { cwd: root, stdio: "pipe", env });
  git("init");
  git("add", ".");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=",
    "commit",
    "-m",
    "fixture",
  );
  const records = NodePath.join(root, "records");
  NodeFS.mkdirSync(records);
  return {
    root,
    source,
    write,
    run(failStep = "", extraEnv: Record<string, string> = {}) {
      return NodeChildProcess.spawnSync(process.execPath, ["scripts/check-changed.ts", "HEAD"], {
        cwd: root,
        encoding: "utf8",
        env: { ...env, TEMP: NodeOS.tmpdir(), RECORDS: records, FAIL_STEP: failStep, ...extraEnv },
      });
    },
    calls: (): Array<{ args: Array<string>; cwd: string }> =>
      NodeFS.readdirSync(records).map((file) =>
        JSON.parse(NodeFS.readFileSync(NodePath.join(records, file), "utf8")),
      ),
    [Symbol.dispose]() {
      NodeFS.rmSync(root, { recursive: true, force: true });
    },
  };
}

const vitest = NodePath.join(
  NodePath.dirname(
    NodeModule.createRequire(import.meta.resolve("vite-plus/test")).resolve("vitest/package.json"),
  ),
  "vitest.mjs",
);

it("fails and names a chosen test file that Vitest passes over", () => {
  using project = launcherFixture({
    "vite.config.ts":
      'export default { test: { globals: true, exclude: ["**/left-out.test.ts"] } };\n',
  });
  project.write("packages/example/runs.test.ts", 'test("runs", () => {});\n');
  project.write("packages/example/left-out.test.ts", 'test("never runs", () => {});\n');
  const result = project.run("", { FIXTURE_VITEST: vitest });
  expect(result.status, result.stdout + result.stderr).toBe(1);
  expect(result.stdout).toContain("Vitest never ran:\n  packages/example/left-out.test.ts\n");
});

it("does not take a longer path that ends the same for a chosen file", () => {
  using project = launcherFixture({
    "vite.config.ts":
      'export default { test: { globals: true, exclude: ["packages/example/a.test.ts"] } };\n',
    "nested/packages/example/a.test.ts": 'test("runs", () => {});\n',
  });
  project.write("packages/example/a.test.ts", 'test("never runs", () => {});\n');
  const result = project.run("", { FIXTURE_VITEST: vitest });
  expect(result.status, result.stdout + result.stderr).toBe(1);
  expect(result.stdout).toContain("Vitest never ran:\n  packages/example/a.test.ts\n");
});

it("runs the checks again for the landing gate, whatever an earlier run left", () => {
  using project = launcherFixture();
  project.write(project.source, "export const value = 2;\n");
  expect(project.run().status).toBe(0);
  expect(project.run("lint").stdout).toContain("Nothing changed since the last passing run.");
  expect(project.run("lint", { CHECK_CHANGED_CACHE: "off" }).status).toBe(1);
});

it("compiles a changed phone file with only the cases that name it", () => {
  const coverage = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "../apps/mobile/src/reactCompilerCoverage.test.ts"),
    "utf8",
  );
  const feed = "src/features/threads/ThreadFeed.tsx";
  const titles = [...coverage.matchAll(/^ {2}it\("([^"]+)"/gm)].map(([, title]) => title!);
  using project = launcherFixture({
    [`apps/mobile/${feed}`]: "export const feed = 1;\n",
    "apps/mobile/src/reactCompilerCoverage.test.ts": "",
  });
  project.write(`apps/mobile/${feed}`, "export const feed = 2;\n");
  expect(project.run().status).toBe(0);
  const step = project.calls().find(({ args }) => args.includes("-t"))!.args;
  const selects = new RegExp(step[step.indexOf("-t") + 1]!);
  expect([`compiles ${feed}`, ...titles].filter((title) => selects.test(title))).toEqual([
    `compiles ${feed}`,
    `caches the thread feed derivation in ${feed}`,
    "lists only files that exist",
  ]);
  // A case about one file that does not name it would run only at night.
  const cases = coverage.split(/^ {2}it/gm).slice(1);
  for (const [, file] of coverage.matchAll(/"(src\/[^"]+\.tsx?)"/g))
    for (const text of cases.filter(
      (text) => text.includes("compilerCachedCalls") && text.includes(`"${file}"`),
    ))
      expect(text.split("\n")[0]).toContain(file);
});

it("leaves out the server tests a landing's suite has passed, and says which run that was", () => {
  const server = "apps/server/src/thing.test.ts";
  using project = launcherFixture();
  project.write(server, "");
  project.write("packages/example/other.test.ts", "");
  const run = (suite: string) => {
    const before = project.calls().length;
    const result = project.run("", {
      CHECK_CHANGED_CACHE: "off",
      CHECK_CHANGED_SERVER_SUITE: suite,
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(project.calls().length).toBeGreaterThan(before);
    return result.stdout;
  };
  const tested = () =>
    project
      .calls()
      .filter(({ args }) => args[0] === "test")
      .map(({ args }) => args.filter((arg) => arg.endsWith(".test.ts")));
  expect(run("run-1, finished today")).toMatch(
    /Left out \d+ server test files: the whole server suite passed on exactly this tree in run-1, finished today\./,
  );
  expect(tested().flat()).toContain("packages/example/other.test.ts");
  expect(tested().flat()).not.toContain(server);
  expect(run("")).not.toContain("Left out");
  expect(tested().flat()).toContain(server);
});

it("takes a browser test over that passed with the same change, unless it is red on main", () => {
  using project = launcherFixture();
  for (const args of [
    ["remote", "add", "origin", "https://example.invalid/repo"],
    ["update-ref", "refs/remotes/origin/main", "HEAD"],
  ])
    NodeChildProcess.execFileSync("git", args, { cwd: project.root, env });
  const test = "apps/web/src/page.browser.test.tsx";
  project.write(test, "");
  const run = (failStep: string, red: ReadonlyArray<string> = [], writes = "") =>
    project.run(failStep, {
      CHECK_CHANGED_CACHE: "off",
      CHECK_CHANGED_GREEN_TESTS: NodePath.join(project.root, "node_modules/store"),
      CHECK_CHANGED_GREEN_TESTS_ENV: "fixture",
      CHECK_CHANGED_RED_ON_MAIN: JSON.stringify(red),
      WRITES: writes,
    });
  const takenOver =
    /passed with exactly this change:\n(?: {2}.*\n)*? {2}apps\/web\/src\/page\.browser\.test\.tsx \(passed in \S+, 0 minutes ago, main has moved by 0 commits\)/;
  // Only a run in which everything passed leaves a pass behind.
  expect(run("lint").stdout).not.toMatch(takenOver);
  expect(run("test").stdout).not.toMatch(takenOver);
  expect(run("", [], test).stdout).not.toMatch(takenOver);
  // Neither does one during which the change was edited, but a regenerated ignored file is no edit.
  expect(run("", [], "records/generated.d.ts").stdout).not.toMatch(takenOver);
  expect(run("").stdout).toMatch(takenOver);
  expect(run("", [test]).stdout).not.toMatch(takenOver);
  project.write(test, "// edited");
  expect(run("").stdout).not.toMatch(takenOver);
});

it("rejects a failing migration consumer when only a migration changes", () => {
  const migration = "apps/server/src/persistence/Migrations/001_fixture.ts";
  const scriptTest = "apps/server/scripts/migrate-dev-db.test.ts";
  const previewTest = "apps/server/src/persistence/reconcileV2PreviewMigration.test.ts";
  const failure = "migration gate fixture rejected the stale script";
  using project = launcherFixture({
    "vite.config.ts": "export default { test: { globals: true } };\n",
    [migration]: "export const fixture = 1;\n",
    [scriptTest]: `test("checks the migrated script database", () => { throw new Error(${JSON.stringify(failure)}); });\n`,
    [previewTest]: 'test("checks preview reconciliation", () => {});\n',
  });
  project.write(migration, "export const fixture = 2;\n");
  const result = project.run("", { FIXTURE_VITEST: vitest });
  const output = result.stdout + result.stderr;
  expect(result.status, output).toBe(1);
  expect(output).toContain(failure);
  expect(project.calls().find(({ args }) => args[0] === "test")?.args).toEqual(
    expect.arrayContaining([scriptTest, previewTest]),
  );
});

it("checks changed source paths through the Windows launcher", () => {
  using project = launcherFixture();
  project.write(project.source, "export const value = 2;\n");
  const result = project.run();
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const calls = project.calls();
  expect(calls.find(({ args }) => args[0] === "lint")).toEqual({
    args: ["lint", "--no-error-on-unmatched-pattern", project.source],
    cwd: project.root,
  });
  expect(calls.some(({ args }) => args[0] === "fmt" && args.includes(project.source))).toBe(true);
  expect(calls.some(({ args }) => args[0] === "run" && args.includes("typecheck"))).toBe(true);
  expect(calls.some(({ args }) => args[0] === "install")).toBe(false);
  expect(result.stdout).toContain("fixture stdout: lint");
  expect(result.stdout).toContain("fixture stderr: lint");
});

it("tests the importers of a deleted module and names a module with too many", () => {
  const hotTests = Object.fromEntries(
    Array.from({ length: 31 }, (_, index) => [
      `packages/example/hot/use${index}.test.ts`,
      'import { hot } from "../src/hot";\n',
    ]),
  );
  const screenTests = Object.fromEntries(
    Array.from({ length: 31 }, (_, index) => [
      `packages/example/screens/use${index}.test.ts`,
      'import { screen } from "../src/screen";\n',
    ]),
  );
  using project = launcherFixture({
    "packages/example/src/control.ts": "export const control = 1;\n",
    "packages/example/src/screen.ts":
      'import { control } from "./control";\nexport const screen = control;\n',
    ...screenTests,
    "packages/example/src/gone.ts": "export const gone = 1;\n",
    "packages/example/far/gone.test.ts": 'import { gone } from "../src/gone.ts";\n',
    "packages/example/src/hot.ts": "export const hot = 1;\n",
    ...hotTests,
  });
  NodeFS.rmSync(NodePath.join(project.root, "packages/example/src/gone.ts"));
  project.write("packages/example/src/hot.ts", "export const hot = 2;\n");
  project.write("packages/example/src/control.ts", "export const control = 2;\n");
  const result = project.run();
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const test = project.calls().find(({ args }) => args[0] === "test");
  expect(test?.args).toContain("packages/example/far/gone.test.ts");
  // Five of each, not none and not all.
  const count = (dir: string) =>
    test?.args.filter((arg) => arg.startsWith(`packages/example/${dir}/`)).length;
  expect([count("hot"), count("screens")]).toEqual([5, 5]);
  expect(result.stdout).toContain(
    "26 tests importing packages/example/src/hot.ts skipped: CI runs them",
  );
  expect(result.stdout).toContain(
    "26 more tests one import away from packages/example/src/control.ts skipped: CI runs them",
  );
});

it("lints an Astro component and runs knip when only it changed", () => {
  using project = launcherFixture();
  const page = "packages/example/Page.astro";
  project.write(page, "---\nconst title = 1;\n---\n<h1>{title}</h1>\n");
  const result = project.run();
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const calls = project.calls();
  expect(calls.find(({ args }) => args[0] === "lint")?.args).toEqual([
    "lint",
    "--no-error-on-unmatched-pattern",
    page,
  ]);
  const commands = calls.map(({ args }) => args);
  expect(commands).toContainEqual(["exec", "knip", "--include", "files"]);
  expect(commands).toContainEqual(["exec", "knip", "--exports"]);
});

it("leaves knip to the nightly run for the landing gate, and says so", () => {
  using project = launcherFixture();
  project.write(project.source, "export const value = 2;\n");
  const result = project.run("", { CHECK_CHANGED_KNIP: "off" });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toContain("knip left to the nightly run");
  expect(project.calls().some(({ args }) => args.includes("knip"))).toBe(false);
});

it.each(["install", "lint"])("reports a failing %s step with its output", (step) => {
  using project = launcherFixture();
  project.write(project.source, "export const value = 2;\n");
  project.write(
    "packages/example/package.json",
    JSON.stringify({ name: "example", version: "1.0.1" }),
  );
  const result = project.run(step);
  expect(result.status, result.stdout + result.stderr).toBe(1);
  const install = project.calls().find(({ args }) => args[0] === "install");
  expect(install?.args, result.stdout + result.stderr).toEqual([
    "install",
    "--lockfile-only",
    "--ignore-scripts",
  ]);
  expect(install?.cwd).not.toBe(project.root);
  expect(result.stdout + result.stderr).toContain(`fixture stdout: ${step}`);
  expect(result.stdout + result.stderr).toContain(`fixture stderr: ${step}`);
  expect(result.stdout).toContain(step === "install" ? "FAIL  unused patches" : "FAIL  lint");
  if (step === "lint") expect(result.stdout).toContain("pass  unused patches");
  expect(
    NodeFS.existsSync(NodePath.join(project.root, "node_modules/.cache/check-changed.json")),
  ).toBe(false);
});

it("hides typecheck suggestions from the gate log, saves the raw output, and flags a failure with no error", () => {
  using project = launcherFixture();
  project.write(project.source, "export const value = 2;\n");
  const swLog = NodePath.join(project.root, "check-changed.log");
  const result = project.run("run", { SW_LOG: swLog });
  expect(result.status, result.stdout + result.stderr).toBe(1);
  // The gate's stdout (teed to check-changed.log) no longer carries the noise.
  expect(result.stdout).not.toContain("suggestion TS377141");
  expect(result.stdout).toContain("1 brand suggestion hidden");
  expect(result.stdout).toContain("typecheck failed but printed no error diagnostics");
  expect(result.stdout).not.toContain("a package exited nonzero");
  expect(result.stdout).toContain("vp run: 0/1 successful");
  // The complete output, suggestions included, sits beside check-changed.log.
  const raw = NodeFS.readFileSync(
    NodePath.join(project.root, "check-changed-typecheck.log"),
    "utf8",
  );
  expect(raw).toContain("suggestion TS377141");
  expect(raw).toContain("vp run: 0/1 successful");
});

it.each([true, false])(
  "keeps fileless and other errors with a writable sidecar: %s",
  (writable) => {
    using project = launcherFixture();
    project.write(project.source, "export const value = 2;\n");
    const swLog = NodePath.join(project.root, "check-changed.log");
    const typecheckLog = NodePath.join(project.root, "check-changed-typecheck.log");
    if (!writable) NodeFS.mkdirSync(typecheckLog);

    const result = project.run("run", { SW_LOG: swLog, TYPECHECK_EMIT: "error" });
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stdout).toContain("Compiler worker stopped unexpectedly.");
    expect(result.stdout).toContain(
      "\x1b[31merror\x1b[0m TS5058: The specified path does not exist.",
    );
    expect(result.stdout).not.toContain("typecheck failed but printed no error diagnostics");
    if (writable) {
      expect(result.stdout).not.toContain("suggestion TS377141");
      expect(NodeFS.readFileSync(typecheckLog, "utf8")).toContain("suggestion TS377141");
    } else {
      expect(result.stdout).toContain("Could not save full typecheck output");
      expect(result.stdout).toContain("suggestion TS377141");
    }
  },
);

it.each([
  ["lint", "lint"],
  ["run", "typecheck (1 packages)"],
  ["install", "unused patches"],
])("prints a hung %s step's output when its timeout kills it", (command, step) => {
  using project = launcherFixture();
  project.write(project.source, "export const value = 2;\n");
  project.write(
    "packages/example/package.json",
    JSON.stringify({ name: "example", version: "1.0.1" }),
  );
  const result = project.run("", { HANG_STEP: command, CHECK_CHANGED_TIMEOUT: "3" });
  expect(result.status, result.stdout + result.stderr).toBe(1);
  const block = result.stdout
    .split(`> vp ${step}  TIMEOUT  killed after 3s`)[1]
    ?.split("\n> vp ")[0];
  expect(block, result.stdout).toContain(`fixture stdout: ${command}`);
  expect(block, result.stdout).toContain(`fixture stderr: ${command}`);
});

it("says to install before it runs anything when the packages are out of date", () => {
  using project = launcherFixture();
  project.write(project.source, "export const value = 2;\n");
  project.write("pnpm-lock.yaml", "list: new\n");
  project.write("node_modules/.pnpm/lock.yaml", "list: old\n");
  const stale = project.run();
  expect(stale.status).toBe(1);
  expect(stale.stdout + stale.stderr).toContain("Run `vp i`");
  expect(project.calls()).toEqual([]);
  project.write("node_modules/.pnpm/lock.yaml", "list: new\n");
  const installed = project.run();
  expect(installed.stdout + installed.stderr).not.toContain("Run `vp i`");
  expect(project.calls().length).toBeGreaterThan(0);
});

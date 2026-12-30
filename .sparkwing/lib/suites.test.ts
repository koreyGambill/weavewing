import assert from "node:assert/strict";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { test } from "node:test";

import * as CP from "node:child_process";

import type { Context } from "@sparkwing/sdk";

import type { Checkout } from "./checkout.ts";
import {
  everySuite,
  failingTestFiles,
  parseTaskList,
  receiptFor,
  recordReceipt,
  recordServerReceipt,
  serverResultFor,
  serverSuite,
  claimEvidence,
  suiteRan,
  suiteRoot,
  testedTree,
  writeReceipt,
} from "./suites.ts";

const list = `  typecheck: vp run -r --cache --concurrency-limit 4 typecheck
  @weave/contracts#typecheck: effect-tsgo tsrs --noEmit
  @weave/contracts#test: vp test run
  @weave/web#typecheck: effect-tsgo tsrs --noEmit
  @weave/monorepo#typecheck: vp run -r --cache --concurrency-limit 4 typecheck
  weave#typecheck:watch: effect-tsgo tsrs --noEmit --watch
`;

test("the task list names each package that defines the task, without the workspace root", () => {
  assert.deepEqual(parseTaskList(list, "typecheck"), ["@weave/contracts", "@weave/web"]);
  assert.deepEqual(parseTaskList(list, "test"), ["@weave/contracts"]);
  assert.deepEqual(parseTaskList("  weave#typecheck:watch: tsgo --watch\n  weave#typecheck: tsgo\n", "typecheck"), ["weave"]);
});

test("a task list with any line it cannot read fails instead of dropping packages", () => {
  assert.throws(() => parseTaskList(`${list}   @weave/web#test: vp test run\n`, "test"), /cannot read/);
  assert.throws(() => parseTaskList("error: no tasks\n", "typecheck"), /cannot read/);
  assert.throws(() => parseTaskList("\n", "typecheck"), /cannot read/);
});

test("failing test files are read from every suite log, once each", () => {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "suite-logs-"));
  try {
    FS.writeFileSync(
      Path.join(dir, "packages--weave-mobile.log"),
      " FAIL  |react| src/a.test.tsx > case one\n FAIL  |react| src/a.test.tsx > case two\n ✓ src/b.test.ts\n",
    );
    FS.writeFileSync(Path.join(dir, "test-server.log"), " FAIL  src/c.test.ts > case\n");
    FS.writeFileSync(Path.join(dir, "test-renders.log"), " FAIL  |renders (chromium)| test/d.renders.tsx > case\n");
    FS.writeFileSync(Path.join(dir, "notes.txt"), " FAIL  ignored.test.ts\n");
    assert.deepEqual(failingTestFiles(dir), [
      { log: "packages--weave-mobile", file: "src/a.test.tsx" },
      { log: "test-renders", file: "test/d.renders.tsx" },
      { log: "test-server", file: "src/c.test.ts" },
    ]);
    assert.deepEqual(failingTestFiles(Path.join(dir, "missing")), []);
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

const tree = "a".repeat(40);
const commit = "b".repeat(40);
const results = { web: "passed", server: "failed", packages: "passed" } as const;

test("a receipt matches only the full commit or tree id it records, with every suite's result", () => {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "suite-receipts-"));
  try {
    assert.equal(receiptFor(dir, { tree }), undefined);
    writeReceipt(dir, { commit, tree, results, finishedAt: "2026-11-27T02:00:00.000Z" });
    assert.equal(receiptFor(dir, { tree })?.commit, commit);
    assert.equal(receiptFor(dir, { commit })?.tree, tree);
    assert.equal(receiptFor(dir, { tree: tree.slice(0, 12) }), undefined);
    assert.equal(receiptFor(dir, { commit: "c".repeat(40) }), undefined);
    const other = "d".repeat(40);
    FS.writeFileSync(Path.join(dir, `${other}.json`), JSON.stringify({ commit, tree: other, results: { web: "passed" } }));
    assert.equal(receiptFor(dir, { tree: other }), undefined, "a receipt missing a suite");
    FS.writeFileSync(Path.join(dir, `${"e".repeat(40)}.json`), JSON.stringify({ commit, tree: other, results }));
    assert.equal(receiptFor(dir, { tree: other }), undefined, "a receipt filed under another tree");
    assert.throws(() => writeReceipt(dir, { commit: "abc", tree, results, finishedAt: "" }), /full object ids/);
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

test("only a clean checkout has a tested tree", () => {
  const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "tested-tree-"));
  const git = (...args: string[]) =>
    CP.execFileSync("git", ["-C", root, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
  try {
    git("init", "--initial-branch=main");
    FS.writeFileSync(Path.join(root, ".gitignore"), "node_modules/\n");
    FS.writeFileSync(Path.join(root, "a.ts"), "1\n");
    git("add", ".");
    git("commit", "-m", "first");
    FS.mkdirSync(Path.join(root, "node_modules"));
    assert.deepEqual(testedTree(root), { commit: git("rev-parse", "HEAD"), tree: git("rev-parse", "HEAD^{tree}") });
    FS.writeFileSync(Path.join(root, "b.ts"), "2\n");
    assert.equal(testedTree(root), undefined, "an untracked file");
    FS.rmSync(Path.join(root, "b.ts"));
    FS.writeFileSync(Path.join(root, "a.ts"), "3\n");
    assert.equal(testedTree(root), undefined, "an edited file");
  } finally {
    FS.rmSync(root, { recursive: true, force: true });
  }
});

test("a suite counts as run only when vitest ran test files in the log of each one selected", () => {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "suite-ran-"));
  const summary = " Test Files  1 failed | 321 passed (322)\n";
  try {
    assert.equal(suiteRan(dir, "web"), false, "no log");
    FS.writeFileSync(Path.join(dir, "test-web.log"), "failed to load config from vite.config.ts\n");
    assert.equal(suiteRan(dir, "web"), false, "crashed before testing");
    FS.writeFileSync(Path.join(dir, "test-web.log"), " Test Files  0 passed (0)\n");
    assert.equal(suiteRan(dir, "web"), false, "a summary with no test files");
    FS.writeFileSync(Path.join(dir, "test-web.log"), summary);
    assert.equal(suiteRan(dir, "web"), false, "the render scenarios have no log");
    FS.writeFileSync(Path.join(dir, "test-renders.log"), summary);
    assert.equal(suiteRan(dir, "web"), true, "ran with a failure");
    FS.writeFileSync(Path.join(dir, "packages--weave-a.log"), summary);
    FS.writeFileSync(Path.join(dir, "packages--weave-other.log"), summary);
    assert.equal(suiteRan(dir, "packages", []), false, "no package selected");
    assert.equal(suiteRan(dir, "packages", ["@weave/a", "@weave/b"]), false, "a selected package has no log");
    assert.equal(suiteRan(dir, "packages", ["@weave/a"]), true);
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

test("a suite run claims a new evidence directory and refuses one that exists", () => {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "suite-evidence-"));
  try {
    const claimed = Path.join(dir, "runs/suite");
    claimEvidence(claimed);
    assert.throws(() => claimEvidence(claimed), /already exists/, "a second run given the same directory");
    assert.throws(() => claimEvidence(dir), /already exists/, "an existing directory, even an empty one");
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

test("only --install in a Sparkwing branch checkout installs; otherwise --worktree is tested as it is", () => {
  const dir = FS.realpathSync(FS.mkdtempSync(Path.join(OS.tmpdir(), "suite-root-")));
  try {
    const developer = Path.join(dir, "code/weavewing");
    FS.mkdirSync(developer, { recursive: true });
    CP.execFileSync("git", ["-C", developer, "init", "--quiet"]);
    assert.equal(suiteRoot({ worktree: developer }, developer), developer);
    assert.throws(() => suiteRoot({}, developer), /Pass --worktree/);
    assert.throws(() => suiteRoot({ install: "true" }, developer), /--install refused/);
    assert.throws(() => suiteRoot({ install: "true", worktree: developer }, developer), /cannot take --worktree/);
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

test("only a run in a Sparkwing branch checkout writes a receipt, never a clean ordinary checkout", () => {
  const dir = FS.realpathSync(FS.mkdtempSync(Path.join(OS.tmpdir(), "record-receipt-")));
  const git = (root: string, ...args: string[]) =>
    CP.execFileSync("git", ["-C", root, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
  const repo = (root: string) => {
    FS.mkdirSync(root, { recursive: true });
    git(root, "init", "--initial-branch=main");
    FS.writeFileSync(Path.join(root, "a.ts"), "1\n");
    git(root, "add", ".");
    git(root, "commit", "-m", "first");
  };
  try {
    const receipts = Path.join(dir, "receipts");
    const ordinary = Path.join(dir, "code/weavewing");
    repo(ordinary);
    const clean = testedTree(ordinary)!;
    assert.equal(recordReceipt(receipts, ordinary, results, clean, clean), false);
    assert.equal(receiptFor(receipts, { tree: clean.tree }), undefined);

    const revision = Path.join(dir, "home/workspaces/revision-1");
    const committed = Path.join(revision, "checkout");
    repo(committed);
    git(committed, "checkout", "--quiet", "--detach");
    FS.chmodSync(Path.join(dir, "home/workspaces"), 0o700);
    FS.chmodSync(revision, 0o700);
    const tested = testedTree(committed)!;
    assert.equal(recordReceipt(receipts, committed, { ...results, packages: "not-run" }, tested, tested), false);
    assert.equal(recordReceipt(receipts, committed, results, tested, { ...tested, tree: "f".repeat(40) }), false);
    assert.equal(recordReceipt(receipts, committed, results, tested, tested), true);
    assert.equal(receiptFor(receipts, { tree: tested.tree })?.commit, tested.commit);

    const servers = Path.join(dir, "servers");
    assert.equal(recordServerReceipt(servers, ordinary, "passed", clean, clean), false);
    assert.equal(recordServerReceipt(servers, committed, "not-run", tested, tested), false);
    assert.equal(recordServerReceipt(servers, committed, "passed", tested, { ...tested, tree: "f".repeat(40) }), false);
    assert.equal(serverResultFor(servers, tested.tree), undefined);
    assert.equal(recordServerReceipt(servers, committed, "failed", tested, tested), true);
    assert.equal(serverResultFor(servers, tested.tree), "failed");
    assert.equal(recordServerReceipt(servers, committed, "passed", tested, tested), true);
    assert.equal(serverResultFor(servers, tested.tree), "passed");
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

test("web and server run side by side, packages wait for both, and one failure stops nothing", async () => {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "every-suite-"));
  const events: string[] = [];
  let release = () => {};
  const bothStarted = new Promise<void>((resolve) => (release = resolve));
  const suite = (name: string, logs: readonly string[], fails = false) => ({
    cores: 1,
    run: async () => {
      events.push(`start ${name}`);
      if (events.length === 2) release();
      await bothStarted;
      for (const log of logs) FS.writeFileSync(Path.join(dir, `${log}.log`), " Test Files  1 passed (1)\n");
      events.push(`end ${name}`);
      if (fails) throw new Error(`${name} broke`);
    },
  });
  try {
    const context = { log: { error: () => {} } } as unknown as Context;
    const checkout = { root: dir, evidence: dir, env: {} } as Checkout;
    const { results } = await everySuite(context, checkout, {
      web: suite("web", ["test-web", "test-renders"], true),
      server: suite("server", ["test-server"]),
      packages: suite("packages", []),
    }, () => []);
    assert.deepEqual(results, { web: "failed", server: "passed", packages: "not-run" });
    assert.deepEqual(events.slice(0, 2).sort(), ["start server", "start web"]);
    assert.equal(events[4], "start packages");
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed file runs once more on its own, is named when it passes, and stays red when it fails twice", async () => {
  const run = async (logs: Record<string, string>, alone: (file: string) => boolean) => {
    const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "again-"));
    const tried: string[] = [];
    const summary = " Test Files  1 failed | 9 passed (10)\n";
    const suite = (names: readonly string[]) => ({
      cores: 1,
      run: async () => {
        for (const name of names) FS.writeFileSync(Path.join(dir, `${name}.log`), (logs[name] ?? "") + summary);
        if (names.some((name) => logs[name])) throw new Error("failed");
      },
    });
    try {
      const run = await everySuite(
        { log: { error: () => {} } } as unknown as Context,
        { root: dir, evidence: dir, env: {} } as unknown as Checkout,
        { web: suite(["test-web", "test-renders"]), server: suite(["test-server"]), packages: suite(["packages--weave-a", "packages-knip"]) },
        () => ["@weave/a"],
        async ({ file }) => (tried.push(file), alone(file)),
      );
      return { ...run, tried };
    } finally {
      FS.rmSync(dir, { recursive: true, force: true });
    }
  };
  const fails = (...files: string[]) => files.map((file) => ` FAIL  ${file} > case\n`).join("");

  const chance = await run({ "test-web": fails("src/a.test.ts"), "packages--weave-a": fails("src/p.test.ts") }, () => true);
  assert.deepEqual(chance.results, { web: "passed", server: "passed", packages: "passed" });
  assert.deepEqual(chance.passedAgain, [
    { log: "test-web", file: "src/a.test.ts" },
    { log: "packages--weave-a", file: "src/p.test.ts" },
  ]);

  const twice = await run({ "test-server": fails("src/a.test.ts", "src/b.test.ts") }, (file) => file === "src/a.test.ts");
  assert.equal(twice.results.server, "failed");
  assert.deepEqual([twice.tried, twice.passedAgain], [["src/a.test.ts", "src/b.test.ts"], []]);

  const unused = await run({ "packages--weave-a": fails("src/p.test.ts"), "packages-knip": " FAIL  knip:check\n" }, (file) => file !== "knip:check");
  assert.equal(unused.results.packages, "failed", "unused code stays red beside a file that passes again");

  const outside = await run({ "test-server": `${fails("src/a.test.ts")}     Errors  1 error\n` }, () => true);
  assert.deepEqual([outside.results.server, outside.tried], ["failed", []], "an error outside any test");
  const elsewhere = await run({ "test-web": fails("src/a.test.ts"), "test-renders": "     Errors  1 error\n" }, () => true);
  assert.equal(elsewhere.results.web, "failed", "an error in another log of the suite");
  const broken = await run({ "test-web": fails(...Array.from({ length: 11 }, (_, index) => `src/${index}.test.ts`)) }, () => true);
  assert.deepEqual([broken.results.web, broken.tried], ["failed", []], "too many to be chance");
});

test("the server suite alone gives each failed file one more try", async () => {
  const run = async (alone: boolean) => {
    const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "server-suite-"));
    const suite = {
      cores: 1,
      run: async () => {
        FS.writeFileSync(Path.join(dir, "test-server.log"), " FAIL  src/a.test.ts > case\n Test Files  1 failed | 9 passed (10)\n");
        throw new Error("failed");
      },
    };
    try {
      return await serverSuite(
        { log: { error: () => {} } } as unknown as Context,
        { root: dir, evidence: dir, env: {} } as unknown as Checkout,
        suite,
        async () => alone,
      );
    } finally {
      FS.rmSync(dir, { recursive: true, force: true });
    }
  };
  assert.deepEqual(await run(true), { server: "passed", passedAgain: [{ log: "test-server", file: "src/a.test.ts" }] });
  assert.deepEqual(await run(false), { server: "failed", passedAgain: [] });
});

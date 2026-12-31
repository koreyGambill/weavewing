import assert from "node:assert/strict";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { test } from "node:test";

import { SERVER_RUN_PATHS, passedServerSuite, serverRunMissing, needsServerRun } from "./server-run.ts";
import { receiptFor, writeReceipt } from "./suites.ts";

const repository = Path.join(import.meta.dirname, "../..");
const migration = "apps/server/src/persistence/Migrations/900_Example.ts";

test("every listed path exists, so a moved file cannot leave the rule unnoticed", () => {
  const gone = SERVER_RUN_PATHS.filter((path) => {
    const found = FS.statSync(Path.join(repository, path), { throwIfNoEntry: false });
    return path.endsWith("/") ? !found?.isDirectory() : !found?.isFile();
  });
  assert.deepEqual(gone, []);
});

test("only the database and permissions ask for the server suite, and their tests alone do not", () => {
  const asks = [migration, "apps/server/src/auth/SessionStore.ts", "packages/contracts/src/clientRpcPermissions.ts"];
  assert.deepEqual(
    needsServerRun([
      ...asks,
      "apps/server/src/auth/SessionStore.test.ts",
      "apps/server/src/persistence/Migrations.test.ts",
      "apps/server/src/persistence/OrchestrationEventStore.ts",
      "apps/web/src/components/ChatView.tsx",
      "AGENTS.md",
    ]),
    asks,
  );
});

test("such a landing waits until the server suite passed on exactly its tree, alone or in a complete run", () => {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "server-run-"));
  const receipts = Path.join(dir, "full");
  const serverReceipts = Path.join(dir, "server");
  const tested = { commit: "b".repeat(40), tree: "a".repeat(40) };
  const missing = (files: readonly string[], on: typeof tested | undefined = tested) =>
    serverRunMissing({ files, tested: on, receipts, serverReceipts, root: "/work/weavewing" });
  const complete = (server: "passed" | "failed") =>
    writeReceipt(receipts, { ...tested, results: { web: "failed", server, packages: "passed" }, finishedAt: "" });
  const alone = (tree: string, server: "passed" | "failed") =>
    writeReceipt(serverReceipts, { ...tested, tree, server, passedAgain: [], finishedAt: "" });
  try {
    assert.equal(missing(["apps/web/src/main.tsx"]), undefined, "another landing never asks");
    assert.match(
      serverRunMissing({ files: [migration], tested: undefined, receipts, serverReceipts, root: "/work" })!,
      /Commit everything first/,
    );

    alone("c".repeat(40), "passed");
    const refusal = missing([migration])!;
    assert.match(refusal, /900_Example\.ts/);
    assert.match(refusal, /has not run on exactly this tree/);
    assert.ok(refusal.includes(`sparkwing run suite -C /work/weavewing --ref ${tested.commit} -- --suite server --install`));

    alone(tested.tree, "failed");
    assert.match(missing([migration])!, /The server suite failed on this tree/);
    alone(tested.tree, "passed");
    assert.equal(missing([migration]), undefined);
    assert.equal(receiptFor(receipts, tested), undefined, "a server run is no complete run");
    // Even if it were filed among the complete runs.
    writeReceipt(receipts, { ...tested, server: "passed", passedAgain: [], finishedAt: "" });
    assert.equal(receiptFor(receipts, tested), undefined);

    FS.rmSync(serverReceipts, { recursive: true });
    complete("failed");
    assert.match(missing([migration])!, /failed on this tree/);
    complete("passed");
    assert.equal(missing([migration]), undefined, "only its server suite counts");
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

test("a landing leaves out the server tests only after the whole suite passed on exactly its tree", () => {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "passed-suite-"));
  const receipts = Path.join(dir, "full");
  const serverReceipts = Path.join(dir, "server");
  const commit = "b".repeat(40);
  const tree = "a".repeat(40);
  const relied = (on: { tree: string } | undefined = { tree }, landing = true) =>
    passedServerSuite({ landing, tested: on, receipts, serverReceipts }).CHECK_CHANGED_SERVER_SUITE;
  const alone = (server: "passed" | "failed") =>
    writeReceipt(serverReceipts, { commit, tree, server, run: "run-1", passedAgain: [], finishedAt: "today" });
  const complete = (server: "passed" | "failed") =>
    writeReceipt(receipts, { commit, tree, results: { web: "failed", server, packages: "passed" }, run: "run-2", finishedAt: "today" });
  try {
    assert.equal(relied(), "", "no receipt");
    alone("passed");
    assert.equal(relied(), "run-1, finished today");
    assert.equal(relied({ tree: "c".repeat(40) }), "", "one file differs");
    assert.equal(passedServerSuite({ landing: true, tested: undefined, receipts, serverReceipts }).CHECK_CHANGED_SERVER_SUITE, "", "uncommitted files");
    assert.equal(relied({ tree }, false), "", "xwing app test");
    complete("failed");
    assert.equal(relied(), "", "two runs disagree");
    FS.rmSync(serverReceipts, { recursive: true });
    complete("passed");
    assert.equal(relied(), "run-2, finished today", "a complete run counts too");
    alone("failed");
    assert.equal(relied(), "");
    FS.rmSync(receipts, { recursive: true });
    FS.writeFileSync(Path.join(serverReceipts, `${tree}.json`), "{");
    assert.equal(relied(), "", "an unreadable receipt");
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

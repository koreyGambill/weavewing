import assert from "node:assert/strict";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { test } from "node:test";

import { COMPLETE_RUN_PATHS, completeRunMissing, needsCompleteRun } from "./complete-run.ts";
import { writeReceipt } from "./suites.ts";

const repository = Path.join(import.meta.dirname, "../..");
const migration = "apps/server/src/persistence/Migrations/900_Example.ts";

test("every listed path exists, so a moved file cannot leave the rule unnoticed", () => {
  const gone = COMPLETE_RUN_PATHS.filter((path) => {
    const found = FS.statSync(Path.join(repository, path), { throwIfNoEntry: false });
    return path.endsWith("/") ? !found?.isDirectory() : !found?.isFile();
  });
  assert.deepEqual(gone, []);
});

test("only the database and permissions ask for a complete run, and their tests alone do not", () => {
  const asks = [migration, "apps/server/src/auth/SessionStore.ts", "packages/contracts/src/clientRpcPermissions.ts"];
  assert.deepEqual(
    needsCompleteRun([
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

test("such a landing waits for a run in which every suite passed on exactly its tree", () => {
  const receipts = FS.mkdtempSync(Path.join(OS.tmpdir(), "complete-run-"));
  const tested = { commit: "b".repeat(40), tree: "a".repeat(40) };
  const missing = (files: readonly string[], on: typeof tested | undefined = tested) =>
    completeRunMissing({ files, tested: on, receipts, root: "/work/weavewing" });
  const receipt = (tree: string, server: "passed" | "failed") =>
    writeReceipt(receipts, { ...tested, tree, results: { web: "passed", server, packages: "passed" }, finishedAt: "" });
  try {
    assert.equal(missing(["apps/web/src/main.tsx"]), undefined, "another landing never asks");
    assert.equal(missing(["apps/web/src/main.tsx"], undefined), undefined);

    receipt("c".repeat(40), "passed");
    const refusal = missing([migration])!;
    assert.match(refusal, /900_Example\.ts/);
    assert.match(refusal, /No complete run has tested exactly this tree/);
    assert.ok(refusal.includes(`sparkwing run suite -C /work/weavewing --ref ${tested.commit} -- --full --install`));

    receipt(tested.tree, "failed");
    assert.match(missing([migration])!, /failed in: server\./);
    receipt(tested.tree, "passed");
    assert.equal(missing([migration]), undefined);
    assert.match(completeRunMissing({ files: [migration], tested: undefined, receipts, root: "/work" })!, /Commit everything first/);
  } finally {
    FS.rmSync(receipts, { recursive: true, force: true });
  }
});

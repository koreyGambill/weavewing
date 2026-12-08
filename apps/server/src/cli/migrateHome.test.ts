// @effect-diagnostics nodeBuiltinImport:off - The migration is exercised against real temporary directories.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { migrateHome } from "./migrateHome.ts";

const makeRoot = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "weave-migrate-home-"));

const seedLegacyHome = (root: string) => {
  const from = NodePath.join(root, ".t3");
  NodeFS.mkdirSync(NodePath.join(from, "userdata"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(from, "userdata", "statev2.sqlite"), "db");
  NodeFS.mkdirSync(NodePath.join(from, "worktrees", "repo", "feature"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(from, "worktrees", "repo", "feature", "file.txt"), "x");
  return { from, to: NodePath.join(root, ".weave") };
};

describe("migrateHome", () => {
  it.effect("copies the home, leaves worktrees in place and never changes the source", () =>
    Effect.gen(function* () {
      const { from, to } = seedLegacyHome(makeRoot());
      const result = yield* migrateHome({ from, to });
      assert.deepStrictEqual(result.copied, ["userdata"]);
      assert.deepStrictEqual(result.leftInPlace, ["worktrees"]);
      assert.strictEqual(
        NodeFS.readFileSync(NodePath.join(to, "userdata", "statev2.sqlite"), "utf8"),
        "db",
      );
      assert.isFalse(NodeFS.existsSync(NodePath.join(to, "worktrees")));
      assert.isTrue(NodeFS.existsSync(NodePath.join(from, "userdata", "statev2.sqlite")));
      assert.isTrue(NodeFS.existsSync(NodePath.join(from, "worktrees", "repo", "feature")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses to overwrite a home that already has data", () =>
    Effect.gen(function* () {
      const { from, to } = seedLegacyHome(makeRoot());
      NodeFS.mkdirSync(to);
      NodeFS.writeFileSync(NodePath.join(to, "keep"), "mine");
      const error = yield* Effect.flip(migrateHome({ from, to }));
      assert.strictEqual(error._tag, "MigrateHomeTargetExistsError");
      assert.strictEqual(NodeFS.readFileSync(NodePath.join(to, "keep"), "utf8"), "mine");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses while a server is running from the old home", () =>
    Effect.gen(function* () {
      const { from, to } = seedLegacyHome(makeRoot());
      NodeFS.writeFileSync(
        NodePath.join(from, "userdata", "server-runtime.json"),
        JSON.stringify({
          version: 1,
          pid: process.pid,
          port: 1,
          origin: "http://127.0.0.1:1",
          startedAt: "2026-01-01T00:00:00.000Z",
        }),
      );
      const error = yield* Effect.flip(migrateHome({ from, to }));
      assert.strictEqual(error._tag, "MigrateHomeServerRunningError");
      assert.isFalse(NodeFS.existsSync(to));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a missing source", () =>
    Effect.gen(function* () {
      const root = makeRoot();
      const error = yield* Effect.flip(
        migrateHome({ from: NodePath.join(root, ".t3"), to: NodePath.join(root, ".weave") }),
      );
      assert.strictEqual(error._tag, "MigrateHomeSourceMissingError");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

// @effect-diagnostics nodeBuiltinImport:off - proves the guard on the builtins it replaces.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

import { guardDataFolders } from "./realDataGuard.ts";

describe("guardDataFolders", () => {
  it("refuses and reports every way into the folder, and leaves its neighbours alone", async () => {
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "weave-data-guard-"),
    );
    const folder = NodePath.join(root.path, ".weave");
    const database = NodePath.join(folder, "userdata", "statev2.sqlite");
    const neighbour = NodePath.join(root.path, ".weave-other");
    NodeFS.mkdirSync(NodePath.dirname(database), { recursive: true });
    NodeFS.writeFileSync(database, "");
    NodeFS.writeFileSync(neighbour, "");

    const attempts: Record<string, () => unknown> = {
      stat: () => NodeFS.stat(database, () => {}),
      existsSync: () => NodeFS.existsSync(folder),
      "a relative path": () => NodeFS.readFileSync(NodePath.relative(process.cwd(), database)),
      writeFileSync: () => NodeFS.writeFileSync(database, "overwritten"),
      "a copy into it": () => NodeFS.copyFileSync(neighbour, database),
      "fs/promises": () => NodeFSP.readFile(database),
      sqlite: () => new NodeSqlite.DatabaseSync(database).exec("CREATE TABLE t (id)"),
      "a sqlite URL": () =>
        new NodeSqlite.DatabaseSync(`${NodeURL.pathToFileURL(database).href}?mode=ro`).prepare(
          "SELECT 1",
        ),
      "a child's argument": () =>
        NodeChildProcess.spawnSync(process.execPath, ["-e", "", "--", folder]),
      "a child's WEAVE_HOME": () =>
        NodeChildProcess.spawnSync(process.execPath, ["-e", ""], { env: { WEAVE_HOME: folder } }),
    };
    {
      using guard = guardDataFolders([folder]);
      for (const [name, attempt] of Object.entries(attempts)) {
        expect(attempt, name).toThrow("real Weavewing data");
        expect(guard.takeRefusals(), name).toHaveLength(1);
      }
      expect(NodeFS.readFileSync(neighbour, "utf8")).toBe("");
      expect(guard.takeRefusals()).toEqual([]);
    }
    expect(NodeFS.readFileSync(database, "utf8")).toBe("");
  });
});

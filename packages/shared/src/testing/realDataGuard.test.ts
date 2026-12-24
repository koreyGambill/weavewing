// @effect-diagnostics nodeBuiltinImport:off - proves the guard on the builtins it replaces.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

import { guardDataFolders } from "./realDataGuard.ts";

const makeHome = async () => {
  const root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "weave-data-guard-"));
  const home = NodePath.join(root.path, ".weave");
  const userdata = NodePath.join(home, "userdata");
  NodeFS.mkdirSync(userdata, { recursive: true });
  return {
    root: root.path,
    home,
    userdata,
    [Symbol.asyncDispose]: () => root[Symbol.asyncDispose](),
  };
};

describe("guardDataFolders", () => {
  it("refuses and reports every way into the folder, and leaves its neighbours alone", async () => {
    await using folders = await makeHome();
    const { home, userdata } = folders;
    const database = NodePath.join(userdata, "statev2.sqlite");
    const missing = NodePath.join(userdata, "missing.sqlite");
    const neighbour = NodePath.join(folders.root, ".weave-other");
    NodeFS.writeFileSync(database, "");
    NodeFS.writeFileSync(neighbour, "");

    const attempts: Record<string, () => unknown> = {
      stat: () => NodeFS.stat(database, () => {}),
      existsSync: () => NodeFS.existsSync(home),
      "a relative path": () => NodeFS.readFileSync(NodePath.relative(process.cwd(), database)),
      writeFileSync: () => NodeFS.writeFileSync(database, "overwritten"),
      "a copy into it": () => NodeFS.copyFileSync(neighbour, database),
      "fs/promises": () => NodeFSP.readFile(database),
      "a missing database": () => new NodeSqlite.DatabaseSync(missing),
      "a required DatabaseSync": () => {
        const { DatabaseSync } = NodeModule.createRequire(import.meta.url)(
          "node:sqlite",
        ) as typeof NodeSqlite;
        return new DatabaseSync(missing);
      },
      "a sqlite URL": () =>
        new NodeSqlite.DatabaseSync(`${NodeURL.pathToFileURL(database).href}?mode=ro`),
      "a child's argument": () =>
        NodeChildProcess.spawnSync(process.execPath, ["-e", "", "--", home]),
      "a path in a shell command": () => NodeChildProcess.execSync(`echo x > "${missing}"`),
      "a child's WEAVE_HOME": () =>
        NodeChildProcess.spawnSync(process.execPath, ["-e", ""], { env: { WEAVE_HOME: home } }),
    };
    {
      using guard = guardDataFolders([home]);
      for (const [name, attempt] of Object.entries(attempts)) {
        expect(attempt, name).toThrow("real Weavewing data");
        expect(guard.takeRefusals(), name).toHaveLength(1);
      }
      expect(NodeFS.readFileSync(neighbour, "utf8")).toBe("");
      expect(NodeFS.existsSync(NodePath.join(home, "vcs.json"))).toBe(false);
      expect(guard.takeRefusals()).toEqual([]);
    }
    expect(NodeFS.readFileSync(database, "utf8")).toBe("");
    expect(NodeFS.readdirSync(userdata)).toEqual(["statev2.sqlite"]);
  });

  it("allows a temporary folder inside the home, but never userdata", async () => {
    await using folders = await makeHome();
    const { home, userdata } = folders;
    const temporary = NodePath.join(home, "tmp");
    NodeFS.mkdirSync(temporary);
    const file = NodePath.join(temporary, "test.sqlite");

    using guard = guardDataFolders([home], [temporary]);
    using database = new NodeSqlite.DatabaseSync(file);
    database.exec("CREATE TABLE t (id)");
    expect(NodeFS.existsSync(file)).toBe(true);
    // Looking for a repository walks up through the home itself.
    expect(NodeFS.existsSync(NodePath.join(home, ".git"))).toBe(false);
    expect(guard.takeRefusals()).toEqual([]);
    expect(() => NodeFS.existsSync(userdata)).toThrow("real Weavewing data");

    using wide = guardDataFolders([home], [userdata]);
    expect(() => NodeFS.existsSync(userdata)).toThrow("real Weavewing data");
    expect(wide.takeRefusals()).toHaveLength(1);
  });
});

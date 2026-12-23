// @effect-diagnostics nodeBuiltinImport:off - replaces the builtins themselves, before any Effect runtime exists.
import type * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import { afterAll, afterEach } from "vite-plus/test";

import { LEGACY_HOME_DIR_NAME, WEAVE_HOME_DIR_NAME } from "../weaveHome.ts";

type Callable = (...args: ReadonlyArray<unknown>) => unknown;
type Exports = Record<string, unknown>;

const require = NodeModule.createRequire(import.meta.url);

const TWO_PATHS = /^(?:copyFile|cp|link|rename|symlink)(?:Sync)?$/;
const SPAWNS = ["exec", "execFile", "execFileSync", "execSync", "fork", "spawn", "spawnSync"];

function toPath(value: unknown): string | undefined {
  if (Buffer.isBuffer(value)) return NodePath.resolve(value.toString());
  if (value instanceof URL) return value.protocol === "file:" ? toPath(value.href) : undefined;
  if (typeof value !== "string" || value === "") return undefined;
  if (!value.startsWith("file:")) return NodePath.resolve(value);
  try {
    return NodeURL.fileURLToPath(value);
  } catch {
    return undefined;
  }
}

const isInside = (folder: string, path: string) => {
  const relative = NodePath.relative(folder, path);
  return relative.split(NodePath.sep)[0] !== ".." && !NodePath.isAbsolute(relative);
};

/**
 * Refuses file, SQLite and child process calls that name a path in `folders`, for this process.
 * Code under test may swallow the refusal, so `takeRefusals` also reports each one.
 */
export function guardDataFolders(folders: ReadonlyArray<string>) {
  const refusals: Array<string> = [];
  const restores: Array<() => void> = [];

  const check = (call: string, value: unknown) => {
    const path = toPath(value);
    if (path === undefined || !folders.some((folder) => isInside(folder, path))) return;
    const refusal = `${call} ${path}`;
    refusals.push(refusal);
    throw new Error(`A test reached for real Weavewing data: ${refusal}. Give it its own folder.`);
  };

  const guardCall = (
    exports: Exports,
    name: string,
    inspect: (args: Array<unknown>, self: unknown) => void,
  ) => {
    const original = exports[name];
    if (typeof original !== "function") return;
    exports[name] = new Proxy(original as Callable, {
      apply: (target, self, args) => {
        inspect(args, self);
        return Reflect.apply(target, self, args);
      },
    });
    restores.push(() => {
      exports[name] = original;
    });
  };

  const fs = require("node:fs") as typeof NodeFS;
  for (const [prefix, exports] of [
    ["fs.", fs as unknown as Exports],
    ["fs.promises.", fs.promises as unknown as Exports],
  ] as const) {
    for (const name of Object.keys(exports)) {
      if (!/^[a-z]/.test(name)) continue;
      guardCall(exports, name, (args) => {
        check(prefix + name, args[0]);
        if (TWO_PATHS.test(name)) check(prefix + name, args[1]);
      });
    }
  }

  // Imports of node:sqlite never see a replaced DatabaseSync, so its methods are guarded instead.
  // SQLite reads and writes no data before the first statement.
  const database = NodeSqlite.DatabaseSync.prototype;
  for (const name of ["exec", "prepare"]) {
    guardCall(database as unknown as Exports, name, (_args, self) => {
      check(`sqlite.${name}`, (self as NodeSqlite.DatabaseSync).location());
    });
  }

  const childProcess = require("node:child_process") as Exports;
  for (const name of SPAWNS) {
    guardCall(childProcess, name, (args) => {
      const call = `child_process.${name}`;
      for (const arg of args.flat()) {
        if (typeof arg === "string" && NodePath.isAbsolute(arg)) check(call, arg);
        if (typeof arg !== "object" || arg === null) continue;
        const { cwd, env } = arg as { cwd?: unknown; env?: NodeJS.ProcessEnv };
        check(call, cwd);
        check(call, env?.WEAVE_HOME);
        check(call, env?.T3CODE_HOME);
      }
    });
  }

  NodeModule.syncBuiltinESMExports();
  return {
    takeRefusals: () => refusals.splice(0),
    [Symbol.dispose]: () => {
      for (const restore of [...restores].reverse()) restore();
      NodeModule.syncBuiltinESMExports();
    },
  };
}

const realFolders = [NodeOS.homedir(), NodeOS.userInfo().homedir]
  .flatMap((home) => [WEAVE_HOME_DIR_NAME, LEGACY_HOME_DIR_NAME].map((n) => NodePath.join(home, n)))
  // A checkout under ~/.weave/worktrees is read by its own tests, parent folders included.
  .map((folder) =>
    isInside(folder, import.meta.dirname) ? NodePath.join(folder, "userdata") : folder,
  );
const realData = guardDataFolders(realFolders);

const failOnRefusals = () => {
  const refusals = realData.takeRefusals();
  if (refusals.length > 0) {
    throw new Error(`This test reached for real Weavewing data:\n${refusals.join("\n")}`);
  }
};
afterEach(failOnRefusals);
// Catches what ran outside a test, such as module setup and beforeAll.
afterAll(failOnRefusals);

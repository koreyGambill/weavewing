// @effect-diagnostics nodeBuiltinImport:off - replaces the builtins themselves, before any Effect runtime exists.
import type * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import { afterAll, afterEach, vi } from "vite-plus/test";

import { LEGACY_HOME_DIR_NAME, WEAVE_HOME_DIR_NAME } from "../weaveHome.ts";

type Callable = (...args: ReadonlyArray<unknown>) => unknown;
type Exports = Record<string, unknown>;

const require = NodeModule.createRequire(import.meta.url);

// Opening a database creates a missing file, so the constructor has to be refused. Node never
// passes a replaced DatabaseSync on to imports, so our sources import the patched exports here.
vi.mock("node:sqlite", () => require("node:sqlite") as typeof NodeSqlite);

const TWO_PATHS = /^(?:copyFile|cp|link|rename|symlink)(?:Sync)?$/;
const SPAWNS = ["exec", "execFile", "execFileSync", "execSync", "fork", "spawn", "spawnSync"];
const PATHS_IN_TEXT = /(?:[A-Za-z]:)?[\\/][^\s'"`;|&<>()=:]*/g;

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
 * Refuses file, SQLite and child process calls that name a path in `homes`, for this process.
 * A home that holds one of `inUse` is refused only under `userdata`, since Git and worktree code
 * looks up through every parent folder. Links into a home are not seen.
 * Code under test may swallow the refusal, so `takeRefusals` also reports each one.
 */
export function guardDataFolders(homes: ReadonlyArray<string>, inUse: ReadonlyArray<string> = []) {
  const folders = homes.map((home) =>
    inUse.some((path) => isInside(home, path)) ? NodePath.join(home, "userdata") : home,
  );
  const refusals: Array<string> = [];
  const restores: Array<() => void> = [];

  const check = (call: string, value: unknown) => {
    const path = toPath(value);
    if (path === undefined || !folders.some((folder) => isInside(folder, path))) return;
    // Every project under the user's home looks here for its version control setting.
    if (homes.some((home) => path === NodePath.join(home, "vcs.json"))) return;
    const refusal = `${call} ${path}`;
    refusals.push(refusal);
    throw new Error(`A test reached for real Weavewing data: ${refusal}. Give it its own folder.`);
  };

  const replace = (exports: Exports, name: string, handler: ProxyHandler<Callable>) => {
    const original = exports[name];
    if (typeof original !== "function") return;
    exports[name] = new Proxy(original as Callable, handler);
    restores.push(() => {
      exports[name] = original;
    });
  };

  const guardCall = (
    exports: Exports,
    name: string,
    inspect: (args: Array<unknown>, self: unknown) => void,
  ) =>
    replace(exports, name, {
      apply: (target, self, args) => {
        inspect(args, self);
        return Reflect.apply(target, self, args);
      },
    });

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

  const sqlite = require("node:sqlite") as typeof NodeSqlite;
  // A node_modules package that imports node:sqlite gets the original constructor, so it is refused
  // only at its first statement, after the open. ATTACH and worker threads are not covered.
  const statements = sqlite.DatabaseSync.prototype as unknown as Exports;
  for (const name of ["exec", "prepare"]) {
    guardCall(statements, name, (_args, self) => {
      check(`sqlite.${name}`, (self as NodeSqlite.DatabaseSync).location());
    });
  }
  guardCall(sqlite as unknown as Exports, "backup", (args) => check("sqlite.backup", args[1]));
  replace(sqlite as unknown as Exports, "DatabaseSync", {
    construct: (target, args, newTarget) => {
      check("new DatabaseSync", args[0]);
      return Reflect.construct(target, args, newTarget) as object;
    },
  });

  // Covers cwd, WEAVE_HOME, T3CODE_HOME, and absolute paths written out in a command or argument.
  // Not covered: relative arguments, `~` or `$HOME` in a shell command, paths in text that contain
  // spaces, and whatever the child opens by itself.
  const childProcess = require("node:child_process") as Exports;
  for (const name of SPAWNS) {
    guardCall(childProcess, name, (args) => {
      const call = `child_process.${name}`;
      for (const arg of args.flat()) {
        if (typeof arg === "string") {
          for (const path of [arg, ...(arg.match(PATHS_IN_TEXT) ?? [])]) {
            if (NodePath.isAbsolute(path)) check(call, path);
          }
        }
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

const realHomes = [NodeOS.homedir(), NodeOS.userInfo().homedir].flatMap((home) =>
  [WEAVE_HOME_DIR_NAME, LEGACY_HOME_DIR_NAME].map((name) => NodePath.join(home, name)),
);
const realData = guardDataFolders(realHomes, [NodeOS.tmpdir(), import.meta.dirname]);

const failOnRefusals = () => {
  const refusals = realData.takeRefusals();
  if (refusals.length > 0) {
    throw new Error(`This test reached for real Weavewing data:\n${refusals.join("\n")}`);
  }
};
afterEach(failOnRefusals);
// Catches what ran outside a test, such as module setup and beforeAll.
afterAll(failOnRefusals);

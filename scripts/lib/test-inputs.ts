// @effect-diagnostics nodeBuiltinImport:off - replaces the builtins themselves, before any Effect runtime exists.
// The green-tests reporter adds this file before a project's own setup files. It notes what a test
// file reads in the checkout: the modules it loads and the paths it passes to node:fs. A test that
// does something whose inputs cannot be seen, such as starting a program, says so and always runs.
import type * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterAll } from "vite-plus/test";

import type { InputKind } from "./green-tests.ts";

type Callable = (...args: ReadonlyArray<unknown>) => unknown;
type Exports = Record<string, unknown>;

declare module "vite-plus/test" {
  interface TaskMeta {
    greenTests?: { readonly inputs: Record<string, InputKind>; readonly unclear?: string };
  }
}

const require = NodeModule.createRequire(import.meta.url);
const fs = require("node:fs") as typeof NodeFS;
const childProcess = require("node:child_process") as Exports;
const workerThreads = require("node:worker_threads") as Exports;
const realpath = fs.realpathSync.native;
const root = NodePath.resolve(import.meta.dirname, "../..");

const inputs = new Map<string, InputKind>();
let unclear: string | undefined;
export const noted = () => ({ inputs: Object.fromEntries(inputs), unclear });
const giveUp = (reason: string) => {
  unclear ??= reason;
};

/** The path below the checkout, "" for the checkout itself, or undefined outside it. */
const inCheckout = (value: unknown): string | undefined => {
  let path: string;
  try {
    if (value instanceof URL || (typeof value === "string" && value.startsWith("file:")))
      path = NodeURL.fileURLToPath(value);
    else if (typeof value === "string" || Buffer.isBuffer(value))
      path = NodePath.resolve(String(value));
    else return undefined;
  } catch {
    return undefined;
  }
  const below = (absolute: string) => {
    const relative = NodePath.relative(root, absolute);
    return relative.split(NodePath.sep)[0] === ".." || NodePath.isAbsolute(relative)
      ? undefined
      : relative.replaceAll("\\", "/");
  };
  const direct = below(path);
  if (direct === undefined || !/(?:^|\/)node_modules(?:\/|$)/.test(direct)) return direct;
  // A workspace package is linked into node_modules; an installed one is covered by the lockfile.
  try {
    const real = below(realpath(path));
    return real !== undefined && /(?:^|\/)node_modules(?:\/|$)/.test(real) ? undefined : real;
  } catch {
    return undefined;
  }
};

const note = (value: unknown, kind: InputKind) => {
  const path = inCheckout(value);
  if (path === undefined) return;
  if (path === ".git" || path.startsWith(".git/")) return giveUp("reads the checkout's Git state");
  const known = inputs.get(path);
  if (known === undefined || kind === "tree" || (kind === "list" && known === "file"))
    inputs.set(path, kind);
};

const READS =
  /^(?:readFile|createReadStream|openAsBlob|stat|lstat|exists|access|readlink|realpath|opendir|readdir)(?:Sync)?$/;
const LISTS = /^(?:opendir|readdir)(?:Sync)?$/;
const TWO_PATHS = /^(?:copyFile|cp|link|rename|symlink)(?:Sync)?$/;
const COPIES = /^copyFile(?:Sync)?$/;

const watchFs = (name: string, args: ReadonlyArray<unknown>) => {
  if (LISTS.test(name)) {
    const options = args[1] as { recursive?: boolean } | undefined;
    return note(args[0], options?.recursive ? "tree" : "list");
  }
  if (READS.test(name)) return note(args[0], "file");
  if (
    /^open(?:Sync)?$/.test(name) &&
    (typeof args[1] === "function" || !args[1] || args[1] === "r")
  )
    return note(args[0], "file");
  if (COPIES.test(name) && inCheckout(args[1]) === undefined) return note(args[0], "file");
  // Writing, watching, globbing and copying folders.
  const paths = args.slice(0, TWO_PATHS.test(name) ? 2 : 1);
  if (paths.some((path) => inCheckout(path) !== undefined))
    giveUp(`calls fs.${name} in the checkout`);
};

const replace = (
  exports: Exports,
  name: string,
  inspect: (args: ReadonlyArray<unknown>) => void,
) => {
  const original = exports[name];
  if (typeof original !== "function") return;
  exports[name] = new Proxy(original as Callable, {
    apply: (target, self, args) => {
      inspect(args);
      return Reflect.apply(target, self, args);
    },
    construct: (target, args, newTarget) => {
      inspect(args);
      return Reflect.construct(target, args, newTarget) as object;
    },
  });
};

// `args[0]` of these is a descriptor or no path.
const NO_PATH = /^(?:f[a-z]*(?:Sync)?|close|read|readv|write|writev|unwatchFile|_.*)(?:Sync)?$/;
for (const exports of [fs, fs.promises] as unknown as ReadonlyArray<Exports>) {
  for (const name of Object.keys(exports)) {
    if (/^[a-z]/.test(name) && !NO_PATH.test(name))
      replace(exports, name, (args) => watchFs(name, args));
  }
}

const mentionsCheckout = (value: unknown): boolean =>
  typeof value === "string"
    ? value.includes(root) || (NodePath.isAbsolute(value) && inCheckout(value) !== undefined)
    : Array.isArray(value) && value.some(mentionsCheckout);

// Git in a folder of the test's own reads nothing here. Anything else can read whatever it likes.
const watchSpawn = (args: ReadonlyArray<unknown>) => {
  const command = String(args[0]);
  const argv: ReadonlyArray<unknown> = Array.isArray(args[1]) ? args[1] : [];
  const options = args.find(
    (arg): arg is { cwd?: unknown } =>
      typeof arg === "object" && arg !== null && !Array.isArray(arg),
  );
  const cwd = argv[0] === "-C" ? argv[1] : (options?.cwd ?? process.cwd());
  if (command === "git" && inCheckout(cwd) === undefined && !mentionsCheckout(argv)) return;
  giveUp(`starts ${NodePath.basename(command.split(" ")[0]!)}`);
};
for (const name of ["exec", "execFile", "execFileSync", "execSync", "fork", "spawn", "spawnSync"])
  replace(childProcess, name, watchSpawn);
replace(workerThreads, "Worker", () => giveUp("starts a worker thread"));
replace(require("node:sqlite") as Exports, "DatabaseSync", ([path]) => {
  if (path !== ":memory:" && inCheckout(path) !== undefined)
    giveUp("opens a database in the checkout");
});

NodeModule.syncBuiltinESMExports();
// Files Node loads itself, past Vite.
NodeModule.registerHooks({
  load: (url, context, nextLoad) => {
    if (url.startsWith("file:")) note(url, "file");
    return nextLoad(url, context);
  },
});

interface WorkerState {
  readonly evaluatedModules: {
    readonly idToModuleMap: ReadonlyMap<string, { readonly file: string }>;
  };
}

// Vitest runs after hooks in reverse, so this one, set up first, sees what the others read.
// oxlint-disable-next-line no-empty-pattern -- Vitest insists on a pattern to reach the second argument.
afterAll(({}, suite) => {
  const state = (globalThis as unknown as { __vitest_worker__?: WorkerState }).__vitest_worker__;
  const modules = state?.evaluatedModules.idToModuleMap;
  if (!modules?.size) giveUp("its loaded modules are unknown");
  for (const { file } of modules?.values() ?? []) {
    if (NodePath.isAbsolute(file)) note(file, "file");
  }
  const { inputs: seen, unclear: reason } = noted();
  suite.file.meta.greenTests = {
    inputs: seen,
    ...(reason === undefined ? {} : { unclear: reason }),
  };
});

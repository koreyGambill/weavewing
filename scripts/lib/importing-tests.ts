// @effect-diagnostics nodeBuiltinImport:off - a synchronous scan of the checkout with git grep.
// Finds the test files that import a changed module, for the changed-files gate.
// Vitest's `related` follows the whole import graph and selects most of a package,
// so this follows only the edges that most often break a test elsewhere:
//   - a test that imports or mocks the changed module,
//   - the tests beside a module that imports it (resolver.ts imports
//     compatibility.ts, so resolver.test.ts runs),
//   - a test that imports or mocks a module that imports it, and
//   - the same three for a package entry that re-exports it, such as `@weave/contracts`.
// A module or entry that would select more than `limit` tests adds only the `overLimit`
// nearest to its folder, and the rest is reported, because CI's full suites cover it.
// When only the third edge passes the limit, the first two all count.
// Known limits: docs/operations/development.md.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const path = NodePath.posix;
const TEST = /\.test\.[cm]?[jt]sx?$/;
const SOURCE = /\.[cm]?[jt]sx?$/;
const IMPORT =
  /\b(?:from|import|require|vi\.(?:mock|doMock|importActual|importMock))\s*\(?\s*["']([^"'\n]+)["']/g;
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const QUOTES = ['"', "'"];
// tsconfig `paths` aliases, by the directory whose files use them.
const ALIASES: ReadonlyArray<{ dir: string; prefix: string; target: string }> = [
  { dir: "apps/web/", prefix: "~/", target: "apps/web/src/" },
];

const stem = (file: string) => path.basename(file).replace(SOURCE, "");

// Workspace package specifiers (`@weave/shared/png`) mapped to the files they export.
const packageExports = (root: string, dirs: ReadonlyArray<string>) => {
  const specifiers = new Map<string, Array<string>>();
  for (const dir of dirs) {
    const manifestPath = NodePath.join(root, dir, "package.json");
    if (!NodeFS.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8"));
    if (typeof manifest.exports !== "object" || manifest.exports === null) continue;
    for (const [key, value] of Object.entries<unknown>(manifest.exports)) {
      const target =
        typeof value === "string"
          ? value
          : typeof value === "object" && value !== null
            ? Object.values(value).find((entry) => typeof entry === "string")
            : undefined;
      if (!key.startsWith(".") || key.includes("*") || typeof target !== "string") continue;
      const file = path.join(dir, target);
      const specifier = manifest.name + key.slice(1);
      specifiers.set(file, [...(specifiers.get(file) ?? []), specifier]);
    }
  }
  return specifiers;
};

// Files under `pathspecs` containing any needle. -z keeps non-ASCII names unquoted.
const grep = (root: string, needles: ReadonlyArray<string>, pathspecs: ReadonlyArray<string>) => {
  if (needles.length === 0) return [];
  const result = NodeChildProcess.spawnSync(
    "git",
    [
      "grep",
      "-l",
      "-z",
      "--untracked",
      "-F",
      ...needles.flatMap((needle) => ["-e", needle]),
    ].concat("--", ...pathspecs),
    // A git hook exports GIT_DIR, which would point this scan at another repository.
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
      ),
    },
  );
  if (result.error) throw result.error;
  // git grep exits 1 when nothing matches.
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`git grep exited with ${result.status}: ${result.stderr.trim()}`);
  }
  return result.stdout.split("\0").filter((file) => file && !file.includes("node_modules/"));
};

// The repository files an import specifier could name, before checking which exist.
const candidates = (
  importer: string,
  specifier: string,
  packages: ReadonlyMap<string, string> | undefined,
) => {
  const bare = specifier.replace(/\?.*$/, "");
  const fromPackage = packages?.get(bare);
  if (fromPackage) return [fromPackage];
  const alias = ALIASES.find(
    (entry) => importer.startsWith(entry.dir) && bare.startsWith(entry.prefix),
  );
  const raw = alias
    ? alias.target + bare.slice(alias.prefix.length)
    : bare.startsWith(".")
      ? path.join(path.dirname(importer), bare)
      : undefined;
  if (raw === undefined) return [];
  // "./" and "../dir/" name the same file as "." and "../dir".
  const base = raw.replace(/\/+$/, "");
  const withoutJs = base.replace(/\.([cm]?)js(x?)$/, ".$1ts$2");
  return [
    base,
    withoutJs,
    ...EXTENSIONS.map((extension) => base + extension),
    ...EXTENSIONS.map((extension) => `${base}/index${extension}`),
  ];
};

// By how many folders a test shares with the module, then by how far below them it lies.
const nearestFirst = (module: string, tests: ReadonlyArray<string>) => {
  const folders = path.dirname(module).split("/");
  const distance = (test: string) => {
    const own = path.dirname(test).split("/");
    const differs = own.findIndex((folder, index) => folder !== folders[index]);
    const shared = differs === -1 ? Math.min(own.length, folders.length) : differs;
    return { shared, below: own.length - shared };
  };
  return tests
    .map((test) => ({ test, ...distance(test) }))
    .toSorted((a, b) => b.shared - a.shared || a.below - b.below || (a.test < b.test ? -1 : 1))
    .map(({ test }) => test);
};

export const importingTests = (input: {
  readonly root: string;
  readonly packageDirs: ReadonlyArray<string>;
  readonly changed: ReadonlyArray<string>;
  readonly limit: number;
  /** How many tests a module over the limit still adds, besides those chosen for another reason. */
  readonly overLimit: number;
  readonly alreadyChosen?: ReadonlySet<string>;
}) => {
  const { root } = input;
  const exported = packageExports(root, input.packageDirs);
  const packages = new Map(
    [...exported].flatMap(([file, specifiers]) => specifiers.map((s) => [s, file] as const)),
  );
  // Each target mapped to the files that import it. Imports by package specifier
  // count only with `viaPackage`, so they fall under the entry's own limit.
  const importersOf = (
    targets: ReadonlyArray<string>,
    viaPackage: boolean,
    sources = EXTENSIONS.map((extension) => `*${extension}`),
  ) => {
    const files = new Set<string>();
    const add = (needles: ReadonlyArray<string>, pathspecs = sources) => {
      for (const file of grep(root, needles, pathspecs)) files.add(file);
    };
    if (viaPackage) add(targets.flatMap((file) => exported.get(file) ?? []));
    else {
      add(targets.filter((file) => stem(file) !== "index").map(stem));
      for (const index of targets.filter((file) => stem(file) === "index")) {
        const dir = path.dirname(index);
        const names = [path.basename(dir), `${path.basename(dir)}/`, "index"];
        // "/index." finds an index named with its extension, such as "./index.ts".
        add([...QUOTES.flatMap((quote) => names.map((name) => name + quote)), "/index."]);
        // ".", "./", ".." and "../" name an index only from inside its directory.
        add(
          QUOTES.flatMap((quote) => [`.${quote}`, `./${quote}`]),
          sources.map((source) => `${dir}/${source}`),
        );
      }
    }
    const wanted = new Set(targets);
    const importers = new Map(targets.map((target) => [target, new Set<string>()]));
    for (const file of files) {
      const text = NodeFS.readFileSync(NodePath.join(root, file), "utf8");
      for (const [, specifier] of text.matchAll(IMPORT)) {
        for (const candidate of candidates(file, specifier!, viaPackage ? packages : undefined)) {
          if (wanted.has(candidate) && candidate !== file) importers.get(candidate)!.add(file);
        }
      }
    }
    return importers;
  };
  const listings = new Map<string, Array<string>>();
  const testsBeside = (file: string) => {
    const dir = path.dirname(file);
    let entries = listings.get(dir);
    if (!entries) listings.set(dir, (entries = NodeFS.readdirSync(NodePath.join(root, dir))));
    const prefix = `${stem(file)}.`;
    return entries
      .filter((entry) => entry.startsWith(prefix) && TEST.test(entry))
      .map((entry) => path.join(dir, entry));
  };

  const tests = new Set<string>();
  const overLimit: Array<{
    readonly module: string;
    readonly specifier?: string;
    readonly throughImporters?: true;
    readonly files: ReadonlyArray<string>;
  }> = [];
  const select = (
    modules: ReadonlyMap<string, ReadonlySet<string>>,
    specifierOf: (module: string) => string | undefined,
  ) => {
    const between = new Set([...modules.values()].flatMap((files) => [...files]));
    const further = importersOf(
      [...between].filter((file) => !TEST.test(file)),
      false,
      EXTENSIONS.map((extension) => `*.test${extension}`),
    );
    for (const [module, importers] of modules) {
      const near = new Set<string>();
      for (const file of importers) {
        for (const test of TEST.test(file) ? [file] : testsBeside(file)) near.add(test);
      }
      const all = new Set(near);
      for (const file of importers) {
        for (const test of further.get(file) ?? []) all.add(test);
      }
      const specifier = specifierOf(module);
      const named = { module, ...(specifier ? { specifier } : {}) };
      if (near.size > input.limit) overLimit.push({ ...named, files: [...near] });
      else if (all.size > input.limit) {
        const files = [...all].filter((test) => !near.has(test));
        overLimit.push({ ...named, files, throughImporters: true });
      }
      const chosen = all.size <= input.limit ? all : near.size <= input.limit ? near : [];
      for (const test of chosen) tests.add(test);
    }
  };
  const changed = input.changed.filter((file) => SOURCE.test(file) && !TEST.test(file));
  const entries = new Set(changed.filter((file) => exported.has(file)));
  const direct = importersOf(changed, false);
  select(direct, () => undefined);
  for (const importers of direct.values()) {
    for (const file of importers) if (exported.has(file)) entries.add(file);
  }
  select(importersOf([...entries], true), (entry) => exported.get(entry)![0]);
  // Filled in last, so that these places go to tests nothing else has chosen.
  const chosen = (test: string) => tests.has(test) || input.alreadyChosen?.has(test) === true;
  // By name, and one after another, so that modules with the same importers get files of their own.
  for (const { module, files } of overLimit.toSorted((a, b) => (a.module < b.module ? -1 : 1))) {
    const open = files.filter((test) => !chosen(test));
    for (const test of nearestFirst(module, open).slice(0, input.overLimit)) tests.add(test);
  }
  const skipped = overLimit.flatMap(({ files, ...named }) => {
    const left = files.filter((test) => !chosen(test)).length;
    return left > 0 ? [{ ...named, tests: left }] : [];
  });
  return { tests: [...tests].sort(), skipped };
};

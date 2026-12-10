// @effect-diagnostics nodeBuiltinImport:off - a synchronous scan of the checkout with git grep.
// Finds the test files that import a changed module, for the changed-files gate.
// Vitest's `related` follows the whole import graph and selects most of a package,
// so this follows only the edges that most often break a test elsewhere:
//   - a test that imports the changed module,
//   - the tests beside a module that imports it (resolver.ts imports
//     compatibility.ts, so resolver.test.ts runs), and
//   - a test that imports a package entry that re-exports it, such as
//     `@weave/contracts`. An entry imported by more than `entryLimit` tests is
//     skipped and reported, because CI's full suites cover it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const path = NodePath.posix;
const TEST = /\.test\.[cm]?[jt]sx?$/;
const SOURCE = /\.[cm]?[jt]sx?$/;
const IMPORT = /\b(?:from|import)\s*\(?\s*["']([^"'\n]+)["']/g;
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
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
  const base = alias
    ? alias.target + bare.slice(alias.prefix.length)
    : bare.startsWith(".")
      ? path.join(path.dirname(importer), bare)
      : undefined;
  if (base === undefined) return [];
  const withoutJs = base.replace(/\.([cm]?)js(x?)$/, ".$1ts$2");
  return [
    base,
    withoutJs,
    ...EXTENSIONS.map((extension) => base + extension),
    ...EXTENSIONS.map((extension) => `${base}/index${extension}`),
  ];
};

export const importingTests = (input: {
  readonly root: string;
  readonly packageDirs: ReadonlyArray<string>;
  readonly changed: ReadonlyArray<string>;
  readonly entryLimit: number;
}) => {
  const { root } = input;
  const exported = packageExports(root, input.packageDirs);
  const packages = new Map(
    [...exported].flatMap(([file, specifiers]) => specifiers.map((s) => [s, file] as const)),
  );
  const contents = new Map<string, Array<string>>();
  const importsOf = (file: string) => {
    let specifiers = contents.get(file);
    if (!specifiers) {
      const text = NodeFS.readFileSync(NodePath.join(root, file), "utf8");
      specifiers = [...text.matchAll(IMPORT)].map((match) => match[1]!);
      contents.set(file, specifiers);
    }
    return specifiers;
  };
  // Files that import any of `targets`, found by grepping for the names an import would use.
  // Imports by package specifier count only with `viaPackage`, so they stay under the limit.
  const importersOf = (targets: ReadonlyArray<string>, viaPackage: boolean) => {
    const wanted = new Set(targets);
    const needles = new Set(
      targets.flatMap((file) =>
        viaPackage
          ? (exported.get(file) ?? [])
          : [stem(file) === "index" ? path.basename(path.dirname(file)) : stem(file)],
      ),
    );
    if (needles.size === 0) return [];
    const result = NodeChildProcess.spawnSync(
      "git",
      [
        "grep",
        "-l",
        "--untracked",
        "-F",
        ...[...needles].flatMap((needle) => ["-e", needle]),
        "--",
      ].concat(EXTENSIONS.map((extension) => `*${extension}`)),
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    // git grep exits 1 when nothing matches.
    if (result.status !== 0 && result.status !== 1) {
      throw new Error(`git grep failed: ${result.stderr.trim()}`);
    }
    return result.stdout
      .split("\n")
      .filter((file) => file && !file.includes("node_modules/") && !wanted.has(file))
      .filter((file) =>
        importsOf(file).some((specifier) =>
          candidates(file, specifier, viaPackage ? packages : undefined).some((candidate) =>
            wanted.has(candidate),
          ),
        ),
      );
  };
  const testsBeside = (file: string) => {
    const dir = NodePath.join(root, path.dirname(file));
    const prefix = `${stem(file)}.`;
    return NodeFS.readdirSync(dir)
      .filter((entry) => entry.startsWith(prefix) && TEST.test(entry))
      .map((entry) => path.join(path.dirname(file), entry));
  };

  const changed = input.changed.filter((file) => SOURCE.test(file) && !TEST.test(file));
  const tests = new Set<string>();
  const entries = new Set(changed.filter((file) => exported.has(file)));
  for (const importer of importersOf(changed, false)) {
    if (TEST.test(importer)) {
      tests.add(importer);
      continue;
    }
    for (const test of testsBeside(importer)) tests.add(test);
    if (exported.has(importer)) entries.add(importer);
  }
  const skipped: Array<{ specifier: string; tests: number }> = [];
  for (const entry of entries) {
    const entryTests = importersOf([entry], true).filter((file) => TEST.test(file));
    if (entryTests.length > input.entryLimit) {
      skipped.push({ specifier: exported.get(entry)![0]!, tests: entryTests.length });
      continue;
    }
    for (const test of entryTests) tests.add(test);
  }
  return { tests: [...tests].sort(), skipped };
};

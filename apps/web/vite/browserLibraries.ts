// @effect-diagnostics nodeBuiltinImport:off -- Vite config runs before any Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { Plugin, ResolvedConfig } from "vite-plus";

const FOLDERS = [
  "apps/web/src",
  "apps/web/test",
  "packages/client-runtime/src",
  "packages/contracts/src",
  "packages/shared/src",
];
// `import … from "x"`, the last line of a longer one, `import "x"`, `import("x")` and `vi.mock("x")`.
const IMPORTS = [
  /^\s*(?:(?:import|export)\s(?!\s*type\b)|\})[^"'`;]*?\bfrom\s*["']([^"'\s]+)["']/gm,
  /^\s*import\s*["']([^"'\s]+)["']/gm,
  /\b(?:import|vi\.(?:mock|doMock|importActual|importMock))\s*(?:<[^>]*>)?\(\s*["']([^"'\s]+)["']/g,
];
const LIBRARY = /^(?:@[\w-]+\/)?[\w-][\w.-]*(?:\/[\w./-]+)?$/;
const OURS_OR_NO_CODE = /^(?:@weave\/|node:)|\.(?:css|woff2?|wasm)$/;

/** The libraries that a file imports by name. */
export const librariesIn = (source: string) =>
  IMPORTS.flatMap((pattern) => [...source.matchAll(pattern)].map(([, name]) => name!)).filter(
    (name) => LIBRARY.test(name) && !OURS_OR_NO_CODE.test(name),
  );

/** The libraries that the web app and our packages import, with a file for each; unit tests aside. */
export const importedLibraries = (root: string) => {
  const found = new Map<string, string>();
  for (const folder of FOLDERS)
    for (const name of NodeFS.readdirSync(NodePath.join(root, folder), {
      recursive: true,
      encoding: "utf8",
    })) {
      const file = `${folder}/${name.replaceAll("\\", "/")}`;
      if (!/\.tsx?$/.test(file) || /(?<!\.browser)\.test\.tsx?$/.test(file)) continue;
      for (const library of librariesIn(NodeFS.readFileSync(NodePath.join(root, file), "utf8")))
        if (!found.has(library)) found.set(library, file);
    }
  return new Map([...found].toSorted(([a], [b]) => (a < b ? -1 : 1)));
};

/** Libraries that our code imports and no browser test needs, each with its reason. */
export const NOT_IN_BROWSER: Readonly<Record<string, string>> = {
  "@effect/platform-node/NodeHttpServer": "starts a real server for unit tests",
  "@fontsource-variable/inter": "is a style sheet, which Vite serves as it is",
  "@noble/curves/nist": "signs requests on the server, in packages/shared/src/dpop.ts",
  "ffi-rs": "calls the operating system, in packages/shared/src/managedPolicyFile.ts",
  parse5: "reads channel pages on the server, in packages/shared/src/feedPageHtml.ts",
  yaml: "reads files on the server, in packages/shared/src/schemaYaml.ts",
};

/**
 * Packages that only a package of ours can reach, so that `include` cannot name them. Vite finds them
 * by following our imports when it bundles.
 */
export const FOUND_BY_SCAN: ReadonlySet<string> = new Set([
  "get-east-asian-width",
  "hast-util-sanitize",
  "mdast-util-directive",
  "micromark-extension-directive",
  "micromark-util-character",
  "micromark-util-decode-string",
  "property-information",
  "rehype-raw",
  "rehype-sanitize",
  "remark-breaks",
  "remark-cjk-friendly",
  "remark-cjk-friendly-gfm-strikethrough",
  "three",
  "unbash",
]);

const packageOf = (library: string) =>
  library
    .split("/")
    .slice(0, library.startsWith("@") ? 2 : 1)
    .join("/");

/** Where Vite keeps the bundle. */
const BUNDLE_FOLDER = "apps/web/node_modules/.vite/vitest";
export const RELOAD_HINT =
  `A library was missing from the browser tests' bundle, so the page reloaded under a test. The next run has it. ` +
  `If this comes back, delete ${BUNDLE_FOLDER} and see apps/web/vite/browserLibraries.ts.`;

/**
 * What the browser tests' bundle depends on besides the installed packages and the configuration,
 * which Vite compares itself. Vite also compares the names of the plugins, so the hash in this one's
 * name makes it bundle again when our code imports another library. Without that it would find the
 * library in the middle of a run and reload the page under the test.
 */
export const browserLibraries = (root: string, imported = importedLibraries(root)) => {
  const names = [...imported.keys()].filter((name) => !(name in NOT_IN_BROWSER));
  const hash = NodeCrypto.createHash("sha256").update(names.join("\n")).digest("hex").slice(0, 12);
  const reached = (name: string) =>
    NodeFS.existsSync(NodePath.join(root, "apps/web/node_modules", packageOf(name)));
  return {
    include: names.filter(reached),
    /** What may be missing from the bundle, with a file that imports it. */
    unknown: names
      .filter((name) => !reached(name) && !FOUND_BY_SCAN.has(packageOf(name)))
      .map((name) => `${name} (${imported.get(name)})`),
    plugin: {
      name: `weave:browser-libraries-${hash}`,
      configResolved({ logger }: Pick<ResolvedConfig, "logger">) {
        const { info } = logger;
        logger.info = (message, options) => {
          info(message, options);
          if (message.includes("optimized dependencies changed. reloading"))
            logger.error(RELOAD_HINT);
        };
      },
    } satisfies Plugin,
  };
};

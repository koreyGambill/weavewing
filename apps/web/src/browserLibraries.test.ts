// @effect-diagnostics nodeBuiltinImport:off -- it reads the real source files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createLogger, optimizeDeps, resolveConfig } from "vite-plus";
import { expect, it } from "vite-plus/test";

import {
  browserLibraries,
  FOUND_BY_SCAN,
  importedLibraries,
  librariesIn,
  NOT_IN_BROWSER,
  RELOAD_HINT,
} from "../vite/browserLibraries";

const root = NodePath.resolve(import.meta.dirname, "../../..");
const imported = importedLibraries(root);

it("reads the libraries a file imports, in every form, and nothing else", () => {
  const source = `
import { a } from "plain";
import type { T } from "only-types";
import {
  b,
} from "@scope/long/part";
import "side-effect";
export * from "passed-on";
const c = await import("lazy");
vi.mock("mocked", () => ({}));
import { d } from "./ours";
import e from "@weave/shared/ours";
import "style.css";
const text = "not from a library";
`;
  expect(librariesIn(source).toSorted()).toEqual(
    ["@scope/long/part", "lazy", "mocked", "passed-on", "plain", "side-effect"].toSorted(),
  );
});

it("bundles again when our code imports another library, and takes that one in", () => {
  const before = browserLibraries(root, imported);
  const after = browserLibraries(root, new Map([...imported, ["react/new-part", "a.tsx"]]));
  expect(after.plugin.name).not.toBe(before.plugin.name);
  expect(after.include).toContain("react/new-part");
  expect(browserLibraries(root, new Map(imported)).plugin.name).toBe(before.plugin.name);
});

it("lists only libraries that our code still imports as not needed, each with its reason", () => {
  expect(Object.keys(NOT_IN_BROWSER).filter((library) => !imported.has(library))).toEqual([]);
  for (const reason of Object.values(NOT_IN_BROWSER)) expect(reason.length).toBeGreaterThan(15);
});

it("names a library that may be missing from the bundle, with the file that imports it", () => {
  // Add it to NOT_IN_BROWSER with a reason, or to FOUND_BY_SCAN when browser code uses it.
  expect(browserLibraries(root, imported).unknown).toEqual([]);
  const file = "packages/shared/src/new.ts";
  const withNew = new Map([...imported, ["unheard-of/part", file]]);
  expect(browserLibraries(root, withNew).unknown).toEqual([`unheard-of/part (${file})`]);
  const names = [...imported.keys()];
  const stale = [...FOUND_BY_SCAN].filter(
    (name) => !names.some((library) => library === name || library.startsWith(`${name}/`)),
  );
  expect(stale).toEqual([]);
});

it("names the folder to delete when a run reloads for a missing library", () => {
  const shown: Array<string> = [];
  const logger = createLogger("silent");
  logger.info = (message) => void shown.push(message);
  logger.error = (message) => void shown.push(message);
  browserLibraries(root, imported).plugin.configResolved({ logger });
  logger.info("something else");
  expect(shown).toEqual(["something else"]);
  logger.info("optimized dependencies changed. reloading");
  expect(shown.at(-1)).toBe(RELOAD_HINT);
  expect(RELOAD_HINT).toContain("apps/web/node_modules/.vite/vitest");
});

/** A small project with two libraries, bundled by Vite itself. */
function project() {
  const folder = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "weave-bundle-"));
  const at = (file: string) => NodePath.join(folder.path, file);
  const write = (file: string, content: string) => {
    NodeFS.mkdirSync(NodePath.dirname(at(file)), { recursive: true });
    NodeFS.writeFileSync(at(file), content);
  };
  for (const name of ["one", "two"]) {
    write(`node_modules/${name}/package.json`, JSON.stringify({ name, version: "1.0.0" }));
    write(`node_modules/${name}/index.js`, `export const ${name} = "${name}";\n`);
  }
  write("node_modules/.pnpm/lock.yaml", "patch: aaa\n");
  write("index.html", "");
  const bundled = at("cache/deps/_metadata.json");
  return {
    write,
    remove: (file: string) => NodeFS.rmSync(at(file)),
    [Symbol.dispose]: () => folder.remove(),
    /** Whether Vite bundled anew, and what the bundle holds. */
    async start(...libraries: Array<string>) {
      const { include, plugin } = browserLibraries(
        root,
        new Map(libraries.map((name) => [name, "a.tsx"])),
      );
      expect(include).toEqual([]);
      const config = await resolveConfig(
        {
          root: folder.path,
          configFile: false,
          cacheDir: at("cache"),
          customLogger: createLogger("silent"),
          plugins: [plugin],
          optimizeDeps: { include: libraries },
        },
        "serve",
      );
      await optimizeDeps(config);
      // Vite replaces the whole folder, and this file with it, when it bundles anew.
      const anew = !NodeFS.existsSync(at("cache/deps/seen"));
      write("cache/deps/seen", "");
      const { optimized } = JSON.parse(NodeFS.readFileSync(bundled, "utf8"));
      return { anew, holds: Object.keys(optimized).toSorted() };
    },
  };
}

it("reuses the bundle until the installed packages or the imported libraries change", async () => {
  using web = project();
  expect(await web.start("one")).toEqual({ anew: true, holds: ["one"] });
  expect(await web.start("one")).toEqual({ anew: false, holds: ["one"] });
  // pnpm's record of what it installed, in which a patch has its own checksum.
  web.write("node_modules/.pnpm/lock.yaml", "patch: bbb\n");
  expect((await web.start("one")).anew).toBe(true);
  expect((await web.start("one")).anew).toBe(false);
  expect(await web.start("one", "two")).toEqual({ anew: true, holds: ["one", "two"] });
});

it("bundles again after a run that was interrupted while it wrote the bundle", async () => {
  using web = project();
  await web.start("one");
  // Vite writes this file last, into a folder of its own that it then renames.
  web.remove("cache/deps/_metadata.json");
  web.write("cache/deps_temp_1/half.js", "export const");
  expect(await web.start("one")).toEqual({ anew: true, holds: ["one"] });
  expect((await web.start("one")).anew).toBe(false);
});

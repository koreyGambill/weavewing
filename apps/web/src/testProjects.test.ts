// @effect-diagnostics nodeBuiltinImport:off -- it lists the real test files.
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import { browserProjectFiles, neededBrowserProjects } from "../vite/testProjects";

const real = browserProjectFiles(NodePath.resolve(import.meta.dirname, ".."));
const needed = (...args: Array<string>) => neededBrowserProjects(args, () => real);
const all = { browser: true, renders: true };
const none = { browser: false, renders: false };
const server = "apps/server/src/ws.test.ts";

it("starts no browser project for a command that names only other test files", () => {
  expect(needed("run", server)).toEqual(none);
  expect(needed("run", "--reporter=json", "-t", "opens a tab", server)).toEqual(none);
  expect(needed("run", "src/a.test.ts", "scripts/b.test.mts", "src/c.test.tsx")).toEqual(none);
});

it("never leaves out a browser test, however a command names it", () => {
  expect(real.browser.length).toBeGreaterThan(200);
  const missed = real.browser.flatMap((file) => {
    const path = `apps/web/${file}`;
    const commands = [
      // The landing's check and `xwing app test`, then with --files, then by hand.
      ["run", "--reporter=agent", "--reporter=./scripts/lib/green-tests-reporter.ts", server, path],
      ["run", "--maxWorkers=2", "--reporter=agent", server, path],
      ["run", path],
      ["run", file, server],
      ["run", `./${path}`, server],
      ["run", NodePath.resolve(import.meta.dirname, "..", file), server],
      ["run", NodePath.basename(file)],
      ["run", NodePath.basename(file).toUpperCase(), server],
      ["run", NodePath.dirname(path)],
      ["run", NodePath.dirname(path), server],
      ["run", "-t", "opens a tab", path],
      ["run", path, "-t", "opens a tab", server],
      ["run", "--run", path, server],
      ["run", "--bail", "1", path, server],
    ];
    return commands.filter((command) => !needed(...command).browser);
  });
  expect(missed).toEqual([]);
});

it("keeps every project when a command names no single test file", () => {
  // The web suite, a whole run, a test's name alone, a folder, part of a name, and an unknown flag.
  expect(needed("run", "--passWithNoTests", "--project", "unit", "--project", "browser")).toEqual(
    all,
  );
  expect(needed("run")).toEqual(all);
  expect(needed("run", "-t", "opens a tab")).toEqual(all);
  expect(needed("run", "apps/web/src/components", server)).toEqual(all);
  expect(needed("run", "Sidebar", server)).toEqual(all);
  expect(needed("run", "--bail", "1", server)).toEqual(all);
  expect(needed("run", "--project", "renders")).toEqual(all);
});

it("shows every project to a tool that only reads the configuration", () => {
  expect(needed("--include", "files", "--no-config-hints")).toEqual(all);
  expect(needed("list", server)).toEqual(all);
  expect(needed()).toEqual(all);
});

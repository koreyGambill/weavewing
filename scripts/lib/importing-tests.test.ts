// @effect-diagnostics nodeBuiltinImport:off - builds a real workspace on disk for git grep.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { importingTests } from "./importing-tests.ts";

const WORKSPACE: Record<string, string> = {
  "packages/lib/package.json": JSON.stringify({
    name: "@x/lib",
    exports: { ".": "./src/index.ts", "./leaf": { types: "./src/leaf.ts" } },
  }),
  "packages/lib/src/index.ts": 'export * from "./leaf.ts";\n',
  "packages/lib/src/leaf.ts": "export const leaf = 1;\n",
  "packages/lib/src/user.ts": 'import { leaf } from "./leaf";\nexport const user = leaf;\n',
  "packages/lib/src/user.test.ts": 'import { user } from "./user.ts";\n',
  "packages/lib/src/screens.test.ts": 'import { user } from "./user";\n',
  "packages/lib/src/direct.test.ts": 'import { leaf } from "./leaf.js";\n',
  "packages/lib/src/mocked.test.ts": 'vi.mock("./leaf.ts", () => ({ leaf: 2 }));\n',
  "packages/lib/src/naïve.test.ts": 'import { leaf } from "./leaf";\n',
  "packages/lib/src/leafy.ts": "export const leafy = 2;\n",
  "packages/lib/src/leafy.test.ts": 'import { leafy } from "./leafy";\n',
  "packages/lib/src/usesGone.test.ts": 'import { gone } from "./gone";\n',
  "packages/lib/src/widgets/index.ts": "export const widget = 1;\n",
  "packages/lib/src/widgets/inner.test.ts": 'import { widget } from ".";\n',
  "packages/lib/src/widgets/explicit.test.ts": 'import { widget } from "./index";\n',
  "packages/lib/src/widgets/deep/deep.test.ts": 'import { widget } from "..";\n',
  "packages/lib/src/slash.test.ts": 'import { widget } from "./widgets/";\n',
  "packages/lib/src/widgets/typed.test.ts": 'import { widget } from "./index.ts";\n',
  "packages/lib/src/compiled.test.ts": 'import { widget } from "./widgets/index.js";\n',
  "apps/app/package.json": JSON.stringify({ name: "@x/app" }),
  "apps/app/src/entry.test.ts": 'import { leaf } from "@x/lib";\n',
  "apps/app/src/subpath.test.ts": 'import { leaf } from "@x/lib/leaf";\n',
  "apps/app/src/consumer.ts": 'import { leaf } from "@x/lib";\nexport const consumer = leaf;\n',
  "apps/app/src/consumer.test.ts": 'import { consumer } from "./consumer";\n',
  "apps/app/src/screens.test.ts": 'vi.mock("./consumer");\n',
  "apps/web/package.json": JSON.stringify({ name: "@x/web" }),
  "apps/web/src/store.ts": "export const store = 1;\n",
  "apps/web/src/components/Panel.browser.test.tsx": 'import { store } from "~/store";\n',
};

const PACKAGES = ["packages/lib", "apps/app", "apps/web"];
// Hooks export GIT_DIR and GIT_INDEX_FILE, which would point git at another repository.
const gitEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);

function withWorkspace(run: (root: string) => void, init = true) {
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "imp-")));
  try {
    for (const [file, text] of Object.entries(WORKSPACE)) {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(root, file), text);
    }
    if (init) NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd: root, env: gitEnv });
    run(root);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
}

const select = (
  root: string,
  changed: Array<string>,
  limit = 10,
  overLimit = 0,
  alreadyChosen: ReadonlySet<string> = new Set(),
) => importingTests({ root, packageDirs: PACKAGES, changed, limit, overLimit, alreadyChosen });

describe("importingTests", () => {
  it("selects tests that import a module or its importer, tests beside importers, and the same through entries", () =>
    withWorkspace((root) => {
      expect(select(root, ["packages/lib/src/leaf.ts"])).toEqual({
        tests: [
          "apps/app/src/consumer.test.ts",
          "apps/app/src/entry.test.ts",
          "apps/app/src/screens.test.ts",
          "apps/app/src/subpath.test.ts",
          "packages/lib/src/direct.test.ts",
          "packages/lib/src/mocked.test.ts",
          "packages/lib/src/naïve.test.ts",
          "packages/lib/src/screens.test.ts",
          "packages/lib/src/user.test.ts",
        ],
        skipped: [],
      });
    }));

  it("skips and names each module or entry that selects more tests than the limit", () =>
    withWorkspace((root) => {
      expect(select(root, ["packages/lib/src/leaf.ts"], 1)).toEqual({
        tests: ["apps/app/src/subpath.test.ts"],
        skipped: [
          { module: "packages/lib/src/leaf.ts", tests: 4 },
          { module: "packages/lib/src/index.ts", specifier: "@x/lib", tests: 2 },
        ],
      });
    }));

  it("adds the tests nearest to a module over the limit, besides those already chosen", () =>
    withWorkspace((root) => {
      const chosen = new Set(["packages/lib/src/direct.test.ts"]);
      const { tests, skipped } = select(root, ["packages/lib/src/leaf.ts"], 1, 2, chosen);
      expect(tests).toEqual([
        "apps/app/src/consumer.test.ts",
        "apps/app/src/entry.test.ts",
        "apps/app/src/subpath.test.ts",
        "packages/lib/src/mocked.test.ts",
        "packages/lib/src/naïve.test.ts",
      ]);
      expect(skipped).toEqual([{ module: "packages/lib/src/leaf.ts", tests: 1 }]);
    }));

  it("counts a test for every module over the limit that shares it, in any order", () =>
    withWorkspace((root) => {
      const dir = NodePath.join(root, "packages/lib/src/shared");
      NodeFS.mkdirSync(dir);
      for (const name of ["one", "two"]) NodeFS.writeFileSync(NodePath.join(dir, `${name}.ts`), "");
      for (let index = 0; index < 5; index++)
        NodeFS.writeFileSync(
          NodePath.join(dir, `use${index}.test.ts`),
          'import "./one";\nimport "./two";\n',
        );
      const modules = ["packages/lib/src/shared/one.ts", "packages/lib/src/shared/two.ts"];
      const result = select(root, modules, 4, 2);
      expect(result.tests).toHaveLength(2);
      expect(result.skipped.map(({ tests }) => tests)).toEqual([3, 3]);
      expect(select(root, modules.toReversed(), 4, 2).tests).toEqual(result.tests);
    }));

  it("prefers a test in the module's folder to one below it, and that to one elsewhere", () =>
    withWorkspace((root) => {
      const near = (count: number) =>
        select(root, ["packages/lib/src/widgets/index.ts"], 0, count).tests;
      expect(near(3)).not.toContain("packages/lib/src/widgets/deep/deep.test.ts");
      expect(near(4)).toContain("packages/lib/src/widgets/deep/deep.test.ts");
      expect(near(4).every((test) => test.startsWith("packages/lib/src/widgets/"))).toBe(true);
    }));

  it("keeps the direct tests and names the module when tests of its importers pass the limit", () =>
    withWorkspace((root) => {
      const { tests, skipped } = select(root, ["packages/lib/src/leaf.ts"], 4);
      expect(tests).toContain("packages/lib/src/direct.test.ts");
      expect(tests).not.toContain("packages/lib/src/screens.test.ts");
      expect(skipped).toEqual([
        { module: "packages/lib/src/leaf.ts", tests: 1, throughImporters: true },
      ]);
    }));

  it("finds an index imported as '.', '..', './index', with a trailing slash or by extension", () =>
    withWorkspace((root) => {
      expect(select(root, ["packages/lib/src/widgets/index.ts"]).tests).toEqual([
        "packages/lib/src/compiled.test.ts",
        "packages/lib/src/slash.test.ts",
        "packages/lib/src/widgets/deep/deep.test.ts",
        "packages/lib/src/widgets/explicit.test.ts",
        "packages/lib/src/widgets/inner.test.ts",
        "packages/lib/src/widgets/typed.test.ts",
      ]);
    }));

  it("selects the importers of a deleted module", () =>
    withWorkspace((root) => {
      expect(select(root, ["packages/lib/src/gone.ts"]).tests).toEqual([
        "packages/lib/src/usesGone.test.ts",
      ]);
    }));

  it("resolves a tsconfig path alias", () =>
    withWorkspace((root) => {
      expect(select(root, ["apps/web/src/store.ts"]).tests).toEqual([
        "apps/web/src/components/Panel.browser.test.tsx",
      ]);
    }));

  it("throws the spawn error when git cannot start", () =>
    expect(() => select(NodePath.join(NodeOS.tmpdir(), "imp-missing", "root"), ["a.ts"])).toThrow(
      /ENOENT/,
    ));

  it("throws git's own error when the scan cannot run", () =>
    withWorkspace((root) => {
      expect(() => select(root, ["packages/lib/src/leaf.ts"])).toThrow(/not a git repository/);
    }, false));

  it("scans its own root when a git hook has exported GIT_DIR", () =>
    withWorkspace((other) =>
      withWorkspace((root) => {
        const before = process.env.GIT_DIR;
        process.env.GIT_DIR = NodePath.join(other, ".git");
        try {
          expect(() => select(root, ["packages/lib/src/leaf.ts"])).toThrow(/not a git repository/);
        } finally {
          if (before === undefined) delete process.env.GIT_DIR;
          else process.env.GIT_DIR = before;
        }
      }, false),
    ));
});

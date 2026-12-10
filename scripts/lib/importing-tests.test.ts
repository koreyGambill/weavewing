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
  "packages/lib/src/direct.test.ts": 'import { leaf } from "./leaf.js";\n',
  "packages/lib/src/leafy.ts": "export const leafy = 2;\n",
  "packages/lib/src/leafy.test.ts": 'import { leafy } from "./leafy";\n',
  "apps/app/package.json": JSON.stringify({ name: "@x/app" }),
  "apps/app/src/entry.test.ts": 'import { leaf } from "@x/lib";\n',
  "apps/app/src/subpath.test.ts": 'import { leaf } from "@x/lib/leaf";\n',
  "apps/web/package.json": JSON.stringify({ name: "@x/web" }),
  "apps/web/src/store.ts": "export const store = 1;\n",
  "apps/web/src/components/Panel.browser.test.tsx": 'import { store } from "~/store";\n',
};

const PACKAGES = ["packages/lib", "apps/app", "apps/web"];

function withWorkspace(run: (root: string) => void) {
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "imp-")));
  try {
    for (const [file, text] of Object.entries(WORKSPACE)) {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(root, file), text);
    }
    NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd: root });
    run(root);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
}

describe("importingTests", () => {
  it("selects direct importers, tests beside importers, and entry importers", () =>
    withWorkspace((root) => {
      const result = importingTests({
        root,
        packageDirs: PACKAGES,
        changed: ["packages/lib/src/leaf.ts"],
        entryLimit: 5,
      });
      expect(result).toEqual({
        tests: [
          "apps/app/src/entry.test.ts",
          "apps/app/src/subpath.test.ts",
          "packages/lib/src/direct.test.ts",
          "packages/lib/src/user.test.ts",
        ],
        skipped: [],
      });
    }));

  it("leaves a package entry with too many importing tests to CI and reports it", () =>
    withWorkspace((root) => {
      const result = importingTests({
        root,
        packageDirs: PACKAGES,
        changed: ["packages/lib/src/leaf.ts"],
        entryLimit: 0,
      });
      expect(result.tests).toEqual([
        "packages/lib/src/direct.test.ts",
        "packages/lib/src/user.test.ts",
      ]);
      expect(result.skipped).toEqual(
        expect.arrayContaining([
          { specifier: "@x/lib/leaf", tests: 1 },
          { specifier: "@x/lib", tests: 1 },
        ]),
      );
    }));

  it("resolves a tsconfig path alias", () =>
    withWorkspace((root) => {
      expect(
        importingTests({
          root,
          packageDirs: PACKAGES,
          changed: ["apps/web/src/store.ts"],
          entryLimit: 5,
        }).tests,
      ).toEqual(["apps/web/src/components/Panel.browser.test.tsx"]);
    }));
});

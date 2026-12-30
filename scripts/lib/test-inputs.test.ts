// @effect-diagnostics nodeBuiltinImport:off - calls the builtins that the traced tests call.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import { noted } from "./test-inputs.ts";

const root = NodePath.resolve(import.meta.dirname, "../..");

// One test: a file whose inputs became unclear stays so.
it("notes what a test reads in the checkout until it does something that cannot be seen", async () => {
  NodeFS.readFileSync(NodePath.join(root, "README.md"));
  await NodeFSP.readFile(NodePath.join(root, "AGENTS.md"));
  NodeFS.readdirSync(NodePath.join(root, "docs/user"));
  NodeFS.existsSync(NodePath.join(root, "not-there.txt"));
  NodeFS.readFileSync(NodePath.join(root, "scripts/node_modules/@weave/shared/package.json"));
  NodeFS.readFileSync(NodePath.join(root, "node_modules/vite-plus/package.json"));
  NodeModule.createRequire(import.meta.url)("../../.github/scripts/ci-changes.cjs");
  const own = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "test-inputs-"));
  try {
    NodeFS.writeFileSync(NodePath.join(own, "a.txt"), "a");
    NodeChildProcess.execFileSync("git", ["init", "--quiet"], { cwd: own });
    const { inputs, unclear } = noted();
    expect(unclear).toBeUndefined();
    expect(inputs).toMatchObject({
      "README.md": "file",
      "AGENTS.md": "file",
      "docs/user": "list",
      "not-there.txt": "file",
      "packages/shared/package.json": "file",
      ".github/scripts/ci-changes.cjs": "file",
    });
    expect(Object.keys(inputs).filter((path) => /node_modules|a\.txt/.test(path))).toEqual([]);

    NodeChildProcess.execFileSync(process.execPath, ["--version"], { cwd: own });
    expect(noted().unclear).toMatch(/^starts node/);
  } finally {
    NodeFS.rmSync(own, { recursive: true, force: true });
  }
});

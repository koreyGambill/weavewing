// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { COMMENT_FILE_MAX_BYTES, readWorkspaceFileForComment } from "./commentFileRead.ts";

let base = "";
let root = "";
const home = "/home/user";

beforeEach(() => {
  base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "comment-file-read-"));
  root = NodePath.join(base, "workspace");
  NodeFS.mkdirSync(NodePath.join(root, "src"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(base, "outside"));
  NodeFS.writeFileSync(NodePath.join(root, "src/a.ts"), "export const a = 1;\n");
  NodeFS.writeFileSync(NodePath.join(base, "outside/creds"), "SECRET_TOKEN=abc123\n");
});
afterEach(() => NodeFS.rmSync(base, { recursive: true, force: true }));

const read = (relative: string) => readWorkspaceFileForComment({ root, relative, home });

describe("readWorkspaceFileForComment", () => {
  it("reads a regular file inside the workspace", async () => {
    expect(await read("src/a.ts")).toEqual({ kind: "read", contents: "export const a = 1;\n" });
  });

  it("refuses a file symlink that leads outside the workspace", async () => {
    NodeFS.symlinkSync(NodePath.join(base, "outside/creds"), NodePath.join(root, "notes.md"));
    expect(await read("notes.md")).toMatchObject({ kind: "refused" });
  });

  it("refuses a directory symlink that leads outside the workspace", async () => {
    NodeFS.symlinkSync(NodePath.join(base, "outside"), NodePath.join(root, "docs"));
    expect(await read("docs/creds")).toMatchObject({ kind: "refused" });
  });

  it("follows a symlink that stays inside the workspace", async () => {
    NodeFS.symlinkSync(NodePath.join(root, "src/a.ts"), NodePath.join(root, "alias.ts"));
    expect(await read("alias.ts")).toMatchObject({ kind: "read" });
  });

  it("refuses devices, pipes and directories", async () => {
    NodeFS.symlinkSync("/dev/zero", NodePath.join(root, "zero"));
    expect(await read("zero")).toMatchObject({ kind: "refused" });
    NodeChildProcess.execFileSync("mkfifo", [NodePath.join(root, "pipe")]);
    expect(await read("pipe")).toMatchObject({
      kind: "refused",
      reason: "pipe is not a regular file.",
    });
    expect(await read("src")).toMatchObject({ kind: "refused" });
  });

  it("refuses files over the size cap", async () => {
    NodeFS.writeFileSync(NodePath.join(root, "big.txt"), "x".repeat(COMMENT_FILE_MAX_BYTES + 1));
    expect(await read("big.txt")).toMatchObject({
      kind: "refused",
      reason: "big.txt is larger than 2 MB, too large to comment on.",
    });
  });

  it("refuses absolute paths, parent segments and .git", async () => {
    NodeFS.mkdirSync(NodePath.join(root, ".git"));
    NodeFS.writeFileSync(NodePath.join(root, ".git/config"), "[remote]\n");
    for (const path of [
      "/etc/hosts",
      "../outside/creds",
      "src/../../outside/creds",
      ".git/config",
    ])
      expect(await read(path)).toMatchObject({ kind: "refused" });
  });
});

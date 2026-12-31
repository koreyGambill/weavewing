// @effect-diagnostics nodeBuiltinImport:off - builds small Git repositories on disk.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { browserPasses, recordBrowserPasses, SETUP } from "./browser-passes.ts";

const HOUR = 60 * 60 * 1000;
const now = Date.UTC(2100, 0);
const long = "apps/web/src/Long.browser.test.tsx";
const unit = "apps/web/src/logic.test.ts";

it("counts every script the Vite configs import as setup", () => {
  const repository = NodePath.resolve(import.meta.dirname, "../..");
  const found = new Set<string>();
  const pending = ["apps/web/vite.config.ts", "vite.config.ts", "vite-test.config.ts"];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (found.has(file)) continue;
    found.add(file);
    const text = NodeFS.readFileSync(NodePath.join(repository, file), "utf8");
    for (const [, specifier] of text.matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+)"/g)) {
      const target = NodePath.posix.join(NodePath.posix.dirname(file), specifier!);
      const module = [target, `${target}.ts`, `${target}.tsx`].find((path) =>
        NodeFS.statSync(NodePath.join(repository, path), { throwIfNoEntry: false })?.isFile(),
      );
      if (module && /\.tsx?$/.test(module)) pending.push(module);
    }
  }
  const scripts = [...found].filter((file) => /^(?:scripts|infra)\//.test(file));
  expect(scripts).toContain("scripts/lib/public-config.ts");
  expect(
    scripts.filter((file) => !SETUP.some((path) => file === path || file.startsWith(`${path}/`))),
  ).toEqual([]);
  // A path that is gone would no longer end any pass.
  expect(SETUP.filter((path) => !NodeFS.existsSync(NodePath.join(repository, path)))).toEqual([]);
});

describe("browser tests that passed with the same change", () => {
  let base: string;
  let root: string;
  const git = (...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync(
      "git",
      ["-C", root, "-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args],
      { encoding: "utf8" },
    ).trim();
  const commit = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(root, file), text);
    }
    git("add", ".");
    git("-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "step");
  };
  /** What others land, while this checkout stays on its branch. */
  const mainMoves = (files: Record<string, string>) => {
    git("checkout", "--quiet", "main");
    commit(files);
    git("update-ref", "refs/remotes/origin/main", "main");
    git("checkout", "--quiet", "feature");
  };
  const mergeMain = () =>
    git("-c", "commit.gpgsign=false", "merge", "--quiet", "--no-edit", "main");
  const change = (at = now, environment = "env") => {
    const from = git("merge-base", "HEAD", "refs/remotes/origin/main");
    const files = git("diff", "--name-only", from).split("\n").filter(Boolean);
    return { store: NodePath.join(base, "store"), environment, root, base: from, files, now: at };
  };
  const taken = (red: ReadonlyArray<string> = [], at = now + HOUR) =>
    browserPasses(change(at), [long, unit], red);

  beforeEach(() => {
    base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "browser-passes-"));
    root = NodePath.join(base, "repo");
    NodeFS.mkdirSync(root);
    git("init", "--quiet", "--initial-branch=main");
    git("remote", "add", "origin", "https://example.invalid/repo");
    commit({
      "apps/web/src/Long.tsx": "1\n2\n3\n4\n5\n6\n7\n8\n9\n",
      "apps/web/src/Other.tsx": "other\n",
      "apps/web/vite.config.ts": "config\n",
    });
    git("update-ref", "refs/remotes/origin/main", "main");
    git("checkout", "--quiet", "-b", "feature");
    commit({ "apps/web/src/Long.tsx": "1\n2\n3\n4\n5\n6\n7\n8\nnine\n", [long]: "test\n" });
    recordBrowserPasses(change(), [long, unit]);
  });
  afterEach(() => NodeFS.rmSync(base, { recursive: true, force: true }));

  it("counts after main moved, and says where, when and how far", () => {
    mainMoves({ "apps/web/src/Other.tsx": "changed by someone else\n" });
    mergeMain();
    expect([...taken()]).toEqual([
      [long, "passed in feature, 60 minutes ago, main has moved by 1 commits"],
    ]);
    git("rebase", "--quiet", "main");
    expect(taken().size).toBe(1);
  });

  it("runs again after any edit to the change", () => {
    commit({ "apps/web/src/Other.tsx": "one more edit\n" });
    expect(taken().size).toBe(0);
  });

  it("runs again when main changed a file this change also changes", () => {
    mainMoves({ "apps/web/src/Long.tsx": "one\n2\n3\n4\n5\n6\n7\n8\n9\n" });
    mergeMain();
    expect(taken().size).toBe(0);
  });

  it("runs again when main changed such a file, even if the merge kept this side", () => {
    mainMoves({ "apps/web/src/Long.tsx": "different\n" });
    git("-c", "commit.gpgsign=false", "merge", "--quiet", "--no-edit", "-X", "ours", "main");
    expect(NodeFS.readFileSync(NodePath.join(root, "apps/web/src/Long.tsx"), "utf8")).toMatch(
      /nine/,
    );
    expect(taken().size).toBe(0);
  });

  it("runs again when the test setup changed on main", () => {
    mainMoves({ "apps/web/vite.config.ts": "new config\n" });
    mergeMain();
    expect(taken().size).toBe(0);
  });

  it("counts when main changed a script that no browser test uses", () => {
    mainMoves({ "scripts/lib/slow-tests.json": "{}\n" });
    mergeMain();
    expect(taken().size).toBe(1);
  });

  it("runs again after a day, in another environment and while the file is red on main", () => {
    expect(taken([], now + 25 * HOUR).size).toBe(0);
    expect(browserPasses(change(now, "other"), [long], []).size).toBe(0);
    expect(taken([long]).size).toBe(0);
    expect(taken(["apps/web/"]).size).toBe(0);
    expect(taken(["apps/web/src/Another.browser.test.tsx"]).size).toBe(1);
  });

  it("neither records nor counts against a base that is not on main", () => {
    const local = { ...change(), base: git("rev-parse", "HEAD"), files: [long] };
    recordBrowserPasses(local, [long]);
    expect(browserPasses(local, [long], []).size).toBe(0);
  });
});

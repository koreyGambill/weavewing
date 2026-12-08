import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspaceTransfer from "./WorkspaceTransfer.ts";

const layer = WorkspaceTransfer.layer.pipe(
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "weave-workspace-transfer-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({ operation: "WorkspaceTransfer.test", cwd, args });
    return result.stdout.trim();
  });

const write = (cwd: string, file: string, contents: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.makeDirectory(path.dirname(path.join(cwd, file)), { recursive: true });
    yield* fileSystem.writeFileString(path.join(cwd, file), contents);
  });

const read = (cwd: string, file: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* fileSystem.readFileString(path.join(cwd, file));
  });

const configure = (cwd: string) =>
  Effect.gen(function* () {
    yield* git(cwd, "config", "user.email", "test@example.com");
    yield* git(cwd, "config", "user.name", "Test");
    yield* git(cwd, "config", "commit.gpgsign", "false");
  });

const commitAll = (cwd: string, message: string) =>
  Effect.gen(function* () {
    yield* git(cwd, "add", "--all");
    yield* git(cwd, "commit", "--quiet", "--no-verify", "-m", message);
    return yield* git(cwd, "rev-parse", "HEAD");
  });

/** An origin with one commit on main, and two clones of it standing for two machines. */
const makeMachines = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "weave-workspace-transfer-" }),
  );
  const origin = path.join(root, "origin.git");
  const seed = path.join(root, "seed");
  yield* git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  yield* git(root, "init", "--quiet", "--initial-branch=main", seed);
  yield* configure(seed);
  yield* write(seed, "README.md", "hello\n");
  const base = yield* commitAll(seed, "initial");
  yield* git(seed, "remote", "add", "origin", origin);
  yield* git(seed, "push", "--quiet", "origin", "main");
  const clone = (name: string) =>
    Effect.gen(function* () {
      const cwd = path.join(root, name);
      yield* git(root, "clone", "--quiet", origin, cwd);
      yield* configure(cwd);
      return cwd;
    });
  return {
    root,
    origin,
    base,
    source: yield* clone("source"),
    destination: yield* clone("destination"),
  };
});

const capture = (cwd: string, sourceThreadId = "thread:source") =>
  Effect.gen(function* () {
    const transfer = yield* WorkspaceTransfer.WorkspaceTransfer;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const captured = yield* transfer.capture({ cwd, remote: "origin", sourceThreadId });
    // Keep the bundle past the capture's scope, as an upload would.
    const kept = path.join(path.dirname(cwd), `${captured.tip}.bundle`);
    yield* fileSystem.copyFile(captured.bundlePath, kept);
    return { ...captured, bundlePath: kept };
  }).pipe(Effect.scoped);

const importInto = (
  repositoryPath: string,
  captured: { readonly bundlePath: string; readonly tip: string; readonly snapshot: boolean },
  branch: string | null,
) =>
  Effect.gen(function* () {
    const transfer = yield* WorkspaceTransfer.WorkspaceTransfer;
    return yield* transfer.import({
      repositoryPath,
      remote: "origin",
      threadId: "thread:handoff:abc",
      bundlePath: captured.bundlePath,
      workspace: { tip: captured.tip, branch, snapshot: captured.snapshot },
      peerLabel: "Work Laptop",
      unnamedBranch: "weave/handoff-abc",
    });
  });

const failureReason = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) return "succeeded";
  const reason = exit.cause.reasons[0];
  return reason?._tag === "Fail" ? (reason.error as { reason?: string }).reason : reason?._tag;
};

/** A feature branch with one commit, an edited tracked file, a staged file and an untracked file. */
const editFeature = (cwd: string) =>
  Effect.gen(function* () {
    yield* git(cwd, "switch", "--quiet", "-c", "feature");
    yield* write(cwd, "feature.txt", "one\n");
    const committed = yield* commitAll(cwd, "feature");
    yield* write(cwd, "README.md", "hello, edited\n");
    yield* write(cwd, "staged.txt", "staged\n");
    yield* git(cwd, "add", "staged.txt");
    yield* write(cwd, "untracked.txt", "untracked\n");
    return committed;
  });

/** Writes an executable script into the repository's hooks, or anywhere for an fsmonitor hook. */
const writeScript = (file: string, marker: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
    yield* fileSystem.writeFileString(file, `#!/bin/sh\ntouch '${marker}'\n`);
    yield* fileSystem.chmod(file, 0o755);
  });

const exists = (file: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.exists(file);
  });

const LFS_POINTER_BODY =
  "oid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345\n";
// Each version line Git LFS accepts, with whitespace its parser trims.
const LFS_POINTERS = [
  `version https://git-lfs.github.com/spec/v1\n${LFS_POINTER_BODY}`,
  ` \n\tversion https://hawser.github.com/spec/v1\r\n${LFS_POINTER_BODY}`,
  `version http://git-media.io/v/2\n${LFS_POINTER_BODY}`,
  `ext-0-foo sha256:${"0".repeat(64)}\nversion https://git-lfs.github.com/spec/v1\n${LFS_POINTER_BODY}`,
];

/** Every ref outside this thread's incoming ref, with its target, plus whether FETCH_HEAD exists. */
const refsOutsideHandoff = (cwd: string) =>
  Effect.gen(function* () {
    const refs = yield* git(cwd, "for-each-ref", "--format=%(refname) %(objectname) %(symref)");
    const path = yield* Path.Path;
    const gitDir = yield* git(cwd, "rev-parse", "--absolute-git-dir");
    return {
      refs: refs
        .split("\n")
        .map((line) => line.trimEnd())
        .filter((line) => !line.startsWith("refs/weave/handoff-in/")),
      fetchHead: yield* exists(path.join(gitDir, "FETCH_HEAD")),
    };
  });

it.layer(layer)("WorkspaceTransfer", (it) => {
  describe("capture", () => {
    it.effect("snapshots edits with a stable id and leaves the checkout as it was", () =>
      Effect.gen(function* () {
        const { source } = yield* makeMachines;
        const head = yield* editFeature(source);
        const statusBefore = yield* git(source, "status", "--porcelain=v2", "--branch");

        const first = yield* capture(source);
        const second = yield* capture(source);

        assert.strictEqual(first.tip, second.tip);
        assert.isTrue(first.snapshot);
        assert.strictEqual(first.branch, "feature");
        assert.strictEqual(yield* git(source, "rev-parse", `${first.tip}^`), head);
        assert.strictEqual(yield* git(source, "show", `${first.tip}:untracked.txt`), "untracked");
        assert.strictEqual(yield* git(source, "show", `${first.tip}:README.md`), "hello, edited");
        assert.strictEqual(
          yield* git(source, "rev-parse", "refs/weave/handoff/thread%3Asource"),
          first.tip,
        );
        assert.strictEqual(yield* git(source, "rev-parse", "HEAD"), head);
        assert.strictEqual(yield* git(source, "rev-parse", "feature"), head);
        assert.strictEqual(
          yield* git(source, "status", "--porcelain=v2", "--branch"),
          statusBefore,
        );
      }),
    );

    it.effect("bundles only the commits the remote lacks", () =>
      Effect.gen(function* () {
        const { source, base } = yield* makeMachines;
        const head = yield* editFeature(source);
        const captured = yield* capture(source);
        const fileSystem = yield* FileSystem.FileSystem;
        const bundle = yield* fileSystem.readFileString(captured.bundlePath);
        const header = bundle.slice(0, bundle.indexOf("\n\n")).split("\n");

        assert.include(header, `-${base} initial`);
        assert.include(header, `${captured.tip} refs/weave/handoff/thread%3Asource`);
        assert.strictEqual(captured.baseRemoteRef, "refs/remotes/origin/main");
        assert.strictEqual(captured.defaultBranch, "main");
        assert.notStrictEqual(captured.tip, head);
      }),
    );

    it.effect("sends a clean checkout's HEAD without writing a handoff ref", () =>
      Effect.gen(function* () {
        const { source, base } = yield* makeMachines;
        const captured = yield* capture(source);

        assert.isFalse(captured.snapshot);
        assert.strictEqual(captured.tip, base);
        assert.strictEqual(
          yield* git(source, "bundle", "list-heads", captured.bundlePath),
          `${base} HEAD`,
        );
        assert.strictEqual(yield* git(source, "for-each-ref", "refs/weave/"), "");
      }),
    );

    it.effect("runs none of the checkout's hooks or its fsmonitor", () =>
      Effect.gen(function* () {
        const { source, root } = yield* makeMachines;
        const path = yield* Path.Path;
        const indexMarker = path.join(root, "post-index-change-ran");
        const fsmonitorMarker = path.join(root, "fsmonitor-ran");
        yield* writeScript(path.join(source, ".git", "hooks", "post-index-change"), indexMarker);
        const fsmonitor = path.join(root, "fsmonitor-hook");
        yield* writeScript(fsmonitor, fsmonitorMarker);
        yield* git(source, "config", "core.fsmonitor", fsmonitor);
        yield* editFeature(source);
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.remove(indexMarker, { force: true });
        yield* fileSystem.remove(fsmonitorMarker, { force: true });

        const captured = yield* capture(source);
        assert.isTrue(captured.snapshot);
        assert.isFalse(yield* exists(indexMarker));
        assert.isFalse(yield* exists(fsmonitorMarker));
      }),
    );

    it.effect.each(LFS_POINTERS)(
      "refuses an LFS pointer in earlier history after its attribute is gone (%j)",
      (pointer) =>
        Effect.gen(function* () {
          const { source } = yield* makeMachines;
          yield* git(source, "switch", "--quiet", "-c", "feature");
          yield* write(source, ".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n");
          yield* write(source, "model.bin", pointer);
          yield* commitAll(source, "add a model through LFS");
          yield* git(source, "rm", "--quiet", ".gitattributes", "model.bin");
          yield* commitAll(source, "drop LFS");

          const exit = yield* Effect.exit(capture(source));
          assert.strictEqual(failureReason(exit), "lfs");
          // The read-only preflight finds it too, before a handoff stops anything.
          const transfer = yield* WorkspaceTransfer.WorkspaceTransfer;
          const preflight = yield* Effect.exit(
            transfer.preflight({ cwd: source, remote: "origin" }),
          );
          assert.strictEqual(failureReason(preflight), "lfs");
        }),
    );

    it.effect("finds an LFS pointer in a pushed tip before a handoff stops anything", () =>
      Effect.gen(function* () {
        const { source } = yield* makeMachines;
        yield* write(source, "model.bin", LFS_POINTERS[0]!);
        yield* commitAll(source, "add a model through LFS");
        yield* git(source, "push", "--quiet", "origin", "main");
        const transfer = yield* WorkspaceTransfer.WorkspaceTransfer;

        const preflight = yield* Effect.exit(transfer.preflight({ cwd: source, remote: "origin" }));

        assert.strictEqual(failureReason(preflight), "lfs");
        assert.strictEqual(failureReason(yield* Effect.exit(capture(source))), "lfs");
      }),
    );

    it.effect("refuses a gitlink that only a merge introduces", () =>
      Effect.gen(function* () {
        const { source, base } = yield* makeMachines;
        yield* git(source, "switch", "--quiet", "-c", "side");
        yield* write(source, "side.txt", "side\n");
        yield* commitAll(source, "side");
        yield* git(source, "switch", "--quiet", "-c", "feature", "main");
        yield* write(source, "feature.txt", "feature\n");
        yield* commitAll(source, "feature");
        // Settings that would hide the merge's gitlink from a plain `log -m`.
        yield* git(source, "config", "log.diffMerges", "off");
        yield* git(source, "config", "diff.ignoreSubmodules", "all");
        yield* git(source, "config", "submodule.lib.ignore", "all");
        yield* git(source, "merge", "--quiet", "--no-ff", "--no-commit", "side");
        yield* write(
          source,
          ".gitmodules",
          '[submodule "lib"]\n\tpath = vendor/lib\n\turl = ../lib\n',
        );
        yield* git(source, "add", ".gitmodules");
        yield* git(source, "update-index", "--add", "--cacheinfo", `160000,${base},vendor/lib`);
        yield* git(source, "commit", "--quiet", "--no-verify", "-m", "merge side");
        // An unpopulated submodule directory, so the checkout itself has no change to snapshot.
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fileSystem.makeDirectory(path.join(source, "vendor", "lib"), { recursive: true });
        assert.strictEqual(yield* git(source, "status", "--porcelain"), "");

        const exit = yield* Effect.exit(capture(source));
        assert.strictEqual(failureReason(exit), "submodule");
      }),
    );
  });

  describe("import", () => {
    it.effect("accepts only Git releases whose bundle fetches run fsck", () =>
      Effect.sync(() => {
        assert.isFalse(WorkspaceTransfer.gitVersionSupportsImport("git version 2.47.3"));
        assert.isFalse(WorkspaceTransfer.gitVersionSupportsImport("git version 1.99.0"));
        assert.isFalse(WorkspaceTransfer.gitVersionSupportsImport("not git"));
        assert.isTrue(WorkspaceTransfer.gitVersionSupportsImport("git version 2.48.0"));
        assert.isTrue(
          WorkspaceTransfer.gitVersionSupportsImport("git version 2.50.1 (Apple Git-155)"),
        );
        assert.isTrue(WorkspaceTransfer.gitVersionSupportsImport("git version 3.0.0"));
      }),
    );

    it.effect("refuses a tampered bundle", () =>
      Effect.gen(function* () {
        const { source, destination } = yield* makeMachines;
        yield* editFeature(source);
        const captured = yield* capture(source);
        const fileSystem = yield* FileSystem.FileSystem;
        const bytes = yield* fileSystem.readFile(captured.bundlePath);
        bytes[bytes.length - 30] = bytes[bytes.length - 30]! ^ 0xff;
        yield* fileSystem.writeFile(captured.bundlePath, bytes);

        const exit = yield* Effect.exit(importInto(destination, captured, "feature"));
        assert.strictEqual(failureReason(exit), "bundle-invalid");
        assert.strictEqual(yield* git(destination, "for-each-ref", "refs/weave/"), "");
      }),
    );

    it.effect("refuses a well-formed bundle that carries a malformed object", () =>
      Effect.gen(function* () {
        const { source, destination, base, root } = yield* makeMachines;
        const path = yield* Path.Path;
        const blob = yield* git(source, "hash-object", "-w", "README.md");
        const fileSystem = yield* FileSystem.FileSystem;
        const entry = new Uint8Array([
          ...new TextEncoder().encode("100644 README.md\0"),
          ...Uint8Array.from(blob.match(/../g)!.map((byte) => Number.parseInt(byte, 16))),
        ]);
        const treeFile = path.join(root, "duplicate-tree");
        yield* fileSystem.writeFile(treeFile, new Uint8Array([...entry, ...entry]));
        const tree = yield* git(source, "hash-object", "-t", "tree", "--literally", "-w", treeFile);
        const commit = yield* git(
          source,
          "commit-tree",
          tree,
          "-p",
          base,
          "-m",
          "duplicate entries",
        );
        yield* git(source, "update-ref", "refs/weave/handoff/thread%3Asource", commit);
        const bundlePath = path.join(root, "malformed.bundle");
        yield* git(
          source,
          "bundle",
          "create",
          "--quiet",
          bundlePath,
          "refs/weave/handoff/thread%3Asource",
          "--not",
          base,
        );

        const exit = yield* Effect.exit(
          importInto(destination, { bundlePath, tip: commit, snapshot: false }, "feature"),
        );
        assert.strictEqual(failureReason(exit), "bundle-invalid");
        assert.strictEqual(yield* git(destination, "for-each-ref", "refs/weave/"), "");
      }),
    );

    it.effect.each(["-x", "refs/heads/main", "HEAD", "@{-1}", "a..b", "with space", "x:y"])(
      "refuses the hostile branch name %j",
      (branch) =>
        Effect.gen(function* () {
          const { source, destination } = yield* makeMachines;
          const captured = yield* capture(source);
          const exit = yield* Effect.exit(importInto(destination, captured, branch));
          assert.strictEqual(failureReason(exit), "invalid-branch");
        }),
    );

    it.effect.each(["absent", "elsewhere"] as const)(
      "fetches a missing prerequisite without touching any other ref (origin/HEAD %s)",
      (originHead) =>
        Effect.gen(function* () {
          const { source, destination, base } = yield* makeMachines;
          yield* git(source, "switch", "--quiet", "-c", "feature");
          yield* write(source, "pushed.txt", "pushed\n");
          const pushed = yield* commitAll(source, "pushed");
          yield* git(source, "push", "--quiet", "origin", "feature:scratch");
          yield* write(source, "local.txt", "local\n");
          const local = yield* commitAll(source, "local");
          const captured = yield* capture(source);
          // A configured refspec, pruning and a stale tracking ref that a plain fetch would change.
          yield* git(
            destination,
            "config",
            "--add",
            "remote.origin.fetch",
            "+refs/heads/*:refs/custom/*",
          );
          yield* git(destination, "config", "fetch.prune", "true");
          yield* git(destination, "update-ref", "refs/remotes/origin/gone", base);
          if (originHead === "absent") {
            yield* git(destination, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
          } else {
            // Asks every fetch to retarget origin/HEAD at the remote's own HEAD.
            yield* git(destination, "config", "remote.origin.followRemoteHEAD", "always");
            yield* git(
              destination,
              "symbolic-ref",
              "refs/remotes/origin/HEAD",
              "refs/remotes/origin/gone",
            );
          }
          const before = yield* refsOutsideHandoff(destination);

          const plan = yield* importInto(destination, captured, "feature");
          assert.strictEqual(plan.commit, local);
          assert.strictEqual(yield* git(destination, "rev-parse", `${local}^`), pushed);
          assert.deepStrictEqual(yield* refsOutsideHandoff(destination), before);
        }),
    );

    it.effect("carries the whole history when the remote cannot say what it has", () =>
      Effect.gen(function* () {
        const { root, source } = yield* makeMachines;
        yield* git(source, "switch", "--quiet", "-c", "feature");
        yield* write(source, "local.txt", "local\n");
        yield* commitAll(source, "local");
        yield* git(source, "remote", "set-url", "origin", `${root}/gone.git`);
        const captured = yield* capture(source);

        const empty = `${root}/empty`;
        yield* git(root, "init", "--quiet", empty);
        assert.strictEqual(
          failureReason(
            yield* Effect.exit(git(empty, "bundle", "verify", "--quiet", captured.bundlePath)),
          ),
          "succeeded",
        );
      }),
    );

    it.effect("refuses a prerequisite the remote lacks too", () =>
      Effect.gen(function* () {
        const { source } = yield* makeMachines;
        yield* git(source, "switch", "--quiet", "-c", "feature");
        yield* write(source, "local.txt", "local\n");
        yield* commitAll(source, "local");
        const elsewhere = yield* makeMachines;
        yield* git(
          elsewhere.source,
          "fetch",
          "--quiet",
          source,
          "feature:refs/remotes/origin/scratch",
        );
        yield* git(
          elsewhere.source,
          "switch",
          "--quiet",
          "--detach",
          "refs/remotes/origin/scratch",
        );
        yield* write(elsewhere.source, "lost.txt", "lost\n");
        const tip = yield* commitAll(elsewhere.source, "on a base origin never had");
        // Capture never leaves out a base the remote lacks, so this bundle is built by hand, as
        // an older source, or a remote that moved since the capture, would leave it.
        const bundlePath = `${elsewhere.root}/orphaned.bundle`;
        yield* git(
          elsewhere.source,
          "bundle",
          "create",
          "--quiet",
          bundlePath,
          "HEAD",
          "--not",
          "refs/remotes/origin/scratch",
        );
        const orphaned = { bundlePath, tip, snapshot: false };

        const exit = yield* Effect.exit(importInto(elsewhere.destination, orphaned, "feature"));
        assert.strictEqual(failureReason(exit), "prerequisites-missing");
        assert.strictEqual(
          yield* git(elsewhere.destination, "for-each-ref", "refs/weave/handoff-prereq/"),
          "",
        );
      }),
    );

    it.effect("plans a new branch at the snapshot's parent when the branch is absent", () =>
      Effect.gen(function* () {
        const { source, destination } = yield* makeMachines;
        const head = yield* editFeature(source);
        const captured = yield* capture(source);

        const plan = yield* importInto(destination, captured, "feature");
        assert.deepStrictEqual(plan, {
          checkout: { kind: "new-branch", branch: "feature" },
          commit: head,
          restoreSnapshot: captured.tip,
          renamedFrom: null,
        });
        assert.strictEqual(
          yield* git(destination, "rev-parse", "refs/weave/handoff-in/thread%3Ahandoff%3Aabc"),
          captured.tip,
        );
        assert.strictEqual(yield* git(destination, "branch", "--list", "feature"), "");
      }),
    );

    it.effect("never moves a branch behind the incoming work", () =>
      Effect.gen(function* () {
        const { source, destination, base } = yield* makeMachines;
        yield* git(destination, "branch", "feature", base);
        yield* editFeature(source);
        const captured = yield* capture(source);

        const plan = yield* importInto(destination, captured, "feature");
        assert.deepStrictEqual(plan.checkout, {
          kind: "new-branch",
          branch: `feature-from-work-laptop-${captured.tip.slice(0, 7)}`,
        });
        assert.strictEqual(yield* git(destination, "rev-parse", "feature"), base);
      }),
    );

    it.effect("gives an unnamed workspace a free branch name and never reuses one", () =>
      Effect.gen(function* () {
        const { source, destination, base } = yield* makeMachines;
        yield* editFeature(source);
        const captured = yield* capture(source);
        yield* git(destination, "branch", "weave/handoff-abc", base);

        const plan = yield* importInto(destination, captured, null);

        assert.deepStrictEqual(plan.checkout, {
          kind: "new-branch",
          branch: `weave/handoff-abc-from-work-laptop-${captured.tip.slice(0, 7)}`,
        });
        assert.isNull(plan.renamedFrom);
        assert.strictEqual(yield* git(destination, "rev-parse", "weave/handoff-abc"), base);
      }),
    );

    it.effect("names a new branch when a paused rebase holds one at the incoming base", () =>
      Effect.gen(function* () {
        const { source, destination, root } = yield* makeMachines;
        const path = yield* Path.Path;
        const head = yield* editFeature(source);
        const captured = yield* capture(source);
        // Bring the incoming base here, then hold a branch at exactly that commit.
        yield* importInto(destination, captured, null);
        const rebasing = path.join(root, "rebasing");
        yield* git(destination, "branch", "feature", head);
        yield* git(destination, "worktree", "add", "--quiet", rebasing, "feature");
        // A todo of only `break` stops at once, leaving the worktree detached mid-rebase.
        yield* git(
          rebasing,
          "-c",
          "sequence.editor=sh -c 'echo break > \"$1\"' --",
          "rebase",
          "--interactive",
          "HEAD",
        );
        assert.include(yield* git(destination, "worktree", "list", "--porcelain"), "detached");

        const plan = yield* importInto(destination, captured, "feature");
        assert.deepStrictEqual(plan.checkout, {
          kind: "new-branch",
          branch: `feature-from-work-laptop-${captured.tip.slice(0, 7)}`,
        });
        assert.strictEqual(plan.renamedFrom, "feature");
        assert.strictEqual(yield* git(destination, "rev-parse", "feature"), head);
        assert.isTrue(
          yield* exists(
            yield* git(
              rebasing,
              "rev-parse",
              "--path-format=absolute",
              "--git-path",
              "rebase-merge",
            ),
          ),
        );
      }),
    );

    it.effect("imports a diverged branch under a new name and never reuses that name", () =>
      Effect.gen(function* () {
        const { source, destination } = yield* makeMachines;
        yield* git(destination, "switch", "--quiet", "-c", "feature");
        yield* write(destination, "other.txt", "other work\n");
        const diverged = yield* commitAll(destination, "other work");
        yield* git(destination, "switch", "--quiet", "main");
        const head = yield* editFeature(source);
        const captured = yield* capture(source);

        const plan = yield* importInto(destination, captured, "feature");
        const renamed = `feature-from-work-laptop-${captured.tip.slice(0, 7)}`;
        assert.deepStrictEqual(plan.checkout, { kind: "new-branch", branch: renamed });
        assert.strictEqual(plan.renamedFrom, "feature");
        assert.strictEqual(yield* git(destination, "rev-parse", "feature"), diverged);

        yield* git(destination, "branch", renamed, head);
        const retried = yield* Effect.exit(importInto(destination, captured, "feature"));
        assert.strictEqual(failureReason(retried), "branch-conflict");
      }),
    );

    it.effect("leaves a round trip's old checkout and its edits alone", () =>
      Effect.gen(function* () {
        const machines = yield* makeMachines;
        const a = machines.destination;
        const b = machines.source;
        const transfer = yield* WorkspaceTransfer.WorkspaceTransfer;
        // A hands its edited feature branch to B and keeps its checkout as it was.
        const headOnA = yield* editFeature(a);
        const statusOnA = yield* git(a, "status", "--porcelain=v2", "--branch");
        const outbound = yield* capture(a, "thread:on-a");
        const arrived = yield* importInto(b, outbound, "feature");
        yield* git(b, "switch", "--quiet", "-c", "feature", arrived.commit);
        yield* transfer.restoreSnapshot({ worktreePath: b, snapshot: arrived.restoreSnapshot! });
        // B commits that work, edits more, and hands it back.
        const committed = yield* commitAll(b, "continued on b");
        yield* write(b, "feature.txt", "two\n");
        const inbound = yield* capture(b, "thread:on-b");

        const plan = yield* importInto(a, inbound, "feature");
        assert.deepStrictEqual(plan.checkout, {
          kind: "new-branch",
          branch: `feature-from-work-laptop-${inbound.tip.slice(0, 7)}`,
        });
        assert.strictEqual(plan.commit, committed);
        assert.strictEqual(yield* git(a, "rev-parse", "HEAD"), headOnA);
        assert.strictEqual(yield* git(a, "status", "--porcelain=v2", "--branch"), statusOnA);
      }),
    );
  });

  describe("restoreSnapshot", () => {
    it.effect("leaves the edits uncommitted, the index at HEAD and ORIG_HEAD alone", () =>
      Effect.gen(function* () {
        const { source, destination, base } = yield* makeMachines;
        const head = yield* editFeature(source);
        const captured = yield* capture(source);
        const plan = yield* importInto(destination, captured, "feature");
        yield* git(destination, "switch", "--quiet", "-c", "feature", plan.commit);
        yield* git(destination, "update-ref", "ORIG_HEAD", base);
        const transfer = yield* WorkspaceTransfer.WorkspaceTransfer;

        yield* transfer.restoreSnapshot({ worktreePath: destination, snapshot: captured.tip });
        assert.strictEqual(yield* git(destination, "rev-parse", "HEAD"), head);
        assert.strictEqual(yield* git(destination, "rev-parse", "ORIG_HEAD"), base);
        assert.strictEqual(yield* git(destination, "rev-list", "--count", "feature"), "2");
        assert.strictEqual(yield* git(destination, "diff", "--cached", "--name-only"), "");
        assert.strictEqual(
          yield* git(destination, "status", "--porcelain"),
          "M README.md\n?? staged.txt\n?? untracked.txt",
        );

        // The checkout now has changes, so a second restore is refused and changes nothing.
        const again = yield* Effect.exit(
          transfer.restoreSnapshot({ worktreePath: destination, snapshot: captured.tip }),
        );
        assert.strictEqual(failureReason(again), "checkout-not-clean");
        assert.strictEqual(yield* read(destination, "README.md"), "hello, edited\n");
      }),
    );

    it.effect("refuses a checkout whose index differs even when its files match HEAD", () =>
      Effect.gen(function* () {
        const { source, destination } = yield* makeMachines;
        yield* editFeature(source);
        const captured = yield* capture(source);
        const plan = yield* importInto(destination, captured, "feature");
        yield* git(destination, "switch", "--quiet", "-c", "feature", plan.commit);
        yield* write(destination, "staged-only.txt", "staged\n");
        yield* git(destination, "add", "staged-only.txt");
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fileSystem.remove(path.join(destination, "staged-only.txt"));
        const transfer = yield* WorkspaceTransfer.WorkspaceTransfer;

        const exit = yield* Effect.exit(
          transfer.restoreSnapshot({ worktreePath: destination, snapshot: captured.tip }),
        );
        assert.strictEqual(failureReason(exit), "checkout-not-clean");
        assert.strictEqual(
          yield* git(destination, "diff", "--cached", "--name-only"),
          "staged-only.txt",
        );
      }),
    );
  });
});

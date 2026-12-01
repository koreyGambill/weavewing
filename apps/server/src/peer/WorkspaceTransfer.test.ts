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
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-workspace-transfer-" })),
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
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-workspace-transfer-" }),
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
    const kept = path.join(path.dirname(cwd), `${captured.sha256}.bundle`);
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
          yield* git(source, "rev-parse", "refs/t3/handoff/thread%3Asource"),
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
        assert.include(header, `${captured.tip} refs/t3/handoff/thread%3Asource`);
        assert.strictEqual(captured.baseRemoteRef, "refs/remotes/origin/main");
        const listed = yield* git(source, "bundle", "list-heads", captured.bundlePath);
        assert.strictEqual(listed, `${captured.tip} refs/t3/handoff/thread%3Asource`);
        assert.notStrictEqual(captured.tip, head);
      }),
    );

    it.effect("sends a clean checkout's HEAD even when the remote already has it", () =>
      Effect.gen(function* () {
        const { source, base } = yield* makeMachines;
        const captured = yield* capture(source);

        assert.isFalse(captured.snapshot);
        assert.strictEqual(captured.tip, base);
        assert.strictEqual(
          yield* git(source, "bundle", "list-heads", captured.bundlePath),
          `${base} refs/t3/handoff/thread%3Asource`,
        );
      }),
    );

    it.effect("refuses Git LFS files and submodule changes", () =>
      Effect.gen(function* () {
        const { source, base } = yield* makeMachines;
        yield* write(source, ".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n");
        yield* write(source, "model.bin", "pointer\n");
        assert.strictEqual(failureReason(yield* Effect.exit(capture(source))), "lfs");

        yield* git(source, "clean", "--quiet", "-f");
        yield* git(source, "update-index", "--add", "--cacheinfo", `160000,${base},vendor/lib`);
        yield* git(source, "commit", "--quiet", "--no-verify", "-m", "submodule");
        assert.strictEqual(failureReason(yield* Effect.exit(capture(source))), "submodule");
      }),
    );
  });

  describe("import", () => {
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
        assert.strictEqual(yield* git(destination, "for-each-ref", "refs/t3/"), "");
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

    it.effect("fetches the remote once for a missing prerequisite and refuses one it lacks", () =>
      Effect.gen(function* () {
        const { source, destination } = yield* makeMachines;
        yield* git(source, "switch", "--quiet", "-c", "feature");
        yield* write(source, "pushed.txt", "pushed\n");
        const pushed = yield* commitAll(source, "pushed");
        yield* git(source, "push", "--quiet", "origin", "feature:scratch");
        yield* write(source, "local.txt", "local\n");
        const local = yield* commitAll(source, "local");
        const captured = yield* capture(source);

        const plan = yield* importInto(destination, captured, "feature");
        assert.strictEqual(plan.commit, local);
        assert.strictEqual(yield* git(destination, "rev-parse", `${local}^`), pushed);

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
        yield* commitAll(elsewhere.source, "on a base origin never had");
        const orphaned = yield* capture(elsewhere.source);
        const exit = yield* Effect.exit(importInto(elsewhere.destination, orphaned, "feature"));
        assert.strictEqual(failureReason(exit), "prerequisites-missing");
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
          yield* git(destination, "rev-parse", "refs/t3/handoff-in/thread%3Ahandoff%3Aabc"),
          captured.tip,
        );
        assert.strictEqual(yield* git(destination, "branch", "--list", "feature"), "");
      }),
    );

    it.effect("fast-forwards an existing branch that no checkout uses", () =>
      Effect.gen(function* () {
        const { source, destination, base } = yield* makeMachines;
        yield* git(destination, "branch", "feature", base);
        const head = yield* editFeature(source);
        const captured = yield* capture(source);

        const plan = yield* importInto(destination, captured, "feature");
        assert.deepStrictEqual(plan.checkout, { kind: "existing-branch", branch: "feature" });
        assert.strictEqual(yield* git(destination, "rev-parse", "feature"), head);
      }),
    );

    it.effect("imports a diverged or busy branch under a new name and leaves it alone", () =>
      Effect.gen(function* () {
        const { source, destination, base } = yield* makeMachines;
        yield* git(destination, "switch", "--quiet", "-c", "feature");
        yield* write(destination, "other.txt", "other work\n");
        const diverged = yield* commitAll(destination, "other work");
        yield* git(destination, "switch", "--quiet", "main");
        yield* editFeature(source);
        const captured = yield* capture(source);

        const plan = yield* importInto(destination, captured, "feature");
        const renamed = `feature-from-work-laptop-${captured.tip.slice(0, 7)}`;
        assert.deepStrictEqual(plan.checkout, { kind: "new-branch", branch: renamed });
        assert.strictEqual(plan.renamedFrom, "feature");
        assert.strictEqual(yield* git(destination, "rev-parse", "feature"), diverged);

        // Checked out with edits this machine never sent: same outcome, edits untouched.
        yield* git(destination, "branch", "--force", "feature", base);
        yield* git(destination, "switch", "--quiet", "feature");
        yield* write(destination, "README.md", "local edit\n");
        const busy = yield* importInto(destination, captured, "feature");
        assert.deepStrictEqual(busy.checkout, { kind: "new-branch", branch: renamed });
        assert.strictEqual(yield* read(destination, "README.md"), "local edit\n");
        assert.strictEqual(yield* git(destination, "rev-parse", "feature"), base);
      }),
    );

    it.effect("moves a checkout back losslessly on a round trip and restores the new edits", () =>
      Effect.gen(function* () {
        const machines = yield* makeMachines;
        const a = machines.destination;
        const b = machines.source;
        const transfer = yield* WorkspaceTransfer.WorkspaceTransfer;
        // A hands its edited feature branch to B.
        yield* editFeature(a);
        const outbound = yield* capture(a, "thread:on-a");
        const arrived = yield* importInto(b, outbound, "feature");
        yield* git(b, "switch", "--quiet", "-c", "feature", arrived.commit);
        yield* transfer.restoreSnapshot({ worktreePath: b, snapshot: arrived.restoreSnapshot! });
        // B commits that work, edits more, and hands it back while A still holds its old state.
        const committed = yield* commitAll(b, "continued on b");
        yield* write(b, "feature.txt", "two\n");
        const inbound = yield* capture(b, "thread:on-b");

        const plan = yield* importInto(a, inbound, "feature");
        assert.deepStrictEqual(plan.checkout, {
          kind: "existing-checkout",
          branch: "feature",
          worktreePath: a,
        });
        assert.strictEqual(plan.commit, committed);
        assert.strictEqual(yield* git(a, "rev-parse", "HEAD"), committed);
        assert.strictEqual(yield* git(a, "status", "--porcelain"), "");

        yield* transfer.restoreSnapshot({ worktreePath: a, snapshot: plan.restoreSnapshot! });
        assert.strictEqual(yield* git(a, "status", "--porcelain"), "M feature.txt");
        assert.strictEqual(yield* read(a, "untracked.txt"), "untracked\n");

        // A retry finds the edits already in place and restores nothing.
        const retried = yield* importInto(a, inbound, "feature");
        assert.strictEqual(retried.restoreSnapshot, null);
        assert.strictEqual(retried.checkout.kind, "existing-checkout");
      }),
    );
  });

  describe("restoreSnapshot", () => {
    it.effect("leaves the snapshot's edits uncommitted and refuses a checkout with edits", () =>
      Effect.gen(function* () {
        const { source, destination } = yield* makeMachines;
        const head = yield* editFeature(source);
        const captured = yield* capture(source);
        const plan = yield* importInto(destination, captured, "feature");
        yield* git(destination, "switch", "--quiet", "-c", "feature", plan.commit);
        const transfer = yield* WorkspaceTransfer.WorkspaceTransfer;

        yield* transfer.restoreSnapshot({ worktreePath: destination, snapshot: captured.tip });
        assert.strictEqual(yield* git(destination, "rev-parse", "HEAD"), head);
        assert.strictEqual(yield* git(destination, "rev-list", "--count", "feature"), "2");
        assert.strictEqual(
          yield* git(destination, "status", "--porcelain"),
          "M README.md\n?? staged.txt\n?? untracked.txt",
        );
        // Restoring again is a no-op rather than a refusal.
        yield* transfer.restoreSnapshot({ worktreePath: destination, snapshot: captured.tip });

        yield* write(destination, "README.md", "changed again\n");
        const exit = yield* Effect.exit(
          transfer.restoreSnapshot({ worktreePath: destination, snapshot: captured.tip }),
        );
        assert.strictEqual(failureReason(exit), "checkout-not-clean");
        assert.strictEqual(yield* read(destination, "README.md"), "changed again\n");
      }),
    );
  });
});

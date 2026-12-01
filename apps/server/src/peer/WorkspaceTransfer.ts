// @effect-diagnostics nodeBuiltinImport:off -- a streaming sha256 of the bundle file has no Effect API.
import * as NodeCrypto from "node:crypto";

import type { GitCommandError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

/** The largest workspace bundle a handoff carries. Provisional until real bundles are measured. */
export const WORKSPACE_BUNDLE_MAX_BYTES = 200 * 1024 * 1024;

const SNAPSHOT_REF_PREFIX = "refs/t3/handoff/";
const INCOMING_REF_PREFIX = "refs/t3/handoff-in/";
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// Remote names become a ref pattern, so they stay plain.
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SNAPSHOT_IDENTITY = {
  GIT_AUTHOR_NAME: "T3 Code",
  GIT_AUTHOR_EMAIL: "t3code@users.noreply.github.com",
  GIT_COMMITTER_NAME: "T3 Code",
  GIT_COMMITTER_EMAIL: "t3code@users.noreply.github.com",
};
const LONG_GIT_TIMEOUT_MS = 5 * 60_000;
const RANGE_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const REPORTED_PATHS_MAX = 5;

export class WorkspaceCaptureError extends Schema.TaggedError<WorkspaceCaptureError>()(
  "WorkspaceCaptureError",
  {
    reason: Schema.Literals([
      "invalid-input",
      "no-commits",
      "lfs",
      "submodule",
      "too-many-changes",
      "too-large",
    ]),
    paths: Schema.optional(Schema.Array(Schema.String)),
    sizeBytes: Schema.optional(Schema.Number),
  },
) {
  override get message(): string {
    const paths = this.paths === undefined ? "" : `: ${this.paths.join(", ")}`;
    switch (this.reason) {
      case "invalid-input":
        return "The remote name cannot name a Git ref pattern.";
      case "no-commits":
        return "The checkout has no commits to hand off.";
      case "lfs":
        return `Git LFS files changed since the remote cannot travel in a handoff${paths}.`;
      case "submodule":
        return `Submodule changes cannot travel in a handoff${paths}.`;
      case "too-many-changes":
        return "The checkout has too many unpushed changes to inspect for a handoff.";
      case "too-large":
        return `The workspace bundle is ${this.sizeBytes ?? "too many"} bytes, over the ${WORKSPACE_BUNDLE_MAX_BYTES}-byte handoff limit. Push some commits first.`;
    }
  }
}

export class WorkspaceImportError extends Schema.TaggedError<WorkspaceImportError>()(
  "WorkspaceImportError",
  {
    reason: Schema.Literals([
      "invalid-input",
      "invalid-branch",
      "bundle-invalid",
      "prerequisites-missing",
      "tip-mismatch",
      "branch-conflict",
      "checkout-changed",
      "checkout-not-clean",
    ]),
    branch: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "invalid-input":
        return "The handoff named an invalid commit or remote.";
      case "invalid-branch":
        return "The handoff named a branch that is not a valid Git branch name.";
      case "bundle-invalid":
        return "The workspace bundle is damaged or does not hold the handed-off commit.";
      case "prerequisites-missing":
        return "The source has commits its origin no longer has, so the workspace cannot be rebuilt here.";
      case "tip-mismatch":
        return "The imported commit does not match the one the handoff named.";
      case "branch-conflict":
        return `Branch '${this.branch ?? ""}' already exists here with different work, so the handoff will not overwrite it.`;
      case "checkout-changed":
        return `The checkout of '${this.branch ?? ""}' changed while the handoff was moving it; its edits were kept.`;
      case "checkout-not-clean":
        return "The checkout has edits or sits on another commit, so the handed-off edits were not restored over it.";
    }
  }
}

/** A captured workspace: its bundle lives in a temporary directory owned by the caller's scope. */
export interface CapturedWorkspace {
  /** The commit the destination checks out: the snapshot, or HEAD when the tree was clean. */
  readonly tip: string;
  readonly branch: string | null;
  /** Whether `tip` is a snapshot of uncommitted edits whose parent is HEAD. */
  readonly snapshot: boolean;
  /** The remote-tracking ref the work is based on, when the checkout has one on the remote. */
  readonly baseRemoteRef: string | null;
  readonly bundlePath: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

/** The descriptor a source sends with its bundle. */
export interface IncomingWorkspace {
  readonly tip: string;
  readonly branch: string | null;
  readonly snapshot: boolean;
}

/**
 * Where an imported workspace goes. `commit` is the branch's commit after the import, and
 * `restoreSnapshot`, when set, is the snapshot to restore over it as uncommitted edits.
 */
export interface WorkspaceImportPlan {
  readonly checkout:
    /** The branch does not exist; the checkout creates it at `commit`, naming it when null. */
    | { readonly kind: "new-branch"; readonly branch: string | null }
    /** The branch exists at `commit` and no checkout uses it. */
    | { readonly kind: "existing-branch"; readonly branch: string }
    /** The branch is checked out at `worktreePath`, which is now at `commit`. */
    | {
        readonly kind: "existing-checkout";
        readonly branch: string;
        readonly worktreePath: string;
      };
  readonly commit: string;
  readonly restoreSnapshot: string | null;
  /** The incoming branch name when the import used a new suffixed name instead. */
  readonly renamedFrom: string | null;
}

type CaptureFailure = WorkspaceCaptureError | GitCommandError | PlatformError.PlatformError;
type ImportFailure = WorkspaceImportError | GitCommandError | PlatformError.PlatformError;

/**
 * Moves a thread's branch and working tree between machines as a Git bundle. Uncommitted edits
 * travel as a snapshot commit that never enters a branch, and nothing is pushed to any remote.
 */
export class WorkspaceTransfer extends Context.Service<
  WorkspaceTransfer,
  {
    /**
     * Snapshots uncommitted edits without touching the checkout's branch, index or files, stores
     * the tip at `refs/t3/handoff/<sourceThreadId>`, and bundles every commit `remote` lacks.
     * The bundle is removed when the caller's scope closes, so upload it inside that scope.
     */
    readonly capture: (input: {
      readonly cwd: string;
      readonly remote: string;
      readonly sourceThreadId: string;
    }) => Effect.Effect<CapturedWorkspace, CaptureFailure, Scope.Scope>;
    /**
     * Verifies a received bundle, fetches it into `refs/t3/handoff-in/<threadId>` with object
     * checks, and decides where the branch goes. It never resets or overwrites a branch or a
     * checkout with work this machine cannot account for; such a branch is imported under
     * `<branch>-from-<peerLabel>-<short sha>` instead.
     */
    readonly import: (input: {
      readonly repositoryPath: string;
      readonly remote: string;
      readonly threadId: string;
      readonly bundlePath: string;
      readonly workspace: IncomingWorkspace;
      readonly peerLabel: string;
    }) => Effect.Effect<WorkspaceImportPlan, ImportFailure>;
    /**
     * Applies a snapshot commit to a clean checkout of its parent and leaves the edits
     * uncommitted, so the branch never holds the snapshot. A checkout that already holds the
     * snapshot's edits is left alone, so a retry succeeds.
     */
    readonly restoreSnapshot: (input: {
      readonly worktreePath: string;
      readonly snapshot: string;
    }) => Effect.Effect<void, ImportFailure>;
  }
>()("t3/peer/WorkspaceTransfer") {}

/** Encodes an id as one ref segment: anything but letters, digits, `_` and `-` is escaped. */
const refSegment = (id: string) =>
  Array.from(new TextEncoder().encode(id), (byte) => {
    const char = String.fromCharCode(byte);
    return /[A-Za-z0-9_-]/.test(char)
      ? char
      : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }).join("");

/** Parses `git log --raw -z` output into changed paths and the paths of submodule changes. */
function parseRawChanges(stdout: string): {
  readonly changed: ReadonlyArray<string>;
  readonly submodules: ReadonlyArray<string>;
} {
  const changed = new Set<string>();
  const submodules = new Set<string>();
  const tokens = stdout.split("\0");
  for (let index = 0; index < tokens.length; index++) {
    const header = tokens[index]!.replace(/^\n+/, "");
    if (!header.startsWith(":")) continue;
    const path = tokens[++index];
    if (path === undefined) break;
    const [oldMode, newMode] = header.slice(1).split(" ");
    if (oldMode === "160000" || newMode === "160000") submodules.add(path);
    else if (newMode !== "000000") changed.add(path);
  }
  return { changed: [...changed], submodules: [...submodules] };
}

const reportedPaths = (paths: ReadonlyArray<string>) => paths.slice(0, REPORTED_PATHS_MAX);

const peerSlug = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "peer";

const make = Effect.gen(function* () {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const run = (
    cwd: string,
    operation: string,
    args: ReadonlyArray<string>,
    options: { readonly env?: NodeJS.ProcessEnv; readonly stdin?: string } = {},
  ) =>
    git
      .execute({ operation: `WorkspaceTransfer.${operation}`, cwd, args, ...options })
      .pipe(Effect.map((result) => result.stdout.trim()));

  const probe = (cwd: string, operation: string, args: ReadonlyArray<string>) =>
    git.execute({
      operation: `WorkspaceTransfer.${operation}`,
      cwd,
      args,
      allowNonZeroExit: true,
      env: { LC_ALL: "C" },
    });

  const resolveCommit = (cwd: string, revision: string) =>
    probe(cwd, "resolveCommit", ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`]).pipe(
      Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : null)),
    );

  const treeOf = (cwd: string, commit: string) =>
    run(cwd, "treeOf", ["rev-parse", "--verify", `${commit}^{tree}`]);

  const isAncestor = (cwd: string, ancestor: string, descendant: string) =>
    probe(cwd, "isAncestor", ["merge-base", "--is-ancestor", ancestor, descendant]).pipe(
      Effect.map((result) => result.exitCode === 0),
    );

  const scratchDirectory = fileSystem.makeTempDirectoryScoped({ prefix: "t3-handoff-" });

  // A private index read from HEAD, so the checkout's own index and stat cache stay untouched.
  const captureTree = Effect.fn("WorkspaceTransfer.captureTree")(function* (
    cwd: string,
    scratch: string,
  ) {
    const env = { GIT_INDEX_FILE: path.join(scratch, "index") };
    yield* run(cwd, "captureTree.read", ["read-tree", "HEAD"], { env });
    yield* run(cwd, "captureTree.add", ["add", "--all"], { env });
    return yield* run(cwd, "captureTree.write", ["write-tree"], { env });
  });

  const sha256File = (file: string) =>
    fileSystem.stream(file).pipe(
      Stream.runFold(
        () => NodeCrypto.createHash("sha256"),
        (hash, chunk) => hash.update(chunk),
      ),
      Effect.map((hash) => hash.digest("hex")),
    );

  const baseRemoteRefOf = Effect.fn("WorkspaceTransfer.baseRemoteRef")(function* (
    cwd: string,
    remote: string,
  ) {
    const upstream = yield* probe(cwd, "upstream", [
      "rev-parse",
      "--symbolic-full-name",
      "@{upstream}",
    ]);
    const upstreamRef = upstream.exitCode === 0 ? upstream.stdout.trim() : "";
    if (upstreamRef.startsWith(`refs/remotes/${remote}/`)) return upstreamRef;
    const remoteHead = yield* probe(cwd, "remoteHead", [
      "symbolic-ref",
      "--quiet",
      `refs/remotes/${remote}/HEAD`,
    ]);
    return remoteHead.exitCode === 0 ? remoteHead.stdout.trim() : null;
  });

  const capture: WorkspaceTransfer["Service"]["capture"] = Effect.fn("WorkspaceTransfer.capture")(
    function* (input) {
      if (!REMOTE_NAME.test(input.remote)) {
        return yield* new WorkspaceCaptureError({ reason: "invalid-input" });
      }
      const head = yield* resolveCommit(input.cwd, "HEAD");
      if (head === null) return yield* new WorkspaceCaptureError({ reason: "no-commits" });
      const symbolic = yield* probe(input.cwd, "branch", ["symbolic-ref", "--quiet", "HEAD"]);
      const fullBranch = symbolic.exitCode === 0 ? symbolic.stdout.trim() : "";
      const branch = fullBranch.startsWith("refs/heads/")
        ? fullBranch.slice("refs/heads/".length)
        : null;

      const scratch = yield* scratchDirectory;
      const tree = yield* captureTree(input.cwd, scratch);
      const snapshot = tree !== (yield* treeOf(input.cwd, head));
      // HEAD's own date keeps the snapshot's id stable across retries of the same edits.
      const date = `${yield* run(input.cwd, "headDate", ["log", "-1", "--format=%ct", head])} +0000`;
      const tip = snapshot
        ? yield* run(
            input.cwd,
            "snapshot",
            ["commit-tree", "--no-gpg-sign", tree, "-p", head, "-m", "T3 handoff snapshot"],
            { env: { ...SNAPSHOT_IDENTITY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } },
          )
        : head;
      const ref = `${SNAPSHOT_REF_PREFIX}${refSegment(input.sourceThreadId)}`;
      // The empty scratch directory as hooksPath keeps reference-transaction hooks from running.
      yield* run(input.cwd, "storeSnapshot", [
        "-c",
        `core.hooksPath=${scratch}`,
        "update-ref",
        ref,
        tip,
      ]);

      const exclude = `--remotes=${input.remote}`;
      const range = yield* git.execute({
        operation: "WorkspaceTransfer.range",
        cwd: input.cwd,
        args: [
          "log",
          "--raw",
          "-z",
          "--no-renames",
          "--no-abbrev",
          "--format=%x00",
          tip,
          "--not",
          exclude,
        ],
        maxOutputBytes: RANGE_MAX_OUTPUT_BYTES,
        timeoutMs: LONG_GIT_TIMEOUT_MS,
      });
      if (range.stdoutTruncated) {
        return yield* new WorkspaceCaptureError({ reason: "too-many-changes" });
      }
      const { changed, submodules } = parseRawChanges(range.stdout);
      if (submodules.length > 0) {
        return yield* new WorkspaceCaptureError({
          reason: "submodule",
          paths: reportedPaths(submodules),
        });
      }
      if (changed.length > 0) {
        const attributes = (yield* git.execute({
          operation: "WorkspaceTransfer.lfs",
          cwd: input.cwd,
          args: ["check-attr", "-z", "--stdin", "filter"],
          stdin: `${changed.join("\0")}\0`,
          maxOutputBytes: RANGE_MAX_OUTPUT_BYTES,
        })).stdout.split("\0");
        const lfs: Array<string> = [];
        for (let index = 0; index + 2 < attributes.length; index += 3) {
          if (attributes[index + 2] === "lfs") lfs.push(attributes[index]!);
        }
        if (lfs.length > 0) {
          return yield* new WorkspaceCaptureError({ reason: "lfs", paths: reportedPaths(lfs) });
        }
      }

      // Git refuses an empty bundle, so a tip the remote already has travels with its own commit.
      const unpushed = range.stdout !== "";
      const parent = unpushed ? null : yield* resolveCommit(input.cwd, `${tip}^`);
      const bundlePath = path.join(scratch, "workspace.bundle");
      yield* git.execute({
        operation: "WorkspaceTransfer.bundle",
        cwd: input.cwd,
        args: [
          "bundle",
          "create",
          "--quiet",
          bundlePath,
          ref,
          ...(unpushed ? ["--not", exclude] : parent === null ? [] : ["--not", parent]),
        ],
        timeoutMs: LONG_GIT_TIMEOUT_MS,
      });
      const sizeBytes = Number((yield* fileSystem.stat(bundlePath)).size);
      if (sizeBytes > WORKSPACE_BUNDLE_MAX_BYTES) {
        return yield* new WorkspaceCaptureError({ reason: "too-large", sizeBytes });
      }

      return {
        tip,
        branch,
        snapshot,
        baseRemoteRef: yield* baseRemoteRefOf(input.cwd, input.remote),
        bundlePath,
        sizeBytes,
        sha256: yield* sha256File(bundlePath),
      } satisfies CapturedWorkspace;
    },
  );

  const validBranch = Effect.fn("WorkspaceTransfer.validBranch")(function* (
    cwd: string,
    branch: string,
  ) {
    if (branch.startsWith("-") || branch.startsWith("refs/") || branch === "HEAD") return false;
    const checked = yield* probe(cwd, "checkBranch", ["check-ref-format", "--branch", branch]);
    // --branch expands @{-N}, so anything it rewrote is not a literal branch name.
    return checked.exitCode === 0 && checked.stdout.trim() === branch;
  });

  /** The path of the worktree that has `branch` checked out, if any. */
  const checkoutOf = Effect.fn("WorkspaceTransfer.checkoutOf")(function* (
    cwd: string,
    branch: string,
  ) {
    const listed = yield* run(cwd, "worktrees", ["worktree", "list", "--porcelain", "-z"]);
    let worktree: string | null = null;
    for (const field of listed.split("\0")) {
      if (field.startsWith("worktree ")) worktree = field.slice("worktree ".length);
      else if (field === `branch refs/heads/${branch}`) return worktree;
    }
    return null;
  });

  /** Whether `tree` is a state this machine handed off from a checkout at `head`. */
  const sentFrom = Effect.fn("WorkspaceTransfer.sentFrom")(function* (
    cwd: string,
    head: string,
    tree: string,
  ) {
    const sent = yield* run(cwd, "sentSnapshots", [
      "for-each-ref",
      "--format=%(objectname) %(tree) %(parent)",
      SNAPSHOT_REF_PREFIX,
    ]);
    return sent.split("\n").some((line) => {
      const [commit, commitTree, ...parents] = line.split(" ");
      return commitTree === tree && (commit === head || parents.includes(head));
    });
  });

  // Moves a checkout whose state this machine already handed off, so a snapshot ref still holds
  // that state; the two-way read-tree refuses to replace any file edited since it was checked.
  const moveCheckout = Effect.fn("WorkspaceTransfer.moveCheckout")(function* (input: {
    readonly worktreePath: string;
    readonly branch: string;
    readonly head: string;
    readonly tree: string;
    readonly commit: string;
  }) {
    const cwd = input.worktreePath;
    yield* run(cwd, "move.index", ["read-tree", input.tree]);
    yield* probe(cwd, "move.refresh", ["update-index", "-q", "--refresh"]);
    const steps = [
      ["diff-files", "--quiet"],
      ["read-tree", "-u", "-m", input.tree, input.commit],
      ["update-ref", `refs/heads/${input.branch}`, input.commit, input.head],
    ];
    for (const args of steps) {
      if ((yield* probe(cwd, "move", args)).exitCode !== 0) {
        return yield* new WorkspaceImportError({
          reason: "checkout-changed",
          branch: input.branch,
        });
      }
    }
  });

  /** Applies the branch rules to one name; null means other work holds the name. */
  const placeBranch = Effect.fn("WorkspaceTransfer.placeBranch")(function* (input: {
    readonly cwd: string;
    readonly branch: string;
    readonly commit: string;
    readonly targetTree: string;
    readonly allowMove: boolean;
  }) {
    const { cwd, branch, commit } = input;
    const current = yield* resolveCommit(cwd, `refs/heads/${branch}`);
    if (current === null)
      return { checkout: { kind: "new-branch", branch }, restored: false } as const;
    const worktreePath = yield* checkoutOf(cwd, branch);
    if (worktreePath === null) {
      if (!(yield* isAncestor(cwd, current, commit))) return null;
      if (current !== commit) {
        const moved = yield* probe(cwd, "fastForward", [
          "update-ref",
          `refs/heads/${branch}`,
          commit,
          current,
        ]);
        if (moved.exitCode !== 0) return null;
      }
      return { checkout: { kind: "existing-branch", branch }, restored: false } as const;
    }
    const tree = yield* captureTree(worktreePath, yield* scratchDirectory);
    const checkout = { kind: "existing-checkout", branch, worktreePath } as const;
    // A retry finds the edits it already restored.
    if (current === commit && tree === input.targetTree) return { checkout, restored: true };
    if (
      input.allowMove &&
      (yield* sentFrom(cwd, current, tree)) &&
      (yield* isAncestor(cwd, current, commit))
    ) {
      yield* moveCheckout({ worktreePath, branch, head: current, tree, commit });
      return { checkout, restored: false };
    }
    return null;
  }, Effect.scoped);

  const importWorkspace: WorkspaceTransfer["Service"]["import"] = Effect.fn(
    "WorkspaceTransfer.import",
  )(function* (input) {
    const { workspace } = input;
    const cwd = input.repositoryPath;
    if (!OBJECT_ID.test(workspace.tip) || !REMOTE_NAME.test(input.remote)) {
      return yield* new WorkspaceImportError({ reason: "invalid-input" });
    }
    if (workspace.branch !== null && !(yield* validBranch(cwd, workspace.branch))) {
      return yield* new WorkspaceImportError({ reason: "invalid-branch" });
    }

    const verify = probe(cwd, "verify", ["bundle", "verify", input.bundlePath]);
    let verified = yield* verify;
    const missingPrerequisites = () => verified.stderr.includes("lacks these prerequisite commits");
    if (verified.exitCode !== 0 && missingPrerequisites()) {
      yield* git.execute({
        operation: "WorkspaceTransfer.fetchRemote",
        cwd,
        args: ["fetch", "--quiet", "--no-tags", input.remote],
        timeoutMs: LONG_GIT_TIMEOUT_MS,
        allowNonZeroExit: true,
      });
      verified = yield* verify;
    }
    if (verified.exitCode !== 0) {
      return yield* new WorkspaceImportError({
        reason: missingPrerequisites() ? "prerequisites-missing" : "bundle-invalid",
      });
    }

    // Only the head that names the handed-off commit is fetched, and only into this thread's ref.
    const heads = yield* probe(cwd, "listHeads", ["bundle", "list-heads", input.bundlePath]);
    const head = heads.stdout
      .split("\n")
      .map((line) => line.trim().split(" "))
      .find(
        ([commit, ref]) =>
          commit === workspace.tip && /^refs\/t3\/handoff\/[A-Za-z0-9%_-]+$/.test(ref ?? ""),
      )?.[1];
    if (heads.exitCode !== 0 || head === undefined) {
      return yield* new WorkspaceImportError({ reason: "bundle-invalid" });
    }
    const incoming = `${INCOMING_REF_PREFIX}${refSegment(input.threadId)}`;
    const fetched = yield* git.execute({
      operation: "WorkspaceTransfer.fetchBundle",
      cwd,
      args: [
        "-c",
        "transfer.fsckObjects=true",
        "fetch",
        "--quiet",
        "--no-tags",
        input.bundlePath,
        `+${head}:${incoming}`,
      ],
      timeoutMs: LONG_GIT_TIMEOUT_MS,
      allowNonZeroExit: true,
    });
    if (fetched.exitCode !== 0) {
      return yield* new WorkspaceImportError({ reason: "bundle-invalid" });
    }
    if ((yield* resolveCommit(cwd, incoming)) !== workspace.tip) {
      return yield* new WorkspaceImportError({ reason: "tip-mismatch" });
    }

    let commit = workspace.tip;
    if (workspace.snapshot) {
      const parents = (yield* run(cwd, "snapshotParents", [
        "rev-list",
        "--parents",
        "-n",
        "1",
        workspace.tip,
      ])).split(" ");
      if (parents.length !== 2) return yield* new WorkspaceImportError({ reason: "tip-mismatch" });
      commit = parents[1]!;
    }
    const snapshot = workspace.snapshot ? workspace.tip : null;
    if (workspace.branch === null) {
      return {
        checkout: { kind: "new-branch", branch: null },
        commit,
        restoreSnapshot: snapshot,
        renamedFrom: null,
      } satisfies WorkspaceImportPlan;
    }

    const targetTree = yield* treeOf(cwd, workspace.tip);
    const placed = yield* placeBranch({
      cwd,
      branch: workspace.branch,
      commit,
      targetTree,
      allowMove: true,
    });
    if (placed !== null) {
      return {
        checkout: placed.checkout,
        commit,
        restoreSnapshot: placed.restored ? null : snapshot,
        renamedFrom: null,
      } satisfies WorkspaceImportPlan;
    }

    const renamed = `${workspace.branch}-from-${peerSlug(input.peerLabel)}-${workspace.tip.slice(0, 7)}`;
    if (!(yield* validBranch(cwd, renamed))) {
      return yield* new WorkspaceImportError({ reason: "invalid-branch" });
    }
    // The renamed branch belongs to this handoff, so only a retry of it may reuse the name.
    const retried = yield* placeBranch({
      cwd,
      branch: renamed,
      commit,
      targetTree,
      allowMove: false,
    });
    if (retried === null) {
      return yield* new WorkspaceImportError({ reason: "branch-conflict", branch: renamed });
    }
    return {
      checkout: retried.checkout,
      commit,
      restoreSnapshot: retried.restored ? null : snapshot,
      renamedFrom: workspace.branch,
    } satisfies WorkspaceImportPlan;
  });

  const restoreSnapshot: WorkspaceTransfer["Service"]["restoreSnapshot"] = Effect.fn(
    "WorkspaceTransfer.restoreSnapshot",
  )(function* (input) {
    const cwd = input.worktreePath;
    const notClean = () => new WorkspaceImportError({ reason: "checkout-not-clean" });
    if (!OBJECT_ID.test(input.snapshot)) {
      return yield* new WorkspaceImportError({ reason: "invalid-input" });
    }
    const parent = yield* resolveCommit(cwd, `${input.snapshot}^`);
    if (parent === null || (yield* resolveCommit(cwd, "HEAD")) !== parent) {
      return yield* notClean();
    }
    const tree = yield* captureTree(cwd, yield* scratchDirectory);
    if (tree === (yield* treeOf(cwd, input.snapshot))) return;
    if (tree !== (yield* treeOf(cwd, parent))) return yield* notClean();
    const applied = yield* probe(cwd, "restore.apply", [
      "read-tree",
      "-u",
      "-m",
      "HEAD",
      input.snapshot,
    ]);
    if (applied.exitCode !== 0) return yield* notClean();
    // The index returns to HEAD, so the edits stay uncommitted and new files untracked.
    yield* run(cwd, "restore.unstage", ["reset", "--quiet", "--mixed", "HEAD"]);
  }, Effect.scoped);

  return WorkspaceTransfer.of({ capture, import: importWorkspace, restoreSnapshot });
});

export const layer = Layer.effect(WorkspaceTransfer, make);

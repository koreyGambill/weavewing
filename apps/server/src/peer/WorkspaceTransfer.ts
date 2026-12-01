// @effect-diagnostics nodeBuiltinImport:off -- a streaming sha256 of the bundle file has no Effect API.
import * as NodeCrypto from "node:crypto";

import type { GitCommandError, VcsError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";

/** The largest workspace bundle a handoff carries. Provisional until real bundles are measured. */
export const WORKSPACE_BUNDLE_MAX_BYTES = 200 * 1024 * 1024;

/** Git 2.48 is the first release whose bundle fetches run fsck over the incoming objects. */
const MIN_IMPORT_GIT_VERSION = [2, 48, 0] as const;

const SNAPSHOT_REF_PREFIX = "refs/t3/handoff/";
const INCOMING_REF_PREFIX = "refs/t3/handoff-in/";
const PREREQUISITE_REF_PREFIX = "refs/t3/handoff-prereq/";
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
/** How long asking the remote which heads it still has may take before the whole history goes. */
const REMOTE_HEADS_TIMEOUT_MS = 60_000;
/** Locks Git holds while it clones, checks out or writes refs, left behind when it is killed. */
const CHECKOUT_LOCKS = ["index.lock", "HEAD.lock", "shallow.lock", "packed-refs.lock"];
const RANGE_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const REPORTED_PATHS_MAX = 5;
// The Git LFS specification caps a pointer file at 1024 bytes.
const LFS_POINTER_MAX_BYTES = 1024;
// The version lines Git LFS's pointer parser accepts, after it trims surrounding whitespace.
const LFS_VERSION_LINES = new Set([
  "version https://git-lfs.github.com/spec/v1",
  "version https://hawser.github.com/spec/v1",
  "version http://git-media.io/v/2",
]);
// Every fetch names its one destination and leaves tags, pruning, submodules and FETCH_HEAD alone.
const ISOLATED_FETCH = [
  "fetch",
  "--quiet",
  "--no-tags",
  "--no-prune",
  "--no-recurse-submodules",
  "--no-write-fetch-head",
  "--no-auto-maintenance",
  "--refmap=",
];

export class WorkspaceCaptureError extends Schema.TaggedError<WorkspaceCaptureError>()(
  "WorkspaceCaptureError",
  {
    reason: Schema.Literals([
      "invalid-input",
      "no-commits",
      "head-moved",
      "lfs",
      "submodule",
      "uninspectable",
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
      case "head-moved":
        return "The checkout moved to another commit during the handoff. Try again.";
      case "lfs":
        return `Git LFS files cannot travel in a handoff${paths}.`;
      case "submodule":
        return `Submodule changes cannot travel in a handoff${paths}.`;
      case "uninspectable":
        return "The unpushed work is too large or unusual to check before a handoff. Push some commits first.";
      case "too-large":
        return `The workspace bundle is ${this.sizeBytes ?? "too many"} bytes, over the ${WORKSPACE_BUNDLE_MAX_BYTES}-byte handoff limit. Push some commits first.`;
    }
  }
}

export class WorkspaceImportError extends Schema.TaggedError<WorkspaceImportError>()(
  "WorkspaceImportError",
  {
    reason: Schema.Literals([
      "git-too-old",
      "invalid-input",
      "invalid-branch",
      "bundle-invalid",
      "prerequisites-missing",
      "tip-mismatch",
      "branch-conflict",
      "checkout-not-clean",
    ]),
    branch: Schema.optional(Schema.String),
    gitVersion: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "git-too-old":
        return `Receiving a workspace needs Git ${MIN_IMPORT_GIT_VERSION.join(".")} or newer, which checks the incoming objects; this machine has Git ${this.gitVersion ?? "of an unknown version"}.`;
      case "invalid-input":
        return "The handoff named an invalid commit or remote.";
      case "invalid-branch":
        return "The handoff named a branch that is not a valid Git branch name.";
      case "bundle-invalid":
        return "The workspace bundle is damaged, holds malformed objects, or does not hold the handed-off commit.";
      case "prerequisites-missing":
        return "The source has commits its origin no longer has, so the workspace cannot be rebuilt here.";
      case "tip-mismatch":
        return "The imported commit does not match the one the handoff named.";
      case "branch-conflict":
        return `Branch '${this.branch ?? ""}' already exists here, and an import never moves an existing branch. Rename or delete it to import this work again.`;
      case "checkout-not-clean":
        return "The new checkout has changes or sits on another commit, so the handed-off edits were not restored into it.";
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
  /** The branch the remote's HEAD names, when this repository records it. */
  readonly defaultBranch: string | null;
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
 * Where an imported workspace goes: always a new checkout of `checkout.branch` at `commit`.
 * `restoreSnapshot`, when set, is restored in that new checkout as uncommitted edits.
 */
export interface WorkspaceImportPlan {
  /** A branch that does not exist yet; the checkout creates it at `commit`. */
  readonly checkout: { readonly kind: "new-branch"; readonly branch: string };
  readonly commit: string;
  readonly restoreSnapshot: string | null;
  /** The incoming branch name when the import used a new suffixed name instead. */
  readonly renamedFrom: string | null;
}

type CaptureFailure =
  | WorkspaceCaptureError
  | GitCommandError
  | VcsError
  | PlatformError.PlatformError;
type ImportFailure = WorkspaceImportError | GitCommandError | PlatformError.PlatformError;

/**
 * Moves a thread's branch and working tree between machines as a Git bundle. Uncommitted edits
 * travel as a snapshot commit that never enters a branch, and nothing is pushed to any remote.
 */
export class WorkspaceTransfer extends Context.Service<
  WorkspaceTransfer,
  {
    /**
     * Snapshots uncommitted edits without touching the checkout or running its hooks, stores a
     * snapshot at `refs/t3/handoff/<sourceThreadId>`, and bundles every commit `remote` lacks.
     * The bundle is removed when the caller's scope closes, so upload it inside that scope.
     */
    readonly capture: (input: {
      readonly cwd: string;
      readonly remote: string;
      readonly sourceThreadId: string;
    }) => Effect.Effect<CapturedWorkspace, CaptureFailure, Scope.Scope>;
    /**
     * The read-only checks `capture` makes of committed work, so a handoff can refuse before it
     * stops anything: the checkout has a commit, and no unpushed commit holds Git LFS pointers or
     * submodule changes. `capture` checks again, with the uncommitted edits.
     */
    readonly preflight: (input: {
      readonly cwd: string;
      readonly remote: string;
    }) => Effect.Effect<void, CaptureFailure>;
    /** Fails unless this machine's Git checks incoming objects, which `import` needs. */
    readonly requireImportableGit: (cwd: string) => Effect.Effect<void, ImportFailure>;
    /**
     * Whether `folder` is a finished checkout of its own: its Git work tree's root, at a commit,
     * with no lock an interrupted clone or checkout leaves behind. A folder inside another
     * checkout, or one Git cannot read, is not.
     */
    readonly isCompleteCheckout: (folder: string) => Effect.Effect<boolean>;
    /**
     * Verifies a received bundle, fetches it with fsck into `refs/t3/handoff-in/<threadId>` only,
     * and names a new branch for a new checkout without touching any existing branch: the
     * workspace's branch, or `unnamedBranch` when it has none. A name that already exists gives
     * way to `<branch>-from-<peerLabel>-<short sha>`.
     */
    readonly import: (input: {
      readonly repositoryPath: string;
      readonly remote: string;
      readonly threadId: string;
      readonly bundlePath: string;
      readonly workspace: IncomingWorkspace;
      readonly peerLabel: string;
      readonly unnamedBranch: string;
    }) => Effect.Effect<WorkspaceImportPlan, ImportFailure>;
    /**
     * Applies a snapshot commit to a new, clean checkout of its parent and leaves the edits
     * uncommitted, so the branch never holds the snapshot. Refuses any checkout with changes.
     */
    readonly restoreSnapshot: (input: {
      readonly worktreePath: string;
      readonly snapshot: string;
    }) => Effect.Effect<void, ImportFailure>;
    /**
     * What a checkout holds, read without touching its index: `clean` when it is at `commit`
     * with no changes, `snapshot` when it is at `commit` and its files (untracked included,
     * ignored left out) equal `snapshot`'s tree, and `other` for anything else.
     */
    readonly inspectCheckout: (input: {
      readonly worktreePath: string;
      readonly commit: string;
      readonly snapshot: string | null;
    }) => Effect.Effect<"clean" | "snapshot" | "other", ImportFailure>;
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

/** Whether `git version` output names a release at or after {@link MIN_IMPORT_GIT_VERSION}. */
export function gitVersionSupportsImport(versionOutput: string): boolean {
  const match = /^git version (\d+)\.(\d+)\.(\d+)/.exec(versionOutput.trim());
  if (match === null) return false;
  const version = match.slice(1, 4).map(Number);
  for (const [index, minimum] of MIN_IMPORT_GIT_VERSION.entries()) {
    if (version[index]! !== minimum) return version[index]! > minimum;
  }
  return true;
}

/** The paths of submodule changes in `git log --raw -z -m`, or null for output it cannot read. */
function gitlinkChanges(stdout: string): ReadonlyArray<string> | null {
  const gitlinks = new Set<string>();
  const tokens = stdout.split("\0");
  for (let index = 0; index < tokens.length; index++) {
    const header = tokens[index]!.replace(/^\n+/, "");
    if (header === "") continue;
    if (!/^:[0-7]{6} [0-7]{6} [0-9a-f]{40,64} [0-9a-f]{40,64} [A-Z][0-9]*$/.test(header)) {
      return null;
    }
    const path = tokens[++index];
    if (path === undefined || path === "") return null;
    const [oldMode, newMode] = header.slice(1).split(" ");
    if (oldMode === "160000" || newMode === "160000") gitlinks.add(path);
  }
  return [...gitlinks];
}

/** The records of `git cat-file --batch`, or null for output it cannot read. */
function batchRecords(bytes: Uint8Array): ReadonlyArray<{
  readonly oid: string;
  readonly content: Uint8Array;
}> | null {
  const records: Array<{ oid: string; content: Uint8Array }> = [];
  const decoder = new TextDecoder();
  let offset = 0;
  while (offset < bytes.length) {
    const newline = bytes.indexOf(10, offset);
    if (newline === -1) return null;
    const header = /^([0-9a-f]{40,64}) blob (\d+)$/.exec(
      decoder.decode(bytes.subarray(offset, newline)),
    );
    if (header === null) return null;
    const start = newline + 1;
    const end = start + Number(header[2]);
    if (end >= bytes.length || bytes[end] !== 10) return null;
    records.push({ oid: header[1]!, content: bytes.subarray(start, end) });
    offset = end + 1;
  }
  return records;
}

// Git LFS accepts extension records (`ext-<n>-<name> ...`) before the version line.
const isLfsPointer = (content: Uint8Array) => {
  const lines = new TextDecoder()
    .decode(content)
    .trim()
    .split("\n")
    .map((line) => line.replace(/\r$/, ""));
  const version = lines.find((line) => !/^ext-\d-\w+ /.test(line));
  return version !== undefined && LFS_VERSION_LINES.has(version);
};

const reportedPaths = (paths: ReadonlyArray<string>) => paths.slice(0, REPORTED_PATHS_MAX);

const peerSlug = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "peer";

const make = Effect.gen(function* () {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const vcsProcess = yield* VcsProcess.VcsProcess;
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

  const scratchDirectory = fileSystem.makeTempDirectoryScoped({ prefix: "t3-handoff-" });

  const sha256File = (file: string) =>
    fileSystem.stream(file).pipe(
      Stream.runFold(
        () => NodeCrypto.createHash("sha256"),
        (hash, chunk) => hash.update(chunk),
      ),
      Effect.map((hash) => hash.digest("hex")),
    );

  /**
   * Runs Git in the source checkout without its hooks or fsmonitor, which a handoff must not
   * trigger, and with a private index when one is given.
   */
  const makeSourceGit = (cwd: string, hooksPath: string) => {
    const isolation = ["-c", `core.hooksPath=${hooksPath}`, "-c", "core.fsmonitor=false"];
    const sourceRun = (
      operation: string,
      args: ReadonlyArray<string>,
      options: { readonly env?: NodeJS.ProcessEnv; readonly stdin?: string } = {},
    ) => run(cwd, operation, [...isolation, ...args], options);
    const sourceExecute = (
      operation: string,
      args: ReadonlyArray<string>,
      options: { readonly stdin?: string; readonly allowNonZeroExit?: boolean } = {},
    ) =>
      git.execute({
        operation: `WorkspaceTransfer.${operation}`,
        cwd,
        args: [...isolation, ...args],
        maxOutputBytes: RANGE_MAX_OUTPUT_BYTES,
        timeoutMs: LONG_GIT_TIMEOUT_MS,
        env: { LC_ALL: "C" },
        ...options,
      });
    const sourceBytes = Effect.fn("WorkspaceTransfer.sourceBytes")(function* (
      operation: string,
      args: ReadonlyArray<string>,
      stdin: string,
    ) {
      const chunks: Array<Uint8Array> = [];
      let total = 0;
      yield* vcsProcess.run({
        operation: `WorkspaceTransfer.${operation}`,
        command: "git",
        cwd,
        args: [...isolation, ...args],
        stdin,
        timeoutMs: LONG_GIT_TIMEOUT_MS,
        maxOutputBytes: 1,
        outputMode: "truncate",
        onStdoutChunk: (chunk) => {
          total += chunk.byteLength;
          if (total <= RANGE_MAX_OUTPUT_BYTES) chunks.push(chunk.slice());
        },
      });
      if (total > RANGE_MAX_OUTPUT_BYTES) return null;
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bytes;
    });
    return { run: sourceRun, execute: sourceExecute, bytes: sourceBytes };
  };

  /** Refuses Git LFS pointers among the blobs that travel and submodule changes in any commit. */
  const inspectRange = Effect.fn("WorkspaceTransfer.inspectRange")(function* (
    source: ReturnType<typeof makeSourceGit>,
    tip: string,
    exclusions: ReadonlyArray<string>,
  ) {
    const uninspectable = () => new WorkspaceCaptureError({ reason: "uninspectable" });

    const changes = yield* source.execute("gitlinks", [
      "log",
      "--raw",
      "-z",
      // Explicit, so log.diffMerges and submodule ignore settings cannot hide a gitlink.
      "--diff-merges=separate",
      "--ignore-submodules=none",
      "--root",
      "--no-renames",
      "--no-abbrev",
      "--format=%x00",
      tip,
      ...exclusions,
    ]);
    const gitlinks = changes.stdoutTruncated ? null : gitlinkChanges(changes.stdout);
    if (gitlinks === null) return yield* uninspectable();
    if (gitlinks.length > 0) {
      return yield* new WorkspaceCaptureError({
        reason: "submodule",
        paths: reportedPaths(gitlinks),
      });
    }

    const listed = yield* source.execute("objects", ["rev-list", "--objects", tip, ...exclusions]);
    if (listed.stdoutTruncated) return yield* uninspectable();
    const pathOf = new Map<string, string>();
    for (const line of listed.stdout.split("\n")) {
      if (line === "") continue;
      const match = /^([0-9a-f]{40,64})(?: (.*))?$/.exec(line);
      if (match === null) return yield* uninspectable();
      pathOf.set(match[1]!, match[2] ?? "");
    }
    if (pathOf.size === 0) return;
    const checked = yield* source.execute(
      "objectSizes",
      ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
      { stdin: `${[...pathOf.keys()].join("\n")}\n` },
    );
    const lines = checked.stdout.split("\n").filter((line) => line !== "");
    if (checked.stdoutTruncated || lines.length !== pathOf.size) return yield* uninspectable();
    const candidates: Array<string> = [];
    for (const line of lines) {
      const match = /^([0-9a-f]{40,64}) (commit|tree|blob|tag) (\d+)$/.exec(line);
      if (match === null) return yield* uninspectable();
      if (match[2] === "blob" && Number(match[3]) <= LFS_POINTER_MAX_BYTES) {
        candidates.push(match[1]!);
      }
    }
    if (candidates.length === 0) return;
    const bytes = yield* source.bytes(
      "lfsPointers",
      ["cat-file", "--batch"],
      `${candidates.join("\n")}\n`,
    );
    const records = bytes === null ? null : batchRecords(bytes);
    if (records === null || records.length !== candidates.length) return yield* uninspectable();
    const pointers = records
      .filter((record) => isLfsPointer(record.content))
      .map((record) => pathOf.get(record.oid) ?? record.oid);
    if (pointers.length > 0) {
      return yield* new WorkspaceCaptureError({ reason: "lfs", paths: reportedPaths(pointers) });
    }
  });

  const remoteRefsOf = Effect.fn("WorkspaceTransfer.remoteRefs")(function* (
    source: ReturnType<typeof makeSourceGit>,
    remote: string,
  ) {
    const prefix = `refs/remotes/${remote}/`;
    const remoteHead = yield* source.execute(
      "remoteHead",
      ["symbolic-ref", "--quiet", `${prefix}HEAD`],
      { allowNonZeroExit: true },
    );
    const headRef = remoteHead.exitCode === 0 ? remoteHead.stdout.trim() : null;
    const upstream = yield* source.execute(
      "upstream",
      ["rev-parse", "--symbolic-full-name", "@{upstream}"],
      { allowNonZeroExit: true },
    );
    const upstreamRef = upstream.exitCode === 0 ? upstream.stdout.trim() : "";
    return {
      baseRemoteRef: upstreamRef.startsWith(prefix) ? upstreamRef : headRef,
      defaultBranch: headRef?.startsWith(prefix) ? headRef.slice(prefix.length) : null,
    };
  });

  /**
   * The commits at `remote`'s heads now that this checkout also has, which a fresh clone of the
   * remote has too. Tracking refs can name branches the remote deleted or rewrote, so they are not
   * used. Empty when the remote cannot be asked, as without a network or credentials.
   */
  const liveRemoteHeads = Effect.fn("WorkspaceTransfer.liveRemoteHeads")(function* (
    cwd: string,
    remote: string,
  ) {
    const listed = yield* git
      .execute({
        operation: "WorkspaceTransfer.liveRemoteHeads",
        cwd,
        args: ["ls-remote", "--heads", remote],
        maxOutputBytes: RANGE_MAX_OUTPUT_BYTES,
        timeoutMs: REMOTE_HEADS_TIMEOUT_MS,
        env: { LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" },
        allowNonZeroExit: true,
      })
      .pipe(Effect.option);
    if (Option.isNone(listed) || listed.value.exitCode !== 0 || listed.value.stdoutTruncated) {
      return [];
    }
    const heads = [
      ...new Set(
        listed.value.stdout
          .split("\n")
          .flatMap((line) => /^([0-9a-f]{40,64})\trefs\/heads\//.exec(line)?.[1] ?? []),
      ),
    ];
    if (heads.length === 0) return [];
    const present = yield* git.execute({
      operation: "WorkspaceTransfer.liveRemoteHeadsHere",
      cwd,
      args: ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
      stdin: `${heads.join("\n")}\n`,
      maxOutputBytes: RANGE_MAX_OUTPUT_BYTES,
      timeoutMs: LONG_GIT_TIMEOUT_MS,
      env: { LC_ALL: "C" },
    });
    return present.stdout.split("\n").flatMap((line) => {
      const [oid, type] = line.split(" ");
      return type === "commit" && oid !== undefined ? [oid] : [];
    });
  });

  /**
   * The `rev-list` exclusions for the commits a bundle of `tip` carries: those `remote`'s current
   * heads lack, or the tip's own commit when they have it all, since Git refuses an empty bundle.
   * When the remote cannot be asked, the whole history goes, and the bundle cap still applies.
   */
  const committedRange = Effect.fn("WorkspaceTransfer.committedRange")(function* (
    source: ReturnType<typeof makeSourceGit>,
    cwd: string,
    tip: string,
    remote: string,
  ) {
    const boundary = yield* liveRemoteHeads(cwd, remote);
    const exclude = boundary.length === 0 ? [] : ["--not", ...boundary];
    const unpushed = yield* source.run("unpushed", ["rev-list", "--count", tip, ...exclude]);
    if (unpushed !== "0") return exclude;
    const parent = yield* source.execute(
      "parent",
      ["rev-parse", "--verify", "--quiet", `${tip}^`],
      {
        allowNonZeroExit: true,
      },
    );
    return parent.exitCode === 0 ? ["--not", parent.stdout.trim()] : [];
  });

  const preflight: WorkspaceTransfer["Service"]["preflight"] = Effect.fn(
    "WorkspaceTransfer.preflight",
  )(function* (input) {
    if (!REMOTE_NAME.test(input.remote)) {
      return yield* new WorkspaceCaptureError({ reason: "invalid-input" });
    }
    yield* Effect.scoped(
      Effect.gen(function* () {
        const scratch = yield* scratchDirectory;
        const hooksPath = path.join(scratch, "hooks");
        yield* fileSystem.makeDirectory(hooksPath);
        const source = makeSourceGit(input.cwd, hooksPath);
        const resolved = yield* source.execute(
          "preflight.head",
          ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
          { allowNonZeroExit: true },
        );
        if (resolved.exitCode !== 0) {
          return yield* new WorkspaceCaptureError({ reason: "no-commits" });
        }
        const head = resolved.stdout.trim();
        yield* inspectRange(
          source,
          head,
          yield* committedRange(source, input.cwd, head, input.remote),
        );
      }),
    );
  });

  const capture: WorkspaceTransfer["Service"]["capture"] = Effect.fn("WorkspaceTransfer.capture")(
    function* (input) {
      if (!REMOTE_NAME.test(input.remote)) {
        return yield* new WorkspaceCaptureError({ reason: "invalid-input" });
      }
      const scratch = yield* scratchDirectory;
      const hooksPath = path.join(scratch, "hooks");
      yield* fileSystem.makeDirectory(hooksPath);
      const source = makeSourceGit(input.cwd, hooksPath);

      const resolved = yield* source.execute(
        "head",
        ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
        { allowNonZeroExit: true },
      );
      if (resolved.exitCode !== 0)
        return yield* new WorkspaceCaptureError({ reason: "no-commits" });
      const head = resolved.stdout.trim();
      const symbolic = yield* source.execute("branch", ["symbolic-ref", "--quiet", "HEAD"], {
        allowNonZeroExit: true,
      });
      const fullBranch = symbolic.exitCode === 0 ? symbolic.stdout.trim() : "";
      const branch = fullBranch.startsWith("refs/heads/")
        ? fullBranch.slice("refs/heads/".length)
        : null;

      // A private index read from HEAD keeps the checkout's own index and stat cache untouched.
      const indexEnv = { GIT_INDEX_FILE: path.join(scratch, "index") };
      yield* source.run("captureTree.read", ["read-tree", head], { env: indexEnv });
      yield* source.run("captureTree.add", ["add", "--all"], { env: indexEnv });
      const tree = yield* source.run("captureTree.write", ["write-tree"], { env: indexEnv });
      const snapshot = tree !== (yield* source.run("headTree", ["rev-parse", `${head}^{tree}`]));

      let tip = head;
      let bundleRef = "HEAD";
      if (snapshot) {
        // HEAD's own date keeps the snapshot's id stable across retries of the same edits.
        const date = `${yield* source.run("headDate", ["log", "-1", "--format=%ct", head])} +0000`;
        tip = yield* source.run(
          "snapshot",
          ["commit-tree", "--no-gpg-sign", tree, "-p", head, "-m", "T3 handoff snapshot"],
          { env: { ...SNAPSHOT_IDENTITY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } },
        );
        bundleRef = `${SNAPSHOT_REF_PREFIX}${refSegment(input.sourceThreadId)}`;
        yield* source.run("storeSnapshot", ["update-ref", bundleRef, tip]);
      }

      const exclusions = yield* committedRange(source, input.cwd, tip, input.remote);
      yield* inspectRange(source, tip, exclusions);

      const bundlePath = path.join(scratch, "workspace.bundle");
      yield* source.execute("bundle", [
        "bundle",
        "create",
        "--quiet",
        bundlePath,
        bundleRef,
        ...exclusions,
      ]);
      const heads = yield* source.run("bundleHeads", ["bundle", "list-heads", bundlePath]);
      if (heads !== `${tip} ${bundleRef}`) {
        return yield* new WorkspaceCaptureError({ reason: "head-moved" });
      }
      const sizeBytes = Number((yield* fileSystem.stat(bundlePath)).size);
      if (sizeBytes > WORKSPACE_BUNDLE_MAX_BYTES) {
        return yield* new WorkspaceCaptureError({ reason: "too-large", sizeBytes });
      }

      return {
        tip,
        branch,
        snapshot,
        ...(yield* remoteRefsOf(source, input.remote)),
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

  /** Whether `branch` is free: the import never reuses or moves an existing branch. */
  const branchAbsent = (cwd: string, branch: string) =>
    resolveCommit(cwd, `refs/heads/${branch}`).pipe(Effect.map((current) => current === null));

  const fetchPrerequisites = Effect.fn("WorkspaceTransfer.fetchPrerequisites")(function* (
    cwd: string,
    remote: string,
    namespace: string,
  ) {
    yield* git.execute({
      operation: "WorkspaceTransfer.fetchPrerequisites",
      cwd,
      // --refmap= does not stop a fetch from creating or moving <remote>/HEAD.
      args: [
        "-c",
        `remote.${remote}.followRemoteHEAD=never`,
        ...ISOLATED_FETCH,
        remote,
        `+refs/heads/*:${namespace}*`,
      ],
      timeoutMs: LONG_GIT_TIMEOUT_MS,
      allowNonZeroExit: true,
    });
  });

  const removeRefs = Effect.fn("WorkspaceTransfer.removeRefs")(function* (
    cwd: string,
    namespace: string,
  ) {
    const refs = yield* run(cwd, "listPrerequisites", [
      "for-each-ref",
      "--format=%(refname)",
      namespace,
    ]);
    if (refs === "") return;
    yield* run(cwd, "removePrerequisites", ["update-ref", "--stdin"], {
      stdin: refs
        .split("\n")
        .map((ref) => `delete ${ref}\n`)
        .join(""),
    });
  });

  const requireImportableGit: WorkspaceTransfer["Service"]["requireImportableGit"] = Effect.fn(
    "WorkspaceTransfer.requireImportableGit",
  )(function* (cwd) {
    const version = yield* run(cwd, "version", ["version"]);
    if (!gitVersionSupportsImport(version)) {
      return yield* new WorkspaceImportError({
        reason: "git-too-old",
        gitVersion: version.replace(/^git version /, "").slice(0, 40),
      });
    }
  });

  const importWorkspace: WorkspaceTransfer["Service"]["import"] = Effect.fn(
    "WorkspaceTransfer.import",
  )(function* (input) {
    const { workspace } = input;
    const cwd = input.repositoryPath;
    yield* requireImportableGit(cwd);
    if (!OBJECT_ID.test(workspace.tip) || !REMOTE_NAME.test(input.remote)) {
      return yield* new WorkspaceImportError({ reason: "invalid-input" });
    }
    if (workspace.branch !== null && !(yield* validBranch(cwd, workspace.branch))) {
      return yield* new WorkspaceImportError({ reason: "invalid-branch" });
    }

    const segment = refSegment(input.threadId);
    const prerequisites = `${PREREQUISITE_REF_PREFIX}${segment}/`;
    const incoming = `${INCOMING_REF_PREFIX}${segment}`;
    yield* Effect.gen(function* () {
      const verify = probe(cwd, "verify", ["bundle", "verify", input.bundlePath]);
      let verified = yield* verify;
      const missingPrerequisites = () =>
        verified.stderr.includes("lacks these prerequisite commits");
      if (verified.exitCode !== 0 && missingPrerequisites()) {
        yield* fetchPrerequisites(cwd, input.remote, prerequisites);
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
            commit === workspace.tip &&
            (ref === "HEAD" || /^refs\/t3\/handoff\/[A-Za-z0-9%_-]+$/.test(ref ?? "")),
        )?.[1];
      if (heads.exitCode !== 0 || head === undefined) {
        return yield* new WorkspaceImportError({ reason: "bundle-invalid" });
      }
      const fetched = yield* git.execute({
        operation: "WorkspaceTransfer.fetchBundle",
        cwd,
        args: [
          "-c",
          "fetch.fsckObjects=true",
          "-c",
          "transfer.fsckObjects=true",
          ...ISOLATED_FETCH,
          input.bundlePath,
          `+${head}:${incoming}`,
        ],
        timeoutMs: LONG_GIT_TIMEOUT_MS,
        allowNonZeroExit: true,
      });
      if (fetched.exitCode !== 0) {
        return yield* new WorkspaceImportError({ reason: "bundle-invalid" });
      }
    }).pipe(Effect.ensuring(removeRefs(cwd, prerequisites).pipe(Effect.ignore)));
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
    const restoreSnapshot = workspace.snapshot ? workspace.tip : null;
    const wanted = workspace.branch ?? input.unnamedBranch;
    if (workspace.branch === null && !(yield* validBranch(cwd, wanted))) {
      return yield* new WorkspaceImportError({ reason: "invalid-branch" });
    }
    if (yield* branchAbsent(cwd, wanted)) {
      return {
        checkout: { kind: "new-branch", branch: wanted },
        commit,
        restoreSnapshot,
        renamedFrom: null,
      } satisfies WorkspaceImportPlan;
    }

    const renamed = `${wanted}-from-${peerSlug(input.peerLabel)}-${workspace.tip.slice(0, 7)}`;
    if (!(yield* validBranch(cwd, renamed))) {
      return yield* new WorkspaceImportError({ reason: "invalid-branch" });
    }
    if (!(yield* branchAbsent(cwd, renamed))) {
      return yield* new WorkspaceImportError({ reason: "branch-conflict", branch: renamed });
    }
    return {
      checkout: { kind: "new-branch", branch: renamed },
      commit,
      restoreSnapshot,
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
    const status = yield* run(cwd, "restore.status", [
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
      "--ignore-submodules=none",
    ]);
    if (status !== "") return yield* notClean();
    const applied = yield* probe(cwd, "restore.apply", [
      "read-tree",
      "-u",
      "-m",
      "HEAD",
      input.snapshot,
    ]);
    if (applied.exitCode !== 0) return yield* notClean();
    // Back to HEAD in the index only, so the edits stay uncommitted and ORIG_HEAD is untouched.
    yield* run(cwd, "restore.unstage", ["read-tree", "-m", "HEAD"]);
    yield* probe(cwd, "restore.refresh", ["update-index", "-q", "--refresh"]);
  });

  const inspectCheckout: WorkspaceTransfer["Service"]["inspectCheckout"] = Effect.fn(
    "WorkspaceTransfer.inspectCheckout",
  )(function* (input) {
    const cwd = input.worktreePath;
    if ((yield* resolveCommit(cwd, "HEAD")) !== input.commit) return "other" as const;
    const status = yield* run(cwd, "inspect.status", [
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
      "--ignore-submodules=none",
    ]);
    if (status === "") return "clean" as const;
    if (input.snapshot === null || !OBJECT_ID.test(input.snapshot)) return "other" as const;
    const snapshotTree = yield* resolveCommit(cwd, `${input.snapshot}^{commit}`).pipe(
      Effect.flatMap((commit) =>
        commit === null
          ? Effect.succeed(null)
          : run(cwd, "inspect.snapshotTree", ["rev-parse", `${commit}^{tree}`]),
      ),
    );
    if (snapshotTree === null) return "other" as const;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const scratch = yield* scratchDirectory;
        const hooksPath = path.join(scratch, "hooks");
        yield* fileSystem.makeDirectory(hooksPath);
        const checkout = makeSourceGit(cwd, hooksPath);
        // A private index read from HEAD, as capture builds one, so the checkout's own stays.
        const indexEnv = { GIT_INDEX_FILE: path.join(scratch, "index") };
        yield* checkout.run("inspect.read", ["read-tree", input.commit], { env: indexEnv });
        yield* checkout.run("inspect.add", ["add", "--all"], { env: indexEnv });
        const files = yield* checkout.run("inspect.write", ["write-tree"], { env: indexEnv });
        // What is staged must be the snapshot's edits or none, not a third version.
        const staged = yield* checkout.execute("inspect.staged", ["write-tree"], {
          allowNonZeroExit: true,
        });
        const head = yield* run(cwd, "inspect.headTree", ["rev-parse", `${input.commit}^{tree}`]);
        const stagedTree = staged.exitCode === 0 ? staged.stdout.trim() : null;
        return files === snapshotTree && (stagedTree === head || stagedTree === snapshotTree)
          ? ("snapshot" as const)
          : ("other" as const);
      }),
    );
  });

  const isCompleteCheckout: WorkspaceTransfer["Service"]["isCompleteCheckout"] = Effect.fn(
    "WorkspaceTransfer.isCompleteCheckout",
  )(
    function* (folder) {
      const located = yield* probe(folder, "checkoutRoot", [
        "rev-parse",
        "--show-toplevel",
        "--absolute-git-dir",
      ]);
      const [root, gitDir] = located.stdout.trim().split("\n");
      if (located.exitCode !== 0 || !root || !gitDir) return false;
      if ((yield* fileSystem.realPath(root)) !== (yield* fileSystem.realPath(folder))) return false;
      if ((yield* resolveCommit(folder, "HEAD")) === null) return false;
      for (const lock of CHECKOUT_LOCKS) {
        if (yield* fileSystem.exists(path.join(gitDir, lock))) return false;
      }
      return true;
    },
    Effect.orElseSucceed(() => false),
  );

  return WorkspaceTransfer.of({
    isCompleteCheckout,
    inspectCheckout,
    capture,
    preflight,
    requireImportableGit,
    import: importWorkspace,
    restoreSnapshot,
  });
});

export const layer = Layer.effect(WorkspaceTransfer, make);

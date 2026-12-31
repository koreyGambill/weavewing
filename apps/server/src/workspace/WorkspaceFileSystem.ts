// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import type {
  OutsideWorkspaceEditGrant,
  ProjectAllowOutsideEditsInput,
  ProjectRevokeOutsideEditsInput,
  FilesystemEntryMetadata,
  FilesystemGetMetadataInput,
  FilesystemGetMetadataResult,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "@weave/contracts";
import { LEGACY_PROJECT_FILE_NAME, WEAVE_PROJECT_FILE_NAME } from "@weave/contracts";
import { expandHomePath } from "@weave/provider-core/server/pathExpansion";
import * as HostProcess from "@weave/shared/HostProcess";
import { isHostPath, isNetworkPath } from "@weave/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  externalMarkdownPath,
  supportsExternalMarkdownLocation,
} from "../threadWorkspace/externalDocumentSource.ts";
import { makeIsServerInternalPath, makeIsServerStatePath } from "../auth/serverInternalPaths.ts";
import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  InstructionFileAllowlist,
  credentialLocations,
  isCredentialPath,
} from "../threadInsights/InstructionFileAllowlist.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";
import { fileHeaderMimeType } from "./fileHeaderMimeType.ts";
import { replaceHostFile } from "./replaceHostFile.ts";
import { toWslDrivePath } from "./wslDrivePath.ts";

const PROJECT_READ_FILE_MAX_BYTES = 1024 * 1024;

// NTFS reaches .git through trailing dots/spaces, stream suffixes and GIT~1; compare uppercased names.
const isGitMetadataName = (segment: string) => {
  const name = (segment.split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase();
  return name === ".GIT" || name === "GIT~1";
};

export class WorkspaceFileSystemOperationError extends Schema.TaggedError<WorkspaceFileSystemOperationError>()(
  "WorkspaceFileSystemOperationError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
    operationPath: Schema.String,
    operation: Schema.Literals([
      "realpath-workspace-root",
      "realpath-target",
      "open",
      "stat",
      "read",
      "close",
      "make-directory",
      "write-file",
    ]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Workspace file operation '${this.operation}' failed at '${this.operationPath}' for resolved path '${this.resolvedPath}' (requested as '${this.relativePath}' in '${this.workspaceRoot}').`;
  }
}

export class WorkspaceFilePathEscapeError extends Schema.TaggedError<WorkspaceFilePathEscapeError>()(
  "WorkspaceFilePathEscapeError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedWorkspaceRoot: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' resolves outside workspace root '${this.workspaceRoot}': ${this.resolvedPath}`;
  }
}

export class WorkspacePathNotFileError extends Schema.TaggedError<WorkspacePathNotFileError>()(
  "WorkspacePathNotFileError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace path '${this.relativePath}' in '${this.workspaceRoot}' is not a file: ${this.resolvedPath}`;
  }
}

export class WorkspaceBinaryFileError extends Schema.TaggedError<WorkspaceBinaryFileError>()(
  "WorkspaceBinaryFileError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' in '${this.workspaceRoot}' is binary and cannot be previewed as text.`;
  }
}

export const WorkspaceFileSystemError = Schema.Union([
  WorkspaceFileSystemOperationError,
  WorkspaceFilePathEscapeError,
  WorkspacePathNotFileError,
  WorkspaceBinaryFileError,
]);
export type WorkspaceFileSystemError = typeof WorkspaceFileSystemError.Type;

/**
 * `grantedEdits` lets outside edit grants apply. Only sessions that may run host commands get
 * it: a grant can make shell or git config writable, which runs code.
 */
export interface OutsideEditOptions {
  readonly grantedEdits?: boolean;
}

interface ReadOptions extends OutsideEditOptions {
  readonly exactWorkspaceFile?: boolean;
  readonly authorizeCanonicalPath?: (target: string) => boolean;
}

export class WorkspaceFileSystem extends Context.Service<
  WorkspaceFileSystem,
  {
    readonly getMetadata: (
      input: FilesystemGetMetadataInput,
    ) => Effect.Effect<FilesystemGetMetadataResult>;

    readonly inspectHostMarkdown: (
      input: ProjectReadFileInput,
    ) => Effect.Effect<
      | { readonly path: string; readonly directoryDevice: string; readonly directoryInode: string }
      | undefined
    >;
    readonly readFile: (
      input: ProjectReadFileInput,
      options?: ReadOptions,
    ) => Effect.Effect<
      ProjectReadFileResult,
      WorkspaceFileSystemError | WorkspacePaths.WorkspacePathOutsideRootError
    >;
    /**
     * Writes inside a known workspace, or to an existing host file on the instruction file
     * allowlist or covered by an outside edit grant.
     */
    readonly writeFile: (
      input: ProjectWriteFileInput,
      options?: OutsideEditOptions,
    ) => Effect.Effect<
      ProjectWriteFileResult,
      | WorkspaceFileSystemError
      | WorkspacePaths.WorkspacePathOutsideRootError
      | KnownWorkspaces.UnknownWorkspaceError
    >;
    /** Grants edits to one host file, or to every host file while `cwd` is the workspace. */
    readonly allowOutsideEdits: (
      input: ProjectAllowOutsideEditsInput,
    ) => Effect.Effect<
      OutsideWorkspaceEditGrant,
      | WorkspaceFileSystemError
      | WorkspacePaths.WorkspacePathOutsideRootError
      | KnownWorkspaces.UnknownWorkspaceError
    >;
    readonly revokeOutsideEdits: (input: ProjectRevokeOutsideEditsInput) => Effect.Effect<void>;
  }
>()("weave/workspace/WorkspaceFileSystem") {}

const UTF8_BOM = "\uFEFF";

async function startsWithUtf8Bom(filePath: string): Promise<boolean> {
  const handle = await NodeFSP.open(
    filePath,
    // O_NONBLOCK keeps a FIFO with no writer from hanging the save.
    NodeFS.constants.O_RDONLY |
      (NodeFS.constants.O_NOFOLLOW ?? 0) |
      (NodeFS.constants.O_NONBLOCK ?? 0),
  ).catch(() => null);
  if (!handle) return false;
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(3), 0, 3, 0);
    return bytesRead === 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}

/** Checks attachment reads after scope authorization and before file inspection or recovery. */
export const makeIsProtectedAttachmentPath = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const path = yield* Path.Path;
  const isState = yield* makeIsServerStatePath;
  const documents = path.join(config.baseDir, "documents");
  const realPath = (target: string) =>
    Effect.promise(() => NodeFSP.realpath(target).catch(() => undefined));

  return Effect.fn("WorkspaceFileSystem.isProtectedAttachmentPath")(function* (target: string) {
    if (!(yield* isState(target, { lexicalTarget: true }))) return false;
    if (
      !externalMarkdownPath(target) ||
      path.dirname(target) !== documents ||
      (yield* realPath(target)) !== target
    )
      return true;

    const home = yield* HostProcess.HomeDirectory;
    const realHome = yield* realPath(home);
    if (isCredentialPath(target, home) || isCredentialPath(target, realHome ?? home)) return true;

    const privatePaths = [
      config.stateDir,
      config.secretsDir,
      config.settingsPath,
      ...credentialLocations(home),
    ];
    const canonicalPaths = yield* Effect.forEach(privatePaths, realPath, {
      concurrency: "unbounded",
    });
    return [...privatePaths, ...canonicalPaths].some(
      (root) =>
        root !== undefined &&
        KnownWorkspaces.isWithinRoot(path, target.toLowerCase(), root.toLowerCase()),
    );
  });
});

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  const isServerStatePath = yield* makeIsServerStatePath;
  const isProtectedAttachmentPath = yield* makeIsProtectedAttachmentPath;
  const instructionFiles = yield* Effect.serviceOption(InstructionFileAllowlist);
  const serverSettings = yield* Effect.serviceOption(ServerSettingsService);
  const grantUpdates = yield* Semaphore.make(1);

  /**
   * Whether the Files tile may edit a host file: null when nothing can make it writable,
   * otherwise its real path and what grants the edit, if anything does yet.
   */
  const hostEditAccess = Effect.fn("WorkspaceFileSystem.hostEditAccess")(function* (
    cwd: string,
    requestedPath: string,
    grantedEdits: boolean,
  ) {
    if (!isHostPath(requestedPath)) return null;
    const home = yield* HostProcess.HomeDirectory;
    const hostPath = expandHomePath(requestedPath, home);
    if (!path.isAbsolute(hostPath) || isNetworkPath(hostPath)) return null;
    if (!(yield* knownWorkspaces.assertContains(cwd).pipe(Effect.isSuccess))) return null;
    // As workspace reads and writes resolve it: `..` first, then links.
    const workspaceRoot = yield* Effect.promise(() =>
      NodeFSP.realpath(path.resolve(cwd)).catch(() => null),
    );
    if (workspaceRoot === null) return null;
    const realPath = yield* Effect.promise(() => NodeFSP.realpath(hostPath).catch(() => null));
    // A symlinked home folder resolves away the prefix the real path is checked against.
    const realHome = yield* Effect.promise(() => NodeFSP.realpath(home).catch(() => home));
    // Where credential locations lead, such as a ~/.aws linked to /mnt/c/Users/<user>/.aws.
    const realCredentials = yield* Effect.promise(() =>
      Promise.all(
        credentialLocations(home).map((location) => NodeFSP.realpath(location).catch(() => null)),
      ),
    );
    const inRealCredential = (file: string) =>
      realCredentials.some((location) => {
        if (location === null) return false;
        const relative = path.relative(location.toLowerCase(), file.toLowerCase());
        return (
          relative === "" ||
          (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
        );
      });
    if (
      realPath === null ||
      isCredentialPath(hostPath, home) ||
      isCredentialPath(path.resolve(hostPath), home) ||
      inRealCredential(realPath) ||
      isCredentialPath(realPath, home) ||
      isCredentialPath(realPath, realHome) ||
      (yield* isServerInternalPath(realPath)) ||
      (yield* isServerStatePath(hostPath)) ||
      // The path as named too: a `.git/config` symlink resolves away the `.git`.
      (yield* Effect.promise(() =>
        Promise.all([isInGitFolder(realPath), isInGitFolder(path.resolve(hostPath))]).then(
          ([real, named]) => real || named,
          () => true,
        ),
      ))
    )
      return null;
    // A hard link aliases another file, which may be a credential.
    const links = yield* Effect.promise(() =>
      NodeFSP.lstat(realPath).then(
        (stat) => (stat.isFile() ? stat.nlink : 0),
        () => 0,
      ),
    );
    if (links !== 1) return null;
    if (
      Option.isSome(instructionFiles) &&
      (yield* instructionFiles.value.editablePath(cwd, hostPath)) === realPath
    )
      return { realPath, workspaceRoot, grant: "allowlist" as const };
    if (Option.isNone(serverSettings)) return null;
    if (!grantedEdits) return { realPath, workspaceRoot, grant: null };
    const grants = yield* serverSettings.value.settingsOfCaller.pipe(
      Effect.map((settings) => settings.outsideWorkspaceEditGrants),
      Effect.orElseSucceed((): ReadonlyArray<OutsideWorkspaceEditGrant> => []),
    );
    const fileGrant = grants.find((grant) => grant.kind === "file" && grant.path === realPath);
    if (fileGrant !== undefined) return { realPath, workspaceRoot, grant: fileGrant };
    const workspaceGrant = grants.find(
      (grant) => grant.kind === "workspace" && grant.path === workspaceRoot,
    );
    if (workspaceGrant !== undefined) return { realPath, workspaceRoot, grant: workspaceGrant };
    return { realPath, workspaceRoot, grant: null };
  });

  /** The real path of a host file the Files tile may edit, or null. */
  const editableHostPath = Effect.fn("WorkspaceFileSystem.editableHostPath")(function* (
    cwd: string,
    requestedPath: string,
    grantedEdits: boolean,
  ) {
    const access = yield* hostEditAccess(cwd, requestedPath, grantedEdits);
    return access?.grant ? access.realPath : null;
  });

  const updateOutsideEditGrants = (
    update: (
      grants: ReadonlyArray<OutsideWorkspaceEditGrant>,
    ) => ReadonlyArray<OutsideWorkspaceEditGrant>,
  ) =>
    Option.isNone(serverSettings)
      ? Effect.die(new Error("Outside edit grants need server settings."))
      : grantUpdates.withPermits(1)(
          serverSettings.value.settingsOfCaller.pipe(
            Effect.flatMap((settings) =>
              serverSettings.value.updateSettingsOfCaller({
                outsideWorkspaceEditGrants: update(settings.outsideWorkspaceEditGrants),
              }),
            ),
            Effect.orDie,
          ),
        );

  /** Replaces an allowlisted or granted host file; see replaceHostFile. */
  const writeHostFile = Effect.fn("WorkspaceFileSystem.writeHostFile")(function* (
    input: ProjectWriteFileInput,
    realPath: string,
  ) {
    yield* Effect.tryPromise({
      try: () => replaceHostFile(realPath, input.contents),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: realPath,
          operationPath: realPath,
          operation: "write-file",
          cause,
        }),
    });
  });
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const toHostPath = (requestedPath: string) =>
    toWslDrivePath(requestedPath).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );

  const metadataForPath = Effect.fnUntraced(function* (requestedPath: string) {
    const expandedPath = expandHomePath(
      yield* toHostPath(requestedPath),
      yield* HostProcess.HomeDirectory,
    );
    // Chips ask as soon as an agent's message renders, and touching a network
    // path makes Windows sign in to its host with the user's NTLM credentials.
    if (!path.isAbsolute(expandedPath) || isNetworkPath(expandedPath)) return null;
    const stat = yield* fileSystem.stat(expandedPath).pipe(Effect.option);
    // Server state files answer like missing paths, as readFile refuses them.
    if (stat._tag === "None" || (yield* isServerInternalPath(expandedPath))) return null;
    if (stat.value.type === "Directory") return { kind: "directory" } as const;
    if (stat.value.type !== "File") return { kind: "other" } as const;
    let mimeType: string | undefined;
    if (path.extname(expandedPath) === "" && stat.value.size > 0) {
      mimeType = yield* Effect.tryPromise({
        try: async () => {
          const handle = await NodeFSP.open(
            expandedPath,
            NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK,
          );
          try {
            if (!(await handle.stat()).isFile()) return undefined;
            const buffer = Buffer.alloc(512);
            const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
            return fileHeaderMimeType(buffer.subarray(0, bytesRead));
          } finally {
            await handle.close();
          }
        },
        catch: () => undefined,
      }).pipe(Effect.orElseSucceed(() => undefined));
    }
    return {
      kind: "file",
      byteLength: Number(stat.value.size),
      ...(mimeType === undefined ? {} : { mimeType }),
    } satisfies FilesystemEntryMetadata;
  });

  const getMetadata: WorkspaceFileSystem["Service"]["getMetadata"] = Effect.fn(
    "WorkspaceFileSystem.getMetadata",
  )(function* (input) {
    const paths = [...new Set(input.paths)];
    const entries = yield* Effect.forEach(paths, metadataForPath, { concurrency: 8 });
    const byPath = new Map(paths.map((value, index) => [value, entries[index] ?? null]));
    return { entries: input.paths.map((value) => byPath.get(value) ?? null) };
  });

  /** Both paths must already be real paths. */
  const isInsideRealRoot = (realWorkspaceRoot: string, realPath: string) => {
    const relative = path.relative(realWorkspaceRoot, realPath);
    return !(
      relative.startsWith(`..${path.sep}`) ||
      relative === ".." ||
      path.isAbsolute(relative)
    );
  };

  // Reject Git folders, including renamed bare repos whose config/hooks can execute; paths must be normalized.
  // Stop at linked worktrees' .git files since worktrees can sit inside bare repos.
  const isInGitFolder = async (absolutePath: string) => {
    if (absolutePath.split(path.sep).some(isGitMetadataName)) return true;
    for (let folder = path.dirname(absolutePath); ; folder = path.dirname(folder)) {
      const [head, commondir, objects, refs, dotGit] = await Promise.all(
        ["HEAD", "commondir", "objects", "refs", ".git"].map((name) =>
          NodeFSP.lstat(path.join(folder, name)).catch((error: NodeJS.ErrnoException) => {
            // Any other failure leaves the folder unknown, so the write is refused.
            if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
            throw error;
          }),
        ),
      );
      // Git recognizes HEAD with commondir or objects/refs as a repository.
      if (head && (commondir || (objects && refs))) return true;
      if (dotGit?.isFile() || path.dirname(folder) === folder) return false;
    }
  };

  /**
   * Workspace-relative paths must stay inside the root, symlinks included. An
   * absolute or `~/` path reads a host file in place, such as a report an agent
   * wrote to a temp directory; it gets no root check. A network path does, since
   * Windows signs in to its host with the user's NTLM credentials.
   */
  const resolveReadTarget = Effect.fn("WorkspaceFileSystem.resolveReadTarget")(function* (
    input: ProjectReadFileInput,
  ) {
    const requestedPath = input.relativePath;
    const hostPath =
      requestedPath.startsWith("~/") || requestedPath.startsWith("~\\")
        ? expandHomePath(requestedPath, yield* HostProcess.HomeDirectory)
        : yield* toHostPath(requestedPath);
    if (
      isNetworkPath(hostPath) &&
      !KnownWorkspaces.isWithinRoot(path, path.resolve(hostPath), path.resolve(input.cwd))
    ) {
      return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
      });
    }
    if (path.isAbsolute(hostPath)) {
      // Native realpath hands Windows a `\\?\` path as written, `..` included,
      // so a network path must be the resolved one the check above approved.
      // Others keep POSIX `link/..` semantics, which resolving first would change.
      const absolutePath = isNetworkPath(hostPath) ? path.resolve(hostPath) : hostPath;
      const realTargetPath = yield* Effect.tryPromise({
        try: () => NodeFSP.realpath(absolutePath),
        catch: (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: absolutePath,
            operationPath: absolutePath,
            operation: "realpath-target",
            cause,
          }),
      }).pipe(
        Effect.catchIf(
          (error) =>
            input.allowMissing === true && (error.cause as NodeJS.ErrnoException).code === "ENOENT",
          () => Effect.succeed(null),
        ),
      );
      return { relativePath: requestedPath, realTargetPath };
    }

    const target = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });

    const realWorkspaceRoot = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(path.resolve(input.cwd)),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: input.cwd,
          operation: "realpath-workspace-root",
          cause,
        }),
    });
    const resolved = yield* Effect.tryPromise({
      try: async () => {
        let candidate = target.absolutePath;
        for (;;) {
          try {
            return {
              realTargetPath: path.join(
                await NodeFSP.realpath(candidate),
                path.relative(candidate, target.absolutePath),
              ),
              exists: candidate === target.absolutePath,
            };
          } catch (error) {
            if (!input.allowMissing || (error as NodeJS.ErrnoException).code !== "ENOENT") {
              throw error;
            }
            // Like writes, missing reads must check the nearest existing ancestor.
            // An existing entry that cannot resolve is a dangling link, not absence.
            const exists = await NodeFSP.lstat(candidate).then(
              () => true,
              (cause: NodeJS.ErrnoException) => {
                if (cause.code !== "ENOENT") throw cause;
                return false;
              },
            );
            if (exists || path.dirname(candidate) === candidate) throw error;
            candidate = path.dirname(candidate);
          }
        }
      },
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: target.absolutePath,
          operation: "realpath-target",
          cause,
        }),
    });
    if (!isInsideRealRoot(realWorkspaceRoot, resolved.realTargetPath)) {
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: realWorkspaceRoot,
        resolvedPath: resolved.realTargetPath,
      });
    }
    return {
      relativePath: target.relativePath,
      realTargetPath: resolved.exists ? resolved.realTargetPath : null,
    };
  });

  const inspectHostMarkdown: WorkspaceFileSystem["Service"]["inspectHostMarkdown"] = Effect.fn(
    "WorkspaceFileSystem.inspectHostMarkdown",
  )(function* (input) {
    const target = input.relativePath;
    const platform = yield* HostProcess.Platform;
    if (!externalMarkdownPath(target) || isNetworkPath(target)) return undefined;
    if (!(yield* knownWorkspaces.assertContains(input.cwd).pipe(Effect.isSuccess)))
      return undefined;
    const resolved = yield* resolveReadTarget(input).pipe(Effect.orElseSucceed(() => undefined));
    if (
      resolved?.realTargetPath !== target ||
      (yield* isServerInternalPath(target)) ||
      (yield* isProtectedAttachmentPath(target))
    )
      return undefined;
    return yield* Effect.promise(() =>
      (async () => {
        if (!(await supportsExternalMarkdownLocation(target, platform))) return undefined;
        const parentPath = path.dirname(target);
        const before = await NodeFSP.lstat(parentPath, { bigint: true });
        if (!before.isDirectory()) return undefined;
        const file = await NodeFSP.lstat(target);
        if (!file.isFile() || file.nlink !== 1) return undefined;
        await NodeFSP.access(target, NodeFS.constants.R_OK);
        const after = await NodeFSP.lstat(parentPath, { bigint: true });
        if (
          before.dev !== after.dev ||
          before.ino !== after.ino ||
          (await NodeFSP.realpath(target)) !== target
        )
          return undefined;
        return {
          path: target,
          directoryDevice: String(before.dev),
          directoryInode: String(before.ino),
        };
      })().catch(() => undefined),
    );
  });

  const readFileAt: WorkspaceFileSystem["Service"]["readFile"] = Effect.fn(
    "WorkspaceFileSystem.readFileAt",
  )(function* (input, options) {
    const target =
      options?.exactWorkspaceFile && isHostPath(input.relativePath)
        ? { relativePath: input.relativePath, realTargetPath: null }
        : yield* resolveReadTarget(input);
    const absentResult = {
      relativePath: target.relativePath,
      contents: "",
      byteLength: 0,
      truncated: false,
      exists: false,
    };
    const realTargetPath = target.realTargetPath;
    if (realTargetPath === null || options?.authorizeCanonicalPath?.(realTargetPath) === false)
      return absentResult;
    if (
      options?.exactWorkspaceFile &&
      (realTargetPath !== path.resolve(input.cwd, input.relativePath) ||
        (yield* isProtectedAttachmentPath(realTargetPath)))
    )
      return absentResult;
    if (yield* isServerInternalPath(realTargetPath)) {
      return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
      });
    }

    const result = yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        // Non-blocking opens prevent FIFO hangs before stat rejects them; Windows lacks the flag.
        try: () =>
          NodeFSP.open(
            realTargetPath,
            NodeFS.constants.O_RDONLY |
              (NodeFS.constants.O_NONBLOCK ?? 0) |
              (options?.exactWorkspaceFile ? (NodeFS.constants.O_NOFOLLOW ?? 0) : 0),
          ),
        catch: (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: realTargetPath,
            operationPath: realTargetPath,
            operation: "open",
            cause,
          }),
      }).pipe(
        Effect.catchIf(
          (error) =>
            input.allowMissing === true && (error.cause as NodeJS.ErrnoException).code === "ENOENT",
          () => Effect.succeed(null),
        ),
      ),
      (handle) =>
        Effect.gen(function* () {
          if (handle === null) return absentResult;
          const stat = yield* Effect.tryPromise({
            try: () => handle.stat(),
            catch: (cause) =>
              new WorkspaceFileSystemOperationError({
                workspaceRoot: input.cwd,
                relativePath: input.relativePath,
                resolvedPath: realTargetPath,
                operationPath: realTargetPath,
                operation: "stat",
                cause,
              }),
          });
          if (!stat.isFile()) {
            return yield* new WorkspacePathNotFileError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: realTargetPath,
            });
          }

          const bytesToRead = Math.min(stat.size, PROJECT_READ_FILE_MAX_BYTES);
          const buffer = Buffer.alloc(bytesToRead);
          let offset = 0;
          while (offset < bytesToRead) {
            const { bytesRead } = yield* Effect.tryPromise({
              try: () => handle.read(buffer, offset, bytesToRead - offset, offset),
              catch: (cause) =>
                new WorkspaceFileSystemOperationError({
                  workspaceRoot: input.cwd,
                  relativePath: input.relativePath,
                  resolvedPath: realTargetPath,
                  operationPath: realTargetPath,
                  operation: "read",
                  cause,
                }),
            });
            if (bytesRead <= 0) break;
            offset += bytesRead;
          }
          if (options?.exactWorkspaceFile) {
            const after = yield* Effect.promise(() =>
              Promise.all([NodeFSP.lstat(realTargetPath), NodeFSP.realpath(realTargetPath)])
                .then(([current, canonical]) =>
                  canonical === realTargetPath ? current : undefined,
                )
                .catch(() => undefined),
            );
            if (
              stat.nlink !== 1 ||
              offset !== stat.size ||
              !after?.isFile() ||
              after.dev !== stat.dev ||
              after.ino !== stat.ino ||
              after.nlink !== 1 ||
              after.size !== stat.size ||
              after.mtimeMs !== stat.mtimeMs ||
              after.ctimeMs !== stat.ctimeMs
            )
              return absentResult;
          }
          const fileBytes = buffer.subarray(0, offset);
          const truncated = stat.size > PROJECT_READ_FILE_MAX_BYTES;
          const binaryFileError = () =>
            new WorkspaceBinaryFileError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: realTargetPath,
            });
          if (fileBytes.includes(0)) return yield* binaryFileError();
          // Fatal decoding rejects invalid UTF-8, since U+FFFD contents would corrupt the file on save.
          // Streaming decode drops a character the byte limit split, instead of rejecting it.
          const contents = yield* Effect.try({
            try: () =>
              new TextDecoder("utf-8", {
                fatal: true,
                ignoreBOM: options?.exactWorkspaceFile ?? false,
              }).decode(fileBytes, { stream: truncated }),
            catch: binaryFileError,
          });
          return { relativePath: target.relativePath, contents, byteLength: stat.size, truncated };
        }),
      (handle) =>
        handle === null
          ? Effect.void
          : Effect.tryPromise({
              try: () => handle.close(),
              catch: (cause) =>
                new WorkspaceFileSystemOperationError({
                  workspaceRoot: input.cwd,
                  relativePath: input.relativePath,
                  resolvedPath: realTargetPath,
                  operationPath: realTargetPath,
                  operation: "close",
                  cause,
                }),
            }),
    );
    if ("exists" in result || !isHostPath(input.relativePath)) return result;
    const access = yield* hostEditAccess(
      input.cwd,
      input.relativePath,
      options?.grantedEdits === true,
    );
    if (access === null || access.realPath !== realTargetPath) return result;
    if (access.grant === "allowlist") return { ...result, writable: true };
    const grantTarget =
      options?.grantedEdits === true
        ? { grantTarget: { path: access.realPath, workspaceRoot: access.workspaceRoot } }
        : {};
    return access.grant === null
      ? { ...result, canGrantEdit: true, ...grantTarget }
      : { ...result, writable: true, editGrant: access.grant, ...grantTarget };
  });

  // Clients ask for weave.json; a repository from before the rename answers with its t3.json.
  // Saving still writes weave.json, which then takes precedence.
  const readFile: WorkspaceFileSystem["Service"]["readFile"] = Effect.fn(
    "WorkspaceFileSystem.readFile",
  )(function* (input, options) {
    const result = yield* readFileAt(input, options);
    if (input.relativePath !== WEAVE_PROJECT_FILE_NAME || result.exists !== false) return result;
    const legacy = yield* readFileAt({ ...input, relativePath: LEGACY_PROJECT_FILE_NAME }, options);
    return legacy.exists === false ? result : { ...legacy, relativePath: result.relativePath };
  });

  // Resolve existing ancestors and reject dangling links so creation cannot follow symlinks outside root.
  const resolveWriteTarget = Effect.fn("WorkspaceFileSystem.resolveWriteTarget")(function* (
    input: ProjectWriteFileInput,
  ) {
    const target = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });
    const realWorkspaceRoot = yield* Effect.tryPromise({
      // Resolve `..` in cwd the way the relative path was resolved, before following links.
      try: () => NodeFSP.realpath(path.resolve(input.cwd)),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: input.cwd,
          operation: "realpath-workspace-root",
          cause,
        }),
    });

    // Split the host path, not the display relativePath: on POSIX `\` is a file name character.
    const segments = path.relative(input.cwd, target.absolutePath).split(path.sep);
    const realTargetPath = yield* Effect.tryPromise({
      try: async () => {
        for (let depth = segments.length; depth > 0; depth--) {
          const candidate = path.join(realWorkspaceRoot, ...segments.slice(0, depth));
          try {
            return path.join(await NodeFSP.realpath(candidate), ...segments.slice(depth));
          } catch (error) {
            // Only a missing entry is skipped; one that exists but cannot resolve is a dangling link.
            const exists = await NodeFSP.lstat(candidate).then(
              () => true,
              () => false,
            );
            if ((error as NodeJS.ErrnoException).code !== "ENOENT" || exists) throw error;
          }
        }
        return path.join(realWorkspaceRoot, ...segments);
      },
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: target.absolutePath,
          operation: "realpath-target",
          cause,
        }),
    });
    // The path as named is checked too: a `.git/config` symlink resolves away the `.git`.
    const namedTargetPath = path.join(realWorkspaceRoot, ...segments);
    const inGitFolder = Effect.fn("WorkspaceFileSystem.inGitFolder")((checkedPath: string) =>
      Effect.tryPromise({
        try: () => isInGitFolder(checkedPath),
        catch: (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: realTargetPath,
            operationPath: checkedPath,
            operation: "stat",
            cause,
          }),
      }),
    );
    if (
      !isInsideRealRoot(realWorkspaceRoot, realTargetPath) ||
      (yield* inGitFolder(realTargetPath)) ||
      (yield* inGitFolder(namedTargetPath))
    ) {
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: realWorkspaceRoot,
        resolvedPath: realTargetPath,
      });
    }
    return { relativePath: target.relativePath, realTargetPath };
  });

  const writeFile: WorkspaceFileSystem["Service"]["writeFile"] = Effect.fn(
    "WorkspaceFileSystem.writeFile",
  )(function* (input, options) {
    yield* knownWorkspaces.assertContains(input.cwd);
    if (isHostPath(input.relativePath)) {
      const realPath = yield* editableHostPath(
        input.cwd,
        input.relativePath,
        options?.grantedEdits === true,
      );
      if (realPath === null) {
        return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
        });
      }
      yield* writeHostFile(input, realPath);
      return { relativePath: input.relativePath };
    }
    const target = yield* resolveWriteTarget(input);
    const realTargetPath = target.realTargetPath;
    const replacesFile = yield* fileSystem
      .exists(realTargetPath)
      .pipe(Effect.orElseSucceed(() => false));
    // readFile decodes the BOM away, so an editor save would otherwise drop it from the file.
    const keepsBom =
      replacesFile &&
      !input.contents.startsWith(UTF8_BOM) &&
      (yield* Effect.promise(() => startsWithUtf8Bom(realTargetPath)));
    const contents = keepsBom ? UTF8_BOM + input.contents : input.contents;

    yield* fileSystem.makeDirectory(path.dirname(realTargetPath), { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: realTargetPath,
            operationPath: path.dirname(realTargetPath),
            operation: "make-directory",
            cause,
          }),
      ),
    );
    yield* Effect.tryPromise({
      // A symlink swapped in after the check is not followed. Windows lacks O_NOFOLLOW.
      try: () =>
        NodeFSP.writeFile(realTargetPath, contents, {
          flag:
            NodeFS.constants.O_WRONLY |
            NodeFS.constants.O_CREAT |
            NodeFS.constants.O_TRUNC |
            (NodeFS.constants.O_NOFOLLOW ?? 0),
        }),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: realTargetPath,
          operationPath: realTargetPath,
          operation: "write-file",
          cause,
        }),
    });
    // Editor autosave overwrites existing files, which leaves the indexed paths unchanged, and
    // fff's watcher applies the new contents on its own. A forced rescan re-walks the whole
    // workspace, and the save would wait for it.
    if (!replacesFile) {
      yield* workspaceEntries.refresh(input.cwd);
    }
    return { relativePath: target.relativePath };
  });

  const allowOutsideEdits: WorkspaceFileSystem["Service"]["allowOutsideEdits"] = Effect.fn(
    "WorkspaceFileSystem.allowOutsideEdits",
  )(function* (input) {
    yield* knownWorkspaces.assertContains(input.cwd);
    // The RPC already requires the scopes that let grants apply.
    const access = yield* hostEditAccess(input.cwd, input.relativePath, true);
    if (access === null) {
      return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
      });
    }
    const grantPath = input.scope === "file" ? access.realPath : access.workspaceRoot;
    const grant: OutsideWorkspaceEditGrant = { kind: input.scope, path: grantPath };
    yield* updateOutsideEditGrants((grants) =>
      grants.some((entry) => entry.kind === grant.kind && entry.path === grant.path)
        ? grants
        : [...grants, grant],
    );
    return grant;
  });

  const revokeOutsideEdits: WorkspaceFileSystem["Service"]["revokeOutsideEdits"] = Effect.fn(
    "WorkspaceFileSystem.revokeOutsideEdits",
  )(function* ({ grant }) {
    yield* updateOutsideEditGrants((grants) =>
      grants.filter((entry) => entry.kind !== grant.kind || entry.path !== grant.path),
    );
  });

  return WorkspaceFileSystem.of({
    getMetadata,
    readFile,
    inspectHostMarkdown,
    writeFile,
    allowOutsideEdits,
    revokeOutsideEdits,
  });
});

export const layer = Layer.effect(WorkspaceFileSystem, make);

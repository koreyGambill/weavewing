import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as Semaphore from "effect/Semaphore";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";

import {
  CLI_RELEASE_CHECKSUMS_FILE,
  cliArchiveFileName,
  cliArchivePlatformKey,
  cliArchiveTarCommand,
  cliReleaseAssetUrl,
  type CliArchivePlatformKey,
  parseChecksums,
} from "@weave/shared/cliRelease";

import * as HostProcess from "@weave/shared/HostProcess";
import * as HttpObservability from "@weave/shared/httpObservability";
import {
  CLI_COMMAND_NAME,
  LEGACY_CLI_COMMAND_NAME,
  RELEASE_REPOSITORY,
  releaseTag,
} from "@weave/shared/releaseIdentity";

import * as ProcessRunner from "../processRunner.ts";
import { isExactServiceVersion, parseServiceState, SERVICE_STATE_FILE } from "./serviceProtocol.ts";

const PINNED_RUNTIME_DIR = "runtime";
const PINNED_RUNTIME_INSTALL_TIMEOUT = Duration.minutes(10);
const PINNED_RUNTIME_DOWNLOAD_STALL_TIMEOUT = Duration.minutes(1);
const PINNED_RUNTIME_ARCHIVE_FILE = "weave-runtime-archive";
/** The executable a release archive unpacks; runtimes unpacked before the Weave rename have `t3`. */
const PINNED_RUNTIME_EXECUTABLE = "weave";
// Separate layers share one install lock across this process.
const pinnedRuntimeInstallLock = Semaphore.makeUnsafe(1);

export interface PinnedRuntimePaths {
  readonly versionDir: string;
  readonly entryPath: string;
  readonly sentinelPath: string;
}

export function pinnedRuntimeCommand(paths: PinnedRuntimePaths): {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
} {
  return { command: paths.entryPath, args: [] };
}

/**
 * Where a home's runtimes live. `private` is Weavewing's own. `legacy` is `runtime/versions`, which
 * installs from before the rename used and upstream T3 Code shares: there a runtime can be
 * upstream's under the same version, so Weavewing writes there only for a service supervisor that
 * can start nothing else, and touches only runtimes it can prove are its own.
 */
export type PinnedRuntimeStore = "private" | "legacy";
export const PINNED_RUNTIME_STORES: ReadonlyArray<PinnedRuntimeStore> = ["private", "legacy"];
const PINNED_RUNTIME_STORE_DIRS = { private: "weavewing-versions", legacy: "versions" } as const;

export function pinnedRuntimeVersionsDir(
  path: Path.Path,
  baseDir: string,
  store: PinnedRuntimeStore = "private",
): string {
  return path.join(baseDir, PINNED_RUNTIME_DIR, PINNED_RUNTIME_STORE_DIRS[store]);
}

/** The record the install scripts and downloads leave beside `.install-complete`. */
const PINNED_RUNTIME_SOURCE_FILE = ".install-source";
const pinnedRuntimeSourceRecord = (version: string) =>
  `${RELEASE_REPOSITORY} ${releaseTag(version)}`;

/** Whether a runtime folder records this repository's release of `version`. */
export const recordsOwnRelease = Effect.fn("cloud.pinned_runtime.records_own_release")(function* (
  versionDir: string,
  version: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const record = yield* fs
    .readFileString(path.join(versionDir, PINNED_RUNTIME_SOURCE_FILE))
    .pipe(Effect.option);
  return Option.isSome(record) && record.value.trim() === pinnedRuntimeSourceRecord(version);
});

/** The store holding `executable`, in this home's spelling or its real path. */
export const pinnedRuntimeStoreOf = Effect.fn("cloud.pinned_runtime.store_of")(function* (
  baseDir: string,
  executable: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const legacy = pinnedRuntimeVersionsDir(path, baseDir, "legacy");
  const realLegacy = yield* fs.realPath(legacy).pipe(Effect.orElseSucceed(() => legacy));
  return isVersionExecutable(path, legacy, executable) ||
    isVersionExecutable(path, realLegacy, executable)
    ? ("legacy" as const)
    : ("private" as const);
});

/**
 * Records this repository's release on the runtime that is running right now, which is this very
 * build, so later ownership checks need no guessing. Only when `executable` is that folder's own
 * entry; never over a record already there, whoever wrote it.
 */
export const recordRunningRuntime = Effect.fn("cloud.pinned_runtime.record_running")(
  function* (input: {
    readonly baseDir: string;
    readonly executable: string;
    readonly version: string;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const store = yield* pinnedRuntimeStoreOf(input.baseDir, input.executable);
    const paths = pinnedRuntimePaths(path, input.baseDir, input.version, platform, store);
    const real = (file: string) => fs.realPath(file).pipe(Effect.orElseSucceed(() => undefined));
    const entry = yield* real(paths.entryPath);
    if (entry === undefined || entry !== (yield* real(input.executable))) return;
    yield* fs
      .writeFileString(
        path.join(paths.versionDir, PINNED_RUNTIME_SOURCE_FILE),
        `${pinnedRuntimeSourceRecord(input.version)}\n`,
        { flag: "wx" },
      )
      .pipe(Effect.ignore);
  },
);

export function pinnedRuntimePaths(
  path: Path.Path,
  baseDir: string,
  version: string,
  platform: NodeJS.Platform,
  store: PinnedRuntimeStore = "private",
): PinnedRuntimePaths {
  const versionDir = path.join(pinnedRuntimeVersionsDir(path, baseDir, store), version);
  return {
    versionDir,
    entryPath: path.join(
      versionDir,
      platform === "win32" ? `${PINNED_RUNTIME_EXECUTABLE}.exe` : PINNED_RUNTIME_EXECUTABLE,
    ),
    sentinelPath: path.join(versionDir, ".install-complete"),
  };
}

export class PinnedRuntimeInstallError extends Schema.TaggedError<PinnedRuntimeInstallError>()(
  "PinnedRuntimeInstallError",
  {
    step: Schema.String,
    exitCode: Schema.optional(Schema.Number),
    stdoutLength: Schema.optional(Schema.Number),
    stderrLength: Schema.optional(Schema.Number),
    httpStatus: Schema.optional(Schema.Number),
    downloadHost: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.exitCode === undefined
      ? `Pinned runtime install failed while ${this.step}.`
      : `Pinned runtime install failed while ${this.step} (exit code ${this.exitCode}).`;
  }
}

/**
 * The legacy store already holds `version` that this repository cannot prove it installed, such as
 * upstream T3 Code's, which an upstream `t3` may run. It is never reused or replaced.
 */
export class PinnedRuntimeForeignError extends Schema.TaggedError<PinnedRuntimeForeignError>()(
  "PinnedRuntimeForeignError",
  { versionDir: Schema.String, version: Schema.String },
) {
  override get message(): string {
    return `${this.versionDir} already holds another build of ${this.version}, such as upstream T3 Code's, which a t3 command may run, so it was left alone. Install Weavewing into a separate home with \`weavewing service install --base-dir <directory>\` (or WEAVE_HOME=<directory>), or remove that folder if nothing runs it.`;
  }
}

export class PinnedRuntimePreflightBlockedError extends Schema.TaggedError<PinnedRuntimePreflightBlockedError>()(
  "PinnedRuntimePreflightBlockedError",
  {
    version: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export type PinnedRuntimeProgress =
  | { readonly stage: "download"; readonly received: number; readonly total: number | undefined }
  | { readonly stage: "verify" | "extract" | "validate" | "cached" };

/** Tar writes the executable before native packages; only a validated install gets a sentinel. */

interface PinnedRuntimeInstallInput {
  readonly baseDir: string;
  readonly version: string;
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly runner: ProcessRunner.ProcessRunner["Service"];
  readonly validate: (
    paths: PinnedRuntimePaths,
  ) => Effect.Effect<void, PinnedRuntimeInstallError | PinnedRuntimePreflightBlockedError>;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly httpClient: HttpClient.HttpClient;
  readonly releaseBaseUrl?: string | undefined;
  /** Reuse a cached runtime only while the release source still lists it, as a policy mirror does. */
  readonly requirePublishedRelease?: boolean;
  /** Defaults to the private store; only a supervisor that starts legacy runtimes needs `legacy`. */
  readonly store?: PinnedRuntimeStore;
  readonly onProgress?: (progress: PinnedRuntimeProgress) => void;
}

// GitHub release downloads intermittently answer 5xx during incidents; a retry usually lands.
const DOWNLOAD_RETRY = { times: 3, schedule: Schedule.exponential("2 seconds") } as const;

const isTransientDownloadFailure = (
  error: HttpClientError.HttpClientError | Cause.TimeoutError,
): boolean => {
  // No answer or a stall means the host cannot reach the release source; retrying only delays that.
  if (error._tag === "TimeoutError") return false;
  // Body bytes are read raw, so a DecodeError is a body that failed after the host answered.
  if (error.reason._tag === "DecodeError") return true;
  const status = error.response?.status;
  return status !== undefined && (status >= 500 || status === 429 || status === 408);
};

const fetchReleaseAsset = Effect.fn("cloud.pinned_runtime.fetch_release_asset")(function* (
  httpClient: HttpClient.HttpClient,
  url: string,
  step: string,
  onProgress?: (progress: PinnedRuntimeProgress) => void,
) {
  // Bound stalls while holding the install lock, but allow transfers that keep
  // receiving bytes to finish regardless of their total duration.
  return yield* httpClient.execute(HttpClientRequest.get(url)).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.timeout(PINNED_RUNTIME_DOWNLOAD_STALL_TIMEOUT),
    Effect.flatMap(
      Effect.fn(function* (response) {
        const length = Number(response.headers["content-length"]);
        const total = Number.isFinite(length) && length > 0 ? length : undefined;
        let received = 0;
        onProgress?.({ stage: "download", received, total });
        const chunks = yield* response.stream.pipe(
          Stream.timeoutOrElse({
            duration: PINNED_RUNTIME_DOWNLOAD_STALL_TIMEOUT,
            orElse: () => Stream.fail(new Cause.TimeoutError()),
          }),
          Stream.tap((chunk) =>
            Effect.sync(() => {
              received += chunk.byteLength;
              onProgress?.({ stage: "download", received, total });
            }),
          ),
          Stream.runCollect,
        );
        if (total === undefined && received > 0) {
          onProgress?.({ stage: "download", received, total: received });
        }
        const bytes = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return bytes;
      }),
    ),
    Effect.retry({ ...DOWNLOAD_RETRY, while: isTransientDownloadFailure }),
    Effect.mapError(
      (cause) =>
        new PinnedRuntimeInstallError({
          step: cause._tag === "TimeoutError" ? `${step} (timed out)` : step,
          httpStatus:
            HttpClientError.isHttpClientError(cause) && cause.reason._tag === "StatusCodeError"
              ? cause.reason.response.status
              : undefined,
          downloadHost: URL.parse(
            HttpClientError.isHttpClientError(cause) ? cause.request.url : url,
          )?.host,
          cause,
        }),
    ),
    // A mirror's query can sign the download under any name, such as a token or signature.
    HttpObservability.redactingEveryUrlParam,
  );
});

const installFromArchive = Effect.fn("cloud.pinned_runtime.install_archive")(function* (
  input: PinnedRuntimeInstallInput,
  stagingDir: string,
) {
  const { fs, path } = input;
  const platformKey = cliArchivePlatformKey(input.platform, input.arch);
  if (platformKey === undefined) {
    return yield* new PinnedRuntimeInstallError({
      step: `selecting a weave release archive for ${input.platform}-${input.arch}`,
    });
  }
  const httpClient = input.httpClient;
  input.onProgress?.({ stage: "download", received: 0, total: undefined });
  const { fileName, expected } = yield* publishedArchive(input, platformKey);
  const archive = yield* fetchReleaseAsset(
    httpClient,
    cliReleaseAssetUrl(input.version, fileName, input.releaseBaseUrl),
    "downloading the weave release archive",
    input.onProgress,
  );
  input.onProgress?.({ stage: "verify" });
  const digest = yield* Effect.tryPromise({
    try: () => crypto.subtle.digest("SHA-256", archive),
    catch: (cause) =>
      new PinnedRuntimeInstallError({ step: "verifying the weave release archive", cause }),
  });
  if (Hex.encode(new Uint8Array(digest)) !== expected) {
    return yield* new PinnedRuntimeInstallError({
      step: "verifying the weave release archive checksum",
    });
  }

  const archivePath = path.join(stagingDir, PINNED_RUNTIME_ARCHIVE_FILE);
  yield* fs
    .writeFile(archivePath, archive)
    .pipe(
      Effect.mapError(
        (cause) =>
          new PinnedRuntimeInstallError({ step: "writing the weave release archive", cause }),
      ),
    );
  input.onProgress?.({ stage: "extract" });
  const extractStep = "extracting the weave release archive";
  // Strip the archive's stem directory so the executable lands at <versionDir>/weave.
  yield* input.runner
    .run({
      command: cliArchiveTarCommand(input.platform, process.env),
      args: ["-xf", archivePath, "-C", stagingDir, "--strip-components=1"],
      timeout: PINNED_RUNTIME_INSTALL_TIMEOUT,
    })
    .pipe(
      Effect.mapError((cause) => new PinnedRuntimeInstallError({ step: extractStep, cause })),
      Effect.filterOrFail(
        (result) => result.code === 0,
        (result) =>
          new PinnedRuntimeInstallError({
            step: extractStep,
            exitCode: Number(result.code),
            stdoutLength: result.stdout.length,
            stderrLength: result.stderr.length,
          }),
      ),
    );
  yield* fs.remove(archivePath, { force: true }).pipe(Effect.ignore);
});

/** The release's archive for this machine and its checksum; fails when the release lists none. */
const publishedArchive = Effect.fn("cloud.pinned_runtime.published_archive")(function* (
  input: PinnedRuntimeInstallInput,
  platformKey: CliArchivePlatformKey,
) {
  const fileName = cliArchiveFileName(input.version, platformKey);
  const checksums = parseChecksums(
    new TextDecoder().decode(
      yield* fetchReleaseAsset(
        input.httpClient,
        cliReleaseAssetUrl(input.version, CLI_RELEASE_CHECKSUMS_FILE, input.releaseBaseUrl),
        "downloading the weave release checksums",
      ),
    ),
  );
  const expected = checksums.get(fileName);
  if (expected === undefined) {
    return yield* new PinnedRuntimeInstallError({
      step: `finding ${fileName} in the weave release checksums`,
    });
  }
  return { fileName, expected };
});

const isPinnedRuntimeInstallError = Schema.is(PinnedRuntimeInstallError);

/** Whether an install failed because the release source does not publish the version for this machine. */
export const isUnpublishedRelease = (error: unknown): error is PinnedRuntimeInstallError =>
  isPinnedRuntimeInstallError(error) &&
  (error.step.startsWith("finding ") ||
    (error.step.startsWith("downloading the weave release") &&
      HttpClientError.isHttpClientError(error.cause) &&
      error.cause.response?.status === 404));

/** Whether the runtime at `paths` runs exactly the executable this repository's release ships. */
const matchesReleasePayload = Effect.fn("cloud.pinned_runtime.matches_release_payload")(function* (
  input: PinnedRuntimeInstallInput,
  paths: PinnedRuntimePaths,
) {
  const { fs, path } = input;
  const comparing = yield* fs
    .makeTempDirectory({ directory: path.dirname(paths.versionDir), prefix: ".staging-" })
    .pipe(
      Effect.mapError(
        (cause) =>
          new PinnedRuntimeInstallError({ step: "preparing the pinned runtime directory", cause }),
      ),
    );
  return yield* Effect.gen(function* () {
    yield* installFromArchive(input, comparing);
    const read = (file: string) =>
      fs
        .readFile(file)
        .pipe(
          Effect.mapError(
            (cause) =>
              new PinnedRuntimeInstallError({ step: "comparing the release payload", cause }),
          ),
        );
    const released = yield* read(path.join(comparing, path.basename(paths.entryPath)));
    const present = yield* read(paths.entryPath);
    return (
      released.length === present.length && released.every((byte, index) => byte === present[index])
    );
  }).pipe(
    Effect.ensuring(fs.remove(comparing, { recursive: true, force: true }).pipe(Effect.ignore)),
  );
});

const installPinnedRuntime = Effect.fn("cloud.pinned_runtime.ensure_installed")(function* (
  input: PinnedRuntimeInstallInput,
) {
  const { fs } = input;
  const store = input.store ?? "private";
  const paths = pinnedRuntimePaths(input.path, input.baseDir, input.version, input.platform, store);
  const foreign = new PinnedRuntimeForeignError({
    versionDir: paths.versionDir,
    version: input.version,
  });
  const recordsOwn = recordsOwnRelease(paths.versionDir, input.version).pipe(
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, input.path),
  );
  const verifyLegacyRuntime = Effect.gen(function* () {
    if (store !== "legacy" || (yield* recordsOwn)) return;
    // Older updates wrote no record. Compare the release before adopting that runtime.
    const sourcePath = input.path.join(paths.versionDir, PINNED_RUNTIME_SOURCE_FILE);
    if (yield* fs.exists(sourcePath).pipe(Effect.orElseSucceed(() => true))) {
      return yield* foreign;
    }
    if (!(yield* matchesReleasePayload(input, paths))) return yield* foreign;
    const recorded = yield* fs
      .writeFileString(sourcePath, `${pinnedRuntimeSourceRecord(input.version)}\n`, {
        flag: "wx",
      })
      .pipe(Effect.isSuccess);
    if (!recorded && !(yield* recordsOwn)) return yield* foreign;
  });
  const [versionDirExists, entryExists, sentinel] = yield* Effect.all([
    fs.exists(paths.versionDir),
    fs.exists(paths.entryPath),
    fs.readFileString(paths.sentinelPath).pipe(Effect.option),
  ]).pipe(
    Effect.mapError(
      (cause) => new PinnedRuntimeInstallError({ step: "checking the pinned runtime", cause }),
    ),
  );
  const alreadyPinned =
    entryExists && Option.isSome(sentinel) && sentinel.value.trim() === input.version;
  if (alreadyPinned) {
    yield* verifyLegacyRuntime;
    if (input.requirePublishedRelease === true) {
      const platformKey = cliArchivePlatformKey(input.platform, input.arch);
      if (platformKey === undefined) {
        return yield* new PinnedRuntimeInstallError({
          step: `selecting a weave release archive for ${input.platform}-${input.arch}`,
        });
      }
      yield* publishedArchive(input, platformKey);
    }
    input.onProgress?.({ stage: "cached" });
    yield* input.validate(paths);
    return paths;
  }
  if (versionDirExists) {
    if (store === "legacy" && !(yield* recordsOwn)) return yield* foreign;
    yield* fs.remove(paths.versionDir, { recursive: true, force: true }).pipe(
      Effect.mapError(
        (cause) =>
          new PinnedRuntimeInstallError({
            step: "removing an incomplete pinned runtime",
            cause,
          }),
      ),
    );
  }

  const versionsDir = input.path.dirname(paths.versionDir);
  yield* fs.makeDirectory(versionsDir, { recursive: true }).pipe(
    Effect.mapError(
      (cause) =>
        new PinnedRuntimeInstallError({
          step: "preparing the pinned runtime directory",
          cause,
        }),
    ),
  );
  const stagingDir = yield* fs
    .makeTempDirectory({
      directory: versionsDir,
      prefix: ".staging-",
    })
    .pipe(
      Effect.mapError(
        (cause) =>
          new PinnedRuntimeInstallError({
            step: "preparing the pinned runtime directory",
            cause,
          }),
      ),
    );
  const stagingPaths: PinnedRuntimePaths = {
    versionDir: stagingDir,
    entryPath: input.path.join(stagingDir, input.path.relative(paths.versionDir, paths.entryPath)),
    sentinelPath: input.path.join(stagingDir, ".install-complete"),
  };

  return yield* Effect.gen(function* () {
    yield* installFromArchive(input, stagingDir);

    input.onProgress?.({ stage: "validate" });
    yield* input.validate(stagingPaths);
    yield* fs
      .writeFileString(
        input.path.join(stagingDir, PINNED_RUNTIME_SOURCE_FILE),
        `${pinnedRuntimeSourceRecord(input.version)}\n`,
      )
      .pipe(
        Effect.mapError(
          (cause) => new PinnedRuntimeInstallError({ step: "recording the release source", cause }),
        ),
      );
    yield* fs
      .writeFileString(stagingPaths.sentinelPath, `${input.version}\n`)
      .pipe(
        Effect.mapError(
          (cause) =>
            new PinnedRuntimeInstallError({ step: "recording the completed install", cause }),
        ),
      );
    const published = yield* fs.rename(stagingDir, paths.versionDir).pipe(
      Effect.as(true),
      Effect.catch((cause) =>
        Effect.all([
          fs.exists(paths.entryPath),
          fs.readFileString(paths.sentinelPath).pipe(Effect.option),
        ]).pipe(
          Effect.mapError(
            (checkCause) =>
              new PinnedRuntimeInstallError({
                step: "checking a concurrently published pinned runtime",
                cause: checkCause,
              }),
          ),
          Effect.flatMap(([publishedEntryExists, publishedSentinel]) =>
            publishedEntryExists &&
            Option.isSome(publishedSentinel) &&
            publishedSentinel.value.trim() === input.version
              ? Effect.succeed(false)
              : Effect.fail(
                  new PinnedRuntimeInstallError({
                    step: "publishing the pinned runtime",
                    cause,
                  }),
                ),
          ),
        ),
      ),
    );
    if (!published) {
      yield* verifyLegacyRuntime;
      yield* input.validate(paths);
    }
    return paths;
  }).pipe(
    Effect.ensuring(fs.remove(stagingDir, { recursive: true, force: true }).pipe(Effect.ignore)),
  );
});

export const ensurePinnedRuntimeInstalled = (input: PinnedRuntimeInstallInput) =>
  pinnedRuntimeInstallLock.withPermit(installPinnedRuntime(input));

const PINNED_RUNTIME_PRUNED_PREFIX = ".pruned-";
/**
 * Another process may have just published a runtime it has not yet pointed anything at: an
 * update, a downgrade, or the install script between unpacking and linking. The install lock only
 * covers this process, so recently completed runtimes are left for a later prune.
 */
const PINNED_RUNTIME_PRUNE_GRACE = Duration.hours(1);
/**
 * The file names a launcher written by the install scripts, `install`, or `update` can have, the
 * current command first. Both run `<versions>/<version>/weave[.exe]`, so either may be this home's.
 */
const launcherFileNames = (platform: NodeJS.Platform) =>
  [CLI_COMMAND_NAME, LEGACY_CLI_COMMAND_NAME].map((name) =>
    platform === "win32" ? `${name}.cmd` : name,
  );

/**
 * One launcher path per line, appended by the install scripts and by any prune that finds a
 * launcher on PATH. A service does not see the installer's `WEAVE_INSTALL_BIN_DIR` or the
 * interactive PATH, so this is how it finds a custom one, including installs that predate the file.
 */
const PINNED_RUNTIME_LAUNCHERS_FILE = "launchers";

/**
 * Starts on a fresh line whatever the file ends with when the append lands: another process's
 * append may have been cut short since this one read the file. Readers skip the blank lines.
 */
const launcherRecords = (launchers: ReadonlyArray<string>) =>
  `\n${launchers.map((launcher) => `${launcher}\n`).join("")}`;

export function launcherOwnsVersionsDir(
  path: Path.Path,
  versionsDir: string,
  candidate: string,
): boolean {
  const relative = path.relative(versionsDir, path.resolve(candidate));
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** Node preserves argv0's spelling; resolve bare names on PATH to find the launcher symlink. */
export const resolveLauncherPath = Effect.gen(function* () {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const invokedAs = yield* HostProcess.InvokedAs;
  const cwd = yield* HostProcess.WorkingDirectory;
  const environment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  if (invokedAs.includes("/") || invokedAs.includes("\\")) {
    return path.resolve(cwd, invokedAs);
  }
  const delimiter = platform === "win32" ? ";" : ":";
  for (const directory of (environment["PATH"] ?? "").split(delimiter)) {
    if (directory.length === 0) continue;
    const candidate = path.resolve(cwd, directory, invokedAs);
    const info = yield* fs.stat(candidate).pipe(Effect.option);
    // Like the shell, pass over directories and non-executable files named the same.
    if (
      Option.isSome(info) &&
      info.value.type === "File" &&
      (platform === "win32" || (info.value.mode & 0o111) !== 0)
    ) {
      return candidate;
    }
  }
  return undefined;
});

/**
 * `weavewing update` repoints the launcher it was started through, which may be on neither PATH nor the
 * default bin dir. Unrecorded, the next prune would remove the runtime it now points at.
 */
export const recordPinnedRuntimeLauncher = Effect.fn("cloud.pinned_runtime.record_launcher")(
  function* (input: { readonly baseDir: string; readonly launcher: string }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const launchersFile = path.join(
      input.baseDir,
      PINNED_RUNTIME_DIR,
      PINNED_RUNTIME_LAUNCHERS_FILE,
    );
    // Prune may run in another process, such as the service, whose working directory differs.
    const launcher = path.resolve(input.launcher);
    const recorded = yield* fs.readFileString(launchersFile).pipe(Effect.orElseSucceed(() => ""));
    if (recorded.split(/\r?\n/).includes(launcher)) return;
    yield* fs.writeFileString(launchersFile, launcherRecords([launcher]), { flag: "a" });
  },
);

/**
 * Whether `candidate` is a version's own executable, `<versionsDir>/<version>/weave[.exe]`, or the
 * `t3[.exe]` a version unpacked from a pre-rename archive runs.
 */
export function isVersionExecutable(
  path: Path.Path,
  versionsDir: string,
  candidate: string,
): boolean {
  const relative = path.relative(versionsDir, path.resolve(candidate));
  // On another Windows drive, relative() returns the absolute path, like `D:\weave.exe`.
  return (
    !path.isAbsolute(relative) && /^(?!\.\.)[^\\/]+[\\/](?:weave|t3)(?:\.exe)?$/i.test(relative)
  );
}

/** The executable a `weavewing.cmd` or `t3.cmd` shim written by the install script or `weavewing update` runs. */
const windowsShimTarget = (contents: string) => /^"([^"]+)"/m.exec(contents)?.[1];

/** Like {@link windowsShimTarget}, but only for a shim exactly as written; never a user's wrapper. */
export const generatedWindowsShimTarget = (contents: string) =>
  /^@echo off\r?\n"([^"]+)" %\*\s*$/.exec(contents)?.[1];

/**
 * The launcher script the install scripts and `weavewing update` write on macOS and Linux. Exec by absolute
 * path: through a symlink, argv0 is the link, and the Cursor SDK looks for its helpers beside it.
 */
export const posixLauncherScript = (executable: string) =>
  `#!/bin/sh\nexec '${executable.replaceAll("'", "'\\''")}' "$@"\n`;

/** The executable a script exactly as {@link posixLauncherScript} writes it runs; never a user's wrapper. */
export const readPosixLauncherTarget = Effect.fn("cloud.pinned_runtime.read_posix_launcher")(
  function* (launcher: string) {
    const fs = yield* FileSystem.FileSystem;
    // Stat first so a runtime binary found the same way is never read whole.
    const info = yield* fs.stat(launcher).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "File" || info.value.size > 4096n) {
      return undefined;
    }
    const contents = yield* fs.readFileString(launcher).pipe(Effect.option);
    if (Option.isNone(contents)) return undefined;
    const quoted = /^#!\/bin\/sh\nexec '((?:[^']|'\\'')*)' "\$@"\n$/.exec(contents.value)?.[1];
    return quoted?.replaceAll("'\\''", "'");
  },
);

/**
 * Every symlink to this executable and unedited {@link posixLauncherScript} that execs it, among
 * argv0, PATH, the default bin dir and the recorded launchers. A script hides which launcher ran
 * it, so all are returned, in the order the shell finds them.
 */
export const findPosixLaunchers = Effect.fn("cloud.pinned_runtime.find_posix_launchers")(
  function* (input: { readonly launchedAs: string; readonly versionsDir: string }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const environment = yield* HostProcess.Environment;
    const realPath = (file: string) =>
      fs.realPath(file).pipe(Effect.orElseSucceed(() => undefined));
    const executable = yield* realPath(input.launchedAs);
    const realVersionsDir = yield* realPath(input.versionsDir);
    if (
      executable === undefined ||
      realVersionsDir === undefined ||
      !isVersionExecutable(path, realVersionsDir, executable)
    ) {
      return [];
    }
    const recorded = yield* fs
      .readFileString(path.join(path.dirname(input.versionsDir), "launchers"))
      .pipe(Effect.orElseSucceed(() => ""));
    const cwd = yield* HostProcess.WorkingDirectory;
    const names = launcherFileNames("linux");
    const binDir =
      environment["WEAVE_INSTALL_BIN_DIR"] ||
      path.join(yield* HostProcess.HomeDirectory, ".local", "bin");
    const candidates = [
      path.resolve(cwd, input.launchedAs),
      // PATH first, resolved like the shell does: it decides which command the user runs.
      ...(environment["PATH"] ?? "")
        .split(":")
        .filter((directory) => directory.length > 0)
        .flatMap((directory) => names.map((name) => path.resolve(cwd, directory, name))),
      ...names.map((name) => path.join(binDir, name)),
      ...recorded.split(/\r?\n/),
    ].filter((candidate) => path.isAbsolute(candidate));
    const found: Array<string> = [];
    for (const candidate of candidates) {
      const resolved = yield* realPath(candidate);
      if (resolved === undefined) continue;
      // A symlink straight to the executable is a legacy launcher; it is repointed itself.
      if (resolved === executable) {
        const isLink = Option.isSome(yield* fs.readLink(candidate).pipe(Effect.option));
        if (isLink && !found.includes(candidate)) found.push(candidate);
        continue;
      }
      // Otherwise the script itself, so an alias that links to it keeps working.
      if (found.includes(resolved)) continue;
      // Like the shell, pass over a script nobody can execute.
      const info = yield* fs.stat(resolved).pipe(Effect.option);
      if (Option.isNone(info) || (info.value.mode & 0o111) === 0) continue;
      const target: string | undefined = yield* readPosixLauncherTarget(resolved);
      if (target !== undefined && (yield* realPath(target)) === executable) found.push(resolved);
    }
    return found;
  },
);

/**
 * Windows executables see their own path, so find the installer shims that run this executable:
 * `weavewing.cmd` or `t3.cmd` on PATH or in the install bin dir, and any shim recorded in
 * `runtime/launchers`, which can sit off PATH under any name.
 */
export const findWindowsShims = Effect.fn("cloud.pinned_runtime.find_windows_shims")(function* (
  executablePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const same = (left: string, right: string) =>
    path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
  const directories = [
    environment["WEAVE_INSTALL_BIN_DIR"] ||
      path.join(yield* HostProcess.HomeDirectory, ".local", "bin"),
    ...(environment["PATH"] ?? environment["Path"] ?? "").split(";"),
  ].filter((entry) => entry.trim().length > 0);
  const versionsDir = path.dirname(path.dirname(executablePath));
  const recorded = /^(?:weavewing-)?versions$/.test(path.basename(versionsDir))
    ? (yield* fs
        .readFileString(path.join(path.dirname(versionsDir), "launchers"))
        .pipe(Effect.orElseSucceed(() => "")))
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => path.isAbsolute(line))
    : [];
  const candidates = [
    ...directories.flatMap((directory) =>
      launcherFileNames("win32").map((name) => path.join(directory, name)),
    ),
    ...recorded,
  ];
  const found: Array<string> = [];
  for (const shimPath of candidates) {
    if (found.some((other) => same(other, shimPath))) continue;
    const contents = yield* fs.readFileString(shimPath).pipe(Effect.option);
    if (Option.isNone(contents)) continue;
    const target = generatedWindowsShimTarget(contents.value);
    if (target !== undefined && same(target, executablePath)) found.push(shimPath);
  }
  return found;
});

/** The first of {@link findPosixLaunchers}: the launcher the shell would run. */
export const findPosixLauncher = (input: {
  readonly launchedAs: string;
  readonly versionsDir: string;
}) => findPosixLaunchers(input).pipe(Effect.map((launchers) => launchers[0]));

/** Writes {@link posixLauncherScript} at `launcher` in one rename, replacing a legacy symlink rather than writing through it. */
export const writePosixLauncher = Effect.fn("cloud.pinned_runtime.write_posix_launcher")(
  function* (input: {
    readonly launcher: string;
    readonly executable: string;
    /** Fail instead of replacing a file that is there, even one created after the caller looked. */
    readonly exclusive: boolean;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const staging = yield* fs.makeTempFileScoped({
      directory: path.dirname(input.launcher),
      prefix: ".weave-",
    });
    yield* fs.writeFileString(staging, posixLauncherScript(input.executable));
    yield* fs.chmod(staging, 0o755);
    yield* input.exclusive ? fs.link(staging, input.launcher) : fs.rename(staging, input.launcher);
  },
  Effect.scoped,
);

/** Where the launchers written by the install scripts, `install`, and `update` point. */
const shellLauncherTargets = Effect.fn("cloud.pinned_runtime.shell_launcher_targets")(function* (
  baseDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const launchersFile = path.join(baseDir, PINNED_RUNTIME_DIR, PINNED_RUNTIME_LAUNCHERS_FILE);
  const recorded = (yield* fs.readFileString(launchersFile).pipe(Effect.orElseSucceed(() => "")))
    .split(/\r?\n/)
    .filter((launcher) => launcher.trim().length > 0);
  const found = [
    environment["WEAVE_INSTALL_BIN_DIR"] || path.join(home, ".local", "bin"),
    ...(environment["PATH"] ?? environment["Path"] ?? "").split(platform === "win32" ? ";" : ":"),
  ]
    .filter((directory) => path.isAbsolute(directory))
    .flatMap((directory) =>
      // A version directory, or a link to one, on PATH runs its runtime executable by name.
      [
        ...launcherFileNames(platform),
        ...(platform === "win32" ? [] : [PINNED_RUNTIME_EXECUTABLE]),
      ].map((name) => path.join(directory, name)),
    );
  const stores: Array<{ readonly spelled: string; readonly real: string }> = [];
  for (const store of PINNED_RUNTIME_STORES) {
    const spelled = pinnedRuntimeVersionsDir(path, baseDir, store);
    stores.push({
      spelled,
      real: yield* fs.realPath(spelled).pipe(Effect.orElseSucceed(() => spelled)),
    });
  }
  const inVersionsDir = (candidate: string) =>
    stores.some(
      ({ spelled, real }) =>
        launcherOwnsVersionsDir(path, spelled, candidate) ||
        launcherOwnsVersionsDir(path, real, candidate),
    );
  const unrecorded: Array<string> = [];
  const targets: Array<string> = [];
  for (const launcher of [...recorded, ...found]) {
    const resolved =
      platform === "win32"
        ? yield* fs.readFileString(launcher).pipe(
            Effect.map(windowsShimTarget),
            Effect.orElseSucceed(() => undefined),
          )
        : // Fully resolved, through chained links and a symlinked Weave home alike.
          yield* fs.realPath(launcher).pipe(Effect.orElseSucceed(() => undefined));
    if (resolved === undefined) continue;
    const scriptTarget =
      platform === "win32" ? undefined : yield* readPosixLauncherTarget(resolved);
    const target =
      scriptTarget === undefined
        ? resolved
        : yield* fs.realPath(scriptTarget).pipe(Effect.orElseSucceed(() => scriptTarget));
    // A runtime's own entry, on the macOS service PATH or recorded by an earlier prune, is no launcher.
    // It is named as `versions/<version>/weave`, and neither it nor its directory is a link.
    const entryDir = path.dirname(path.resolve(launcher));
    const parent = path.dirname(entryDir);
    if (
      platform !== "win32" &&
      scriptTarget === undefined &&
      stores.some(
        ({ spelled, real }) =>
          (parent === spelled || parent === real) &&
          target === path.join(real, path.basename(entryDir), path.basename(launcher)),
      )
    ) {
      continue;
    }
    targets.push(target);
    if (inVersionsDir(target) && !recorded.includes(launcher) && !unrecorded.includes(launcher)) {
      unrecorded.push(launcher);
    }
  }
  if (unrecorded.length > 0) {
    yield* fs
      .writeFileString(launchersFile, launcherRecords(unrecorded), { flag: "a" })
      .pipe(Effect.ignore);
  }
  return targets;
});

/**
 * Resolved executables rather than command lines: a server started through a `t3` symlink
 * shows up as `t3 serve`, possibly from another home that runs this home's runtimes. Windows
 * has no symlink launcher, and its `weavewing.cmd` shim runs the absolute path, so command lines do there.
 */
const runningExecutables = Effect.fn("cloud.pinned_runtime.running_executables")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const runner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  if (platform === "linux") {
    const pids = yield* fs.readDirectory("/proc").pipe(Effect.option);
    if (Option.isNone(pids)) return Option.none<string>();
    const executables: Array<string> = [];
    for (const pid of pids.value) {
      if (!/^\d+$/.test(pid)) continue;
      // Unreadable ones belong to other users or are this user's non-dumpable daemons (systemd
      // --user, ssh-agent). Neither runs a weave runtime, and bailing on them would never prune.
      const executable = yield* fs.readLink(`/proc/${pid}/exe`).pipe(Effect.option);
      if (Option.isSome(executable)) executables.push(executable.value);
    }
    return executables.length === 0 ? Option.none<string>() : Option.some(executables.join("\n"));
  }
  const result = yield* runner
    .run({
      ...(platform === "win32"
        ? {
            command: "powershell.exe",
            args: [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-CimInstance Win32_Process | Select-Object -ExpandProperty CommandLine",
            ],
          }
        : { command: "lsof", args: ["-nP", "-w", "-d", "txt", "-F", "n"] }),
      timeout: Duration.seconds(10),
      maxOutputBytes: 16 * 1024 * 1024,
    })
    .pipe(Effect.option);
  return Option.isSome(result) && result.value.code === 0 && result.value.stdout.length > 0
    ? Option.some(result.value.stdout)
    : Option.none<string>();
});

const selectUnusedRuntimes = Effect.fn("cloud.pinned_runtime.select_unused")(function* (input: {
  readonly baseDir: string;
  readonly keep: ReadonlyArray<string>;
  readonly references: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settledBefore =
    (yield* Clock.currentTimeMillis) - Duration.toMillis(PINNED_RUNTIME_PRUNE_GRACE);
  const pruned = new Set<string>();
  const completed: Array<{ readonly versionsDir: string; readonly version: string }> = [];
  for (const store of PINNED_RUNTIME_STORES) {
    const versionsDir = pinnedRuntimeVersionsDir(path, input.baseDir, store);
    const entries = yield* fs.readDirectory(versionsDir).pipe(Effect.orElseSucceed(() => []));
    // An interrupted prune has already renamed its runtime out of the way.
    for (const entry of entries) {
      if (entry.startsWith(PINNED_RUNTIME_PRUNED_PREFIX)) pruned.add(path.join(versionsDir, entry));
    }
    for (const version of entries) {
      if (!isExactServiceVersion(version)) continue;
      const versionDir = path.join(versionsDir, version);
      const sentinelPath = path.join(versionDir, ".install-complete");
      const isLink = yield* fs.readLink(versionDir).pipe(Effect.isSuccess);
      const sentinel = yield* fs.readFileString(sentinelPath).pipe(Effect.option);
      const completedAt = yield* fs.stat(sentinelPath).pipe(
        Effect.map((info) => Option.getOrUndefined(info.mtime)?.getTime()),
        Effect.orElseSucceed(() => undefined),
      );
      if (
        !isLink &&
        Option.isSome(sentinel) &&
        sentinel.value.trim() === version &&
        completedAt !== undefined &&
        completedAt < settledBefore &&
        // The legacy store may hold upstream's runtimes; only provably own ones are pruned.
        (store === "private" || (yield* recordsOwnRelease(versionDir, version)))
      ) {
        completed.push({ versionsDir, version });
      }
    }
  }
  if (completed.length === 0) return pruned;

  const keep = new Set(input.keep);
  const stateText = yield* fs
    .readFileString(path.join(input.baseDir, PINNED_RUNTIME_DIR, SERVICE_STATE_FILE))
    .pipe(
      Effect.asSome,
      Effect.catch((error) =>
        Effect.succeed(error.reason._tag === "NotFound" ? Option.none<string>() : undefined),
      ),
    );
  // State this version cannot read may reference runtimes in ways it does not know.
  if (stateText === undefined) return pruned;
  if (Option.isSome(stateText)) {
    const state = parseServiceState(stateText.value);
    if (state === undefined) return pruned;
    keep.add(state.activeVersion);
    if (state.update !== undefined) {
      keep.add(state.update.fromVersion);
      keep.add(state.update.targetVersion);
    }
  }
  const executables = yield* runningExecutables();
  // Without a process list, a runtime in use would look unused.
  if (Option.isNone(executables)) return pruned;
  const platform = yield* HostProcess.Platform;
  // Windows paths are case-insensitive, and shims and process lists need not agree on case.
  const foldCase = (value: string) => (platform === "win32" ? value.toLowerCase() : value);
  const references = [
    executables.value,
    ...(yield* shellLauncherTargets(input.baseDir)),
    ...input.references,
  ].map(foldCase);
  for (const { versionsDir, version } of completed) {
    // Process executables are resolved, so they name the real path of a symlinked Weave home.
    const realVersionsDir = yield* fs
      .realPath(versionsDir)
      .pipe(Effect.orElseSucceed(() => versionsDir));
    const versionDir = path.join(versionsDir, version);
    const prefixes = [versionDir, path.join(realVersionsDir, version)].map((dir) =>
      foldCase(dir + path.sep),
    );
    if (
      keep.has(version) ||
      references.some((reference) => prefixes.some((prefix) => reference.includes(prefix)))
    ) {
      continue;
    }
    const target = path.join(versionsDir, `${PINNED_RUNTIME_PRUNED_PREFIX}${version}`);
    // Renaming first means an interrupted removal never leaves a partial tree that still carries
    // its sentinel and would pass for a complete install.
    yield* fs.remove(target, { recursive: true, force: true }).pipe(
      Effect.andThen(fs.rename(versionDir, target)),
      Effect.andThen(Effect.sync(() => pruned.add(target))),
      Effect.catch((cause) =>
        Effect.logWarning("Could not remove an unused weave runtime.", { version, cause }),
      ),
    );
  }
  return pruned;
});

/**
 * Keep runtimes named by callers, service state, running processes, launchers, or references,
 * and anything published within an hour. Only prune completed runtimes; leave staging
 * directories, symlinks, and unexpected entries untouched.
 */
export const prunePinnedRuntimes = Effect.fn("cloud.pinned_runtime.prune")(function* (input: {
  readonly baseDir: string;
  readonly keep: ReadonlyArray<string>;
  readonly references?: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Only selection and the renames race an install; deleting renamed trees can take a while.
  const pruned = yield* pinnedRuntimeInstallLock.withPermit(
    selectUnusedRuntimes({ ...input, references: input.references ?? [] }),
  );
  const removed: Array<string> = [];
  for (const target of pruned) {
    yield* fs.remove(target, { recursive: true, force: true }).pipe(
      Effect.andThen(
        Effect.sync(() =>
          removed.push(path.basename(target).slice(PINNED_RUNTIME_PRUNED_PREFIX.length)),
        ),
      ),
      Effect.catch((cause) =>
        Effect.logWarning("Could not remove an unused weave runtime.", { target, cause }),
      ),
    );
  }
  return removed;
});

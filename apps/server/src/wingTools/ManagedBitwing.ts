// @effect-diagnostics nodeBuiltinImport:off - hashing the built binary needs no Digest service here.
import * as HostProcess from "@weave/shared/HostProcess";
import { resolveCommandPaths } from "@weave/shared/shell";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as NodeCrypto from "node:crypto";
import * as ProcessRunner from "../processRunner.ts";

/**
 * The Bitwing build Weavewing installs: a reviewed commit on Bitwing's main branch, pinned by Go
 * module version and the module sum the Go checksum database records for it.
 */
export const PINNED_BITWING = {
  module: "github.com/wingstack-dev/bitwing/backend",
  command: "github.com/wingstack-dev/bitwing/backend/cmd/bitwing",
  version: "v0.0.0-20261211223115-88bdcdd196d9",
  sum: "h1:+7MbTb8igkgNa5KGV4jD77t2qSDknGCQe7VuAm1tO7c=",
  minimumGo: { major: 1, minor: 25 },
} as const;

export class ManagedBitwingError extends Schema.TaggedError<ManagedBitwingError>()(
  "ManagedBitwingError",
  {
    reason: Schema.Literals([
      "go-missing",
      "go-too-old",
      "offline",
      "provenance",
      "build-failed",
      "not-owned",
    ]),
    message: Schema.String,
  },
) {}

const InstallRecord = Schema.Struct({
  module: Schema.String,
  version: Schema.String,
  sum: Schema.String,
  sha256: Schema.String,
});
const decodeRecord = Schema.decodeUnknownOption(Schema.fromJsonString(InstallRecord));
const encodeRecord = Schema.encodeSync(Schema.fromJsonString(InstallRecord));
const decodeDownload = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ Sum: Schema.String })),
);

const fail = (reason: ManagedBitwingError["reason"], message: string) =>
  Effect.fail(new ManagedBitwingError({ reason, message }));

// Go reports a network failure in many shapes; these cover the proxy being unreachable.
const offlinePattern =
  /dial tcp|no such host|connection refused|network is unreachable|i\/o timeout|TLS handshake|GOPROXY=off/;

/**
 * Builds the pinned Bitwing with the machine's Go toolchain into `directory`, which Weavewing owns.
 * It never changes PATH, another Bitwing, or any ledger, and it removes only a copy it can prove
 * it installed.
 */
export const makeManagedBitwing = Effect.fn("ManagedBitwing.make")(function* (options: {
  readonly directory: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const exe = platform === "win32" ? ".exe" : "";
  const versionDirectory = path.join(options.directory, PINNED_BITWING.version);
  const executable = path.join(versionDirectory, "bin", `bitwing${exe}`);
  const recordPath = path.join(versionDirectory, ".install-complete.json");
  const changing = yield* Semaphore.make(1);

  const sha256 = Effect.fn("ManagedBitwing.sha256")(function* (file: string) {
    const bytes = yield* fs.readFile(file);
    return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
  });

  const kind = (file: string) =>
    fs.lstat(file).pipe(
      Effect.map((info) => Option.some(info.type)),
      Effect.orElseSucceed(() => Option.none<FileSystem.File.Type>()),
    );

  /** `absent`: nothing there. `unknown`: something there that this build did not provably write. */
  const ownership = Effect.fn("ManagedBitwing.ownership")(function* () {
    const parents = [options.directory, versionDirectory, path.dirname(executable)];
    for (const directory of parents) {
      const found = yield* kind(directory);
      if (Option.isNone(found)) return { kind: "absent" } as const;
      if (found.value !== "Directory") return { kind: "unknown" } as const;
    }
    const binary = yield* kind(executable);
    const record = yield* kind(recordPath);
    if (Option.isNone(binary) && Option.isNone(record)) return { kind: "absent" } as const;
    if (Option.getOrNull(binary) !== "File" || Option.getOrNull(record) !== "File") {
      return { kind: "unknown" } as const;
    }
    const decoded = decodeRecord(
      yield* fs.readFileString(recordPath).pipe(Effect.orElseSucceed(() => "")),
    );
    if (
      Option.isNone(decoded) ||
      decoded.value.module !== PINNED_BITWING.module ||
      decoded.value.version !== PINNED_BITWING.version ||
      decoded.value.sum !== PINNED_BITWING.sum ||
      decoded.value.sha256 !== (yield* sha256(executable).pipe(Effect.orElseSucceed(() => "")))
    ) {
      return { kind: "unknown" } as const;
    }
    return { kind: "owned", executable } as const;
  });

  const findGo = Effect.fn("ManagedBitwing.findGo")(function* () {
    // A version manager's shim may need its own environment, so ask Go where its real binary is.
    const [shim] = yield* resolveCommandPaths("go", { until: () => true }).pipe(
      Effect.provideContext(context),
    );
    if (shim === undefined) return yield* fail("go-missing", "Go is not on this machine's PATH.");
    const probe = yield* processes
      .run({ command: shim, args: ["env", "GOROOT", "GOVERSION"], timeout: "30 seconds" })
      .pipe(Effect.option);
    const [root, version] =
      Option.isSome(probe) && probe.value.code === 0 ? probe.value.stdout.trim().split("\n") : [];
    if (!root || !version)
      return yield* fail("go-missing", "Go did not report where it is installed.");
    const match = /^go(\d+)\.(\d+)/.exec(version.trim());
    const { major, minor } = PINNED_BITWING.minimumGo;
    if (
      !match ||
      Number(match[1]) < major ||
      (Number(match[1]) === major && Number(match[2]) < minor)
    ) {
      return yield* fail(
        "go-too-old",
        `Bitwing needs Go ${major}.${minor} or later; found ${version.trim()}.`,
      );
    }
    return path.join(root.trim(), "bin", `go${exe}`);
  });

  const build = Effect.fn("ManagedBitwing.build")(function* () {
    const go = yield* findGo();
    yield* fs.makeDirectory(options.directory, { recursive: true });
    if (Option.getOrNull(yield* kind(options.directory)) !== "Directory") {
      return yield* fail("not-owned", "Weavewing's tools directory is not a plain directory.");
    }
    // A build cut short by a crash leaves its staging behind; it is ours, so clear it first.
    for (const entry of yield* fs.readDirectory(options.directory)) {
      const leftover = path.join(options.directory, entry);
      if (
        entry.startsWith(".install-") &&
        Option.getOrNull(yield* kind(leftover)) === "Directory"
      ) {
        yield* fs.remove(leftover, { recursive: true });
      }
    }
    const staging = yield* fs.makeTempDirectoryScoped({
      directory: options.directory,
      prefix: ".install-",
    });
    const output = path.join(staging, "out");
    // Every setting that could redirect the download or build is fixed, whatever the server inherited.
    const env = {
      GOTOOLCHAIN: "local",
      GOENV: "off",
      GOFLAGS: "-mod=mod -modcacherw",
      GOPROXY: "https://proxy.golang.org",
      GOSUMDB: "sum.golang.org",
      GONOSUMDB: "",
      GONOSUMCHECK: "",
      GONOPROXY: "",
      GOPRIVATE: "",
      GOINSECURE: "",
      GOOS: "",
      GOARCH: "",
      GOEXPERIMENT: "",
      CGO_ENABLED: "0",
      GOPATH: path.join(staging, "gopath"),
      GOMODCACHE: path.join(staging, "modcache"),
      GOCACHE: path.join(staging, "cache"),
      GOBIN: path.join(output, "bin"),
    };
    const runGo = (args: ReadonlyArray<string>, timeout: Duration.Input) =>
      processes
        .run({ command: go, args, cwd: staging, env, timeout, maxOutputBytes: 1024 * 1024 })
        .pipe(
          Effect.catch((error) => fail("build-failed", `Go could not run: ${error._tag}.`)),
          Effect.flatMap((result) =>
            result.code === 0
              ? Effect.succeed(result.stdout)
              : fail(
                  offlinePattern.test(result.stderr) ? "offline" : "build-failed",
                  result.stderr.trim().split("\n").slice(-3).join("\n") || "Go failed.",
                ),
          ),
        );
    const download = yield* runGo(
      ["mod", "download", "-json", `${PINNED_BITWING.module}@${PINNED_BITWING.version}`],
      "5 minutes",
    );
    const reported = decodeDownload(download);
    if (Option.isNone(reported) || reported.value.Sum !== PINNED_BITWING.sum) {
      return yield* fail(
        "provenance",
        "The downloaded Bitwing source does not match the pinned build.",
      );
    }
    yield* runGo(["install", `${PINNED_BITWING.command}@${PINNED_BITWING.version}`], "10 minutes");
    const built = path.join(output, "bin", `bitwing${exe}`);
    if (Option.getOrNull(yield* kind(built)) !== "File") {
      return yield* fail("build-failed", "Go finished without producing Bitwing.");
    }
    yield* fs.writeFileString(
      path.join(output, ".install-complete.json"),
      encodeRecord({
        module: PINNED_BITWING.module,
        version: PINNED_BITWING.version,
        sum: PINNED_BITWING.sum,
        sha256: yield* sha256(built),
      }),
    );
    // One rename publishes the binary and its record together, so no half-installed copy exists.
    yield* fs.rename(output, versionDirectory).pipe(Effect.uninterruptible);
  }, Effect.scoped);

  return {
    /** The proven Weavewing-installed Bitwing, or null when there is none or it cannot be proven. */
    executable: ownership().pipe(
      Effect.map((found) => (found.kind === "owned" ? found.executable : null)),
      Effect.orElseSucceed(() => null),
    ),
    /** Whether a Weavewing-installed copy is present, and whether it can be proven. */
    ownership: ownership().pipe(Effect.orElseSucceed(() => ({ kind: "unknown" }) as const)),
    /** Builds the pinned Bitwing unless it is already installed. Concurrent calls share one build. */
    install: changing.withPermits(1)(
      Effect.gen(function* () {
        const found = yield* ownership().pipe(
          Effect.orElseSucceed(() => ({ kind: "unknown" }) as const),
        );
        if (found.kind === "owned") return;
        if (found.kind === "unknown") {
          return yield* fail(
            "not-owned",
            "Something Weavewing did not install is in its Bitwing directory.",
          );
        }
        yield* build().pipe(
          Effect.catchTags({ PlatformError: (error) => fail("build-failed", error.message) }),
        );
      }),
    ),
    /** Removes the Weavewing-installed copy only; anything it cannot prove it installed is kept. */
    remove: changing.withPermits(1)(
      Effect.gen(function* () {
        const found = yield* ownership().pipe(
          Effect.orElseSucceed(() => ({ kind: "unknown" }) as const),
        );
        if (found.kind === "absent") return;
        if (found.kind === "unknown") {
          return yield* fail(
            "not-owned",
            "Weavewing cannot prove it installed this Bitwing, so it was kept.",
          );
        }
        yield* fs
          .remove(versionDirectory, { recursive: true })
          .pipe(
            Effect.catchTags({ PlatformError: (error) => fail("build-failed", error.message) }),
          );
      }),
    ),
  };
});

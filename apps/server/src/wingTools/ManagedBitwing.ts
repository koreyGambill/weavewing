// @effect-diagnostics nodeBuiltinImport:off - hashing the built binary needs no Digest service here.
import { WingToolLifecycleReason } from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import { resolveCommandPaths } from "@weave/shared/shell";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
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
    reason: WingToolLifecycleReason,
  },
) {
  /** Safe to show any client: it names no path, host or tool output. */
  override get message() {
    return MESSAGES[this.reason];
  }
}

const MESSAGES: Readonly<Record<ManagedBitwingError["reason"], string>> = {
  "go-missing": "Go is not installed on this machine, so Weavewing cannot build Bitwing.",
  "go-too-old": `Building Bitwing needs Go ${PINNED_BITWING.minimumGo.major}.${PINNED_BITWING.minimumGo.minor} or later.`,
  offline: "Weavewing could not reach the Go module proxy to download Bitwing.",
  provenance:
    "The downloaded Bitwing source did not match the reviewed build, so nothing was installed.",
  "build-failed": "Go could not build Bitwing, so nothing was installed.",
  "not-owned": "Weavewing cannot prove it installed this Bitwing, so it was left as it is.",
  busy: "Another Bitwing change is in progress. Try again when it finishes.",
  "still-on": "Turn Bitwing off before removing the copy Weavewing installed.",
  "not-managed": "This Bitwing was installed outside Weavewing, so Weavewing leaves it alone.",
  "ledger-changed": "The Bitwing ledger or build changed since it was shown. Review it again.",
  "ledger-unknown":
    "Weavewing cannot tell which Bitwing ledger this copy would open, so it will not open one.",
  "ledger-missing": "No Bitwing ledger exists there, and Weavewing's copy never creates one.",
  "ledger-create-failed": "Weavewing's Bitwing could not create the ledger, so nothing changed.",
  "ledger-approval-failed": "Weavewing could not save approval to use this ledger.",
};

const STAGING_MARKER = ".weave-bitwing-staging";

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

const fail = (reason: ManagedBitwingError["reason"]) =>
  Effect.fail(new ManagedBitwingError({ reason }));

// Go reports a network failure in many shapes; these cover the proxy being unreachable.
const offlinePattern =
  /dial tcp|no such host|connection refused|network is unreachable|i\/o timeout|TLS handshake|GOPROXY=off/;

/**
 * Builds the pinned Bitwing with the machine's Go toolchain into `directory`, which Weavewing owns.
 * Installing changes no PATH, other Bitwing or ledger, and removal deletes only a copy it can prove
 * it installed. The copy itself opens the same Bitwing ledger as any other Bitwing on the machine.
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
  // Callers share and order operations themselves; this only keeps two from touching files at once.
  const changing = yield* Semaphore.make(1);
  // Anything unexpected, including a failed cleanup, reaches clients as a plain build failure.
  const guarded = (body: Effect.Effect<void, ManagedBitwingError | PlatformError.PlatformError>) =>
    changing
      .withPermits(1)(body)
      .pipe(
        Effect.catchTags({
          PlatformError: (error) =>
            Effect.logWarning("Bitwing files could not be changed", { cause: error.message }).pipe(
              Effect.andThen(fail("build-failed")),
            ),
        }),
        Effect.catchDefect((defect) =>
          Effect.logWarning("The Bitwing install stopped unexpectedly", {
            cause: String(defect),
          }).pipe(Effect.andThen(fail("build-failed"))),
        ),
      );

  /** Every Go setting the server inherited is cleared, then the build's own are set. */
  const goEnvironment = Effect.fn("ManagedBitwing.goEnvironment")(function* (
    own: Readonly<Record<string, string>>,
  ) {
    const inherited = yield* HostProcess.Environment;
    const cleared = Object.fromEntries(
      Object.keys(inherited)
        // Windows treats variable names without case, so `goflags` counts there too.
        .filter((key) => /^(GO|CGO_)/i.test(key))
        .map((key) => [key, ""]),
    );
    return { ...cleared, GOTOOLCHAIN: "local", GOENV: "off", GOTELEMETRY: "off", ...own };
  });

  const sha256 = Effect.fn("ManagedBitwing.sha256")(function* (file: string) {
    const bytes = yield* fs.readFile(file);
    return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
  });

  const kind = (file: string) =>
    fs.lstat(file).pipe(
      Effect.map((info) => Option.some(info.type)),
      Effect.orElseSucceed(() => Option.none<FileSystem.File.Type>()),
    );

  /**
   * `absent`: no version directory. `unknown`: one exists that this build did not provably write,
   * which Weavewing neither uses, builds over nor deletes.
   */
  const ownership = Effect.fn("ManagedBitwing.ownership")(function* () {
    for (const directory of [options.directory, versionDirectory]) {
      const found = yield* kind(directory);
      if (Option.isNone(found)) return { kind: "absent" } as const;
      if (found.value !== "Directory") return { kind: "unknown" } as const;
    }
    const parts = [path.dirname(executable), executable, recordPath];
    const kinds = [];
    for (const part of parts) kinds.push(Option.getOrNull(yield* kind(part)));
    if (kinds[0] !== "Directory" || kinds[1] !== "File" || kinds[2] !== "File") {
      return { kind: "unknown" } as const;
    }
    // Removal deletes the whole version directory, so it must hold exactly what the build wrote.
    const contents = [
      (yield* fs.readDirectory(versionDirectory)).toSorted().join("/"),
      (yield* fs.readDirectory(path.dirname(executable))).join("/"),
    ];
    if (contents[0] !== ".install-complete.json/bin" || contents[1] !== `bitwing${exe}`) {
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
    if (shim === undefined) return yield* fail("go-missing");
    const probe = yield* processes
      .run({
        command: shim,
        args: ["env", "GOROOT", "GOVERSION"],
        env: yield* goEnvironment({}),
        timeout: "30 seconds",
      })
      .pipe(Effect.option);
    const [root, version] =
      Option.isSome(probe) && probe.value.code === 0 ? probe.value.stdout.trim().split("\n") : [];
    if (!root || !version) return yield* fail("go-missing");
    const match = /^go(\d+)\.(\d+)/.exec(version.trim());
    const { major, minor } = PINNED_BITWING.minimumGo;
    if (
      !match ||
      Number(match[1]) < major ||
      (Number(match[1]) === major && Number(match[2]) < minor)
    ) {
      return yield* fail("go-too-old");
    }
    return { root: root.trim(), go: path.join(root.trim(), "bin", `go${exe}`) };
  });

  const build = Effect.fn("ManagedBitwing.build")(function* () {
    const { root, go } = yield* findGo();
    yield* fs.makeDirectory(options.directory, { recursive: true });
    if (Option.getOrNull(yield* kind(options.directory)) !== "Directory") {
      return yield* fail("not-owned");
    }
    // A build cut short by a crash leaves its staging behind. Only staging that carries this
    // build's marker is cleared; anything else in the directory is left alone.
    for (const entry of yield* fs.readDirectory(options.directory)) {
      const leftover = path.join(options.directory, entry);
      if (
        entry.startsWith(".install-") &&
        Option.getOrNull(yield* kind(leftover)) === "Directory" &&
        Option.getOrNull(yield* kind(path.join(leftover, STAGING_MARKER))) === "File"
      ) {
        yield* fs.remove(leftover, { recursive: true });
      }
    }
    const staging = yield* fs.makeTempDirectoryScoped({
      directory: options.directory,
      prefix: ".install-",
    });
    yield* fs.writeFileString(path.join(staging, STAGING_MARKER), PINNED_BITWING.version);
    const output = path.join(staging, "out");
    // Nothing the server inherited can redirect the download or feed the build.
    const env = yield* goEnvironment({
      GOROOT: root,
      GOFLAGS: "-modcacherw",
      GOPROXY: "https://proxy.golang.org",
      GOSUMDB: "sum.golang.org",
      CGO_ENABLED: "0",
      GOPATH: path.join(staging, "gopath"),
      GOMODCACHE: path.join(staging, "modcache"),
      GOCACHE: path.join(staging, "cache"),
      GOTMPDIR: path.join(staging, "tmp"),
      GOBIN: path.join(output, "bin"),
    });
    yield* fs.makeDirectory(path.join(staging, "tmp"));
    const runGo = (args: ReadonlyArray<string>, timeout: Duration.Input) =>
      processes
        .run({ command: go, args, cwd: staging, env, timeout, maxOutputBytes: 1024 * 1024 })
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Go could not start for the Bitwing build", {
              cause: error._tag,
            }).pipe(Effect.andThen(fail("build-failed"))),
          ),
          Effect.flatMap((result) =>
            result.code === 0
              ? Effect.succeed(result.stdout)
              : // Go's own words stay in the server log; clients get the typed reason only.
                Effect.logWarning("Go failed during the Bitwing build", {
                  args: args.join(" "),
                  stderr: result.stderr.slice(-2000),
                }).pipe(
                  Effect.andThen(
                    fail(offlinePattern.test(result.stderr) ? "offline" : "build-failed"),
                  ),
                ),
          ),
        );
    const download = yield* runGo(
      ["mod", "download", "-json", `${PINNED_BITWING.module}@${PINNED_BITWING.version}`],
      "5 minutes",
    );
    const reported = decodeDownload(download);
    if (Option.isNone(reported) || reported.value.Sum !== PINNED_BITWING.sum) {
      return yield* fail("provenance");
    }
    yield* runGo(["install", `${PINNED_BITWING.command}@${PINNED_BITWING.version}`], "10 minutes");
    const built = path.join(output, "bin", `bitwing${exe}`);
    if (Option.getOrNull(yield* kind(built)) !== "File") {
      return yield* fail("build-failed");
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
    /** Builds the pinned Bitwing unless it is already installed. */
    install: guarded(
      Effect.gen(function* () {
        const found = yield* ownership().pipe(
          Effect.orElseSucceed(() => ({ kind: "unknown" }) as const),
        );
        if (found.kind === "owned") return;
        if (found.kind === "unknown") {
          return yield* fail("not-owned");
        }
        yield* build();
      }),
    ),
    /** Removes the Weavewing-installed copy only; anything it cannot prove it installed is kept. */
    remove: guarded(
      Effect.gen(function* () {
        const found = yield* ownership().pipe(
          Effect.orElseSucceed(() => ({ kind: "unknown" }) as const),
        );
        if (found.kind === "absent") return;
        if (found.kind === "unknown") {
          return yield* fail("not-owned");
        }
        yield* fs.remove(versionDirectory, { recursive: true });
      }),
    ),
  };
});

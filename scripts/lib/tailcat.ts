import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/**
 * The tailcat every release bundles. The version, the checksum Go records for its module
 * (`go mod download -json` prints it as `Sum`), and the toolchain its go.mod requires move together.
 */
export const TAILCAT_MODULE = "github.com/tailscale/tailcat";
export const TAILCAT_VERSION = "v0.8.0";
export const TAILCAT_MODULE_SUM = "h1:GQbVaowfKqUFGteXbZuuDYRFB4SINAw1IJgrmoQj5/Y=";
export const TAILCAT_GO_TOOLCHAIN = "go1.27.4";

export type TailcatTarget = {
  readonly goos: "darwin" | "linux" | "windows";
  readonly goarch: "arm64" | "amd64";
};

export class TailcatBuildError extends Schema.TaggedError<TailcatBuildError>()(
  "TailcatBuildError",
  {
    step: Schema.Literals(["go-missing", "download", "checksum", "build"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    switch (this.step) {
      case "go-missing":
        return `The Go toolchain is required to build the bundled tailcat ${TAILCAT_VERSION}, and \`go\` was not found. Install Go from https://go.dev/dl/ and run the build again; a release never ships without tailcat.`;
      case "download":
        return `Could not download tailcat ${TAILCAT_VERSION}: ${this.detail}`;
      case "checksum":
        return `tailcat ${TAILCAT_VERSION} did not match its pinned checksum ${TAILCAT_MODULE_SUM}: ${this.detail}`;
      case "build":
        return `Building tailcat ${TAILCAT_VERSION} failed: ${this.detail}`;
    }
  }
}

const ModuleDownload = Schema.fromJsonString(
  Schema.Struct({
    Dir: Schema.optionalKey(Schema.String),
    Sum: Schema.optionalKey(Schema.String),
    Error: Schema.optionalKey(Schema.String),
  }),
);
const decodeModuleDownload = Schema.decodeUnknownEffect(ModuleDownload);

export const tailcatExecutableName = (target: TailcatTarget) =>
  target.goos === "windows" ? "tailcat.exe" : "tailcat";

const run = Effect.fn("tailcat.run")(function* (
  command: ChildProcess.Command,
  step: TailcatBuildError["step"],
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(command).pipe(
    Effect.mapError(
      (cause) =>
        new TailcatBuildError({
          step: cause.reason._tag === "NotFound" ? "go-missing" : step,
          detail: cause.message,
        }),
    ),
  );
  const [stdout, stderr, exitCode] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(child.stdout)),
      Stream.mkString(Stream.decodeText(child.stderr)),
      child.exitCode,
    ],
    { concurrency: "unbounded" },
  ).pipe(Effect.mapError((cause) => new TailcatBuildError({ step, detail: cause.message })));
  return { stdout, stderr, exitCode: Number(exitCode) };
}, Effect.scoped);

/**
 * Builds the pinned tailcat for one target the way tailcat's own releases do: CGO off, the release
 * build tags from its build-tags.txt, and its version stamped in. Go cross-compiles it from any
 * host, so the build fails only when `go` is missing or the pinned source does not check out.
 */
export const buildTailcat = Effect.fn("tailcat.buildTailcat")(function* (input: {
  readonly target: TailcatTarget;
  readonly outputPath: string;
  /** An empty directory to run `go mod download` in, outside any Go module. */
  readonly workDir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = { GOTOOLCHAIN: TAILCAT_GO_TOOLCHAIN, GOFLAGS: "-mod=readonly" };

  const downloaded = yield* run(
    ChildProcess.make("go", ["mod", "download", "-json", `${TAILCAT_MODULE}@${TAILCAT_VERSION}`], {
      cwd: input.workDir,
      env,
      extendEnv: true,
    }),
    "download",
  );
  const module = yield* decodeModuleDownload(downloaded.stdout).pipe(
    Effect.mapError(
      () => new TailcatBuildError({ step: "download", detail: downloaded.stderr.trim() }),
    ),
  );
  if (downloaded.exitCode !== 0 || module.Dir === undefined) {
    return yield* new TailcatBuildError({
      step: "download",
      detail: module.Error ?? downloaded.stderr.trim(),
    });
  }
  if (module.Sum !== TAILCAT_MODULE_SUM) {
    return yield* new TailcatBuildError({
      step: "checksum",
      detail: `go reported ${module.Sum ?? "no checksum"}`,
    });
  }

  const tags = (yield* fs
    .readFileString(path.join(module.Dir, "build-tags.txt"))
    .pipe(
      Effect.mapError((cause) => new TailcatBuildError({ step: "build", detail: cause.message })),
    )).trim();
  yield* fs
    .makeDirectory(path.dirname(input.outputPath), { recursive: true })
    .pipe(
      Effect.mapError((cause) => new TailcatBuildError({ step: "build", detail: cause.message })),
    );
  const built = yield* run(
    ChildProcess.make(
      "go",
      [
        "build",
        "-trimpath",
        "-tags",
        tags,
        "-ldflags",
        `-s -w -X main.version=${TAILCAT_VERSION}`,
        "-o",
        input.outputPath,
        "./cmd/tailcat",
      ],
      {
        cwd: module.Dir,
        env: {
          ...env,
          CGO_ENABLED: "0",
          GOOS: input.target.goos,
          GOARCH: input.target.goarch,
        },
        extendEnv: true,
      },
    ),
    "build",
  );
  if (built.exitCode !== 0) {
    return yield* new TailcatBuildError({ step: "build", detail: built.stderr.trim() });
  }
  // tailcat is BSD-3-Clause: its notice ships beside the binary.
  return { licensePath: path.join(module.Dir, "LICENSE") };
});

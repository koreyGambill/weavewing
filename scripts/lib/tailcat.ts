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
const TAILCAT_MODULE = "github.com/tailscale/tailcat";
export const TAILCAT_VERSION = "v0.8.0";
const TAILCAT_MODULE_SUM = "h1:GQbVaowfKqUFGteXbZuuDYRFB4SINAw1IJgrmoQj5/Y=";
const TAILCAT_GO_TOOLCHAIN = "go1.27.4";

export type TailcatTarget = {
  readonly goos: "darwin" | "linux" | "windows";
  readonly goarch: "arm64" | "amd64";
};

export class TailcatBuildError extends Schema.TaggedError<TailcatBuildError>()(
  "TailcatBuildError",
  {
    step: Schema.Literals(["go-missing", "download", "checksum", "build", "notices"]),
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
      case "notices":
        return `The license notices for tailcat ${TAILCAT_VERSION} do not match what it links (${this.detail}). Run \`vp run licenses:sync-tailcat\` and commit third-party-licenses.config.json.`;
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
          step:
            cause.reason._tag === "NotFound" &&
            command._tag === "StandardCommand" &&
            command.command === "go"
              ? "go-missing"
              : step,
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

// Go's own checksum database and proxy, whatever the caller's environment says, so a mirror or a
// skipped check can never change what gets built. Go reads an empty variable from its GOENV file,
// so that file is off too.
const GO_ENV = {
  GOENV: "off",
  GOTOOLCHAIN: TAILCAT_GO_TOOLCHAIN,
  GOFLAGS: "-mod=readonly",
  GOSUMDB: "sum.golang.org",
  GOPROXY: "https://proxy.golang.org,direct",
  GONOSUMDB: "",
  GONOPROXY: "",
  GOINSECURE: "",
  GOPRIVATE: "",
};

/** Downloads the pinned module and checks it against its pinned checksum. */
const downloadTailcatSource = Effect.fn("tailcat.downloadTailcatSource")(function* (
  workDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const downloaded = yield* run(
    ChildProcess.make("go", ["mod", "download", "-json", `${TAILCAT_MODULE}@${TAILCAT_VERSION}`], {
      cwd: workDir,
      env: GO_ENV,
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
  return { dir: module.Dir, tags };
});

/** A component linked into tailcat, with the license text it ships. */
export interface TailcatComponentNotice {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly copyrights: ReadonlyArray<string>;
  readonly text: string;
}

const LICENSE_FILE = /^(?:licen[cs]e|copying)(?:\.(?:md|txt))?$/i;
const COPYRIGHT_LINE = /^\s*copyright\s*(?:\(c\)|©|\d)/i;

/** The SPDX id of a license text, for the licenses tailcat's modules use. */
export const classifyLicenseText = (text: string): string | undefined => {
  if (/Apache License/.test(text) && /Version 2\.0/.test(text)) return "Apache-2.0";
  if (/Permission is hereby granted, free of charge/.test(text)) return "MIT";
  if (/Redistribution and use in source and binary forms/.test(text)) {
    return /Neither the name|names of its\s+contributors|name of the copyright holder/.test(text)
      ? "BSD-3-Clause"
      : "BSD-2-Clause";
  }
  if (/Permission to use, copy, modify, and(?:\/or)? distribute/.test(text)) return "ISC";
  return undefined;
};

/** The release's `customNotices` entries for tailcat's components; the sync script writes them. */
export const tailcatCustomNotices = (notices: ReadonlyArray<TailcatComponentNotice>) =>
  notices.map((notice) => ({
    name: notice.name,
    version: notice.version,
    license: notice.license,
    sourceUrl:
      notice.name === "Go standard library"
        ? "https://go.dev/LICENSE"
        : `https://pkg.go.dev/${notice.name}@${notice.version}`,
    bundles: ["tailcat"],
    includeInBundles: ["desktop", "mobile", "server"],
    generatedNotices: [
      {
        licenseId: notice.license,
        ...(notice.copyrights.length > 0 ? { copyrights: notice.copyrights } : {}),
      },
    ],
  }));

/**
 * Fails when the committed notices for tailcat (custom notices bundled as "tailcat") differ from
 * the components this build links, so a release never ships a stale notice list.
 */
export const verifyTailcatCustomNotices = (
  configured: ReadonlyArray<unknown>,
  notices: ReadonlyArray<TailcatComponentNotice>,
): Effect.Effect<void, TailcatBuildError> => {
  const key = (name: unknown, version: unknown, license: unknown) =>
    `${String(name)}@${String(version)} ${String(license)}`;
  const committed = configured
    .filter(
      (entry): entry is Record<string, unknown> =>
        typeof entry === "object" &&
        entry !== null &&
        JSON.stringify((entry as Record<string, unknown>).bundles) === JSON.stringify(["tailcat"]),
    )
    .map((entry) => key(entry.name, entry.version, entry.license))
    .toSorted();
  const linked = notices
    .map((notice) => key(notice.name, notice.version, notice.license))
    .toSorted();
  const missing = linked.filter((entry) => !committed.includes(entry));
  const stale = committed.filter((entry) => !linked.includes(entry));
  return missing.length === 0 && stale.length === 0
    ? Effect.void
    : Effect.fail(
        new TailcatBuildError({
          step: "notices",
          detail: [
            ...missing.map((entry) => `missing ${entry}`),
            ...stale.map((entry) => `stale ${entry}`),
          ].join(", "),
        }),
      );
};

/** The notices text shipped beside the binary, from each component's own license file. */
const tailcatNoticesText = (notices: ReadonlyArray<TailcatComponentNotice>) =>
  [
    `tailcat ${TAILCAT_VERSION} links these components. Each is listed with its license.`,
    ...notices.map((notice) =>
      [`${notice.name} ${notice.version} (${notice.license})`, notice.text.trim()].join("\n\n"),
    ),
  ].join("\n\n" + "-".repeat(72) + "\n\n");

const readComponentNotice = Effect.fn("tailcat.readComponentNotice")(function* (component: {
  readonly name: string;
  readonly version: string;
  readonly dir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const notFound = new TailcatBuildError({
    step: "notices",
    detail: `${component.name}@${component.version} has no recognised license file`,
  });
  const entries = yield* fs.readDirectory(component.dir).pipe(Effect.mapError(() => notFound));
  const licenseFile = entries.filter((entry) => LICENSE_FILE.test(entry)).toSorted()[0];
  if (licenseFile === undefined) return yield* notFound;
  const text = yield* fs
    .readFileString(path.join(component.dir, licenseFile))
    .pipe(Effect.mapError(() => notFound));
  const license = classifyLicenseText(text);
  if (license === undefined) return yield* notFound;
  return {
    name: component.name,
    version: component.version,
    license,
    copyrights: text
      .split("\n")
      .filter((line) => COPYRIGHT_LINE.test(line))
      .map((line) => line.trim()),
    text,
  } satisfies TailcatComponentNotice;
});

/**
 * The components linked into tailcat on every platform it ships for, with the Go standard library,
 * read from the module cache after a download.
 */
const collectTailcatNotices = Effect.fn("tailcat.collectTailcatNotices")(function* (source: {
  readonly dir: string;
  readonly tags: string;
}) {
  const components = new Map<string, { name: string; version: string; dir: string }>();
  for (const goos of ["darwin", "linux", "windows"] as const) {
    const listed = yield* run(
      ChildProcess.make(
        "go",
        [
          "list",
          "-deps",
          "-tags",
          source.tags,
          "-f",
          "{{with .Module}}{{.Path}}\t{{.Version}}\t{{.Dir}}{{end}}",
          "./cmd/tailcat",
        ],
        {
          cwd: source.dir,
          env: { ...GO_ENV, CGO_ENABLED: "0", GOOS: goos, GOARCH: "amd64" },
          extendEnv: true,
        },
      ),
      "notices",
    );
    if (listed.exitCode !== 0) {
      return yield* new TailcatBuildError({ step: "notices", detail: listed.stderr.trim() });
    }
    for (const line of listed.stdout.split("\n")) {
      const [name, version, dir] = line.split("\t");
      if (!name || !dir) continue;
      components.set(name, { name, version: version || TAILCAT_VERSION, dir });
    }
  }
  const goroot = yield* run(
    ChildProcess.make("go", ["env", "GOROOT"], { cwd: source.dir, env: GO_ENV, extendEnv: true }),
    "notices",
  );
  const notices = yield* Effect.forEach(
    [...components.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
    readComponentNotice,
  );
  const standardLibrary = yield* readComponentNotice({
    name: "Go standard library",
    version: TAILCAT_GO_TOOLCHAIN,
    dir: goroot.stdout.trim(),
  });
  return [...notices, standardLibrary];
});

export const LICENSE_CONFIG_URL = new URL(
  "../../third-party-licenses.config.json",
  import.meta.url,
);

const decodeLicenseConfig = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ customNotices: Schema.optionalKey(Schema.Array(Schema.Unknown)) }),
  ),
);

const readCommittedCustomNotices = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configPath = yield* path
    .fromFileUrl(LICENSE_CONFIG_URL)
    .pipe(
      Effect.mapError((cause) => new TailcatBuildError({ step: "notices", detail: cause.message })),
    );
  const raw = yield* fs
    .readFileString(configPath)
    .pipe(
      Effect.mapError((cause) => new TailcatBuildError({ step: "notices", detail: cause.message })),
    );
  const parsed = yield* decodeLicenseConfig(raw).pipe(
    Effect.mapError(
      () => new TailcatBuildError({ step: "notices", detail: "the config is not JSON" }),
    ),
  );
  return parsed.customNotices ?? [];
});

/**
 * Downloads the pinned tailcat and lists the components it links, for the sync script that writes
 * their notices into third-party-licenses.config.json.
 */
export const readTailcatNotices = Effect.fn("tailcat.readTailcatNotices")(function* (
  workDir: string,
) {
  return yield* collectTailcatNotices(yield* downloadTailcatSource(workDir));
});

/**
 * Builds the pinned tailcat for one target the way tailcat's own releases do: CGO off, the release
 * build tags from its build-tags.txt, and its version stamped in. Go cross-compiles it from any
 * host, so the build fails only when `go` is missing, the pinned source does not check out, or the
 * committed notices no longer match what it links.
 */
export const buildTailcat = Effect.fn("tailcat.buildTailcat")(function* (input: {
  readonly target: TailcatTarget;
  readonly outputPath: string;
  /** An empty directory to run `go mod download` in, outside any Go module. */
  readonly workDir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = yield* downloadTailcatSource(input.workDir);
  const notices = yield* collectTailcatNotices(source);
  yield* verifyTailcatCustomNotices(yield* readCommittedCustomNotices, notices);
  const tags = source.tags;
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
        cwd: source.dir,
        env: {
          ...GO_ENV,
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
  return {
    licensePath: path.join(source.dir, "LICENSE"),
    noticesText: tailcatNoticesText(notices),
  };
});

/** Bumped when the iOS build packages the same pin differently. */
const TAILCAT_IOS_PACKAGING = "2";

/**
 * Names the inputs of the iOS build. The pin, its checksum, its toolchain and the packaging decide
 * the output, so a build whose stamp matches can be reused.
 */
export const TAILCAT_IOS_BUILD_STAMP = `${TAILCAT_VERSION} ${TAILCAT_MODULE_SUM} ${TAILCAT_GO_TOOLCHAIN} ios-${TAILCAT_IOS_PACKAGING}`;

/**
 * Builds CTailcat.xcframework for the iOS app with tailcat's own `make xcframework`, from the same
 * pinned and checksummed source and Go environment as `buildTailcat`, and writes it to
 * `outputDir` beside the TailcatKit sources that wrap it, tailcat's license, and a VERSION file
 * holding `TAILCAT_IOS_BUILD_STAMP`. Needs macOS with Xcode's iOS SDK.
 */
export const buildTailcatXcframework = Effect.fn("tailcat.buildTailcatXcframework")(
  function* (input: {
    readonly outputDir: string;
    /** An empty directory to run `go mod download` in and copy the source to. */
    readonly workDir: string;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const fsError = (cause: { readonly message: string }) =>
      new TailcatBuildError({ step: "build", detail: cause.message });
    const source = yield* downloadTailcatSource(input.workDir);
    yield* verifyTailcatCustomNotices(
      yield* readCommittedCustomNotices,
      yield* collectTailcatNotices(source),
    );
    // The module cache is read-only, and its zip drops the clang wrappers' executable bit.
    const sourceCopy = path.join(input.workDir, "tailcat");
    yield* fs.copy(source.dir, sourceCopy).pipe(Effect.mapError(fsError));
    const writable = yield* run(ChildProcess.make("chmod", ["-R", "u+w", sourceCopy]), "build");
    if (writable.exitCode !== 0) {
      return yield* new TailcatBuildError({ step: "build", detail: writable.stderr.trim() });
    }
    const swiftDir = path.join(sourceCopy, "swift");
    const scriptDir = path.join(swiftDir, "script");
    const wrappers = yield* fs.readDirectory(scriptDir).pipe(Effect.mapError(fsError));
    yield* Effect.forEach(wrappers, (name) =>
      fs.chmod(path.join(scriptDir, name), 0o755).pipe(Effect.mapError(fsError)),
    );
    const built = yield* run(
      ChildProcess.make("make", ["xcframework"], { cwd: swiftDir, env: GO_ENV, extendEnv: true }),
      "build",
    );
    if (built.exitCode !== 0) {
      return yield* new TailcatBuildError({
        step: "build",
        detail: (built.stderr.trim() || built.stdout.trim()).split("\n").slice(-20).join("\n"),
      });
    }
    yield* fs
      .remove(input.outputDir, { recursive: true, force: true })
      .pipe(Effect.mapError(fsError));
    yield* fs.makeDirectory(input.outputDir, { recursive: true }).pipe(Effect.mapError(fsError));
    // CocoaPods refuses an xcframework whose libraries have different file names, as the
    // Makefile's do, so its iOS device and simulator archives are packaged again as libtailcat.a.
    const buildDir = path.join(swiftDir, "build");
    const libraries = yield* Effect.forEach(["ios", "iossim"], (slice) =>
      Effect.gen(function* () {
        const library = path.join(buildDir, "renamed", slice, "libtailcat.a");
        yield* fs.makeDirectory(path.dirname(library), { recursive: true });
        yield* fs.copyFile(path.join(buildDir, `libtailcat_${slice}.a`), library);
        return ["-library", library, "-headers", path.join(buildDir, "include")];
      }).pipe(Effect.mapError(fsError)),
    );
    const packaged = yield* run(
      ChildProcess.make("xcodebuild", [
        "-create-xcframework",
        ...libraries.flat(),
        "-output",
        path.join(input.outputDir, "CTailcat.xcframework"),
      ]),
      "build",
    );
    if (packaged.exitCode !== 0) {
      return yield* new TailcatBuildError({
        step: "build",
        detail: packaged.stderr.trim() || packaged.stdout.trim(),
      });
    }
    yield* Effect.all(
      [
        fs.copy(
          path.join(swiftDir, "Sources", "TailcatKit"),
          path.join(input.outputDir, "TailcatKit"),
        ),
        fs.copyFile(path.join(sourceCopy, "LICENSE"), path.join(input.outputDir, "LICENSE")),
      ],
      { discard: true },
    ).pipe(Effect.mapError(fsError));
    // Written last, so an interrupted build never looks complete.
    yield* fs
      .writeFileString(path.join(input.outputDir, "VERSION"), `${TAILCAT_IOS_BUILD_STAMP}\n`)
      .pipe(Effect.mapError(fsError));
  },
);

/**
 * Moves a finished iOS build from its staging directory into its cache entry. Each build fills its
 * own staging directory, so an entry is complete once it exists. An entry a concurrent build already
 * published with the same `stamp` stays, and this build's copy is dropped; an entry with any other
 * stamp is replaced.
 */
export const publishTailcatIosBuild = Effect.fn("tailcat.publishTailcatIosBuild")(function* (
  staging: string,
  entry: string,
  stamp: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fsError = (cause: { readonly message: string }) =>
    new TailcatBuildError({ step: "build", detail: cause.message });
  yield* fs.makeDirectory(path.dirname(entry), { recursive: true }).pipe(Effect.mapError(fsError));
  // rename never replaces a directory that has contents, so the first build to publish wins. One
  // retry covers a stale entry this build removes.
  for (const attempt of [1, 2]) {
    const renamed = yield* fs.rename(staging, entry).pipe(Effect.result);
    if (renamed._tag === "Success") return;
    const published = yield* fs.readFileString(path.join(entry, "VERSION")).pipe(
      Effect.map((text) => text.trim()),
      Effect.orElseSucceed(() => ""),
    );
    if (published === stamp) {
      yield* fs.remove(staging, { recursive: true, force: true }).pipe(Effect.mapError(fsError));
      return;
    }
    if (attempt === 2) {
      return yield* new TailcatBuildError({
        step: "build",
        detail: `${entry} holds a build stamped "${published}", not "${stamp}", and could not be replaced`,
      });
    }
    yield* fs.remove(entry, { recursive: true, force: true }).pipe(Effect.mapError(fsError));
  }
});

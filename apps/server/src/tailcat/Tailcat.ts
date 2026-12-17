import { type ServerTailcatStatus, TAILCAT_SERVED_PORT } from "@weave/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpServer } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import { forkParked } from "../serverActivation.ts";
import { loopbackUrlHostForAddress } from "../startupAccess.ts";

/** What to tell a user with no tailcat binary, in the CLI and in Settings. */
export const TAILCAT_INSTALL_HINT = "Install tailcat: brew install tailcat";

const DEFAULT_BINARY = "tailcat";
const FIRST_RESTART_DELAY = Duration.seconds(1);
const MAX_RESTART_DELAY = Duration.minutes(5);
// A run this long was healthy, so its exit restarts from the first delay again.
const HEALTHY_RUN = Duration.minutes(1);

export class TailcatNotInstalledError extends Schema.TaggedError<TailcatNotInstalledError>()(
  "TailcatNotInstalledError",
  { binary: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `tailcat was not found at ${this.binary}. ${TAILCAT_INSTALL_HINT}`;
  }
}

/** tailcat started but exited, or printed no address. Its output is never kept: it holds the address. */
export class TailcatRunError extends Schema.TaggedError<TailcatRunError>()("TailcatRunError", {
  stage: Schema.Literals(["genkey", "serve"]),
  exitCode: Schema.optionalKey(Schema.Number),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return `tailcat ${this.stage} stopped${this.exitCode === undefined ? "" : ` with exit code ${this.exitCode}`}.`;
  }
}

export class Tailcat extends Context.Service<
  Tailcat,
  {
    /** None while tailcat is off for this server. */
    readonly status: Effect.Effect<Option.Option<ServerTailcatStatus>>;
    /** The current status, then each change. */
    readonly changes: Stream.Stream<Option.Option<ServerTailcatStatus>>;
  }
>()("weave/tailcat/Tailcat") {}

const ServeOutput = Schema.fromJsonString(
  Schema.Struct({ listenAddr: Schema.String.check(Schema.isStartingWith("tc")) }),
);
const decodeServeOutput = Schema.decodeUnknownOption(ServeOutput);

/** The address `tailcat serve --json` prints as its first stdout line. */
export const parseServeAddress = (line: string): Option.Option<string> =>
  decodeServeOutput(line.trim()).pipe(Option.map((output) => output.listenAddr));

// Node throws ENOTDIR, outside the spawner's error mapping, when PATH ends in a file.
const isMissingBinary = (cause: unknown) =>
  (PlatformError.isPlatformError(cause) && cause.reason._tag === "NotFound") ||
  (cause instanceof Error &&
    "code" in cause &&
    (cause.code === "ENOENT" || cause.code === "ENOTDIR"));

export interface TailcatPaths {
  /** The server's saved tailcat key, so its address stays the same across restarts. */
  readonly keyPath: string;
  /** The running address, readable by `weavewing pair`, present only while tailcat runs. */
  readonly addressPath: string;
}

export const tailcatPaths = (path: Path.Path, stateDir: string): TailcatPaths => ({
  keyPath: path.join(stateDir, "tailcat", "server.private.json"),
  addressPath: path.join(stateDir, "tailcat", "address"),
});

/** The address `weavewing pair` puts in a pairing link, while this home's server runs tailcat. */
export const readRunningTailcatAddress = Effect.fn("Tailcat.readRunningTailcatAddress")(function* (
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs.readFileString(tailcatPaths(path, stateDir).addressPath).pipe(
    Effect.map((value) => Option.some(value.trim()).pipe(Option.filter((v) => v.startsWith("tc")))),
    Effect.orElseSucceed(() => Option.none<string>()),
  );
});

export interface TailcatServeOptions {
  readonly binary: string;
  readonly paths: TailcatPaths;
  /** Where tailcat sends its served port: this server's loopback host and port. */
  readonly target: { readonly host: string; readonly port: number };
  readonly setStatus: (status: ServerTailcatStatus) => Effect.Effect<void>;
  readonly firstRestartDelay?: Duration.Input;
}

const spawnOptions = { detached: false, shell: false, stdin: "ignore" } as const;

const ensureKey = Effect.fn("Tailcat.ensureKey")(function* (options: TailcatServeOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  yield* fs.makeDirectory(path.dirname(options.paths.keyPath), { recursive: true, mode: 0o700 });
  if (yield* fs.exists(options.paths.keyPath)) return;
  // A fixed relay region keeps the address the same at every start, so saved routes keep working.
  const exitCode = yield* spawner
    .spawn(
      ChildProcess.make(
        options.binary,
        ["genkey", `--key=${options.paths.keyPath}`, "--fixed-region"],
        // stdout is the address; it is never read here, so it never reaches a log.
        { ...spawnOptions, stdout: "ignore", stderr: "ignore" },
      ),
    )
    .pipe(
      Effect.flatMap((child) => child.exitCode),
      Effect.scoped,
      Effect.mapError((cause) =>
        isMissingBinary(cause)
          ? new TailcatNotInstalledError({ binary: options.binary, cause })
          : new TailcatRunError({ stage: "genkey", cause }),
      ),
    );
  if (Number(exitCode) !== 0) {
    return yield* new TailcatRunError({ stage: "genkey", exitCode: Number(exitCode) });
  }
});

const writeAddress = Effect.fn("Tailcat.writeAddress")(function* (
  paths: TailcatPaths,
  address: string,
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.writeFileString(paths.addressPath, `${address}\n`, { mode: 0o600 });
  // writeFile keeps an existing file's mode.
  yield* fs.chmod(paths.addressPath, 0o600);
});

const removeAddress = (paths: TailcatPaths) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.remove(paths.addressPath, { force: true })).pipe(
    Effect.ignore,
  );

/** One `tailcat serve` run, from spawn to exit. Fails when it exits, so the caller restarts it. */
const serveOnce = Effect.fn("Tailcat.serveOnce")(function* (options: TailcatServeOptions) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  yield* options.setStatus({ state: "starting" });
  yield* ensureKey(options);
  const child = yield* spawner
    .spawn(
      ChildProcess.make(
        options.binary,
        [
          "serve",
          "--json",
          `--key=${options.paths.keyPath}`,
          `${TAILCAT_SERVED_PORT}:${options.target.host}:${options.target.port}`,
        ],
        // stderr repeats the address, so it is dropped rather than logged.
        { ...spawnOptions, stdout: "pipe", stderr: "ignore" },
      ),
    )
    .pipe(
      Effect.mapError((cause) =>
        isMissingBinary(cause)
          ? new TailcatNotInstalledError({ binary: options.binary, cause })
          : new TailcatRunError({ stage: "serve", cause }),
      ),
    );
  yield* Effect.addFinalizer(() => removeAddress(options.paths));
  const announced = yield* child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.map(parseServeAddress),
    Stream.filter(Option.isSome),
    Stream.mapEffect((address) =>
      writeAddress(options.paths, address.value).pipe(
        Effect.andThen(options.setStatus({ state: "running", address: address.value })),
        Effect.as(true),
      ),
    ),
    Stream.runFold(
      () => false,
      (seen, next) => seen || next,
    ),
    Effect.mapError((cause) => new TailcatRunError({ stage: "serve", cause })),
  );
  const exitCode = yield* child.exitCode.pipe(
    Effect.mapError((cause) => new TailcatRunError({ stage: "serve", cause })),
  );
  return yield* new TailcatRunError({
    stage: "serve",
    exitCode: Number(exitCode),
    ...(announced ? {} : { cause: new Error("tailcat printed no address") }),
  });
}, Effect.scoped);

/**
 * Keeps `tailcat serve` running until interrupted: restarts it after each exit, waiting longer
 * after each quick failure, and reports each step through `setStatus`.
 */
export const runTailcatServe = Effect.fn("Tailcat.runTailcatServe")(function* (
  options: TailcatServeOptions,
) {
  const firstDelay = Duration.fromInputUnsafe(options.firstRestartDelay ?? FIRST_RESTART_DELAY);
  let delay = firstDelay;
  while (true) {
    const startedAt = yield* Clock.currentTimeMillis;
    const failure = yield* Effect.flip(serveOnce(options));
    const ranFor = Duration.millis((yield* Clock.currentTimeMillis) - startedAt);
    yield* options.setStatus({
      state: failure._tag === "TailcatNotInstalledError" ? "not-installed" : "failed",
    });
    // The error never carries tailcat's output, so it is safe to log.
    yield* Effect.logWarning("tailcat stopped; restarting", {
      reason: failure._tag,
      ...(failure._tag === "TailcatRunError" && failure.exitCode !== undefined
        ? { exitCode: failure.exitCode }
        : {}),
    });
    if (Duration.isGreaterThanOrEqualTo(ranFor, HEALTHY_RUN)) delay = firstDelay;
    yield* Effect.sleep(delay);
    delay = Duration.min(Duration.times(delay, 2), MAX_RESTART_DELAY);
  }
});

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const paths = tailcatPaths(path, config.stateDir);
  // A server that crashed while tailcat ran leaves its address behind.
  yield* removeAddress(paths).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));
  const state = yield* SubscriptionRef.make<Option.Option<ServerTailcatStatus>>(
    config.tailcatEnabled === true ? Option.some({ state: "starting" }) : Option.none(),
  );
  if (config.tailcatEnabled === true) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    yield* forkParked(
      Effect.gen(function* () {
        const address = (yield* HttpServer.HttpServer).address;
        if (typeof address === "string" || !("port" in address)) return;
        return yield* runTailcatServe({
          binary: config.tailcatPath ?? DEFAULT_BINARY,
          paths,
          target: { host: loopbackUrlHostForAddress(address), port: address.port },
          setStatus: (status) => SubscriptionRef.set(state, Option.some(status)),
        });
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      ),
    );
  }
  return Tailcat.of({
    status: SubscriptionRef.get(state),
    changes: SubscriptionRef.changes(state),
  });
});

export const layer = Layer.effect(Tailcat, make);

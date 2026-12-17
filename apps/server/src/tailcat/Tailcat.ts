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
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "@weave/shared/HostProcess";

import * as ServerConfig from "../config.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TailcatListener from "./TailcatListener.ts";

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

/**
 * Deletes this home's tailcat key, so the next tailcat start makes a new one with a new address and
 * the old address stops reaching the server. Call it while tailcat is stopped.
 */
export const forgetTailcatKey = Effect.fn("Tailcat.forgetTailcatKey")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const paths = tailcatPaths(path, stateDir);
  yield* fs.remove(paths.keyPath, { force: true });
  yield* fs.remove(paths.addressPath, { force: true });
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

const SavedTailcatSetting = Schema.fromJsonString(
  Schema.Struct({ tailcatEnabled: Schema.optionalKey(Schema.Boolean) }),
);
const decodeSavedTailcatSetting = Schema.decodeUnknownOption(SavedTailcatSetting);

/**
 * Whether this home's saved settings turn tailcat on, read without the settings service or its
 * database, so `weavewing status` stays cheap. An unreadable file reads as off.
 */
export const readSavedTailcatSetting = Effect.fn("Tailcat.readSavedTailcatSetting")(function* (
  settingsPath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const raw = yield* fs.readFileString(settingsPath).pipe(Effect.orElseSucceed(() => ""));
  return decodeSavedTailcatSetting(raw).pipe(
    Option.flatMap((settings) => Option.fromUndefinedOr(settings.tailcatEnabled)),
    Option.getOrElse(() => false),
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

/** The executable name tailcat ships under on this platform. */
export const tailcatExecutableName = (platform: NodeJS.Platform) =>
  platform === "win32" ? "tailcat.exe" : "tailcat";

/**
 * The tailcat to run: an explicit path (WEAVE_TAILCAT_PATH, or the desktop app's bundled copy),
 * then the copy bundled beside this server, then `tailcat` on PATH, which only a development or
 * unpackaged run reaches because every release bundles one.
 */
export const resolveTailcatBinary = Effect.fn("Tailcat.resolveTailcatBinary")(function* (
  explicit: string | undefined,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const name = tailcatExecutableName(yield* HostProcess.Platform);
  const override = (yield* HostProcess.Environment).WEAVE_TAILCAT_PATH?.trim();
  if (override) return override;
  if (explicit !== undefined) return explicit;
  for (const candidate of [
    path.resolve(import.meta.dirname, "tailcat", name),
    path.resolve(import.meta.dirname, "../tailcat", name),
  ]) {
    if (yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
      return candidate;
    }
  }
  return DEFAULT_BINARY;
});

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const settings = yield* ServerSettings.ServerSettingsService;
  const listener = yield* TailcatListener.TailcatListener;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const paths = tailcatPaths(path, config.stateDir);
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
  // A server that crashed while tailcat ran leaves its address behind.
  yield* provide(removeAddress(paths));
  const state = yield* SubscriptionRef.make<Option.Option<ServerTailcatStatus>>(Option.none());
  const setStatus = (status: ServerTailcatStatus) =>
    SubscriptionRef.set(state, Option.some(status));
  const binary = yield* provide(resolveTailcatBinary(config.tailcatPath));

  // Turning the setting off interrupts the run, which stops tailcat and removes its address.
  const follow = (enabled: boolean) =>
    !enabled
      ? SubscriptionRef.set(state, Option.none())
      : !ManagedLimits.allowsRemoteClients(policy)
        ? setStatus({ state: "disallowed" })
        : listener.port.pipe(
            Effect.flatMap((port) =>
              runTailcatServe({
                binary,
                paths,
                target: { host: "127.0.0.1", port },
                setStatus,
              }),
            ),
            Effect.catchTags({
              TailcatListenerError: (error) =>
                Effect.logWarning("tailcat listener did not start", { reason: error.reason }).pipe(
                  Effect.andThen(setStatus({ state: "failed" })),
                ),
            }),
            provide,
          );

  const enabled = Stream.unwrap(
    Effect.gen(function* () {
      const changes = yield* settings.subscribeChanges;
      const current = yield* settings.getSettings.pipe(
        Effect.map((value) => value.tailcatEnabled),
        Effect.orElseSucceed(() => false),
      );
      return Stream.concat(
        Stream.succeed(current),
        Stream.map(changes, (value) => value.tailcatEnabled),
      );
    }),
  );
  yield* forkParked(
    enabled.pipe(
      Stream.changes,
      Stream.switchMap((on) => Stream.fromEffect(follow(on))),
      Stream.runDrain,
      Effect.catchCause((cause) =>
        Effect.logWarning("tailcat stopped following its setting", { cause }),
      ),
    ),
  );
  return Tailcat.of({
    status: SubscriptionRef.get(state),
    changes: SubscriptionRef.changes(state),
  });
});

export const layer = Layer.effect(Tailcat, make);

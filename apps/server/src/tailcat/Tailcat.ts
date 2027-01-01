import {
  type SharedServerSettings as SavedServerSettings,
  type ServerTailcatStatus,
  TAILCAT_SERVED_PORT,
  TAILCAT_ADDRESS_PATTERN,
  TailcatAddress,
} from "@weave/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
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
// A missing binary is looked for again this often, so an install shows up without a long wait.
const NOT_INSTALLED_RETRY_DELAY = Duration.seconds(3);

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

const ServeOutput = Schema.fromJsonString(Schema.Struct({ listenAddr: TailcatAddress }));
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
  /** The running address, readable by `weavewing connect`, present only while tailcat runs. */
  readonly addressPath: string;
  /** The key generation whose key the server last made, so a CLI can see a rotation finish. */
  readonly rotationPath: string;
}

export const tailcatPaths = (path: Path.Path, stateDir: string): TailcatPaths => ({
  keyPath: path.join(stateDir, "tailcat", "server.private.json"),
  addressPath: path.join(stateDir, "tailcat", "address"),
  rotationPath: path.join(stateDir, "tailcat", "rotation"),
});

/** The key generation the server last applied; 0 before any rotation. */
export const readAppliedKeyGeneration = Effect.fn("Tailcat.readAppliedKeyGeneration")(function* (
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const raw = yield* fs
    .readFileString(tailcatPaths(path, stateDir).rotationPath)
    .pipe(Effect.orElseSucceed(() => "0"));
  const generation = Number.parseInt(raw.trim(), 10);
  return Number.isInteger(generation) && generation >= 0 ? generation : 0;
});

/**
 * Makes the key match the saved generation: a generation the server has not applied yet deletes
 * the key, so the next start makes a new one with a new address. Run it only while tailcat is
 * stopped, so the old address is already gone when it is recorded as replaced.
 */
const applyKeyGeneration = Effect.fn("Tailcat.applyKeyGeneration")(function* (
  stateDir: string,
  generation: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const paths = tailcatPaths(path, stateDir);
  if ((yield* readAppliedKeyGeneration(stateDir)) === generation) return;
  yield* fs.remove(paths.keyPath, { force: true });
  yield* fs.makeDirectory(path.dirname(paths.rotationPath), { recursive: true, mode: 0o700 });
  yield* fs.writeFileString(paths.rotationPath, `${generation}\n`);
});

/** The address `weavewing connect` puts in a pairing link, while this home's server runs tailcat. */
export const readRunningTailcatAddress = Effect.fn("Tailcat.readRunningTailcatAddress")(function* (
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs.readFileString(tailcatPaths(path, stateDir).addressPath).pipe(
    Effect.map((value) =>
      Option.some(value.trim()).pipe(Option.filter((v) => TAILCAT_ADDRESS_PATTERN.test(v))),
    ),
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
  readonly notInstalledRetryDelay?: Duration.Input;
}

// A tailcat that ignores SIGTERM must not keep an old address alive or block a restart.
const spawnOptions = {
  detached: false,
  shell: false,
  stdin: "ignore",
  forceKillAfter: Duration.seconds(5),
} as const;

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
  yield* ensureKey(options);
  // Registered before the spawn, so it runs after the child is killed and has exited.
  yield* Effect.addFinalizer(() => removeAddress(options.paths));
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
  const notInstalledDelay = Duration.fromInputUnsafe(
    options.notInstalledRetryDelay ?? NOT_INSTALLED_RETRY_DELAY,
  );
  let delay = firstDelay;
  let missing = false;
  while (true) {
    const startedAt = yield* Clock.currentTimeMillis;
    // While the binary is missing the status stays "not-installed" between looks.
    if (!missing) yield* options.setStatus({ state: "starting" });
    const failure = yield* Effect.flip(serveOnce(options));
    const ranFor = Duration.millis((yield* Clock.currentTimeMillis) - startedAt);
    if (failure._tag === "TailcatNotInstalledError") {
      // Looking for the binary is cheap, so it is retried at a steady short interval rather than
      // backing off, and logged once rather than on every look.
      if (!missing) {
        yield* options.setStatus({ state: "not-installed" });
        yield* Effect.logWarning("tailcat is not installed; checking again until it is");
      }
      missing = true;
      delay = firstDelay;
      yield* Effect.sleep(notInstalledDelay);
      continue;
    }
    missing = false;
    yield* options.setStatus({ state: "failed" });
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
const tailcatExecutableName = (platform: NodeJS.Platform) =>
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

  const run = (generation: number) =>
    applyKeyGeneration(config.stateDir, generation).pipe(
      Effect.andThen(listener.port),
      Effect.flatMap((port) =>
        runTailcatServe({ binary, paths, target: { host: "127.0.0.1", port }, setStatus }),
      ),
      Effect.catchTags({
        TailcatListenerError: (error) =>
          Effect.logWarning("tailcat listener did not start", { reason: error.reason }).pipe(
            Effect.andThen(setStatus({ state: "failed" })),
          ),
      }),
      Effect.catchCause((cause) =>
        Effect.logWarning("tailcat could not apply its key", { cause }).pipe(
          Effect.andThen(setStatus({ state: "failed" })),
        ),
      ),
      provide,
    );

  const desired = Stream.unwrap(
    Effect.gen(function* () {
      const changes = yield* settings.subscribeChanges;
      const current = yield* settings.getSettings.pipe(Effect.option);
      const read = (value: SavedServerSettings) => ({
        enabled: value.tailcatEnabled,
        generation: value.tailcatKeyGeneration,
      });
      return Stream.concat(
        Stream.succeed(
          Option.match(current, {
            onNone: () => ({ enabled: false, generation: 0 }),
            onSome: read,
          }),
        ),
        Stream.map(changes, read),
      );
    }),
  );
  const scope = yield* Effect.scope;
  let running: Fiber.Fiber<unknown> | undefined;
  // Each change waits for the previous tailcat to be killed and to exit before anything else, so a
  // rotation never deletes a key, or records it replaced, while its address still works.
  const follow = Effect.fnUntraced(function* (next: {
    readonly enabled: boolean;
    readonly generation: number;
  }) {
    if (running !== undefined) yield* Fiber.interrupt(running);
    running = undefined;
    if (!next.enabled) return yield* SubscriptionRef.set(state, Option.none());
    if (!ManagedLimits.allowsTailcat(policy)) {
      return yield* setStatus({ state: "disallowed" });
    }
    running = yield* run(next.generation).pipe(Effect.forkIn(scope));
  });
  yield* forkParked(
    desired.pipe(
      Stream.changesWith((a, b) => a.enabled === b.enabled && a.generation === b.generation),
      Stream.runForEach(follow),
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

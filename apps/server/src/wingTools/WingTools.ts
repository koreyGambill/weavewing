import {
  DEFAULT_SERVER_SETTINGS,
  type WingToolInstall,
  WingToolLifecycleError,
  type WingToolsStatus,
} from "@weave/contracts";
import { resolveCommandPaths } from "@weave/shared/shell";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { makeManagedBitwing, ManagedBitwingError } from "./ManagedBitwing.ts";

const decodeVersion = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      installed: Schema.optional(Schema.String),
      vcs_revision: Schema.optional(Schema.String),
    }),
  ),
);

interface Detection {
  readonly executable: string | null;
  readonly version?: string;
  /** The copy is one Weavewing installed, used only when the user has none on PATH. */
  readonly managed: boolean;
}

const lifecycleError = (error: ManagedBitwingError) =>
  new WingToolLifecycleError({ reason: error.reason, message: error.message });

/** Detects the wing tool CLIs on this server and applies the user's on and off settings. */
export class WingTools extends Context.Service<
  WingTools,
  {
    /** The Bitwing CLI last detected on this server's PATH, or null when it is turned off or missing. */
    readonly bitwingExecutable: Effect.Effect<string | null>;
    /** The current status, then a new one after every detection and every on or off change. */
    readonly status: Stream.Stream<WingToolsStatus>;
    /** Looks for the CLIs again, for example after the user installs one. Concurrent calls share one probe. */
    readonly refresh: Effect.Effect<void>;
    /** Builds Weavewing's own Bitwing when none is found; a no-op when any Bitwing is present. */
    readonly installBitwing: Effect.Effect<void, WingToolLifecycleError>;
    /** Removes Weavewing's own Bitwing, only while Bitwing is off; the user's copy is never touched. */
    readonly removeBitwing: Effect.Effect<void, WingToolLifecycleError>;
  }
>()("weave/wingTools/WingTools") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettingsService;
  const processes = yield* ProcessRunner.ProcessRunner;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const detection = yield* SubscriptionRef.make(Option.none<Detection>());
  const probing = yield* Semaphore.make(1);
  const config = yield* ServerConfig.ServerConfig;
  const managed = yield* makeManagedBitwing({
    directory: (yield* Path.Path).join(config.baseDir, "tools", "bitwing"),
  });
  const activity = yield* SubscriptionRef.make<WingToolInstall | null>(null);

  // An unreadable settings file keeps the default, which is on, as before these settings existed.
  const bitwingEnabled = settings.getSettings.pipe(
    Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
    Effect.map((current) => current.wingTools.bitwing.enabled),
  );

  const detect = Effect.fn("WingTools.detect")(function* (): Effect.fn.Return<Detection> {
    // Uncached, so a CLI installed since the last probe is found.
    const [executable] = yield* resolveCommandPaths("bitwing", { until: () => true }).pipe(
      Effect.provideContext(context),
    );
    const onPath = executable ?? null;
    // The user's own copy always wins; Weavewing's copy is used only when PATH has none.
    const chosen = onPath ?? (yield* managed.executable);
    if (chosen === null) return { executable: null, managed: false };
    const result = yield* processes
      .run({
        command: chosen,
        args: ["version", "-o", "json"],
        timeout: "5 seconds",
        maxOutputBytes: 64 * 1024,
      })
      .pipe(Effect.option);
    const reported =
      Option.isSome(result) && result.value.code === 0
        ? decodeVersion(result.value.stdout)
        : Option.none();
    // Source builds report "(devel)" and identify themselves by revision instead.
    const version = Option.flatMap(reported, ({ installed, vcs_revision }) =>
      Option.fromNullishOr(
        installed && installed !== "(devel)" ? installed : vcs_revision?.slice(0, 12),
      ),
    );
    const found = { executable: chosen, managed: onPath === null };
    return Option.isSome(version) ? { ...found, version: version.value } : found;
  });

  const refresh = probing
    .withPermitsIfAvailable(1)(
      // Bounded by the probe's own timeout, and other callers wait on its result.
      Effect.uninterruptible(
        detect().pipe(
          Effect.flatMap((found) => SubscriptionRef.set(detection, Option.some(found))),
        ),
      ),
    )
    .pipe(
      // A caller that arrives mid-probe waits for that probe instead of starting another.
      Effect.flatMap((ran) =>
        Option.isSome(ran) ? Effect.void : probing.withPermits(1)(Effect.void),
      ),
      Effect.withSpan("WingTools.refresh"),
    );

  const current: Effect.Effect<Detection> = Effect.gen(function* () {
    const known = yield* SubscriptionRef.get(detection);
    if (Option.isSome(known)) return known.value;
    yield* refresh;
    return yield* current;
  });

  const bitwingExecutable = Effect.gen(function* () {
    if (!(yield* bitwingEnabled)) return null;
    return (yield* current).executable;
  }).pipe(Effect.withSpan("WingTools.bitwingExecutable"));

  const toStatus = ([enabled, found, doing]: readonly [
    boolean,
    Detection,
    WingToolInstall | null,
  ]): WingToolsStatus => ({
    bitwing:
      found.executable === null
        ? { state: "missing", install: doing ?? { state: "available" } }
        : {
            state: enabled ? "on" : "off",
            ...(found.version === undefined ? {} : { version: found.version }),
            ...(found.managed ? { managed: true } : {}),
            ...(doing === null ? {} : { install: doing }),
          },
  });

  const status = Stream.unwrap(
    Effect.gen(function* () {
      const changes = yield* settings.subscribeChanges;
      const enabled = yield* bitwingEnabled;
      yield* current;
      const switches = Stream.concat(
        Stream.make(enabled),
        changes.pipe(Stream.map((next) => next.wingTools.bitwing.enabled)),
      ).pipe(Stream.changes);
      const detections = SubscriptionRef.changes(detection).pipe(
        Stream.filter(Option.isSome),
        Stream.map((found) => found.value),
      );
      return Stream.zipLatestAll(switches, detections, SubscriptionRef.changes(activity)).pipe(
        Stream.map(toStatus),
      );
    }),
  );

  // Progress shows while the change runs; a failure stays visible until the next attempt.
  const track = (
    doing: WingToolInstall["state"],
    change: Effect.Effect<void, ManagedBitwingError>,
  ) =>
    SubscriptionRef.modify(activity, (now) =>
      (now?.state === "installing" || now?.state === "removing") && now.state !== doing
        ? [false, now]
        : [true, { state: doing }],
    ).pipe(
      Effect.flatMap((admitted) =>
        admitted ? change : Effect.fail(new ManagedBitwingError({ reason: "busy" })),
      ),
      // Detect the new copy before clearing progress, so status never shows it gone.
      Effect.andThen(refresh),
      Effect.andThen(SubscriptionRef.set(activity, null)),
      // A refused request leaves the running change's progress alone.
      Effect.tapError((error) =>
        error.reason === "busy"
          ? Effect.void
          : SubscriptionRef.set(activity, { state: "failed", reason: error.reason }),
      ),
      Effect.onInterrupt(() => SubscriptionRef.set(activity, null)),
      Effect.mapError(lifecycleError),
    );

  const installBitwing = Effect.gen(function* () {
    if ((yield* current).executable !== null) return;
    yield* track("installing", managed.install);
  }).pipe(Effect.withSpan("WingTools.installBitwing"));

  const removeBitwing = Effect.gen(function* () {
    const found = yield* current;
    if (found.executable === null) return;
    const refuse = (reason: "not-managed" | "still-on") =>
      Effect.fail(lifecycleError(new ManagedBitwingError({ reason })));
    if (!found.managed) return yield* refuse("not-managed");
    if (yield* bitwingEnabled) return yield* refuse("still-on");
    yield* track("removing", managed.remove);
  }).pipe(Effect.withSpan("WingTools.removeBitwing"));

  return WingTools.of({ bitwingExecutable, status, refresh, installBitwing, removeBitwing });
});

export const layer = Layer.effect(WingTools, make);

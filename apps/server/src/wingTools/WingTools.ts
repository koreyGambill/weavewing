import {
  DEFAULT_SERVER_SETTINGS,
  type WingToolInstall,
  type WingToolLedger,
  WingToolLifecycleError,
  type WingToolsStatus,
} from "@weave/contracts";
import { resolveCommandPaths } from "@weave/shared/shell";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { makeBitwingLedger } from "./BitwingLedger.ts";
import { makeManagedBitwing, ManagedBitwingError, PINNED_BITWING } from "./ManagedBitwing.ts";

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
  /** The copy in use is one Weavewing installed, used only when the user has none on PATH. */
  readonly managed: boolean;
  /** Whether Weavewing's own copy exists, whether or not it is the one in use. */
  readonly own: "absent" | "owned" | "unknown";
  /** While Weavewing's own copy is in use: which ledger it would open, and whether it may. */
  readonly ledger?: WingToolLedger;
}

interface Role {
  readonly lead: boolean;
  readonly done: Deferred.Deferred<void, ManagedBitwingError>;
}

interface Operation {
  /** Approving holds the same slot, so it can never interleave with an install or removal. */
  readonly kind: "installing" | "removing" | "approving";
  readonly done: Deferred.Deferred<void, ManagedBitwingError>;
}

const lifecycleError = (error: ManagedBitwingError) =>
  new WingToolLifecycleError({ reason: error.reason, message: error.message });

/** How to run Bitwing: the executable, and settings its environment must carry. */
export interface BitwingInvocation {
  readonly command: string;
  /** Empty for the user's own copy, which runs as it always has. */
  readonly env: Readonly<Record<string, string>>;
}

/** Detects the wing tool CLIs on this server and applies the user's on and off settings. */
export class WingTools extends Context.Service<
  WingTools,
  {
    /**
     * How to run Bitwing, or null when it is off, missing, or Weavewing's own copy may not open
     * the ledger. Run it with `env` added to the server's environment.
     */
    readonly bitwingInvocation: Effect.Effect<BitwingInvocation | null>;
    /** The current status, then a new one after every detection and every on or off change. */
    readonly status: Stream.Stream<WingToolsStatus>;
    /** Looks for the CLIs again, for example after the user installs one. Concurrent calls share one probe. */
    readonly refresh: Effect.Effect<void>;
    /** Builds Weavewing's own Bitwing when none is found; a no-op when any Bitwing is present. */
    readonly installBitwing: Effect.Effect<void, WingToolLifecycleError>;
    /**
     * Removes Weavewing's own Bitwing when it can prove it installed it, unless that copy is the one
     * in use and Bitwing is on. The user's copy is never touched.
     */
    readonly removeBitwing: Effect.Effect<void, WingToolLifecycleError>;
    /**
     * Lets Weavewing's own copy open the ledger and build named by `key`, which the status showed.
     * Installing never implies it; a changed ledger or build needs a new approval.
     */
    readonly approveBitwingLedger: (key: string) => Effect.Effect<void, WingToolLifecycleError>;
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
  const ledger = yield* makeBitwingLedger({
    approvalPath: (yield* Path.Path).join(config.stateDir, "wing-tools", "bitwing-ledger.json"),
    home: (yield* Path.Path).join(config.baseDir, "tools", "bitwing-home"),
  });
  const activity = yield* SubscriptionRef.make<WingToolInstall | null>(null);
  const running = yield* Ref.make<Operation | null>(null);
  // Installs and removals belong to the server, so a caller leaving does not cancel them.
  const scope = yield* Effect.scope;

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
    const owned = yield* managed.ownership;
    // The user's own copy always wins; Weavewing's copy is used only when PATH has none.
    const chosen = onPath ?? (owned.kind === "owned" ? owned.executable : null);
    if (chosen === null) return { executable: null, managed: false, own: owned.kind };
    if (onPath === null) {
      // Weavewing's own copy is never run just to look: even reporting its version can touch the
      // user's Bitwing files, so status names the pinned build instead.
      const gate = yield* ledger.inspect();
      return {
        executable: chosen,
        managed: true,
        own: owned.kind,
        version: PINNED_BITWING.version,
        ledger:
          gate.kind === "blocked"
            ? { state: "blocked" }
            : !gate.exists
              ? { state: "missing", location: gate.location, exists: false, key: gate.key }
              : {
                  state: gate.approved ? "approved" : "needs-approval",
                  location: gate.location,
                  exists: true,
                  key: gate.key,
                },
      };
    }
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
    const found = { executable: chosen, managed: false, own: owned.kind };
    return Option.isSome(version) ? { ...found, version: version.value } : found;
  });

  const refresh = probing
    .withPermitsIfAvailable(1)(
      // Bounded by the probe's own timeout, and other callers wait on its result.
      Effect.uninterruptible(
        detect().pipe(
          // A new look supersedes an old failure, cleared first so it never shows beside the
          // result; a change still running keeps its progress.
          Effect.tap(() =>
            SubscriptionRef.update(activity, (now) => (now?.state === "failed" ? null : now)),
          ),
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

  // Checked live before every run, not from the last look: a ledger that moved, vanished or a
  // build that changed since the approval keeps Weavewing's copy from running.
  const bitwingInvocation = Effect.gen(function* () {
    if (!(yield* bitwingEnabled)) return null;
    const found = yield* current;
    if (found.executable === null) return null;
    if (!found.managed) return { command: found.executable, env: {} };
    const gate = yield* ledger.inspect();
    if (gate.kind !== "ready" || !gate.approved || !gate.exists) return null;
    return { command: found.executable, env: ledger.environment(gate) };
  }).pipe(Effect.withSpan("WingTools.bitwingInvocation"));

  const toStatus = ([enabled, found, doing]: readonly [
    boolean,
    Detection,
    WingToolInstall | null,
  ]): WingToolsStatus => ({
    bitwing:
      found.executable === null
        ? {
            state: "missing",
            install:
              doing ??
              (found.own === "unknown"
                ? { state: "failed", reason: "not-owned" }
                : { state: "available" }),
          }
        : {
            state: enabled ? "on" : "off",
            ...(found.version === undefined ? {} : { version: found.version }),
            ...(found.managed
              ? { managed: "in-use" as const }
              : found.own === "owned"
                ? { managed: "unused" as const }
                : {}),
            ...(doing === null ? {} : { install: doing }),
            ...(found.ledger === undefined ? {} : { ledger: found.ledger }),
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

  /**
   * Runs one install or removal at a time in the server's scope. A request of the same kind joins
   * the one running and shares its outcome; the opposite kind is refused. Only the running change
   * moves progress, and a failure stays visible until the next look or attempt.
   */
  const run = Effect.fn("WingTools.run")(function* (
    kind: Operation["kind"],
    change: Effect.Effect<void, ManagedBitwingError>,
  ) {
    const fresh = Deferred.makeUnsafe<void, ManagedBitwingError>();
    // Claiming and starting happen together: a caller interrupted in between would otherwise
    // leave a claim that no operation ever completes.
    const role = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const claimed = yield* Ref.modify(
          running,
          (now): readonly [Role | null, Operation | null] =>
            now === null
              ? [
                  { lead: true, done: fresh },
                  { kind, done: fresh },
                ]
              : now.kind === kind && kind !== "approving"
                ? [{ lead: false, done: now.done }, now]
                : [null, now],
        );
        if (claimed?.lead) {
          if (kind !== "approving") yield* SubscriptionRef.set(activity, { state: kind });
          yield* change.pipe(
            // Detect the result before clearing progress, so status never shows it gone.
            Effect.andThen(refresh),
            Effect.andThen(SubscriptionRef.set(activity, null)),
            Effect.tapError((error) =>
              SubscriptionRef.set(activity, { state: "failed", reason: error.reason }),
            ),
            Effect.onInterrupt(() => SubscriptionRef.set(activity, null)),
            Effect.onExit((exit) =>
              Ref.set(running, null).pipe(Effect.andThen(Deferred.done(claimed.done, exit))),
            ),
            Effect.interruptible,
            Effect.forkIn(scope),
          );
        }
        return claimed;
      }),
    );
    if (role === null) return yield* new ManagedBitwingError({ reason: "busy" });
    return yield* Deferred.await(role.done);
  });

  const saving = <A>(what: string, effect: Effect.Effect<A, PlatformError.PlatformError>) =>
    effect.pipe(
      Effect.catchTags({
        PlatformError: (error) =>
          Effect.logWarning(what, { cause: error.message }).pipe(
            Effect.andThen(new ManagedBitwingError({ reason: "build-failed" })),
          ),
      }),
    );

  /** Creates the missing ledger a person asked for, in one run; it records nothing itself. */
  const createLedger = Effect.fn("WingTools.createLedger")(function* (
    command: string,
    gate: { readonly path: string },
  ) {
    yield* saving("Weavewing's Bitwing home could not be prepared", ledger.prepareHome);
    const created = yield* processes
      .run({
        command,
        args: ["ticket", "list", "-o", "json"],
        env: ledger.environment(gate),
        timeout: "30 seconds",
        maxOutputBytes: 1024 * 1024,
      })
      .pipe(Effect.option);
    const after = yield* ledger.inspect();
    if (
      Option.isNone(created) ||
      created.value.code !== 0 ||
      after.kind !== "ready" ||
      !after.exists ||
      after.path !== gate.path
    ) {
      yield* Effect.logWarning("Weavewing's Bitwing could not create the ledger", {
        stderr: Option.match(created, { onNone: () => "", onSome: (r) => r.stderr.slice(-2000) }),
      });
      return yield* new ManagedBitwingError({ reason: "ledger-create-failed" });
    }
    return after;
  });

  const approveBitwingLedger = Effect.fn("WingTools.approveBitwingLedger")(function* (key: string) {
    // An approval belongs to Weavewing's copy in use; with none there is nothing to allow.
    yield* refresh;
    const found = yield* current;
    if (found.executable === null || !found.managed) {
      return yield* new ManagedBitwingError({ reason: "not-managed" });
    }
    const command = found.executable;
    yield* run(
      "approving",
      Effect.gen(function* () {
        // Checked again inside the slot no install or removal can share.
        const gate = yield* ledger.inspect();
        if (gate.kind === "blocked")
          return yield* new ManagedBitwingError({ reason: "ledger-unknown" });
        // The key names the file, the build and whether a ledger was there when the person
        // looked; anything else changed underneath them.
        if (gate.key !== key) return yield* new ManagedBitwingError({ reason: "ledger-changed" });
        // The approval is written only once the ledger it names exists, so an interrupted or
        // failed creation leaves nothing allowed.
        const ready = gate.exists ? gate : yield* createLedger(command, gate);
        yield* saving("The Bitwing ledger approval could not be saved", ledger.approve(ready));
      }),
    );
  }, Effect.mapError(lifecycleError));

  const refuse = (reason: "not-owned" | "still-on") =>
    Effect.fail(new ManagedBitwingError({ reason }));

  const installBitwing = Effect.gen(function* () {
    // Look again first: a Bitwing installed since the last look means there is nothing to build.
    yield* refresh;
    if ((yield* current).executable !== null) return;
    yield* run("installing", managed.install);
  }).pipe(Effect.mapError(lifecycleError), Effect.withSpan("WingTools.installBitwing"));

  const removeBitwing = Effect.gen(function* () {
    yield* refresh;
    const own = (yield* current).own;
    if (own === "absent") return;
    if (own === "unknown") return yield* refuse("not-owned");
    yield* run(
      "removing",
      Effect.gen(function* () {
        // Checked again inside the change, so a switch turned on meanwhile still stops it.
        if ((yield* current).managed && (yield* bitwingEnabled)) return yield* refuse("still-on");
        yield* managed.remove;
        // A copy installed later must ask again before it opens the ledger.
        yield* ledger.revoke;
      }),
    );
  }).pipe(Effect.mapError(lifecycleError), Effect.withSpan("WingTools.removeBitwing"));

  return WingTools.of({
    bitwingInvocation,
    status,
    refresh,
    installBitwing,
    removeBitwing,
    approveBitwingLedger,
  });
});

export const layer = Layer.effect(WingTools, make);

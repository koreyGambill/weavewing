import { fetchRemoteEnvironmentDescriptor } from "@weave/client-runtime/environment";
import { EnvironmentId, type DesktopEnvironmentBootstrap } from "@weave/contracts";
import { CLI_INSTALL_GUIDE_URL } from "@weave/shared/releaseIdentity";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";

import * as NetService from "@weave/shared/Net";

import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as DesktopBackendConfiguration from "../backend/DesktopBackendConfiguration.ts";
import type * as DesktopBackendManager from "../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWslEnvironment from "./DesktopWslEnvironment.ts";
import { APP_BASE_NAME } from "../app/DesktopBranding.ts";

export const WSL_INSTANCE_ID_PREFIX = "wsl:";
const WSL_DEFAULT_DISTRO_ID = `${WSL_INSTANCE_ID_PREFIX}default`;
const MAX_TCP_PORT = 65_535;
const PREFERRED_PORT_ATTEMPTS = 120;
const PREFERRED_PORT_RETRY = Duration.millis(500);

export class DesktopWslBackend extends Context.Service<
  DesktopWslBackend,
  {
    readonly reconcile: Effect.Effect<void>;
    readonly retry: Effect.Effect<void>;
    readonly lastPreflightError: Effect.Effect<Option.Option<string>>;
    /** The backend these settings start, before it is in the pool. Only one known from an earlier start. */
    readonly announced: Effect.Effect<Option.Option<DesktopEnvironmentBootstrap>>;
  }
>()("@weave/desktop/wsl/DesktopWslBackend") {}

const { logInfo: logWslBackendInfo, logWarning: logWslBackendWarning } =
  DesktopObservability.makeComponentLogger("desktop-wsl-backend");

const resolveTargetInstanceId = (distro: string | null): DesktopBackendPool.BackendInstanceId =>
  DesktopBackendPool.BackendInstanceId(
    distro === null ? WSL_DEFAULT_DISTRO_ID : `${WSL_INSTANCE_ID_PREFIX}${distro}`,
  );

const isWslInstanceId = (id: DesktopBackendPool.BackendInstanceId): boolean =>
  id.startsWith(WSL_INSTANCE_ID_PREFIX);

const buildLabel = (distro: string | null): string =>
  distro === null ? "WSL (default distro)" : `WSL (${distro})`;

// WSL names its distros without regard to case.
const isSameDistro = (left: string, right: string): boolean =>
  left.toLowerCase() === right.toLowerCase();

/** What is known of the distro a reconcile starts. */
interface StartingDistro {
  /** The setting it was started for; null follows the default distro. */
  readonly configured: string | null;
  readonly name: string;
  /** Null when the distro has none yet, undefined until it was asked. */
  readonly environmentId: EnvironmentId | null | undefined;
}

// WSL auto-forwards loopback ports, so only IPv4 loopback availability matters.
const waitForWslPort = Effect.fn("desktop.wslBackend.waitForWslPort")(function* (
  port: number,
  networkingMode: "mirrored" | "nat" | null,
): Effect.fn.Return<boolean, NetService.NetError, NetService.NetService> {
  const net = yield* NetService.NetService;
  // Windows keeps mirrored bind reservations after the listener itself is gone.
  if (networkingMode === "mirrored" && !(yield* net.hasListenerOnHost(port, "127.0.0.1"))) {
    return true;
  }
  // Linked environments store this URL, and a draining predecessor can hold the port for over 10s.
  for (let attempt = 0; attempt < PREFERRED_PORT_ATTEMPTS; attempt += 1) {
    if (yield* net.canListenOnHost(port, "127.0.0.1")) return true;
    yield* Effect.sleep(PREFERRED_PORT_RETRY);
  }
  return false;
});

/** Waits for the saved WSL port, failing with a message that names it when it stays busy. */
export const claimSavedWslPort = Effect.fn("desktop.wslBackend.claimSavedWslPort")(function* (
  port: number,
  networkingMode: "mirrored" | "nat" | null,
  mode: "primary" | "secondary" = "primary",
): Effect.fn.Return<number, NetService.NetError, NetService.NetService> {
  if (yield* waitForWslPort(port, networkingMode)) return port;
  const recovery = mode === "secondary" ? "select Retry WSL backend" : `restart ${APP_BASE_NAME}`;
  return yield* new NetService.NetError({
    message: `Port ${port} is in use, so the WSL environment did not start. Paired devices connect to WSL on this port. Stop whatever is using it, then ${recovery}.`,
  });
});

export const scanForWslPort = Effect.fn("desktop.wslBackend.scanForWslPort")(function* (
  startPort: number,
  networkingMode: "mirrored" | "nat" | null = null,
): Effect.fn.Return<number, NetService.NetError, NetService.NetService> {
  if (yield* waitForWslPort(startPort, networkingMode)) return startPort;
  const net = yield* NetService.NetService;
  for (let port = startPort + 1; port <= MAX_TCP_PORT; port += 1) {
    if (yield* net.canListenOnHost(port, "127.0.0.1")) {
      return port;
    }
  }
  return yield* new NetService.NetError({
    message: `No loopback port available for WSL backend between ${startPort} and ${MAX_TCP_PORT}.`,
  });
});

export const layer = Layer.effect(
  DesktopWslBackend,
  Effect.gen(function* () {
    const pool = yield* DesktopBackendPool.DesktopBackendPool;
    const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
    const serverExposure = yield* DesktopServerExposure.DesktopServerExposure;
    const wslEnvironment = yield* DesktopWslEnvironment.DesktopWslEnvironment;
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const net = yield* NetService.NetService;
    const httpClient = yield* HttpClient.HttpClient;
    // Serialize bootstrap and IPC reconciles so concurrent reads cannot register competing WSL instances.
    const reconcileMutex = yield* Semaphore.make(1);

    const preflightErrorRef = yield* Ref.make(Option.none<string>());
    // Set once a reconcile found that these settings start no second backend, as without WSL installed.
    const startsNoneRef = yield* Ref.make(false);
    const startingRef = yield* Ref.make(Option.none<StartingDistro>());
    const ownershipRefusedRef = yield* Ref.make(
      Option.none<DesktopBackendPool.BackendInstanceId>(),
    );

    const findExistingWslInstance = pool.list.pipe(
      Effect.map((instances) => instances.find((instance) => isWslInstanceId(instance.id))),
      Effect.map(Option.fromNullishOr),
    );

    const stopExisting = (id: DesktopBackendPool.BackendInstanceId) =>
      pool.unregister(id).pipe(
        Effect.catchTags({
          DesktopBackendPoolCannotUnregisterPrimaryError: (cause) =>
            logWslBackendWarning("refusing to unregister primary as wsl instance", {
              id,
              error: cause.message,
            }),
        }),
      );

    /** Read before the server runs, so another distro or a reinstalled one is noticed first. */
    const noticeDistro = (
      configured: string | null,
      config: DesktopBackendManager.DesktopBackendStartConfig,
    ) =>
      config.runningDistro === undefined
        ? Effect.void
        : Ref.set(
            startingRef,
            Option.some({
              configured,
              name: config.runningDistro,
              environmentId:
                config.expectedEnvironmentId !== undefined
                  ? EnvironmentId.make(config.expectedEnvironmentId)
                  : // Only the packaged runtime looks for the identity.
                    config.wslRuntimeId !== undefined
                    ? null
                    : undefined,
            }),
          );

    /** Which distro is the default can change between starts, and costs one call of wsl.exe. */
    const noticeDefaultDistro = wslEnvironment.listDistros.pipe(
      Effect.flatMap((distros) => {
        const name = distros.find(({ isDefault }) => isDefault)?.name;
        return name === undefined
          ? Effect.void
          : Ref.set(startingRef, Option.some({ configured: null, name, environmentId: undefined }));
      }),
    );

    const rememberIdentity = Effect.fn("desktop.wslBackend.rememberIdentity")(
      function* (
        configured: string | null,
        httpBaseUrl: URL,
        config: DesktopBackendManager.DesktopBackendStartConfig,
      ) {
        const name = config.runningDistro;
        if (name === undefined) return;
        // The readiness check has compared an expected identity with the server's own.
        const environmentId =
          config.expectedEnvironmentId === undefined
            ? (yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl: httpBaseUrl.href }).pipe(
                Effect.provideService(HttpClient.HttpClient, httpClient),
              )).environmentId
            : EnvironmentId.make(config.expectedEnvironmentId);
        yield* Ref.set(startingRef, Option.some({ configured, name, environmentId }));
        yield* appSettings.setWslEnvironment({ distro: name, environmentId });
      },
      Effect.catch((error) =>
        logWslBackendWarning("could not remember the WSL environment's identity", {
          error: error.message,
        }),
      ),
    );

    const startNew = Effect.fn("desktop.wslBackend.startNew")(function* (input: {
      readonly distro: string | null;
    }) {
      const primaryConfig = yield* serverExposure.backendConfig;
      const networkingMode = yield* wslEnvironment.getNetworkingMode(input.distro);
      const savedPort = (yield* appSettings.get).wslBackendPort;
      // Paired devices keep the saved URL, so a busy saved port is reported rather than replaced.
      const allocation =
        savedPort === null
          ? scanForWslPort(primaryConfig.port + 1, networkingMode)
          : claimSavedWslPort(savedPort, networkingMode, "secondary");
      const port = yield* allocation.pipe(
        Effect.provideService(NetService.NetService, net),
        Effect.asSome,
        Effect.catch((error) =>
          logWslBackendWarning("could not allocate port for WSL backend", {
            error: error.message,
          }).pipe(
            Effect.andThen(Ref.set(preflightErrorRef, Option.some(error.message))),
            Effect.as(Option.none<number>()),
          ),
        ),
      );

      if (Option.isNone(port)) {
        return;
      }
      const allocatedPort = port.value;

      const targetId = resolveTargetInstanceId(input.distro);
      yield* logWslBackendInfo("registering WSL backend with pool", {
        id: targetId,
        port: allocatedPort,
        distro: input.distro ?? null,
      });

      const instance = yield* pool
        .register({
          id: targetId,
          label: Effect.succeed(buildLabel(input.distro)),
          configResolve: configuration
            .resolveWsl({ port: allocatedPort, distro: input.distro })
            .pipe(Effect.tap((config) => noticeDistro(input.distro, config))),
          onPreflightFailed: (failure) =>
            Ref.set(preflightErrorRef, Option.some(failure.reason)).pipe(Effect.as(false)),
          onStateDirOwned: () =>
            Ref.set(ownershipRefusedRef, Option.some(targetId)).pipe(
              Effect.andThen(
                Ref.set(
                  preflightErrorRef,
                  Option.some(
                    `Another ${APP_BASE_NAME} server is using this distro's Weave home, or an older background service is set up for it. Stop that server or pair with it, or try \`weavewing update\` in the distro. If the older launcher cannot update, run \`weavewing service uninstall\` and optionally reinstall with \`weavewing service install\` from a current CLI in the distro. If \`weavewing\` is missing or outdated, install it from ${CLI_INSTALL_GUIDE_URL}, and pass \`--base-dir\` with the service's Weave home to each command.`,
                  ),
                ),
              ),
            ),
          onReady: (httpBaseUrl, _pid, config) =>
            Ref.set(ownershipRefusedRef, Option.none()).pipe(
              Effect.andThen(Ref.set(preflightErrorRef, Option.none())),
              Effect.andThen(rememberIdentity(input.distro, httpBaseUrl, config)),
            ),
        })
        .pipe(
          Effect.asSome,
          Effect.catch((error) =>
            logWslBackendWarning("WSL backend already registered, skipping start", {
              id: targetId,
              error: error.message,
            }).pipe(Effect.as(Option.none<DesktopBackendPool.DesktopBackendInstance>())),
          ),
        );

      yield* Option.match(instance, {
        onNone: () => Effect.void,
        onSome: (registered) => registered.start,
      });
    });

    const reconcileBody = Effect.fnUntraced(function* (intent: "settings" | "retry") {
      const settings = yield* appSettings.get;
      if (!settings.localEnvironmentEnabled) return;
      const available = yield* wslEnvironment.isAvailable;
      const existing = yield* findExistingWslInstance;
      const existingId = Option.map(existing, (instance) => instance.id);

      // In wsl-only mode WSL is already primary; do not start a second backend on the same distro.
      const shouldRun = settings.wslBackendEnabled && available && !settings.wslOnly;
      yield* Ref.set(startsNoneRef, !shouldRun);
      const targetId = shouldRun
        ? Option.some(resolveTargetInstanceId(settings.wslDistro))
        : Option.none<DesktopBackendPool.BackendInstanceId>();

      if (
        intent === "retry" &&
        (Option.isNone(targetId) ||
          Option.isNone(yield* Ref.get(preflightErrorRef)) ||
          (Option.isSome(existingId) && existingId.value !== targetId.value))
      ) {
        return;
      }
      if (Option.isNone(targetId) && Option.isNone(existingId)) {
        return;
      }
      if (
        Option.isSome(targetId) &&
        Option.isSome(existing) &&
        targetId.value === existing.value.id
      ) {
        const existingInstance = existing.value;
        const snapshot = yield* existingInstance.snapshot;
        const isIdle =
          !snapshot.ready && Option.isNone(snapshot.activePid) && !snapshot.restartScheduled;
        if (isIdle) {
          const refused = yield* Ref.get(ownershipRefusedRef);
          if (intent !== "retry" && Option.isSome(refused) && refused.value === existingInstance.id)
            return;
          yield* logWslBackendInfo("retrying idle WSL backend", { id: existingInstance.id });
          yield* Ref.set(preflightErrorRef, Option.none());
          yield* existingInstance.start;
        }
        return;
      }

      yield* Ref.set(preflightErrorRef, Option.none());
      yield* Ref.set(ownershipRefusedRef, Option.none());

      if (Option.isSome(existingId)) {
        yield* logWslBackendInfo("tearing down WSL backend", { id: existingId.value });
        yield* stopExisting(existingId.value);
      }

      if (Option.isSome(targetId)) {
        yield* Ref.set(startingRef, Option.none());
        // Pre-warm WSL so readiness cannot race its cold start.
        yield* Effect.all(
          [
            wslEnvironment.preWarm(settings.wslDistro),
            settings.wslDistro === null ? noticeDefaultDistro : Effect.void,
          ],
          { concurrency: "unbounded", discard: true },
        );
        yield* startNew({ distro: settings.wslDistro });
      }
    });

    const reconcile = (intent: "settings" | "retry") =>
      reconcileMutex
        .withPermits(1)(reconcileBody(intent))
        .pipe(
          Effect.catchCause((cause) =>
            logWslBackendWarning("reconcile failed", { cause: Cause.pretty(cause) }),
          ),
          Effect.withSpan("desktop.wslBackend.reconcile"),
        );

    return DesktopWslBackend.of({
      reconcile: reconcile("settings"),
      retry: reconcile("retry"),
      lastPreflightError: Ref.get(preflightErrorRef),
      announced: Effect.gen(function* () {
        const settings = yield* appSettings.get;
        if (
          !settings.localEnvironmentEnabled ||
          !settings.wslBackendEnabled ||
          settings.wslOnly ||
          (yield* Ref.get(startsNoneRef)) ||
          Option.isSome(yield* Ref.get(preflightErrorRef))
        ) {
          return Option.none();
        }
        const starting = Option.getOrUndefined(
          Option.filter(
            yield* Ref.get(startingRef),
            ({ configured }) => configured === settings.wslDistro,
          ),
        );
        const name = starting?.name ?? settings.wslDistro;
        const known = settings.wslEnvironment;
        const environmentId =
          starting?.environmentId !== undefined
            ? starting.environmentId
            : name !== null && known !== null && isSameDistro(known.distro, name)
              ? known.environmentId
              : null;
        if (name === null || environmentId === null) return Option.none();
        return Option.some({
          id: resolveTargetInstanceId(settings.wslDistro),
          label: buildLabel(name),
          runningDistro: null,
          httpBaseUrl: null,
          wsBaseUrl: null,
          expectedEnvironmentId: environmentId,
        });
      }),
    });
  }),
);

import { DesktopWslStateSchema, EnvironmentId } from "@weave/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as NetService from "@weave/shared/Net";

import * as DesktopBackendConfiguration from "../backend/DesktopBackendConfiguration.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import type {
  DesktopBackendSnapshot,
  DesktopBackendStartConfig,
} from "../backend/DesktopBackendManager.ts";
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as WslIpc from "../ipc/methods/wsl.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWslEnvironment from "./DesktopWslEnvironment.ts";
import * as DesktopWslBackend from "./DesktopWslBackend.ts";

function makeStubInstance(input: {
  readonly id: DesktopBackendPool.BackendInstanceId;
  readonly label: string;
  readonly snapshot: DesktopBackendSnapshot;
  readonly start?: Effect.Effect<void>;
}): DesktopBackendPool.DesktopBackendInstance {
  return {
    id: input.id,
    label: Effect.succeed(input.label),
    start: input.start ?? Effect.void,
    stop: () => Effect.void,
    currentConfig: Effect.succeed(Option.none<DesktopBackendStartConfig>()),
    snapshot: Effect.succeed(input.snapshot),
    waitForReady: (_timeout: Duration.Duration) => Effect.succeed(false),
  };
}

const idleSnapshot: DesktopBackendSnapshot = {
  desiredRunning: false,
  ready: false,
  activePid: Option.none(),
  restartAttempt: 5,
  restartScheduled: false,
};

const primarySnapshot: DesktopBackendSnapshot = {
  desiredRunning: true,
  ready: true,
  activePid: Option.some(123),
  restartAttempt: 0,
  restartScheduled: false,
};

const wslStartConfig: DesktopBackendStartConfig = {
  executablePath: "wsl.exe",
  args: [],
  entryPath: "/server/bin.mjs",
  cwd: "/server",
  env: {},
  bootstrap: {
    mode: "desktop",
    noBrowser: true,
    port: 41773,
    weaveHome: "/home/user/.weave",
    host: "127.0.0.1",
    desktopBootstrapToken: "token",
    tailscaleServeEnabled: false,
    tailscaleServePort: 443,
  },
  bootstrapDelivery: "fd3",
  extendEnv: true,
  httpBaseUrl: new URL("http://127.0.0.1:41773"),
  captureOutput: false,
  preflightFailure: Option.none(),
  runningDistro: "Ubuntu",
};

const layerServerExposure = Layer.succeed(DesktopServerExposure.DesktopServerExposure, {
  getState: Effect.die("unexpected getState"),
  backendConfig: Effect.succeed({
    port: 3773,
    bindHost: "127.0.0.1",
    httpBaseUrl: new URL("http://127.0.0.1:3773"),
    tailscaleServeEnabled: false,
    tailscaleServePort: 443,
  }),
  configureFromSettings: () => Effect.die("unexpected configureFromSettings"),
  setMode: () => Effect.die("unexpected setMode"),
  setTailscaleServeEnabled: () => Effect.die("unexpected setTailscaleServeEnabled"),
  getAdvertisedEndpoints: Effect.succeed([]),
} satisfies DesktopServerExposure.DesktopServerExposure["Service"]);

const layerBackendConfiguration = Layer.succeed(
  DesktopBackendConfiguration.DesktopBackendConfiguration,
  {
    resolvePrimary: Effect.die("unexpected resolvePrimary"),
    resolvePrimaryLabel: Effect.succeed("Windows"),
    resolveWsl: () => Effect.die("unexpected resolveWsl"),
    currentBootstrapToken: Effect.die("unexpected currentBootstrapToken"),
  } satisfies DesktopBackendConfiguration.DesktopBackendConfiguration["Service"],
);

const layerNet = Layer.succeed(NetService.NetService, {
  canListenOnHost: () => Effect.succeed(true),
  isPortAvailableOnLoopback: () => Effect.succeed(true),
  hasListenerOnHost: () => Effect.succeed(false),
  reserveLoopbackPort: () => Effect.succeed(41773),
  findAvailablePort: (preferred) => Effect.succeed(preferred),
} satisfies NetService.NetService["Service"]);

function layerLauncher(input: {
  readonly settings: DesktopAppSettings.DesktopSettings;
  readonly canListenOnHost: (port: number) => boolean;
  readonly launchedPorts: Array<number>;
  readonly isAvailable?: boolean;
  readonly environmentId?: string;
  readonly registered: Array<DesktopBackendPool.BackendInstanceSpec>;
}) {
  const primary = makeStubInstance({
    id: DesktopBackendPool.PRIMARY_INSTANCE_ID,
    label: "Windows",
    snapshot: primarySnapshot,
  });
  const instances = [primary];
  const layerPool = Layer.succeed(DesktopBackendPool.DesktopBackendPool, {
    get: () => Effect.succeedSome(primary),
    list: Effect.sync(() => [...instances]),
    primary: Effect.succeed(primary),
    register: (spec) =>
      Effect.sync(() => {
        input.registered.push(spec);
        const instance = makeStubInstance({
          id: spec.id,
          label: "WSL",
          snapshot: primarySnapshot,
          start: spec.configResolve.pipe(Effect.orDie, Effect.asVoid),
        });
        instances.push(instance);
        return instance;
      }),
    unregister: () => Effect.die("unexpected backend removal"),
  } satisfies DesktopBackendPool.DesktopBackendPool["Service"]);
  const layerConfiguration = Layer.succeed(
    DesktopBackendConfiguration.DesktopBackendConfiguration,
    {
      resolvePrimary: Effect.die("unexpected resolvePrimary"),
      resolvePrimaryLabel: Effect.succeed("Windows"),
      resolveWsl: ({ port }) =>
        Effect.sync(() => {
          input.launchedPorts.push(port);
          return input.environmentId === undefined
            ? wslStartConfig
            : { ...wslStartConfig, expectedEnvironmentId: input.environmentId };
        }),
      currentBootstrapToken: Effect.die("unexpected currentBootstrapToken"),
    } satisfies DesktopBackendConfiguration.DesktopBackendConfiguration["Service"],
  );
  return DesktopWslBackend.layer.pipe(
    Layer.provideMerge(layerPool),
    Layer.provideMerge(layerConfiguration),
    Layer.provideMerge(layerServerExposure),
    Layer.provideMerge(
      Layer.succeed(NetService.NetService, {
        canListenOnHost: (port) => Effect.sync(() => input.canListenOnHost(port)),
        isPortAvailableOnLoopback: () => Effect.succeed(true),
        hasListenerOnHost: () => Effect.succeed(false),
        reserveLoopbackPort: () => Effect.succeed(41773),
        findAvailablePort: (preferred) => Effect.succeed(preferred),
      } satisfies NetService.NetService["Service"]),
    ),
    Layer.provideMerge(DesktopAppSettings.layerTest(input.settings)),
    Layer.provideMerge(DesktopWslEnvironment.layerTest({ isAvailable: input.isAvailable ?? true })),
  );
}

const launchWslOnce = Effect.gen(function* () {
  const backend = yield* DesktopWslBackend.DesktopWslBackend;
  const reconcile = yield* backend.reconcile.pipe(Effect.forkChild);
  yield* TestClock.adjust("60 seconds");
  yield* Fiber.join(reconcile);
  return {
    preflightError: yield* backend.lastPreflightError,
    settings: yield* (yield* DesktopAppSettings.DesktopAppSettings).get,
  };
});

const wslEnabledSettings: DesktopAppSettings.DesktopSettings = {
  ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
  wslBackendEnabled: true,
  wslDistro: "Ubuntu",
};

describe("DesktopWslBackend", () => {
  it.effect("ignores stale Windows bind reservations on a free mirrored port", () =>
    Effect.gen(function* () {
      assert.equal(yield* DesktopWslBackend.scanForWslPort(3774, "mirrored"), 3774);
    }).pipe(
      Effect.provideService(NetService.NetService, {
        canListenOnHost: () => Effect.die("Windows retains closed mirrored listeners"),
        isPortAvailableOnLoopback: () => Effect.succeed(false),
        hasListenerOnHost: () => Effect.succeed(false),
        reserveLoopbackPort: () => Effect.succeed(41773),
        findAvailablePort: (preferred) => Effect.succeed(preferred),
      }),
    ),
  );

  it.effect("falls back to the NAT scan when the mirrored preferred port has a listener", () =>
    Effect.gen(function* () {
      let checks = 0;
      const pending = yield* DesktopWslBackend.scanForWslPort(3774, "mirrored").pipe(
        Effect.provideService(NetService.NetService, {
          canListenOnHost: (port) =>
            Effect.sync(() => {
              checks += 1;
              return port === 3776;
            }),
          hasListenerOnHost: () => Effect.succeed(true),
          isPortAvailableOnLoopback: () => Effect.succeed(false),
          reserveLoopbackPort: () => Effect.succeed(41773),
          findAvailablePort: (port) => Effect.succeed(port),
        }),
        Effect.forkChild,
      );
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Fiber.join(pending), 3776);
      assert.equal(checks, 122);
    }),
  );

  it.effect("waits for the preferred port so peer links keep a stable URL across restarts", () => {
    let preferredChecks = 0;
    const layerBusyPreferred = Layer.succeed(NetService.NetService, {
      canListenOnHost: (port) => Effect.sync(() => (port === 3774 ? ++preferredChecks > 40 : true)),
      isPortAvailableOnLoopback: () => Effect.succeed(true),
      hasListenerOnHost: () => Effect.succeed(false),
      reserveLoopbackPort: () => Effect.succeed(41773),
      findAvailablePort: (preferred) => Effect.succeed(preferred),
    } satisfies NetService.NetService["Service"]);
    return Effect.gen(function* () {
      const fiber = yield* DesktopWslBackend.scanForWslPort(3774).pipe(Effect.forkChild);
      yield* TestClock.adjust("30 seconds");
      assert.equal(yield* Fiber.join(fiber), 3774);
    }).pipe(Effect.provide(layerBusyPreferred));
  });

  it.effect(
    "announces WSL by the identity of the last start, and then by the one it has now",
    () => {
      const known = { distro: "Ubuntu", environmentId: EnvironmentId.make("environment-before") };
      return Effect.gen(function* () {
        const backend = yield* DesktopWslBackend.DesktopWslBackend;
        assert.deepEqual(
          yield* backend.announced,
          Option.some({
            id: "wsl:Ubuntu",
            label: "WSL (Ubuntu)",
            runningDistro: null,
            httpBaseUrl: null,
            wsBaseUrl: null,
            expectedEnvironmentId: known.environmentId,
          }),
        );

        const { settings } = yield* launchWslOnce;
        assert.equal(settings.wslEnvironment?.environmentId, "environment-now");
        const now = Option.getOrUndefined(yield* backend.announced);
        assert.equal(now?.expectedEnvironmentId, "environment-now");
      }).pipe(
        Effect.provide(
          layerLauncher({
            settings: { ...wslEnabledSettings, wslEnvironment: known },
            canListenOnHost: () => true,
            environmentId: "environment-now",
            launchedPorts: [],
            registered: [],
          }),
        ),
      );
    },
  );

  it.effect.each<readonly [string, Partial<DesktopAppSettings.DesktopSettings>]>([
    ["WSL is switched off", { wslBackendEnabled: false }],
    ["this computer is switched off", { localEnvironmentEnabled: false }],
    ["WSL is the only backend", { wslOnly: true }],
    ["another distro was chosen", { wslDistro: "Debian" }],
    ["it never started", { wslEnvironment: null }],
  ])("announces nothing when %s", ([, change]) =>
    Effect.gen(function* () {
      const backend = yield* DesktopWslBackend.DesktopWslBackend;
      assert.isTrue(Option.isNone(yield* backend.announced));
    }).pipe(
      Effect.provide(
        layerLauncher({
          settings: {
            ...wslEnabledSettings,
            wslEnvironment: { distro: "Ubuntu", environmentId: EnvironmentId.make("known") },
            ...change,
          },
          canListenOnHost: () => true,
          launchedPorts: [],
          registered: [],
        }),
      ),
    ),
  );

  it.effect("stops announcing WSL once it turns out to be missing", () =>
    Effect.gen(function* () {
      const backend = yield* DesktopWslBackend.DesktopWslBackend;
      assert.isTrue(Option.isSome(yield* backend.announced));
      yield* backend.reconcile;
      assert.isTrue(Option.isNone(yield* backend.announced));
    }).pipe(
      Effect.provide(
        layerLauncher({
          settings: {
            ...wslEnabledSettings,
            wslEnvironment: { distro: "Ubuntu", environmentId: EnvironmentId.make("known") },
          },
          canListenOnHost: () => true,
          isAvailable: false,
          launchedPorts: [],
          registered: [],
        }),
      ),
    ),
  );

  it.effect("relaunches WSL on the port it first bound after a lower port frees up", () =>
    Effect.gen(function* () {
      const launchedPorts: Array<number> = [];
      const registered: Array<DesktopBackendPool.BackendInstanceSpec> = [];
      yield* launchWslOnce.pipe(
        Effect.provide(
          layerLauncher({
            settings: wslEnabledSettings,
            canListenOnHost: (port) => port !== 3774,
            launchedPorts,
            registered,
          }),
        ),
      );

      // The pool saves the port once this run is ready.
      const restart = yield* launchWslOnce.pipe(
        Effect.provide(
          layerLauncher({
            settings: { ...wslEnabledSettings, wslBackendPort: 3775 },
            canListenOnHost: () => true,
            launchedPorts,
            registered,
          }),
        ),
      );
      assert.deepEqual(launchedPorts, [3775, 3775]);
      assert.deepEqual(restart.preflightError, Option.none());
    }),
  );

  it.effect("retries the saved WSL port in place and leaves the running backend alone", () => {
    let savedPortBusy = true;
    const launchedPorts: Array<number> = [];
    const registered: Array<DesktopBackendPool.BackendInstanceSpec> = [];
    return Effect.gen(function* () {
      const result = yield* launchWslOnce;
      assert.deepEqual(launchedPorts, []);
      assert.equal(result.settings.wslBackendPort, 3775);
      assert.include(Option.getOrThrow(result.preflightError), "select Retry WSL backend");

      const decodeState = Schema.decodeUnknownEffect(DesktopWslStateSchema);
      const retryBackend = WslIpc.retryWslBackend
        .handler(undefined)
        .pipe(Effect.flatMap(decodeState));
      const retry = yield* retryBackend.pipe(Effect.forkChild);
      yield* TestClock.adjust("60 seconds");
      assert.include((yield* Fiber.join(retry)).preflightError ?? "", "Port 3775 is in use");
      assert.deepEqual(launchedPorts, []);

      savedPortBusy = false;
      const before = yield* WslIpc.getWslState.handler(undefined).pipe(Effect.flatMap(decodeState));
      assert.include(before.preflightError ?? "", "Port 3775 is in use");
      const [recovered, concurrentRetry] = yield* Effect.all([retryBackend, retryBackend], {
        concurrency: "unbounded",
      });
      assert.isNull(recovered.preflightError);
      assert.isNull(concurrentRetry.preflightError);
      assert.deepEqual(launchedPorts, [3775]);
      assert.equal(registered.length, 1);

      yield* retryBackend;
      assert.deepEqual(launchedPorts, [3775]);
      assert.equal(registered.length, 1);
      const settings = yield* DesktopAppSettings.DesktopAppSettings;
      assert.deepEqual(yield* settings.get, result.settings);
    }).pipe(
      Effect.provide(
        layerLauncher({
          settings: { ...wslEnabledSettings, wslBackendPort: 3775 },
          canListenOnHost: (port) => port !== 3775 || !savedPortBusy,
          launchedPorts,
          registered,
        }),
      ),
    );
  });

  it.effect("clears the stored preflight error when a registered WSL backend becomes ready", () => {
    let registeredSpec: DesktopBackendPool.BackendInstanceSpec | undefined;
    let registeredWsl: DesktopBackendPool.DesktopBackendInstance | undefined;
    let startCount = 0;
    const primary = makeStubInstance({
      id: DesktopBackendPool.PRIMARY_INSTANCE_ID,
      label: "Windows",
      snapshot: primarySnapshot,
    });
    const layerPool = Layer.succeed(DesktopBackendPool.DesktopBackendPool, {
      get: (id) =>
        Effect.succeed(
          id === DesktopBackendPool.PRIMARY_INSTANCE_ID
            ? Option.some(primary)
            : Option.none<DesktopBackendPool.DesktopBackendInstance>(),
        ),
      list: Effect.sync(() => (registeredWsl === undefined ? [primary] : [primary, registeredWsl])),
      primary: Effect.succeed(primary),
      register: (spec) =>
        Effect.sync(() => {
          registeredSpec = spec;
          registeredWsl = makeStubInstance({
            id: spec.id,
            label: "WSL",
            snapshot: idleSnapshot,
            start: Effect.sync(() => {
              startCount += 1;
            }),
          });
          return registeredWsl;
        }),
      unregister: () =>
        Effect.sync(() => {
          registeredWsl = undefined;
        }),
    } satisfies DesktopBackendPool.DesktopBackendPool["Service"]);

    return Effect.gen(function* () {
      const backend = yield* DesktopWslBackend.DesktopWslBackend;

      yield* backend.reconcile;
      const spec = registeredSpec;
      assert.isDefined(spec);
      if (spec === undefined) {
        throw new Error("Expected WSL backend registration");
      }
      const recordFailure = spec.onPreflightFailed;
      const recordOwnershipFailure = spec.onStateDirOwned;
      const clearFailure = spec.onReady;
      assert.isDefined(recordFailure);
      assert.isDefined(recordOwnershipFailure);
      assert.isDefined(clearFailure);
      if (
        recordFailure === undefined ||
        recordOwnershipFailure === undefined ||
        clearFailure === undefined
      ) {
        throw new Error("Expected WSL backend callbacks");
      }

      assert.isFalse(yield* recordFailure({ reason: "Node.js not found", fatal: true }));
      assert.deepEqual(yield* backend.lastPreflightError, Option.some("Node.js not found"));

      yield* recordOwnershipFailure();
      const refusal = yield* backend.lastPreflightError;
      assert.include(Option.getOrThrow(refusal), "Another Weavewing server");
      yield* backend.reconcile;
      assert.equal(startCount, 1);
      assert.deepEqual(yield* backend.lastPreflightError, refusal);

      yield* clearFailure(wslStartConfig.httpBaseUrl, 123, wslStartConfig);
      assert.deepEqual(yield* backend.lastPreflightError, Option.none());
      yield* recordOwnershipFailure();
      const settings = yield* DesktopAppSettings.DesktopAppSettings;
      yield* settings.setWslDistro("Debian");
      yield* backend.reconcile;
      assert.equal(startCount, 2);
      assert.deepEqual(yield* backend.lastPreflightError, Option.none());
      const nextSpec = registeredSpec;
      if (nextSpec?.onStateDirOwned === undefined) throw new Error("Expected ownership callback");
      yield* nextSpec.onStateDirOwned();
      yield* settings.setWslBackendEnabled(false);
      yield* backend.reconcile;
      yield* settings.setWslBackendEnabled(true);
      yield* backend.reconcile;
      assert.equal(startCount, 3);
      assert.deepEqual(yield* backend.lastPreflightError, Option.none());
    }).pipe(
      Effect.provide(
        DesktopWslBackend.layer.pipe(
          Layer.provideMerge(layerPool),
          Layer.provideMerge(layerBackendConfiguration),
          Layer.provideMerge(layerServerExposure),
          Layer.provideMerge(layerNet),
          Layer.provideMerge(
            DesktopAppSettings.layerTest({
              ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
              wslBackendEnabled: true,
              wslDistro: "Ubuntu",
              wslOnly: false,
            }),
          ),
          Layer.provideMerge(DesktopWslEnvironment.layerTest({ isAvailable: true })),
        ),
      ),
    );
  });
});

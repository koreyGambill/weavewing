import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { writeFakeGo } from "../testUtils/fakeGo.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as WingTools from "./WingTools.ts";

const fixtureCli = (version: object) => `#!/bin/sh
[ "$1" = version ] && printf '%s' '${JSON.stringify(version)}'
`;

const withBitwing = (enabled: boolean): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  wingTools: { bitwing: { enabled } },
});

// A synthetic bitwing on an isolated PATH, so no real installation is read.
const harness = Effect.fn("harness")(function* (input: {
  readonly cli?: object;
  readonly enabled?: boolean;
  /** Puts a fake Go toolchain on PATH so Weavewing can build its own copy. */
  readonly go?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "weave-wing-tools-" });
  const bin = path.join(root, "bin");
  yield* fs.makeDirectory(bin);
  const go = input.go ? yield* writeFakeGo(root) : null;
  const executable = path.join(bin, "bitwing");
  const install = Effect.fn("install")(function* (version: object) {
    yield* fs.writeFileString(executable, fixtureCli(version));
    yield* fs.chmod(executable, 0o755);
  });
  if (input.cli) yield* install(input.cli);

  const settings = yield* Ref.make(withBitwing(input.enabled ?? true));
  const changes = yield* PubSub.unbounded<ServerSettings>();
  const settingsLayer = Layer.mock(ServerSettingsService)({
    getSettings: Ref.get(settings),
    subscribeChanges: Effect.succeed(Stream.fromPubSub(changes)),
  });
  let probes = 0;
  // Probes start freely unless a test holds the gate to catch one mid-run.
  const probing = yield* Deferred.make<void>();
  let gate: Deferred.Deferred<void> | null = null;
  const countingRunner = Layer.effect(
    ProcessRunner.ProcessRunner,
    Effect.gen(function* () {
      const runner = yield* ProcessRunner.ProcessRunner;
      return {
        run: (request) =>
          Effect.gen(function* () {
            probes++;
            yield* Deferred.succeed(probing, undefined);
            if (gate !== null) yield* Deferred.await(gate);
            return yield* runner.run(request);
          }),
      };
    }),
  ).pipe(Layer.provide(ProcessRunner.layer));
  const context = yield* Layer.build(
    WingTools.layer.pipe(
      Layer.provide(countingRunner),
      Layer.provide(settingsLayer),
      Layer.provide(ServerConfig.layerTest(root, path.join(root, "home"))),
    ),
  );
  const service = Context.get(context, WingTools.WingTools);
  const withPath = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(HostProcess.Environment, {
        PATH: go === null ? bin : `${bin}:${go.shims}`,
      }),
    );
  return {
    hold: Effect.gen(function* () {
      const held = yield* Deferred.make<void>();
      gate = held;
      return { probing: Deferred.await(probing), release: Deferred.succeed(held, undefined) };
    }),
    executable,
    install,
    probes: () => probes,
    service,
    bitwingExecutable: withPath(service.bitwingExecutable),
    refresh: withPath(service.refresh),
    installBitwing: withPath(service.installBitwing),
    removeBitwing: withPath(service.removeBitwing),
    goMode: (mode: string) => go?.mode(mode) ?? Effect.void,
    reason: <A>(effect: Effect.Effect<A, { readonly reason: string }>) =>
      Effect.flip(effect).pipe(Effect.map((error) => error.reason)),
    // Taking the first status proves the subscription is live before the test changes anything.
    watch: Effect.gen(function* () {
      const seen = yield* Queue.unbounded<string>();
      yield* withPath(
        Stream.runForEach(service.status, ({ bitwing }) =>
          Queue.offer(
            seen,
            [
              bitwing.state,
              bitwing.version,
              bitwing.managed ? "managed" : undefined,
              bitwing.install?.state,
              bitwing.install?.reason,
            ]
              .filter(Boolean)
              .join(" "),
          ),
        ),
      ).pipe(Effect.forkScoped);
      return { next: Queue.take(seen) };
    }),
    first: withPath(Stream.runCollect(Stream.take(service.status, 1))),
    turn: Effect.fn("turn")(function* (enabled: boolean) {
      yield* Ref.set(settings, withBitwing(enabled));
      yield* PubSub.publish(changes, withBitwing(enabled));
    }),
  };
});

it.layer(NodeServices.layer)("WingTools", (it) => {
  it.effect("reports an existing Bitwing as on by default and resolves its absolute path", () =>
    Effect.gen(function* () {
      const h = yield* harness({ cli: { installed: "v1.4.0", binary: "/elsewhere/bitwing" } });
      expect(yield* h.first).toEqual([{ bitwing: { state: "on", version: "v1.4.0" } }]);
      expect(yield* h.bitwingExecutable).toBe(h.executable);
    }).pipe(Effect.scoped),
  );

  it.effect("identifies a source build by its revision", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        cli: { installed: "(devel)", vcs_revision: "88bdcdd196d96815a2d86abe515d519b923ce823" },
      });
      expect(yield* h.first).toEqual([{ bitwing: { state: "on", version: "88bdcdd196d9" } }]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a detected Bitwing visible but unused while it is turned off", () =>
    Effect.gen(function* () {
      const h = yield* harness({ cli: { installed: "v1.4.0" }, enabled: false });
      expect(yield* h.first).toEqual([{ bitwing: { state: "off", version: "v1.4.0" } }]);
      expect(yield* h.bitwingExecutable).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("reports Bitwing missing when it is not on the server's PATH", () =>
    Effect.gen(function* () {
      const h = yield* harness({});
      expect(yield* h.first).toEqual([
        { bitwing: { state: "missing", install: { state: "available" } } },
      ]);
      expect(yield* h.bitwingExecutable).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("omits the version when the CLI does not answer with valid output", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const h = yield* harness({ cli: {} });
      yield* fs.writeFileString(h.executable, "#!/bin/sh\necho not json\n");
      expect(yield* h.first).toEqual([{ bitwing: { state: "on" } }]);
    }).pipe(Effect.scoped),
  );

  it.effect("follows the switch both ways without probing again", () =>
    Effect.gen(function* () {
      const h = yield* harness({ cli: { installed: "v1.4.0" } });
      const watcher = yield* h.watch;
      expect(yield* watcher.next).toBe("on v1.4.0");
      expect(yield* h.bitwingExecutable).toBe(h.executable);
      yield* h.turn(false);
      expect(yield* watcher.next).toBe("off v1.4.0");
      expect(yield* h.bitwingExecutable).toBeNull();
      yield* h.turn(true);
      expect(yield* watcher.next).toBe("on v1.4.0");
      expect(yield* h.bitwingExecutable).toBe(h.executable);
      expect(h.probes()).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("shares one detection between subscribers until a refresh finds a new install", () =>
    Effect.gen(function* () {
      const h = yield* harness({});
      const watcher = yield* h.watch;
      expect(yield* watcher.next).toBe("missing available");
      expect(yield* h.first).toEqual([
        { bitwing: { state: "missing", install: { state: "available" } } },
      ]);
      yield* h.install({ installed: "v2.0.0" });
      expect(yield* h.bitwingExecutable).toBeNull();
      yield* Effect.all([h.refresh, h.refresh, h.refresh], { concurrency: "unbounded" });
      expect(h.probes()).toBe(1);
      expect(yield* watcher.next).toBe("on v2.0.0");
      expect(yield* h.bitwingExecutable).toBe(h.executable);
    }).pipe(Effect.scoped),
  );
  it.effect(
    "finishes a shared probe for waiting callers when the caller that started it goes away",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({ cli: { installed: "v1.4.0" } });
        const gate = yield* h.hold;
        const first = yield* Effect.forkChild(h.bitwingExecutable);
        yield* gate.probing;
        const second = yield* Effect.forkChild(h.bitwingExecutable);
        yield* Effect.yieldNow;
        const interrupting = yield* Effect.forkChild(Fiber.interrupt(first));
        yield* Effect.yieldNow;
        yield* gate.release;
        expect(yield* Fiber.join(second)).toBe(h.executable);
        yield* Fiber.join(interrupting);
        expect(h.probes()).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect("builds its own Bitwing on request and uses it only while none is on PATH", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      const watcher = yield* h.watch;
      expect(yield* watcher.next).toBe("missing available");
      yield* h.installBitwing;
      expect(yield* watcher.next).toBe("missing installing");
      expect(yield* h.first).toEqual([
        {
          bitwing: { state: "on", version: "v0.0.0-20261211223115-88bdcdd196d9", managed: true },
        },
      ]);
      const managed = yield* h.bitwingExecutable;
      expect(managed).toContain(`${"/home/tools/bitwing/"}`);
      yield* h.install({ installed: "v9.9.9" });
      yield* h.refresh;
      expect(yield* h.bitwingExecutable).toBe(h.executable);
      expect(yield* h.reason(h.removeBitwing)).toBe("not-managed");
    }).pipe(Effect.scoped),
  );

  it.effect("never builds when any Bitwing is already found", () =>
    Effect.gen(function* () {
      const h = yield* harness({ cli: { installed: "v1.4.0" }, go: true });
      yield* h.installBitwing;
      expect(yield* h.bitwingExecutable).toBe(h.executable);
      expect(yield* h.first).toEqual([{ bitwing: { state: "on", version: "v1.4.0" } }]);
    }).pipe(Effect.scoped),
  );

  it.effect("removes its own copy only once Bitwing is off, then offers the install again", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      yield* h.installBitwing;
      expect(yield* h.reason(h.removeBitwing)).toBe("still-on");
      yield* h.turn(false);
      yield* h.removeBitwing;
      expect(yield* h.first).toEqual([
        { bitwing: { state: "missing", install: { state: "available" } } },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("shows why an install failed and keeps nothing", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      yield* h.goMode("offline");
      const watcher = yield* h.watch;
      expect(yield* watcher.next).toBe("missing available");
      expect(yield* h.reason(h.installBitwing)).toBe("offline");
      expect(yield* watcher.next).toBe("missing installing");
      expect(yield* watcher.next).toBe("missing failed offline");
      expect(yield* h.bitwingExecutable).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("reports a missing Go as the reason nothing could be installed", () =>
    Effect.gen(function* () {
      const h = yield* harness({});
      expect(yield* h.reason(h.installBitwing)).toBe("go-missing");
    }).pipe(Effect.scoped),
  );
});

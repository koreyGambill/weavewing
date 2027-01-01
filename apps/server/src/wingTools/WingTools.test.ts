import { mockServerSettings } from "../profiles/mockServerSettings.testkit.ts";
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
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { writeFakeGo } from "../testUtils/fakeGo.ts";
import { PINNED_BITWING } from "./ManagedBitwing.ts";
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
  /** Reuses another harness's machine, to see what survives a server restart. */
  readonly root?: string;
  /** Leaves out the synthetic ledger an older Bitwing would have made. */
  readonly noLedger?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = input.root ?? (yield* fs.makeTempDirectoryScoped({ prefix: "weave-wing-tools-" }));
  const bin = path.join(root, "bin");
  yield* fs.makeDirectory(bin, { recursive: true });
  const go = input.go ? yield* writeFakeGo(root) : null;
  // A synthetic home and ledger, so no real Bitwing file is ever looked at.
  const home = path.join(root, "user");
  let ledger = path.join(home, ".bitwing", "bitwing.db");
  if (!input.noLedger && !(yield* fs.exists(ledger))) {
    yield* fs.makeDirectory(path.dirname(ledger), { recursive: true });
    yield* fs.writeFileString(ledger, "ledger from an older Bitwing");
  }
  const executable = path.join(bin, "bitwing");
  const install = Effect.fn("install")(function* (version: object) {
    yield* fs.writeFileString(executable, fixtureCli(version));
    yield* fs.chmod(executable, 0o755);
  });
  if (input.cli) yield* install(input.cli);

  const settings = yield* Ref.make(withBitwing(input.enabled ?? true));
  const changes = yield* PubSub.unbounded<ServerSettings>();
  const settingsLayer = mockServerSettings({
    getSettings: Ref.get(settings),
    subscribeChanges: Effect.succeed(Stream.fromPubSub(changes)),
  });
  let probes = 0;
  // Probes start freely unless a test holds the gate to catch one mid-run.
  const probing = yield* Deferred.make<void>();
  let gate: Deferred.Deferred<void> | null = null;
  // Go builds can be held separately, to act while one is running.
  let builds = 0;
  const building = yield* Deferred.make<void>();
  let buildGate: Deferred.Deferred<void> | null = null;
  // The run that creates a ledger can be held the same way.
  const creating = yield* Deferred.make<void>();
  let createGate: Deferred.Deferred<void> | null = null;
  const countingRunner = Layer.effect(
    ProcessRunner.ProcessRunner,
    Effect.gen(function* () {
      const runner = yield* ProcessRunner.ProcessRunner;
      return {
        run: (request) =>
          Effect.gen(function* () {
            if (request.args[0] === "ticket") {
              yield* Deferred.succeed(creating, undefined);
              if (createGate !== null) yield* Deferred.await(createGate);
              return yield* runner.run(request);
            }
            if (request.args[0] === "install") {
              builds++;
              yield* Deferred.succeed(building, undefined);
              if (buildGate !== null) yield* Deferred.await(buildGate);
              return yield* runner.run(request);
            }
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
    Effect.suspend(() =>
      effect.pipe(
        Effect.provideService(HostProcess.Environment, {
          PATH: go === null ? bin : `${bin}:${go.shims}`,
          BITWING_DB: ledger,
        }),
        Effect.provideService(HostProcess.HomeDirectory, home),
      ),
    );
  return {
    hold: Effect.gen(function* () {
      const held = yield* Deferred.make<void>();
      gate = held;
      return { probing: Deferred.await(probing), release: Deferred.succeed(held, undefined) };
    }),
    holdBuild: Effect.gen(function* () {
      const held = yield* Deferred.make<void>();
      buildGate = held;
      return { building: Deferred.await(building), release: Deferred.succeed(held, undefined) };
    }),
    builds: () => builds,
    holdCreate: Effect.gen(function* () {
      const held = yield* Deferred.make<void>();
      createGate = held;
      return { creating: Deferred.await(creating), release: Deferred.succeed(held, undefined) };
    }),
    root,
    ledger: () => ledger,
    moveLedger: (next: string) => {
      ledger = next;
    },
    bitwingRuns: go?.bitwingRuns ?? Effect.succeed(""),
    failCreate: go?.failCreate ?? Effect.void,
    appHome: path.join(root, "home", "tools", "bitwing-home"),
    approve: (key: string) => withPath(service.approveBitwingLedger(key)),
    managedDirectory: path.join(root, "home", "tools", "bitwing"),
    executable,
    install,
    probes: () => probes,
    service,
    bitwingInvocation: withPath(service.bitwingInvocation),
    bitwingExecutable: withPath(service.bitwingInvocation).pipe(
      Effect.map((bitwing) => bitwing?.command ?? null),
    ),
    refresh: withPath(service.refresh),
    installBitwing: withPath(service.installBitwing),
    removeBitwing: withPath(service.removeBitwing),
    goMode: (mode: string) => go?.mode(mode) ?? Effect.void,
    reason: <A>(effect: Effect.Effect<A, { readonly reason: string }>) =>
      Effect.flip(effect).pipe(Effect.map((error) => error.reason)),
    // Taking the first status proves the subscription is live before the test changes anything.
    watch: Effect.gen(function* () {
      const seen = yield* Queue.unbounded<string>();
      // Each look re-emits; the test cares only when what it would show changes.
      let last = "";
      yield* withPath(
        Stream.runForEach(service.status, ({ bitwing }) => {
          const shown = [
            bitwing.state,
            bitwing.version,
            bitwing.managed,
            bitwing.install?.state,
            bitwing.install?.reason,
          ]
            .filter(Boolean)
            .join(" ");
          if (shown === last) return Effect.void;
          last = shown;
          return Queue.offer(seen, shown);
        }),
      ).pipe(Effect.forkScoped);
      return { next: Queue.take(seen) };
    }),
    first: withPath(Stream.runCollect(Stream.take(service.status, 1))),
    bitwing: withPath(Stream.runHead(service.status)).pipe(
      Effect.map((head) => Option.getOrThrow(head).bitwing),
    ),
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
      // The new copy is found before progress clears, so it is never shown missing.
      expect(yield* watcher.next).toBe(`on ${PINNED_BITWING.version} in-use installing`);
      expect(yield* watcher.next).toBe(`on ${PINNED_BITWING.version} in-use`);
      const bitwing = yield* h.bitwing;
      yield* h.approve(bitwing.ledger?.key ?? "");
      expect(yield* h.bitwingExecutable).toContain("/home/tools/bitwing/");
      yield* h.install({ installed: "v9.9.9" });
      yield* h.refresh;
      expect(yield* h.bitwingExecutable).toBe(h.executable);
      expect(yield* watcher.next).toBe("on v9.9.9 unused");
    }).pipe(Effect.scoped),
  );

  it.effect("looks at PATH again before building, and builds nothing beside a new copy", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      expect(yield* h.bitwingExecutable).toBeNull();
      yield* h.install({ installed: "v1.4.0" });
      yield* h.installBitwing;
      expect(h.builds()).toBe(0);
      expect(yield* h.bitwingExecutable).toBe(h.executable);
    }).pipe(Effect.scoped),
  );

  it.effect("runs one build for concurrent installs, and a caller leaving does not stop it", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      const watcher = yield* h.watch;
      expect(yield* watcher.next).toBe("missing available");
      const gate = yield* h.holdBuild;
      const first = yield* Effect.forkChild(h.installBitwing);
      yield* gate.building;
      expect(yield* watcher.next).toBe("missing installing");
      const second = yield* Effect.forkChild(h.installBitwing);
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(second);
      yield* Fiber.interrupt(first);
      // Both callers left; the build is the server's to finish, and its progress never cleared.
      yield* gate.release;
      expect(yield* watcher.next).toBe(`on ${PINNED_BITWING.version} in-use installing`);
      expect(yield* watcher.next).toBe(`on ${PINNED_BITWING.version} in-use`);
      expect(h.builds()).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("shares one failed build between concurrent installs instead of building again", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      yield* h.goMode("fail");
      const reasons = yield* Effect.all([h.reason(h.installBitwing), h.reason(h.installBitwing)], {
        concurrency: "unbounded",
      });
      expect(reasons).toEqual(["build-failed", "build-failed"]);
      expect(h.builds()).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("never builds when any Bitwing is already found", () =>
    Effect.gen(function* () {
      const h = yield* harness({ cli: { installed: "v1.4.0" }, go: true });
      yield* h.installBitwing;
      expect(h.builds()).toBe(0);
      expect(yield* h.first).toEqual([{ bitwing: { state: "on", version: "v1.4.0" } }]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "removes its own copy in use only once Bitwing is off, then offers the install again",
    () =>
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

  it.effect("removes its own unused copy while the user's copy stays on", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      yield* h.installBitwing;
      yield* h.install({ installed: "v1.4.0" });
      yield* h.removeBitwing;
      expect(yield* h.first).toEqual([{ bitwing: { state: "on", version: "v1.4.0" } }]);
      expect(yield* h.bitwingExecutable).toBe(h.executable);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves a directory it cannot prove it made, and says why it cannot install", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const foreign = path.join(h.managedDirectory, PINNED_BITWING.version);
      yield* fs.makeDirectory(foreign, { recursive: true });
      yield* fs.writeFileString(path.join(foreign, "notes.txt"), "mine");
      expect(yield* h.first).toEqual([
        { bitwing: { state: "missing", install: { state: "failed", reason: "not-owned" } } },
      ]);
      expect(yield* h.reason(h.installBitwing)).toBe("not-owned");
      expect(yield* h.reason(h.removeBitwing)).toBe("not-owned");
      expect(h.builds()).toBe(0);
      expect(yield* fs.readFileString(path.join(foreign, "notes.txt"))).toBe("mine");
    }).pipe(Effect.scoped),
  );

  it.effect("clears a failure once a later look finds Bitwing", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      yield* h.goMode("offline");
      const watcher = yield* h.watch;
      expect(yield* watcher.next).toBe("missing available");
      expect(yield* h.reason(h.installBitwing)).toBe("offline");
      expect(yield* watcher.next).toBe("missing installing");
      expect(yield* watcher.next).toBe("missing failed offline");
      yield* h.install({ installed: "v1.4.0" });
      yield* h.refresh;
      expect(yield* watcher.next).toBe("missing available");
      expect(yield* watcher.next).toBe("on v1.4.0");
    }).pipe(Effect.scoped),
  );

  it.effect("reports a missing Go as the reason nothing could be installed", () =>
    Effect.gen(function* () {
      const h = yield* harness({});
      expect(yield* h.reason(h.installBitwing)).toBe("go-missing");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "installing does not let Weavewing's copy open an existing ledger, or run it at all",
    () =>
      Effect.gen(function* () {
        const h = yield* harness({ go: true });
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.makeDirectory(path.dirname(h.ledger()), { recursive: true });
        yield* fs.writeFileString(h.ledger(), "ledger from an older Bitwing");
        yield* h.installBitwing;
        const bitwing = yield* h.bitwing;
        expect(bitwing.ledger).toMatchObject({
          state: "needs-approval",
          location: "~/.bitwing/bitwing.db",
          exists: true,
        });
        expect(yield* h.bitwingExecutable).toBeNull();
        yield* h.refresh;
        // Neither looking nor asking for the executable ran the copy or touched the ledger.
        expect(yield* h.bitwingRuns).toBe("");
        expect(yield* fs.readFileString(h.ledger())).toBe("ledger from an older Bitwing");
        const written = yield* fs.readDirectory(path.join(h.root, "home"), { recursive: true });
        expect(written.filter((entry) => entry.includes("bitwing-ledger"))).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect("keeps an approval only for the ledger and build a person saw, across restarts", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      yield* h.installBitwing;
      const bitwing = yield* h.bitwing;
      expect(yield* h.reason(h.approve("something else"))).toBe("ledger-changed");
      expect(yield* h.bitwingExecutable).toBeNull();
      yield* h.approve(bitwing.ledger?.key ?? "");
      const managed = yield* h.bitwingExecutable;
      expect(managed).toContain("/home/tools/bitwing/");
      expect((yield* h.bitwing).ledger?.state).toBe("approved");
      const restarted = yield* harness({ go: true, root: h.root });
      expect(yield* restarted.bitwingExecutable).toBe(managed);
    }).pipe(Effect.scoped),
  );

  it.effect("stops using Weavewing's copy the moment its ledger moves, until allowed again", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      yield* h.installBitwing;
      yield* h.approve((yield* h.bitwing).ledger?.key ?? "");
      expect(yield* h.bitwingExecutable).not.toBeNull();
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const elsewhere = path.join(h.root, "elsewhere", "work.db");
      yield* fs.makeDirectory(path.dirname(elsewhere), { recursive: true });
      yield* fs.writeFileString(elsewhere, "another ledger");
      h.moveLedger(elsewhere);
      expect(yield* h.bitwingExecutable).toBeNull();
      yield* h.refresh;
      const bitwing = yield* h.bitwing;
      expect(bitwing.ledger).toMatchObject({ state: "needs-approval", exists: true });
      // Outside home only the file name reaches status, which any reader may see.
      expect(bitwing.ledger?.location).toBe("BITWING_DB (work.db)");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses to open a ledger it cannot identify", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      const fs = yield* FileSystem.FileSystem;
      yield* fs.remove(h.ledger());
      yield* fs.makeDirectory(h.ledger(), { recursive: true });
      yield* h.installBitwing;
      const bitwing = yield* h.bitwing;
      expect(bitwing.ledger).toEqual({ state: "blocked" });
      expect(yield* h.reason(h.approve("any"))).toBe("ledger-unknown");
      expect(yield* h.bitwingExecutable).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("leaves the user's own Bitwing working with no approval", () =>
    Effect.gen(function* () {
      const h = yield* harness({ cli: { installed: "v1.4.0" }, go: true });
      expect(yield* h.bitwingExecutable).toBe(h.executable);
      expect((yield* h.bitwing).ledger).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("runs Weavewing's copy only against exactly the approved local ledger", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // A remote profile in the user's Bitwing config changes nothing for Weavewing's copy.
      yield* fs.writeFileString(
        path.join(path.dirname(h.ledger()), "config.yaml"),
        "profile: away\nprofiles:\n  away:\n    transport: http\n    http:\n      url: http://127.0.0.1:9\n",
      );
      yield* h.installBitwing;
      yield* h.approve((yield* h.bitwing).ledger?.key ?? "");
      const invocation = yield* h.bitwingInvocation;
      expect(invocation?.command).toContain("/home/tools/bitwing/");
      expect(invocation?.env).toMatchObject({
        BITWING_DB: h.ledger(),
        BITWING_REMOTE: "off",
        // Bitwing's start-up housekeeping runs in a home of Weavewing's own on every platform.
        HOME: h.appHome,
        USERPROFILE: h.appHome,
        XDG_CONFIG_HOME: path.join(h.appHome, ".config"),
        APPDATA: path.join(h.appHome, "AppData", "Roaming"),
      });
    }).pipe(Effect.scoped),
  );

  it.effect("runs the user's copy unpinned once it appears on PATH", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      yield* h.installBitwing;
      yield* h.approve((yield* h.bitwing).ledger?.key ?? "");
      yield* h.install({ installed: "v1.4.0" });
      yield* h.refresh;
      expect(yield* h.bitwingInvocation).toEqual({ command: h.executable, env: {} });
    }).pipe(Effect.scoped),
  );

  it.effect("creates a missing ledger only when a person asks, then uses only that file", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true, noLedger: true });
      const fs = yield* FileSystem.FileSystem;
      yield* h.installBitwing;
      const { ledger } = yield* h.bitwing;
      expect(ledger).toMatchObject({ state: "missing", exists: false });
      expect(yield* h.bitwingInvocation).toBeNull();
      expect(yield* fs.exists(h.ledger())).toBe(false);
      expect(yield* h.reason(h.approve("something else"))).toBe("ledger-changed");
      expect(yield* fs.exists(h.ledger())).toBe(false);
      yield* h.approve(ledger?.key ?? "");
      expect(yield* fs.exists(h.ledger())).toBe(true);
      expect((yield* h.bitwing).ledger?.state).toBe("approved");
      // The one run that created it used the isolated home and the exact file.
      expect(yield* h.bitwingRuns).toBe(
        `HOME=${h.appHome} BITWING_DB=${h.ledger()} BITWING_REMOTE=off ticket list -o json\n`,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("keeps nothing when it cannot create a ledger it was asked for", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true, noLedger: true });
      yield* h.installBitwing;
      yield* h.failCreate;
      expect(yield* h.reason(h.approve((yield* h.bitwing).ledger?.key ?? ""))).toBe(
        "ledger-create-failed",
      );
      const bitwing = yield* h.bitwing;
      expect(bitwing.ledger?.state).toBe("missing");
      // The failure stays visible where the person asked.
      expect(bitwing.install).toEqual({ state: "failed", reason: "ledger-create-failed" });
      expect(yield* h.bitwingInvocation).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("forgets an approval when Weavewing's copy is removed, so a reinstall asks again", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      yield* h.installBitwing;
      yield* h.approve((yield* h.bitwing).ledger?.key ?? "");
      yield* h.turn(false);
      yield* h.removeBitwing;
      yield* h.turn(true);
      yield* h.installBitwing;
      expect((yield* h.bitwing).ledger?.state).toBe("needs-approval");
      expect(yield* h.bitwingInvocation).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("refuses an approval while no copy of Weavewing's is in use", () =>
    Effect.gen(function* () {
      const plain = yield* harness({ go: true });
      expect(yield* plain.reason(plain.approve("any"))).toBe("not-managed");
      const users = yield* harness({ cli: { installed: "v1.4.0" }, go: true });
      expect(yield* users.reason(users.approve("any"))).toBe("not-managed");
    }).pipe(Effect.scoped),
  );

  it.effect("approves and runs the real file behind a linked directory", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const real = path.join(h.root, "real-ledgers");
      yield* fs.makeDirectory(real, { recursive: true });
      yield* fs.writeFileString(path.join(real, "work.db"), "ledger");
      const linked = path.join(h.root, "linked-ledgers");
      yield* fs.symlink(real, linked);
      h.moveLedger(path.join(linked, "work.db"));
      yield* h.installBitwing;
      yield* h.approve((yield* h.bitwing).ledger?.key ?? "");
      expect((yield* h.bitwingInvocation)?.env.BITWING_DB).toBe(path.join(real, "work.db"));
    }).pipe(Effect.scoped),
  );

  it.effect("stops using an approved copy the moment its ledger disappears", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      const fs = yield* FileSystem.FileSystem;
      yield* h.installBitwing;
      yield* h.approve((yield* h.bitwing).ledger?.key ?? "");
      expect(yield* h.bitwingInvocation).not.toBeNull();
      yield* fs.remove(h.ledger());
      expect(yield* h.bitwingInvocation).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("claims the approval slot before checking which copy is installed", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      const gate = yield* h.holdBuild;
      const build = yield* Effect.forkChild(h.installBitwing);
      yield* gate.building;
      const reason = yield* h.reason(h.approve("old-key"));
      yield* gate.release;
      yield* Fiber.join(build);
      expect(reason).toBe("busy");
    }).pipe(Effect.scoped),
  );

  it.effect("reports an approval failure if the managed home cannot be prepared", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true, noLedger: true });
      const fs = yield* FileSystem.FileSystem;
      yield* h.installBitwing;
      yield* fs.writeFileString(h.appHome, "not a directory");
      const key = (yield* h.bitwing).ledger?.key ?? "";
      expect(yield* h.reason(h.approve(key))).toBe("ledger-approval-failed");
      expect(yield* fs.exists(h.ledger())).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("records no approval while the ledger it names is still being created", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true, noLedger: true });
      yield* h.installBitwing;
      const key = (yield* h.bitwing).ledger?.key ?? "";
      const gate = yield* h.holdCreate;
      const approving = yield* Effect.forkChild(h.approve(key));
      yield* gate.creating;
      expect(yield* h.bitwingInvocation).toBeNull();
      // Nothing else may change Weavewing's copy meanwhile.
      yield* h.turn(false);
      expect(yield* h.reason(h.removeBitwing)).toBe("busy");
      yield* h.turn(true);
      yield* gate.release;
      yield* Fiber.join(approving);
      expect((yield* h.bitwing).ledger?.state).toBe("approved");
      expect(yield* h.bitwingInvocation).not.toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a confirmation given for a missing ledger once one appears", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true, noLedger: true });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* h.installBitwing;
      const createKey = (yield* h.bitwing).ledger?.key ?? "";
      yield* fs.makeDirectory(path.dirname(h.ledger()), { recursive: true });
      yield* fs.writeFileString(h.ledger(), "a ledger that appeared");
      expect(yield* h.reason(h.approve(createKey))).toBe("ledger-changed");
      expect(yield* h.bitwingInvocation).toBeNull();
      expect(yield* h.bitwingRuns).toBe("");
      expect(yield* fs.readFileString(h.ledger())).toBe("a ledger that appeared");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a confirmation given for an existing ledger once it is gone", () =>
    Effect.gen(function* () {
      const h = yield* harness({ go: true });
      const fs = yield* FileSystem.FileSystem;
      yield* h.installBitwing;
      const openKey = (yield* h.bitwing).ledger?.key ?? "";
      yield* fs.remove(h.ledger());
      expect(yield* h.reason(h.approve(openKey))).toBe("ledger-changed");
      expect(yield* fs.exists(h.ledger())).toBe(false);
      expect(yield* h.bitwingRuns).toBe("");
    }).pipe(Effect.scoped),
  );
});

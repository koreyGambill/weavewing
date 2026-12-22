// @effect-diagnostics nodeBuiltinImport:off - the listener needs a Node HTTP server to hand connections to.
import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ServerTailcatStatus } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as NodeHttp from "node:http";
import { ServerSettings } from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as TailcatListener from "./TailcatListener.ts";

import { isProcessAlive } from "../serverRuntimeState.ts";
import * as Tailcat from "./Tailcat.ts";

describe("parseServeAddress", () => {
  it.each([
    ['{"listenAddr":"tcAbC-123_x"}', Option.some("tcAbC-123_x")],
    ['  {"listenAddr":"tcAbC"}  ', Option.some("tcAbC")],
    ['{"listenAddr":"not-an-address"}', Option.none()],
    ["# Server listening: tcAbC", Option.none()],
    ["", Option.none()],
  ])("reads %j", (line, expected) => {
    expect(Tailcat.parseServeAddress(line)).toStrictEqual(expected);
  });
});

// The first serve exits, so the service has to restart it; later ones keep running.
const FAKE_TAILCAT = `#!/bin/sh
log="$(dirname "$0")/calls.log"
case "$1" in
  genkey)
    echo genkey >> "$log"
    for arg in "$@"; do case "$arg" in --key=*) printf '{}' > "\${arg#--key=}";; esac; done
    echo tcFROMGENKEY
    ;;
  serve)
    echo "serve $*" >> "$log"
    echo $$ > "$(dirname "$0")/serve.pid"
    echo '{"listenAddr":"tcFAKEADDRESS"}'
    if [ "$(grep -c '^serve' "$log")" -le 1 ]; then exit 3; fi
    exec sleep 1000
    ;;
esac
`;

// Each key gets its own address, and every serve keeps running until it is killed.
const KEYED_TAILCAT = `#!/bin/sh
dir="$(dirname "$0")"
for arg in "$@"; do case "$arg" in --key=*) key="\${arg#--key=}";; esac; done
case "$1" in
  genkey) od -An -N8 -tx1 /dev/urandom | tr -d ' \\n' > "$key" ;;
  serve)
    echo $$ >> "$dir/serve.pids"
    echo "{\\"listenAddr\\":\\"tc$(cat "$key")\\"}"
    if [ -e "$dir/ignore-term" ]; then trap '' TERM; fi
    exec sleep 1000
    ;;
esac
`;

const setUp = Effect.fn(function* (script: string = FAKE_TAILCAT) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "tailcat-test-" });
  const binary = path.join(dir, "tailcat");
  yield* fs.writeFileString(binary, script);
  yield* fs.chmod(binary, 0o755);
  const statuses = yield* Queue.unbounded<ServerTailcatStatus>();
  const paths = Tailcat.tailcatPaths(path, path.join(dir, "state"));
  return { fs, path, dir, binary, statuses, paths };
});

describe("runTailcatServe", () => {
  it.live("keeps tailcat serving, restarting it after it exits, and cleans up when stopped", () =>
    Effect.gen(function* () {
      const { fs, path, dir, binary, statuses, paths } = yield* setUp();
      const fiber = yield* Tailcat.runTailcatServe({
        binary,
        paths,
        target: { host: "127.0.0.1", port: 4321 },
        setStatus: (status) => Queue.offer(statuses, status).pipe(Effect.asVoid),
        firstRestartDelay: "1 millis",
      }).pipe(Effect.forkScoped);

      const running = { state: "running", address: "tcFAKEADDRESS" };
      expect(yield* Queue.take(statuses)).toStrictEqual({ state: "starting" });
      expect(yield* Queue.take(statuses)).toStrictEqual(running);
      expect(yield* Queue.take(statuses)).toStrictEqual({ state: "failed" });
      expect(yield* Queue.take(statuses)).toStrictEqual({ state: "starting" });
      expect(yield* Queue.take(statuses)).toStrictEqual(running);

      expect((yield* fs.readFileString(paths.addressPath)).trim()).toBe("tcFAKEADDRESS");
      expect(Number((yield* fs.stat(paths.addressPath)).mode) & 0o777).toBe(0o600);
      expect(Number((yield* fs.stat(path.dirname(paths.keyPath))).mode) & 0o777).toBe(0o700);
      const calls = (yield* fs.readFileString(path.join(dir, "calls.log"))).trim().split("\n");
      // The key is made once and reused, and tailcat's served port maps to the server's port.
      expect(calls).toStrictEqual([
        "genkey",
        `serve serve --json --key=${paths.keyPath} 80:127.0.0.1:4321`,
        `serve serve --json --key=${paths.keyPath} 80:127.0.0.1:4321`,
      ]);
      const pid = Number((yield* fs.readFileString(path.join(dir, "serve.pid"))).trim());
      expect(isProcessAlive(pid)).toBe(true);

      yield* Fiber.interrupt(fiber);
      expect(isProcessAlive(pid)).toBe(false);
      expect(yield* fs.exists(paths.addressPath)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("reports a missing binary as not installed", () =>
    Effect.gen(function* () {
      const { path, dir, statuses, paths } = yield* setUp();
      yield* Tailcat.runTailcatServe({
        binary: path.join(dir, "missing", "tailcat"),
        paths,
        target: { host: "127.0.0.1", port: 4321 },
        setStatus: (status) => Queue.offer(statuses, status).pipe(Effect.asVoid),
      }).pipe(Effect.forkScoped);

      expect(yield* Queue.take(statuses)).toStrictEqual({ state: "starting" });
      expect(yield* Queue.take(statuses)).toStrictEqual({ state: "not-installed" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("starts serving soon after a missing binary is installed", () =>
    Effect.gen(function* () {
      const { fs, path, dir, statuses, paths } = yield* setUp();
      const binary = path.join(dir, "later", "tailcat");
      yield* Tailcat.runTailcatServe({
        binary,
        paths,
        target: { host: "127.0.0.1", port: 4321 },
        setStatus: (status) => Queue.offer(statuses, status).pipe(Effect.asVoid),
        notInstalledRetryDelay: "5 millis",
      }).pipe(Effect.forkScoped);

      expect(yield* Queue.take(statuses)).toStrictEqual({ state: "starting" });
      expect(yield* Queue.take(statuses)).toStrictEqual({ state: "not-installed" });
      yield* fs.makeDirectory(path.dirname(binary));
      // Renamed into place already executable, so no look finds it half installed.
      yield* fs.writeFileString(`${binary}.new`, KEYED_TAILCAT);
      yield* fs.chmod(`${binary}.new`, 0o755);
      yield* fs.rename(`${binary}.new`, binary);

      // No "starting" flicker between looks: the next status is the address.
      expect((yield* Queue.take(statuses)).state).toBe("running");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

const DEFAULT_SETTINGS = Schema.decodeSync(ServerSettings)({});

describe("Tailcat", () => {
  const settingsWith = (tailcatEnabled: boolean, tailcatKeyGeneration = 0) => ({
    ...DEFAULT_SETTINGS,
    tailcatEnabled,
    tailcatKeyGeneration,
  });

  // The saved setting starts off and then changes as `weavewing connect` or Settings would change it.
  const layerTailcat = (input: {
    readonly binary: string;
    readonly changes: Queue.Queue<ServerSettings>;
    readonly policy?: Parameters<typeof ManagedPolicy.layerTest>[0];
    readonly stateDir: string;
  }) =>
    Tailcat.layer.pipe(
      Layer.provide(
        Layer.mock(ServerSettingsService.ServerSettingsService)({
          getSettings: Effect.succeed(settingsWith(false)),
          subscribeChanges: Effect.succeed(Stream.fromQueue(input.changes)),
        }),
      ),
      Layer.provide(ManagedPolicy.layerTest(input.policy)),
      Layer.provide(
        Layer.effect(
          TailcatListener.TailcatListener,
          Effect.gen(function* () {
            const listener = yield* TailcatListener.TailcatListener;
            listener.attach(NodeHttp.createServer());
            return listener;
          }),
        ).pipe(Layer.provide(TailcatListener.layer)),
      ),
      Layer.provide(
        Layer.effect(
          ServerConfig.ServerConfig,
          Effect.map(ServerConfig.ServerConfig, (config) => ({
            ...config,
            stateDir: input.stateDir,
          })),
        ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "weave-tailcat-" }))),
      ),
      Layer.provide(
        Layer.succeed(HostProcess.Environment, {
          ...process.env,
          WEAVE_TAILCAT_PATH: input.binary,
        }),
      ),
    );

  it.live("starts and stops tailcat as the saved setting changes, without a restart", () =>
    Effect.gen(function* () {
      const { fs, path, dir, binary } = yield* setUp();
      const changes = yield* Queue.unbounded<ServerSettings>();
      const stateDir = path.join(dir, "state");
      // Built in the test's scope, so the service keeps following the setting until it ends.
      const tailcat = Context.get(
        yield* Layer.build(layerTailcat({ binary, changes, stateDir })),
        Tailcat.Tailcat,
      );
      const statuses = yield* Queue.unbounded<Option.Option<string>>();
      yield* tailcat.changes.pipe(
        Stream.runForEach((status) =>
          Queue.offer(
            statuses,
            Option.map(status, (value) => value.state),
          ),
        ),
        Effect.forkScoped,
      );
      const next = (state: string | undefined) =>
        Effect.gen(function* () {
          while (true) {
            const value = Option.getOrUndefined(yield* Queue.take(statuses));
            if (value === state) return;
          }
        });

      yield* next(undefined);
      yield* Queue.offer(changes, settingsWith(true));
      yield* next("running");
      const addressPath = Tailcat.tailcatPaths(path, stateDir).addressPath;
      expect(yield* fs.exists(addressPath)).toBe(true);

      yield* Queue.offer(changes, settingsWith(false));
      yield* next(undefined);
      expect(yield* fs.exists(addressPath)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  const followStatuses = Effect.fn(function* (tailcat: Tailcat.Tailcat["Service"]) {
    const statuses = yield* Queue.unbounded<string | undefined>();
    yield* tailcat.changes.pipe(
      Stream.runForEach((status) =>
        Queue.offer(statuses, Option.getOrUndefined(Option.map(status, (value) => value.state))),
      ),
      Effect.forkScoped,
    );
    return (state: string | undefined) =>
      Effect.gen(function* () {
        while ((yield* Queue.take(statuses)) !== state) {
          // Earlier states are not under test.
        }
      });
  });

  it.live("replaces the key once the old tailcat has exited when the key generation rises", () =>
    Effect.gen(function* () {
      const { fs, path, dir, binary } = yield* setUp(KEYED_TAILCAT);
      const changes = yield* Queue.unbounded<ServerSettings>();
      const stateDir = path.join(dir, "state");
      const paths = Tailcat.tailcatPaths(path, stateDir);
      const tailcat = Context.get(
        yield* Layer.build(layerTailcat({ binary, changes, stateDir })),
        Tailcat.Tailcat,
      );
      const next = yield* followStatuses(tailcat);
      yield* Queue.offer(changes, settingsWith(true));
      yield* next("running");
      const before = yield* fs.readFileString(paths.addressPath);
      const [firstPid] = (yield* fs.readFileString(path.join(dir, "serve.pids")))
        .trim()
        .split("\n")
        .map(Number);

      // Settings that arrive as one merged write still carry the rotation.
      yield* Queue.offer(changes, settingsWith(true, 1));
      yield* next("starting");
      expect(isProcessAlive(firstPid!)).toBe(false);
      yield* next("running");
      const after = yield* fs.readFileString(paths.addressPath);
      expect(after).not.toBe(before);
      expect((yield* fs.readFileString(paths.rotationPath)).trim()).toBe("1");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("force-kills a tailcat that ignores SIGTERM, and only then drops its address", () =>
    Effect.gen(function* () {
      const { fs, path, dir, binary } = yield* setUp(KEYED_TAILCAT);
      yield* fs.writeFileString(path.join(dir, "ignore-term"), "");
      const changes = yield* Queue.unbounded<ServerSettings>();
      const stateDir = path.join(dir, "state");
      const tailcat = Context.get(
        yield* Layer.build(layerTailcat({ binary, changes, stateDir })),
        Tailcat.Tailcat,
      );
      const next = yield* followStatuses(tailcat);
      yield* Queue.offer(changes, settingsWith(true));
      yield* next("running");
      const pid = Number((yield* fs.readFileString(path.join(dir, "serve.pids"))).trim());

      yield* Queue.offer(changes, settingsWith(false));
      yield* next(undefined);
      expect(isProcessAlive(pid)).toBe(false);
      expect(yield* fs.exists(Tailcat.tailcatPaths(path, stateDir).addressPath)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("keeps tailcat off when the managed policy keeps Tailscale Serve off", () =>
    Effect.gen(function* () {
      const { path, dir, binary } = yield* setUp();
      const changes = yield* Queue.unbounded<ServerSettings>();
      const tailcat = Context.get(
        yield* Layer.build(
          layerTailcat({
            binary,
            changes,
            stateDir: path.join(dir, "state"),
            policy: { schemaVersion: 1, organization: "Test", limits: { tailscaleServe: false } },
          }),
        ),
        Tailcat.Tailcat,
      );
      yield* Queue.offer(changes, settingsWith(true));
      const status = yield* tailcat.changes.pipe(
        Stream.filter(Option.isSome),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
      );
      expect(status.value).toEqual({ state: "disallowed" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("keeps tailcat off when the managed policy allows no remote clients", () =>
    Effect.gen(function* () {
      const { path, dir, binary } = yield* setUp();
      const changes = yield* Queue.unbounded<ServerSettings>();
      // Built in the test's scope, so the service keeps following the setting until it ends.
      const tailcat = Context.get(
        yield* Layer.build(
          layerTailcat({
            binary,
            changes,
            stateDir: path.join(dir, "state"),
            policy: {
              schemaVersion: 1,
              organization: "Test",
              limits: { clients: ["desktop", "local-browser"] },
            },
          }),
        ),
        Tailcat.Tailcat,
      );
      yield* Queue.offer(changes, settingsWith(true));
      const status = yield* tailcat.changes.pipe(
        Stream.filter(Option.isSome),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
      );
      expect(status.value).toEqual({ state: "disallowed" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

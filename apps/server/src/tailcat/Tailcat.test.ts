import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ServerTailcatStatus } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";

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

const setUp = Effect.fn(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "tailcat-test-" });
  const binary = path.join(dir, "tailcat");
  yield* fs.writeFileString(binary, FAKE_TAILCAT);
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
});

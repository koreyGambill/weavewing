// @effect-diagnostics nodeBuiltinImport:off - Executes the generated remote launcher in an isolated shell with fake commands and clock.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeChildProcess from "node:child_process";
import * as NodeSqlite from "node:sqlite";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import {
  issueRemotePairingToken,
  launchOrReuseRemoteServer,
  type RemoteWeaveRunnerOptions,
} from "./tunnel.ts";

const TARGET = { alias: "test", hostname: "test.invalid", username: null, port: null } as const;

// Capture exactly the script sent over SSH, then run it with fake remote commands.
const captureScript = Effect.fn("test.captureScript")(function* <E, R>(
  run: Effect.Effect<unknown, E, R>,
  stdout: string,
) {
  let script = "";
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag === "StandardCommand") {
        const stdin = command.options.stdin;
        if (typeof stdin === "object" && "stream" in stdin && Stream.isStream(stdin.stream)) {
          script = yield* stdin.stream.pipe(Stream.decodeText(), Stream.mkString);
        }
      }
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(123),
        stdout: Stream.make(new TextEncoder().encode(stdout)),
        stderr: Stream.empty,
        all: Stream.empty,
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      });
    }),
  );
  // Provided innermost so it replaces the real spawner NodeServices brings.
  yield* run.pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return script;
});

export const captureLauncherFor = (runner: RemoteWeaveRunnerOptions) =>
  captureScript(launchOrReuseRemoteServer(TARGET, undefined, runner), '{"remotePort":3773}\n');

export const capturePairingFor = (runner: RemoteWeaveRunnerOptions) =>
  captureScript(issueRemotePairingToken(TARGET, undefined, runner), '{"credential":"captured"}\n');

export const captureLauncher = captureLauncherFor({ nodeScriptPath: "/fake/server.ts" });

function holdLock(path: string) {
  const db = new NodeSqlite.DatabaseSync(path);
  db.exec("BEGIN EXCLUSIVE;");
  return { [Symbol.dispose]: () => db.close() };
}

export function runLauncher(
  script: string,
  options: {
    readonly marker?: unknown;
    readonly refreshMarkerAt?: number;
    readonly archive?: boolean;
    readonly clearMarkerOnReady?: boolean;
    readonly recordedKind?: "managed" | "external";
    readonly foreignOwner?: "real" | "effective";
    readonly clockJump?: number;
    readonly readyAt?: number;
    readonly initialPort?: number;
    // A boot service between two servers holds the home with no runtime record yet.
    readonly serviceServing?: boolean;
    readonly allowFailure?: boolean;
    // The desktop publishes runtime and removes the marker right after the first runtime read.
    readonly publishAfterFirstRuntimeRead?: boolean;
    // Leaves the archive's version uninstalled; its download then fails as an unpublished one does.
    readonly archiveMissing?: boolean;
    // A packaged desktop app writes its CLI launcher; "running" also makes the
    // runtime record's server the app's own process rather than a launched one.
    readonly desktopApp?: "installed" | "running";
    // Where the app wrote that launcher: command/weavewing, or bin/t3 as older apps did.
    readonly desktopLauncher?: "command" | "legacy";
    // The running app has published its record, but its server answers only from this time, as
    // on a heavily loaded host.
    readonly desktopAnswersAt?: number;
  },
) {
  const root = NodeURL.fileURLToPath(new URL("../../../", import.meta.url));
  const home = NodeFS.mkdtempSync(NodePath.join(root, "packages/ssh/.ssh-launcher-test-"));
  try {
    const bin = NodePath.join(home, "bin");
    const runtime = NodePath.join(home, ".weave/runtime");
    NodeFS.mkdirSync(bin);
    NodeFS.mkdirSync(runtime, { recursive: true });
    const markerPath = NodePath.join(runtime, "desktop-update-in-progress");
    if (options.marker)
      NodeFS.writeFileSync(
        markerPath,
        typeof options.marker === "string" ? options.marker : JSON.stringify(options.marker),
      );
    NodeFS.writeFileSync(NodePath.join(home, "clock"), "0");
    NodeFS.writeFileSync(NodePath.join(home, "events"), "");
    const executable = (name: string, body: string) =>
      NodeFS.writeFileSync(NodePath.join(bin, name), `#!/bin/sh\nset -eu\n${body}\n`, {
        mode: 0o755,
      });
    NodeFS.writeFileSync(
      NodePath.join(home, "clock.cjs"),
      `
const fs = require('node:fs');
Date.now = () => Number(fs.readFileSync(process.env.HOME + '/clock', 'utf8'));
`,
    );
    executable(
      options.archive ? "test-node" : "node",
      `
case "\${2:-}" in
  */server-runtime.json)
    # A started server publishes its runtime record, which the launch waits for.
    # The fake nohup runs in the background, so wait for it instead of racing it.
    if [ -e "$HOME/picked-port" ]; then
      while [ ! -e "$HOME/started-server" ]; do /bin/sleep 0.01; done
    fi
    if [ -e "$HOME/started-server" ]; then
      printf 'record %s\\n' "$(cat "$HOME/clock")" >> "$HOME/events"
      printf '%s 5999' "$(cat "$HOME/started-server")"
      exit 0
    fi
    NOW="$(cat "$HOME/clock")"
    printf 'runtime %s\\n' "$NOW" >> "$HOME/events"
    if [ "$NOW" -ge "$TEST_READY_AT" ] || [ -e "$2" ] || [ -n "$TEST_DESKTOP_ANSWERS_AT" ]; then printf '%s %s' "$TEST_SERVER_PID" 4888
    elif [ "$TEST_PUBLISH_AFTER_FIRST_READ" = 1 ]; then
      mkdir -p "\${2%/*}"
      printf '{}' > "$2"
      rm -f "$HOME/.weave/runtime/desktop-update-in-progress"
      exit 1
    elif [ -n "$TEST_INITIAL_PORT" ]; then printf '%s %s' "$TEST_SERVER_PID" "$TEST_INITIAL_PORT"
    else exit 1; fi ;;
  */port)
    printf 'start %s\\n' "$(cat "$HOME/clock")" >> "$HOME/events"
    touch "$HOME/picked-port"
    printf 5999 ;;
  [0-9]*)
    NOW="$(cat "$HOME/clock")"
    printf 'probe %s %s\\n' "$2" "$NOW" >> "$HOME/events"
    # The desktop app's CLI keeps probing a slow app's server until its budget runs out.
    if [ -n "$TEST_DESKTOP_ANSWERS_AT" ] && [ -n "\${TEST_DESKTOP_WAIT:-}" ] && [ "$2" = 4888 ]; then
      if [ "$((NOW + $3))" -lt "$TEST_DESKTOP_ANSWERS_AT" ]; then
        printf '%s' "$((NOW + $3))" > "$HOME/clock"
        exit 1
      fi
      [ "$NOW" -ge "$TEST_DESKTOP_ANSWERS_AT" ] || printf '%s' "$TEST_DESKTOP_ANSWERS_AT" > "$HOME/clock"
      exit 0
    fi
    [ "$2" = 5999 ] || { [ "$2" = 4888 ] && { [ "$NOW" -ge "$TEST_READY_AT" ] || [ -e "$HOME/.weave/userdata/server-runtime.json" ]; }; } ;;
  */desktop-update-in-progress)
    printf 'marker %s\\n' "$(cat "$HOME/clock")" >> "$HOME/events"
    exec "$TEST_REAL_NODE" --require "$HOME/clock.cjs" "$@" ;;
  *) exec "$TEST_REAL_NODE" --require "$HOME/clock.cjs" "$@" ;;
esac`,
    );
    executable(
      "sleep",
      `awk -v seconds="$1" '{ printf "%.0f", $1 + seconds * 1000 }' "$HOME/clock" > "$HOME/clock.next"
mv "$HOME/clock.next" "$HOME/clock"
if [ -n "$TEST_REFRESH_MARKER_AT" ] && [ "$(cat "$HOME/clock")" -eq "$TEST_REFRESH_MARKER_AT" ]; then
  printf '{"startedAt":%s,"expiresAt":%s}' "$TEST_REFRESH_MARKER_AT" "$((TEST_REFRESH_MARKER_AT + 60000))" > "$HOME/.weave/runtime/desktop-update-in-progress"
fi
if [ "$TEST_CLEAR_MARKER" = 1 ] && [ "$(cat "$HOME/clock")" -ge "$TEST_READY_AT" ]; then
  rm -f "$HOME/.weave/runtime/desktop-update-in-progress"
fi
if [ -n "$TEST_CLOCK_JUMP" ] && [ ! -e "$HOME/jumped" ]; then
  printf '%s' "$TEST_CLOCK_JUMP" > "$HOME/clock"
  touch "$HOME/jumped"
fi`,
    );
    executable("nohup", 'printf "%s" "$$" > "$HOME/started-server"');
    // The test process stands in for a recorded server; report the serve command it would run.
    executable(
      "ps",
      `if [ -n "$TEST_FOREIGN_OWNER" ] && [ "$*" = "-o ruid= -o uid= -p $TEST_SERVER_PID" ]; then
  uid="$(id -u)"
  foreign="$((uid + 1))"
  if [ "$TEST_FOREIGN_OWNER" = real ]; then
    printf '%s %s\\n' "$foreign" "$uid"
  else
    printf '%s %s\\n' "$uid" "$foreign"
  fi
  exit 0
fi
if [ "$*" = "-ww -o args= -p $TEST_SERVER_PID" ]; then
  if [ "$TEST_DESKTOP_SERVER" = 1 ]; then
    printf '/Applications/Weavewing.app/Contents/MacOS/Weavewing app.asar/apps/server/dist/bin.mjs --bootstrap-fd 3\\n'
  else
    printf '/bin/sh %s/.weave/ssh-launch/test-target/run-weave.sh serve --host 127.0.0.1 --port 5999\\n' "$HOME"
  fi
  exit 0
fi
PATH=/usr/bin:/bin exec ps "$@"`,
    );
    if (options.recordedKind) {
      const state = NodePath.join(home, ".weave/ssh-launch/test-target");
      NodeFS.mkdirSync(state, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(state, "pid"), String(process.pid));
      NodeFS.writeFileSync(NodePath.join(state, "port"), "5999");
      NodeFS.writeFileSync(NodePath.join(state, "managed"), options.recordedKind);
      const runner = script.split("cat >\"$RUNNER_NEXT\" <<'SH'\n")[1]?.split("\nSH\n")[0];
      if (!runner) throw new Error("runner missing");
      NodeFS.writeFileSync(NodePath.join(state, "run-weave.sh"), runner + "\n");
    }
    if (options.archive) {
      executable("node", 'printf "unexpected host node invocation\\n" >&2; exit 1');
      executable(
        "curl",
        `printf 'download\\n' >> "$HOME/events"
printf 404
printf 'curl: (22) The requested URL returned error: 404\\n' >&2
exit 22`,
      );
      NodeFS.writeFileSync(
        NodePath.join(home, "helper.ts"),
        `
import * as Effect from "effect/Effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Command } from "effect/cli";
import { sshHelperCommand } from ${JSON.stringify(NodePath.join(root, "apps/server/src/cli/sshHelper.ts"))};
await Effect.runPromise(Command.runWith(sshHelperCommand, { version: "1.2.3" })(process.argv.slice(2)).pipe(Effect.provide(NodeServices.layer)));
`,
      );
      const fakeWeave = `#!/bin/sh
set -eu
if [ "$1" = --version ]; then printf 1.2.3; exit; fi
if [ "$1" = auth ]; then
  case "$0" in */.weave/bin/t3 | */.weave/command/weavewing) printf '{"credential":"desktop"}' ;; *) printf '{"credential":"runner"}' ;; esac
  exit
fi
[ "$1" = __ssh-helper ]
case "$2" in
  update-remaining) printf 'marker %s\\n' "$(cat "$HOME/clock")" >> "$HOME/events"; exec "$TEST_REAL_NODE" --require "$HOME/clock.cjs" "$HOME/helper.ts" "$2" "$3" ;;
  home-owned) exec "$TEST_REAL_NODE" "$HOME/helper.ts" "$2" "$3" ;;
  runtime-port | pick-port) exec "$HOME/bin/test-node" - "$3" ;;
  wait-ready)
    case "$0" in */.weave/bin/t3 | */.weave/command/weavewing) export TEST_DESKTOP_WAIT=1 ;; esac
    exec "$HOME/bin/test-node" - "$3" "$4" ;;
  *) exit 1 ;;
esac
`;
      const installWeave = (directory: string, name = "weave") => {
        NodeFS.mkdirSync(directory, { recursive: true });
        NodeFS.writeFileSync(NodePath.join(directory, name), fakeWeave, { mode: 0o755 });
      };
      if (!options.archiveMissing) {
        const version = NodePath.join(home, ".weave/runtime/weavewing-versions/1.2.3");
        installWeave(version);
        NodeFS.writeFileSync(NodePath.join(version, ".install-complete"), "1.2.3");
      }
      if (options.desktopApp) {
        if (options.desktopLauncher === "legacy")
          installWeave(NodePath.join(home, ".weave/bin"), "t3");
        else installWeave(NodePath.join(home, ".weave/command"), "weavewing");
      }
    }
    using _serving = options.serviceServing
      ? holdLock(NodePath.join(runtime, "service-serving.lock"))
      : undefined;
    const result = NodeChildProcess.spawnSync("/bin/sh", ["-s", "--", "test-target"], {
      input: `kill() {
  if [ "$1" = -0 ]; then command kill "$@"; else
    printf 'kill %s\\n' "$*" >> "$HOME/events"
    return 1
  fi
}
${script}`,
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        HOME: home,
        PATH: `${bin}:/usr/bin:/bin`,
        TEST_REAL_NODE: process.execPath,
        TEST_CLEAR_MARKER: options.clearMarkerOnReady ? "1" : "0",
        TEST_REFRESH_MARKER_AT: String(options.refreshMarkerAt ?? ""),
        TEST_CLOCK_JUMP: options.clockJump === undefined ? "" : String(options.clockJump),
        TEST_SERVER_PID: String(process.pid),
        TEST_FOREIGN_OWNER: options.foreignOwner ?? "",
        TEST_READY_AT: String(options.readyAt ?? 1_000_000),
        TEST_INITIAL_PORT: options.initialPort === undefined ? "" : String(options.initialPort),
        TEST_PUBLISH_AFTER_FIRST_READ: options.publishAfterFirstRuntimeRead ? "1" : "0",
        TEST_DESKTOP_SERVER: options.desktopApp === "running" ? "1" : "0",
        TEST_DESKTOP_ANSWERS_AT:
          options.desktopAnswersAt === undefined ? "" : String(options.desktopAnswersAt),
      },
    });
    if (result.error || (result.status !== 0 && !options.allowFailure))
      throw new Error(
        `launcher failed: ${result.error ?? result.status}\n${result.stderr}\n${result.stdout}\n${NodeFS.readFileSync(NodePath.join(home, "events"), "utf8")}`,
      );
    return {
      status: result.status,
      stderr: result.stderr,
      output: result.status === 0 ? JSON.parse(result.stdout.trim()) : undefined,
      events: NodeFS.readFileSync(NodePath.join(home, "events"), "utf8").trim().split("\n"),
      now: Number(NodeFS.readFileSync(NodePath.join(home, "clock"), "utf8")),
      markerExists: NodeFS.existsSync(markerPath),
    };
  } finally {
    NodeFS.rmSync(home, { recursive: true, force: true });
  }
}

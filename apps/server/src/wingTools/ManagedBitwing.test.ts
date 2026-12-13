import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ProcessRunner from "../processRunner.ts";
import { makeManagedBitwing, PINNED_BITWING } from "./ManagedBitwing.ts";

// A stand-in Go toolchain: `mode` picks a failure, `calls` and `env` record what Weavewing ran.
const fakeGo = (sum: string) => `#!/bin/sh
here="$(cd "$(dirname "$0")/.." && pwd)"
mode="$(cat "$here/mode" 2>/dev/null)"
echo "$*" >> "$here/calls"
case "$1" in
  env) printf '%s\\n%s\\n' "$here" "$(cat "$here/goversion")" ;;
  mod)
    [ "$mode" = offline ] && { echo "dial tcp: lookup proxy.golang.org: no such host" >&2; exit 1; }
    [ "$mode" = badsum ] && { printf '{"Sum":"h1:tampered="}'; exit 0; }
    printf '{"Sum":"${sum}"}' ;;
  install)
    env | grep '^GO\\|^CGO' | sort > "$here/env"
    [ "$mode" = fail ] && { echo "compile error" >&2; exit 1; }
    mkdir -p "$GOBIN" && printf '#!/bin/sh\\necho built\\n' > "$GOBIN/bitwing" && chmod 755 "$GOBIN/bitwing" ;;
esac
`;

const harness = Effect.fn("harness")(function* (input: { readonly go?: string | null } = {}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "weave-managed-bitwing-" });
  const goRoot = path.join(root, "goroot");
  const shims = path.join(root, "shims");
  const tools = path.join(root, "home", "tools", "bitwing");
  yield* fs.makeDirectory(path.join(goRoot, "bin"), { recursive: true });
  yield* fs.makeDirectory(shims);
  if (input.go !== null) {
    yield* fs.writeFileString(path.join(goRoot, "goversion"), input.go ?? "go1.27.4");
    yield* fs.writeFileString(path.join(goRoot, "bin", "go"), fakeGo(PINNED_BITWING.sum));
    // Like a version manager's shim, the PATH entry only forwards to the real toolchain.
    yield* fs.writeFileString(path.join(shims, "go"), `#!/bin/sh\nexec "${goRoot}/bin/go" "$@"\n`);
    for (const file of [path.join(goRoot, "bin", "go"), path.join(shims, "go")]) {
      yield* fs.chmod(file, 0o755);
    }
  }
  let builds = 0;
  const started = yield* Deferred.make<void>();
  let gate: Deferred.Deferred<void> | null = null;
  const real = yield* ProcessRunner.make();
  const runner: ProcessRunner.ProcessRunner["Service"] = {
    run: (request) =>
      Effect.gen(function* () {
        if (request.args[0] === "install") {
          builds++;
          yield* Deferred.succeed(started, undefined);
          if (gate !== null) yield* Deferred.await(gate);
        }
        return yield* real.run(request);
      }),
  };
  const managed = yield* makeManagedBitwing({ directory: tools }).pipe(
    Effect.provideService(ProcessRunner.ProcessRunner, runner),
  );
  const withPath = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.provideService(HostProcess.Environment, { PATH: shims }));
  const versionDirectory = path.join(tools, PINNED_BITWING.version);
  return {
    fs,
    path,
    tools,
    versionDirectory,
    executable: path.join(versionDirectory, "bin", "bitwing"),
    builds: () => builds,
    mode: (mode: string) => fs.writeFileString(path.join(goRoot, "mode"), mode),
    goEnv: fs.readFileString(path.join(goRoot, "env")),
    hold: Effect.gen(function* () {
      const held = yield* Deferred.make<void>();
      gate = held;
      return { started: Deferred.await(started), release: Deferred.succeed(held, undefined) };
    }),
    install: withPath(managed.install),
    remove: withPath(managed.remove),
    owned: withPath(managed.executable),
    leftovers: fs
      .readDirectory(tools)
      .pipe(Effect.map((entries) => entries.filter((entry) => entry.startsWith(".install-")))),
    reason: <A>(effect: Effect.Effect<A, { readonly reason: string }>) =>
      effect.pipe(
        Effect.flip,
        Effect.map((error) => error.reason),
      ),
    error: <A, E>(effect: Effect.Effect<A, E>) => Effect.flip(effect),
  };
});

it.layer(NodeServices.layer)("ManagedBitwing", (it) => {
  it.effect("builds the pinned Bitwing into its own directory with a locked-down Go", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.install;
      expect(yield* h.owned).toBe(h.executable);
      const env = yield* h.goEnv;
      for (const line of [
        "GOTOOLCHAIN=local",
        "GOENV=off",
        "GOPROXY=https://proxy.golang.org",
        "GOSUMDB=sum.golang.org",
        "CGO_ENABLED=0",
        "GOFLAGS=-mod=mod -modcacherw",
      ]) {
        expect(env).toContain(line);
      }
      expect(yield* h.leftovers).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("shares one build between concurrent installs and skips an existing copy", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* Effect.all([h.install, h.install, h.install], { concurrency: "unbounded" });
      yield* h.install;
      expect(h.builds()).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("explains a missing or outdated Go and installs nothing", () =>
    Effect.gen(function* () {
      const missing = yield* harness({ go: null });
      expect(yield* missing.reason(missing.install)).toBe("go-missing");
      const old = yield* harness({ go: "go1.24.9" });
      expect(yield* old.reason(old.install)).toBe("go-too-old");
      expect(old.builds()).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "leaves nothing behind when offline, when the source does not match, or when Go fails",
    () =>
      Effect.gen(function* () {
        for (const [mode, reason] of [
          ["offline", "offline"],
          ["badsum", "provenance"],
          ["fail", "build-failed"],
        ] as const) {
          const h = yield* harness();
          yield* h.mode(mode);
          const error = yield* h.error(h.install);
          expect(error.reason).toBe(reason);
          // Go's output, which can carry hosts and paths, never reaches the client message.
          expect(error.message).not.toMatch(
            /proxy\.golang\.org|no such host|compile error|tampered/,
          );
          expect(yield* h.fs.exists(h.versionDirectory)).toBe(false);
          expect(yield* h.leftovers).toEqual([]);
        }
      }).pipe(Effect.scoped),
  );

  it.effect("leaves nothing behind when the install is cancelled mid-build", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const gate = yield* h.hold;
      const install = yield* Effect.forkChild(h.install);
      yield* gate.started;
      yield* Fiber.interrupt(install);
      expect(yield* h.fs.exists(h.versionDirectory)).toBe(false);
      expect(yield* h.leftovers).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("clears staging its own crashed build left and keeps directories it did not make", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const crashed = h.path.join(h.tools, ".install-crashed");
      yield* h.fs.makeDirectory(h.path.join(crashed, "modcache"), { recursive: true });
      yield* h.fs.writeFileString(h.path.join(crashed, ".weave-bitwing-staging"), "");
      const foreign = h.path.join(h.tools, ".install-someone-else");
      yield* h.fs.makeDirectory(foreign);
      yield* h.fs.writeFileString(h.path.join(foreign, "data"), "keep");
      yield* h.install;
      expect(yield* h.leftovers).toEqual([".install-someone-else"]);
      expect(yield* h.fs.readFileString(h.path.join(foreign, "data"))).toBe("keep");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses to remove a version directory holding files it did not write", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.install;
      const added = h.path.join(h.versionDirectory, "notes.txt");
      yield* h.fs.writeFileString(added, "mine");
      expect(yield* h.owned).toBeNull();
      expect(yield* h.reason(h.remove)).toBe("not-owned");
      expect(yield* h.fs.readFileString(added)).toBe("mine");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a removal while an install runs, and lets the install finish", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const gate = yield* h.hold;
      const install = yield* Effect.forkChild(h.install);
      yield* gate.started;
      expect(yield* h.reason(h.remove)).toBe("busy");
      yield* gate.release;
      yield* Fiber.join(install);
      expect(yield* h.owned).toBe(h.executable);
      yield* h.remove;
      expect(yield* h.owned).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("removes only its own copy and keeps everything else in the tools directory", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.install;
      const neighbour = h.path.join(h.tools, "notes.txt");
      yield* h.fs.writeFileString(neighbour, "keep");
      yield* h.remove;
      expect(yield* h.fs.exists(h.versionDirectory)).toBe(false);
      expect(yield* h.fs.readFileString(neighbour)).toBe("keep");
      expect(yield* h.owned).toBeNull();
      yield* h.remove;
    }).pipe(Effect.scoped),
  );

  it.effect("refuses to use, replace or remove a copy whose contents it cannot prove", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.install;
      yield* h.fs.writeFileString(h.executable, "#!/bin/sh\necho swapped\n");
      expect(yield* h.owned).toBeNull();
      expect(yield* h.reason(h.remove)).toBe("not-owned");
      expect(yield* h.reason(h.install)).toBe("not-owned");
      expect(yield* h.fs.readFileString(h.executable)).toContain("swapped");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a version directory that is a symlink and leaves its target alone", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const elsewhere = h.path.join(h.path.dirname(h.tools), "elsewhere");
      yield* h.fs.makeDirectory(h.path.join(elsewhere, "bin"), { recursive: true });
      yield* h.fs.writeFileString(h.path.join(elsewhere, "bin", "bitwing"), "theirs");
      yield* h.fs.makeDirectory(h.tools, { recursive: true });
      yield* h.fs.symlink(elsewhere, h.versionDirectory);
      expect(yield* h.owned).toBeNull();
      expect(yield* h.reason(h.remove)).toBe("not-owned");
      expect(yield* h.reason(h.install)).toBe("not-owned");
      expect(yield* h.fs.readFileString(h.path.join(elsewhere, "bin", "bitwing"))).toBe("theirs");
      expect(Exit.isSuccess(yield* Effect.exit(h.fs.lstat(h.versionDirectory)))).toBe(true);
    }).pipe(Effect.scoped),
  );
});

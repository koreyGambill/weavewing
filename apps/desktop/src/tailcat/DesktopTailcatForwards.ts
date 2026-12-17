import { type DesktopTailcatForwardResult, TAILCAT_SERVED_PORT } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { bundledTailcatPath } from "./tailcatBinary.ts";

// tailcat prints its listener before it reaches the server, so this only waits for the process.
const LISTENER_TIMEOUT = Duration.seconds(15);
const FORWARDING_LINE = /^# forwarding (127\.0\.0\.1:\d+) -> /;

/** The loopback listener `tailcat forward` reports on stderr, as an HTTP base URL. */
export const parseForwardListener = (line: string): Option.Option<string> => {
  const match = FORWARDING_LINE.exec(line.trim());
  return match === null ? Option.none() : Option.some(`http://${match[1]}/`);
};

const isMissingBinary = (cause: unknown) =>
  (PlatformError.isPlatformError(cause) && cause.reason._tag === "NotFound") ||
  (cause instanceof Error &&
    "code" in cause &&
    (cause.code === "ENOENT" || cause.code === "ENOTDIR"));

export class DesktopTailcatForwards extends Context.Service<
  DesktopTailcatForwards,
  {
    readonly open: (address: string) => Effect.Effect<DesktopTailcatForwardResult>;
    readonly close: (id: string) => Effect.Effect<void>;
  }
>()("@weave/desktop/tailcat/DesktopTailcatForwards") {}

/**
 * Runs `tailcat forward` for the renderer. Each forward ends when the renderer closes it, when the
 * window reloads or goes away (whose finalizers never ran), or when the app quits.
 */
export const make = Effect.fn("DesktopTailcatForwards.make")(function* (binary: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const layerScope = yield* Effect.scope;
  const forwards = yield* Ref.make(new Map<string, Scope.Closeable>());
  let nextId = 0;
  let watched: Electron.WebContents | null = null;

  const closeAll = Effect.gen(function* () {
    const open = yield* Ref.getAndSet(forwards, new Map());
    yield* Effect.forEach(open.values(), (scope) => Scope.close(scope, Exit.void), {
      discard: true,
    });
  });
  yield* Effect.addFinalizer(() => closeAll);

  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const watchRenderer = Effect.gen(function* () {
    const window = yield* electronWindow.currentMainOrFirst;
    if (Option.isNone(window) || window.value.webContents.isDestroyed()) return;
    const webContents = window.value.webContents;
    if (watched === webContents) return;
    watched = webContents;
    const onNavigation = (
      event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ) => {
      if (event.isMainFrame && !event.isSameDocument) runFork(closeAll);
    };
    const onGone = () => runFork(closeAll);
    webContents.on("did-start-navigation", onNavigation);
    webContents.on("render-process-gone", onGone);
    webContents.once("destroyed", () => {
      webContents.removeListener("did-start-navigation", onNavigation);
      webContents.removeListener("render-process-gone", onGone);
      if (watched === webContents) watched = null;
      runFork(closeAll);
    });
  });

  const start = Effect.fn("DesktopTailcatForwards.start")(function* (
    address: string,
    scope: Scope.Scope,
  ) {
    const child = yield* spawner
      .spawn(
        // `--` keeps the address an argument, whatever it starts with.
        ChildProcess.make(binary, ["forward", "--", address, `0:${TAILCAT_SERVED_PORT}`], {
          detached: false,
          shell: false,
          stdin: "ignore",
          stdout: "ignore",
          stderr: "pipe",
        }),
      )
      .pipe(Scope.provide(scope));
    // Only the listener line is read; tailcat's other output can carry the address.
    return yield* child.stderr.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.map(parseForwardListener),
      Stream.filter(Option.isSome),
      Stream.map((listener) => listener.value),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
      Effect.timeout(LISTENER_TIMEOUT),
    );
  });

  const open = Effect.fn("DesktopTailcatForwards.open")(function* (address: string) {
    yield* watchRenderer;
    const scope = yield* Scope.fork(layerScope);
    const exit = yield* Effect.exit(start(address, scope));
    if (Exit.isFailure(exit)) {
      yield* Scope.close(scope, Exit.void);
      const missing = exit.cause.reasons.some(
        (reason) => reason._tag === "Fail" && isMissingBinary(reason.error),
      );
      // The cause can echo tailcat's arguments, which hold the address, so only its kind is logged.
      yield* Effect.logWarning("tailcat forward did not start", {
        reason: missing ? "not-installed" : "failed",
      });
      return { type: "failed", reason: missing ? "not-installed" : "failed" } as const;
    }
    const id = `tailcat-${++nextId}`;
    yield* Ref.update(forwards, (current) => new Map(current).set(id, scope));
    return { type: "opened", id, httpBaseUrl: exit.value } as const;
  });

  const close = Effect.fn("DesktopTailcatForwards.close")(function* (id: string) {
    const scope = yield* Ref.modify(forwards, (current) => {
      const next = new Map(current);
      const found = next.get(id);
      next.delete(id);
      return [found, next] as const;
    });
    if (scope !== undefined) yield* Scope.close(scope, Exit.void);
  });

  return DesktopTailcatForwards.of({ open, close });
});

export const layer = Layer.effect(
  DesktopTailcatForwards,
  Effect.flatMap(DesktopEnvironment.DesktopEnvironment, (environment) =>
    make(bundledTailcatPath(environment) ?? "tailcat"),
  ),
);

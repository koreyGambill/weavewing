import { type DesktopTailcatForwardResult, TAILCAT_SERVED_PORT } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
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

interface Owner {
  readonly contents: number;
  readonly document: number;
}

const isMissingBinary = (cause: unknown) =>
  (PlatformError.isPlatformError(cause) && cause.reason._tag === "NotFound") ||
  (cause instanceof Error &&
    "code" in cause &&
    (cause.code === "ENOENT" || cause.code === "ENOTDIR"));

/** The document that asked for a forward; replacing or losing it closes the forward. */
export interface DesktopTailcatForwardSender {
  /** Its web contents' id. */
  readonly id: number;
  /** False once the document that sent the request has navigated away or gone. */
  readonly isCurrentDocument: () => boolean;
}

export class DesktopTailcatForwards extends Context.Service<
  DesktopTailcatForwards,
  {
    readonly open: (
      address: string,
      sender: DesktopTailcatForwardSender,
    ) => Effect.Effect<DesktopTailcatForwardResult>;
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
  const forwards = yield* Ref.make(
    new Map<string, { readonly scope: Scope.Closeable; readonly owner: Owner }>(),
  );
  let nextId = 0;
  let watched: Electron.WebContents | null = null;
  // Counts the documents each web contents has committed, so a forward belongs to one of them.
  const documents = new Map<number, number>();

  const closeWhere = Effect.fn("DesktopTailcatForwards.closeWhere")(function* (
    matches: (owner: Owner) => boolean,
  ) {
    const closing = yield* Ref.modify(forwards, (current) => {
      const kept = new Map(current);
      const gone = [...current].filter(([, forward]) => matches(forward.owner));
      for (const [id] of gone) kept.delete(id);
      return [gone.map(([, forward]) => forward.scope), kept] as const;
    });
    yield* Effect.forEach(closing, (scope) => Scope.close(scope, Exit.void), { discard: true });
  });
  yield* Effect.addFinalizer(() => closeWhere(() => true));

  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const watchRenderer = Effect.gen(function* () {
    const window = yield* electronWindow.currentMainOrFirst;
    if (Option.isNone(window) || window.value.webContents.isDestroyed()) return;
    const webContents = window.value.webContents;
    if (watched === webContents) return;
    watched = webContents;
    const contents = webContents.id;
    documents.set(contents, documents.get(contents) ?? 0);
    const closeOwned = closeWhere((owner) => owner.contents === contents);
    const onNavigation = (
      event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ) => {
      if (event.isMainFrame && !event.isSameDocument) runFork(closeOwned);
    };
    // The old document can still ask for a forward until the new one commits.
    const onCommit = () => {
      const document = (documents.get(contents) ?? 0) + 1;
      documents.set(contents, document);
      runFork(closeWhere((owner) => owner.contents === contents && owner.document < document));
    };
    const onGone = () => runFork(closeOwned);
    webContents.on("did-start-navigation", onNavigation);
    webContents.on("did-navigate", onCommit);
    webContents.on("render-process-gone", onGone);
    webContents.once("destroyed", () => {
      webContents.removeListener("did-start-navigation", onNavigation);
      webContents.removeListener("did-navigate", onCommit);
      webContents.removeListener("render-process-gone", onGone);
      if (watched === webContents) watched = null;
      documents.delete(contents);
      runFork(closeOwned);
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

  const open = Effect.fn("DesktopTailcatForwards.open")(function* (
    address: string,
    sender: DesktopTailcatForwardSender,
  ) {
    yield* watchRenderer;
    const document = documents.get(sender.id);
    // Only a document the watcher sees replaced can own a forward.
    if (document === undefined || !sender.isCurrentDocument()) {
      return { type: "failed", reason: "failed" } as const;
    }
    const owner: Owner = { contents: sender.id, document };
    const scope = yield* Scope.fork(layerScope);
    // Registered before tailcat reports its listener, so a reload while it starts closes it too.
    const id = `tailcat-${++nextId}`;
    yield* Ref.update(forwards, (current) => new Map(current).set(id, { scope, owner }));
    // Closing the scope ends the wait even when tailcat's output never closes.
    const closed = yield* Deferred.make<void>();
    yield* Scope.addFinalizer(scope, Deferred.succeed(closed, undefined));
    const exit = yield* Effect.exit(
      Effect.raceFirst(
        start(address, scope).pipe(Effect.asSome),
        Deferred.await(closed).pipe(Effect.as(Option.none<string>())),
      ),
    );
    if (Exit.isSuccess(exit)) {
      const stillOpen = (yield* Ref.get(forwards)).has(id);
      if (Option.isSome(exit.value) && stillOpen) {
        return { type: "opened", id, httpBaseUrl: exit.value.value } as const;
      }
      yield* Scope.close(scope, Exit.void);
      return { type: "failed", reason: "failed" } as const;
    }
    yield* Ref.update(forwards, (current) => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });
    yield* Scope.close(scope, Exit.void);
    const missing = exit.cause.reasons.some(
      (reason) => reason._tag === "Fail" && isMissingBinary(reason.error),
    );
    // The cause can echo tailcat's arguments, which hold the address, so only its kind is logged.
    yield* Effect.logWarning("tailcat forward did not start", {
      reason: missing ? "not-installed" : "failed",
    });
    return { type: "failed", reason: missing ? "not-installed" : "failed" } as const;
  });

  const close = Effect.fn("DesktopTailcatForwards.close")(function* (id: string) {
    const scope = yield* Ref.modify(forwards, (current) => {
      const next = new Map(current);
      const found = next.get(id);
      next.delete(id);
      return [found?.scope, next] as const;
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

// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - hands raw sockets to the Node HTTP server, and each socket's deadline runs in its Node callbacks, outside any fiber.
import type * as NodeHttp from "node:http";
import * as NodeNet from "node:net";

import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import { markRemotePeerSocket } from "../auth/utils.ts";

/** Connections tailcat may hold open at once; the main listener's capacity is never shared. */
export const TAILCAT_MAX_CONNECTIONS = 64;
/** A tailcat connection must send a complete request head within this, or it is closed. */
export const TAILCAT_REQUEST_DEADLINE = Duration.seconds(10);

export class TailcatListenerError extends Schema.TaggedError<TailcatListenerError>()(
  "TailcatListenerError",
  {
    reason: Schema.Literals(["not-attached", "listen"]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason === "not-attached"
      ? "The tailcat listener has no HTTP server to hand connections to."
      : "The tailcat listener could not listen on loopback.";
  }
}

/**
 * A second loopback listener for `tailcat serve` to target. Every connection it accepts is a remote
 * peer's: the auth layer gives it no local exemption, and tailcat traffic is capped and timed
 * separately, so it can never use up the main listener that this machine's own clients need.
 */
export class TailcatListener extends Context.Service<
  TailcatListener,
  {
    /** Called once from the HTTP server factory with the server that serves these connections. */
    readonly attach: (server: NodeHttp.Server) => void;
    /** Starts listening on first use and returns the loopback port. */
    readonly port: Effect.Effect<number, TailcatListenerError>;
  }
>()("weave/tailcat/TailcatListener") {}

interface TailcatListenerLimits {
  readonly maxConnections: number;
  readonly requestDeadline: Duration.Input;
}

const make = Effect.fn("TailcatListener.make")(function* (limits: TailcatListenerLimits) {
  let httpServer: NodeHttp.Server | undefined;
  const deadlines = new Map<NodeNet.Socket, ReturnType<typeof setTimeout>>();
  const sockets = new Set<NodeNet.Socket>();
  const deadlineMs = Duration.toMillis(Duration.fromInputUnsafe(limits.requestDeadline));

  const clearDeadline = (socket: unknown) => {
    if (!(socket instanceof NodeNet.Socket)) return;
    const timer = deadlines.get(socket);
    if (timer === undefined) return;
    clearTimeout(timer);
    deadlines.delete(socket);
  };

  const attach = (server: NodeHttp.Server) => {
    httpServer = server;
    server.on("request", (request: NodeHttp.IncomingMessage) => clearDeadline(request.socket));
    server.on("upgrade", (request: NodeHttp.IncomingMessage) => clearDeadline(request.socket));
  };

  const start = Effect.gen(function* () {
    const target = httpServer;
    if (target === undefined) return yield* new TailcatListenerError({ reason: "not-attached" });
    const listener = NodeNet.createServer((socket) => {
      markRemotePeerSocket(socket);
      sockets.add(socket);
      deadlines.set(
        socket,
        setTimeout(() => socket.destroy(), deadlineMs),
      );
      socket.once("close", () => {
        clearDeadline(socket);
        sockets.delete(socket);
      });
      target.emit("connection", socket);
    });
    listener.maxConnections = limits.maxConnections;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        listener.close();
        for (const socket of sockets) socket.destroy();
      }),
    );
    return yield* Effect.callback<number, TailcatListenerError>((resume) => {
      listener.once("error", (cause) =>
        resume(Effect.fail(new TailcatListenerError({ reason: "listen", cause }))),
      );
      listener.listen(0, "127.0.0.1", () => {
        const address = listener.address();
        resume(
          typeof address === "object" && address !== null
            ? Effect.succeed(address.port)
            : Effect.fail(new TailcatListenerError({ reason: "listen" })),
        );
      });
    });
  });

  const scope = yield* Effect.scope;
  const port = yield* Effect.cached(start.pipe(Effect.provideService(Scope.Scope, scope)));
  return TailcatListener.of({
    attach,
    port: port.pipe(Effect.withSpan("TailcatListener.port")),
  });
});

/** The listener with its own limits; tests pass small ones. */
export const layerWithLimits = (limits: TailcatListenerLimits) =>
  Layer.effect(TailcatListener, make(limits));

export const layer = layerWithLimits({
  maxConnections: TAILCAT_MAX_CONNECTIONS,
  requestDeadline: TAILCAT_REQUEST_DEADLINE,
});

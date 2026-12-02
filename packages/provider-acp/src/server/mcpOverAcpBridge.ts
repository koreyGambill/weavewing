// @effect-diagnostics globalJsonInEffect:off
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type * as AcpSchema from "effect-acp/compat";

import * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import { discardResponseBody, responsePayloads } from "@t3tools/shared/mcpResponsePayloads";

const MAX_CONNECTIONS = 16;
const MAX_MESSAGE_BYTES = 8 * 1024 * 1024;

interface JsonRpcEnvelope {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
  readonly error?: unknown;
  readonly result?: unknown;
}

interface Connection {
  readonly mutex: Semaphore.Semaphore;
  sessionId: string | null;
  protocolVersion: string | null;
  nextRequestId: number;
}

export class AcpMcpOverAcpError extends Schema.TaggedError<AcpMcpOverAcpError>()(
  "AcpMcpOverAcpError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

const isAcpMcpOverAcpError = Schema.is(AcpMcpOverAcpError);

const bridgeError = (cause: unknown): AcpMcpOverAcpError =>
  isAcpMcpOverAcpError(cause)
    ? cause
    : new AcpMcpOverAcpError({
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      });

const asEnvelope = (value: unknown): JsonRpcEnvelope | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRpcEnvelope)
    : null;

function protocolVersionOf(payload: unknown): string | null {
  const result = asEnvelope(payload)?.result;
  if (typeof result !== "object" || result === null || Array.isArray(result)) return null;
  const protocolVersion = (result as { readonly protocolVersion?: unknown }).protocolVersion;
  return typeof protocolVersion === "string" && protocolVersion.length > 0 ? protocolVersion : null;
}

function errorMessage(error: unknown): string {
  if (typeof error !== "object" || error === null || Array.isArray(error)) {
    return "The MCP server returned an error.";
  }
  const message = (error as { readonly message?: unknown }).message;
  return typeof message === "string" && message.length > 0
    ? message
    : "The MCP server returned an error.";
}

export interface AcpMcpOverAcpBridgeOptions {
  readonly endpoint: string;
  readonly authorization: string;
  readonly deferMcpTools?: boolean;
  readonly allocateConnectionId: Effect.Effect<string>;
  readonly fetchImplementation?: (url: string, init?: RequestInit) => Promise<Response>;
}

export interface AcpMcpOverAcpBridge {
  readonly connect: (
    request: AcpSchema.ConnectMcpRequest,
  ) => Effect.Effect<AcpSchema.ConnectMcpResponse, AcpMcpOverAcpError>;
  readonly message: (
    request: AcpSchema.MessageMcpRequest,
    onNotification?: (notification: AcpSchema.MessageMcpNotification) => Effect.Effect<void>,
  ) => Effect.Effect<AcpSchema.MessageMcpResponse, AcpMcpOverAcpError>;
  readonly notification: (
    request: AcpSchema.MessageMcpNotification,
  ) => Effect.Effect<void, AcpMcpOverAcpError>;
  readonly disconnect: (
    request: AcpSchema.DisconnectMcpRequest,
  ) => Effect.Effect<AcpSchema.DisconnectMcpResponse, AcpMcpOverAcpError>;
  readonly dispose: Effect.Effect<void>;
}

export const makeAcpMcpOverAcpBridge = Effect.fn("AcpMcpOverAcpBridge.make")(function* (
  options: AcpMcpOverAcpBridgeOptions,
): Effect.fn.Return<AcpMcpOverAcpBridge> {
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const connections = yield* Effect.sync(() => new Map<string, Connection>());

  const connectionFor = (connectionId: string): Effect.Effect<Connection, AcpMcpOverAcpError> =>
    Effect.suspend(() => {
      const connection = connections.get(connectionId);
      return connection === undefined
        ? Effect.fail(
            new AcpMcpOverAcpError({
              message: `Unknown MCP-over-ACP connection "${connectionId}".`,
            }),
          )
        : Effect.succeed(connection);
    });

  // Only initialization needs ordering; negotiated calls may wait independently.
  const untilNegotiated = <A, E>(connection: Connection, effect: Effect.Effect<A, E>) =>
    Effect.suspend(() =>
      connection.protocolVersion === null ? connection.mutex.withPermits(1)(effect) : effect,
    );

  const send = (
    connection: Connection,
    message: unknown,
    onPayload: (payload: unknown) => Effect.Effect<boolean>,
  ): Effect.Effect<void, AcpMcpOverAcpError> =>
    untilNegotiated(
      connection,
      Effect.scoped(
        Effect.gen(function* () {
          const body = JSON.stringify(message);
          if (Buffer.byteLength(body) > MAX_MESSAGE_BYTES) {
            return yield* new AcpMcpOverAcpError({
              message: "MCP-over-ACP message exceeds 8 MiB.",
            });
          }
          // Scope the AbortController across both the header wait and response body read
          // so interrupting mid-stream or stopping early on a reply aborts the request first,
          // without waiting for reader.cancel() to settle.
          let finishedCleanly = false;
          const controller = yield* Effect.acquireRelease(
            Effect.sync(() => new AbortController()),
            (abortController) =>
              finishedCleanly || abortController.signal.aborted
                ? Effect.void
                : Effect.sync(() => abortController.abort()),
          );
          const abortRequest = () => {
            if (!controller.signal.aborted) {
              controller.abort();
            }
          };
          const response = yield* Effect.tryPromise({
            try: () =>
              fetchImplementation(options.endpoint, {
                method: "POST",
                signal: controller.signal,
                headers: {
                  "content-type": "application/json",
                  accept: "application/json, text/event-stream",
                  authorization: options.authorization,
                  ...(options.deferMcpTools === true
                    ? { [McpProviderSession.MCP_TOOL_EXPOSURE_HEADER]: "deferred" }
                    : {}),
                  ...(connection.sessionId === null
                    ? {}
                    : { "mcp-session-id": connection.sessionId }),
                  ...(connection.protocolVersion === null
                    ? {}
                    : { "mcp-protocol-version": connection.protocolVersion }),
                },
                body,
              }),
            catch: bridgeError,
          });
          connection.sessionId = response.headers.get("mcp-session-id") ?? connection.sessionId;
          if (!response.ok) {
            abortRequest();
            yield* discardResponseBody(response);
            return yield* new AcpMcpOverAcpError({
              message: `T3 Code MCP endpoint responded with HTTP ${response.status}.`,
            });
          }
          let stoppedEarly = false;
          yield* responsePayloads(response, bridgeError, { onCancel: abortRequest }).pipe(
            Stream.mapEffect((payload) => {
              connection.protocolVersion = protocolVersionOf(payload) ?? connection.protocolVersion;
              return onPayload(payload).pipe(
                Effect.tap((stop) =>
                  stop
                    ? Effect.sync(() => {
                        stoppedEarly = true;
                      })
                    : Effect.void,
                ),
              );
            }),
            Stream.takeUntil((stop) => stop),
            Stream.runDrain,
          );
          if (!stoppedEarly) {
            finishedCleanly = true;
          }
        }).pipe(Effect.mapError(bridgeError)),
      ),
    );

  const disconnect = Effect.fn("mcpOverAcpBridge.disconnect")(function* (
    request: AcpSchema.DisconnectMcpRequest,
  ): Effect.fn.Return<AcpSchema.DisconnectMcpResponse, AcpMcpOverAcpError> {
    const connection = yield* connectionFor(request.connectionId);
    connections.delete(request.connectionId);
    const sessionId = connection.sessionId;
    if (sessionId !== null) {
      yield* Effect.gen(function* () {
        const response = yield* Effect.tryPromise({
          try: (signal) =>
            fetchImplementation(options.endpoint, {
              method: "DELETE",
              signal,
              headers: {
                authorization: options.authorization,
                "mcp-session-id": sessionId,
                ...(connection.protocolVersion === null
                  ? {}
                  : { "mcp-protocol-version": connection.protocolVersion }),
              },
            }),
          catch: bridgeError,
        });
        if (!response.ok && response.status !== 404) {
          return yield* new AcpMcpOverAcpError({
            message: `T3 Code MCP endpoint rejected disconnect with HTTP ${response.status}.`,
          });
        }
        yield* discardResponseBody(response);
      }).pipe(
        // Restore a session that failed to close, so a retry or dispose can close it.
        Effect.onError(() => Effect.sync(() => connections.set(request.connectionId, connection))),
      );
    }
    return {};
  });

  return {
    connect: Effect.fn("mcpOverAcpBridge.connect")(function* (request) {
      if (request.serverId !== "t3-code") {
        return yield* new AcpMcpOverAcpError({
          message: `Unknown ACP MCP server "${request.serverId}".`,
        });
      }
      if (connections.size >= MAX_CONNECTIONS) {
        return yield* new AcpMcpOverAcpError({ message: "Too many MCP-over-ACP connections." });
      }
      const connectionId = yield* options.allocateConnectionId;
      connections.set(connectionId, {
        mutex: yield* Semaphore.make(1),
        sessionId: null,
        protocolVersion: null,
        nextRequestId: 0,
      });
      return { connectionId };
    }),
    message: Effect.fn("mcpOverAcpBridge.message")(function* (request, onNotification) {
      const connection = yield* connectionFor(request.connectionId);
      const id = ++connection.nextRequestId;
      let matched: JsonRpcEnvelope | null = null;
      yield* send(
        connection,
        {
          jsonrpc: "2.0",
          id,
          method: request.method,
          ...(request.params == null ? {} : { params: request.params }),
        },
        (payload) =>
          Effect.gen(function* () {
            const envelope = asEnvelope(payload);
            if (envelope === null) return false;
            if (envelope.id === undefined && typeof envelope.method === "string") {
              if (onNotification !== undefined) {
                const params =
                  typeof envelope.params === "object" &&
                  envelope.params !== null &&
                  !Array.isArray(envelope.params)
                    ? (envelope.params as NonNullable<AcpSchema.MessageMcpNotification["params"]>)
                    : undefined;
                yield* onNotification({
                  connectionId: request.connectionId,
                  method: envelope.method,
                  ...(params === undefined ? {} : { params }),
                });
              }
              return false;
            }
            if (envelope.id === id) {
              matched = envelope;
              return true;
            }
            return false;
          }),
      );
      if (matched === null) {
        return yield* new AcpMcpOverAcpError({
          message: "MCP server did not return a matching response.",
        });
      }
      const responseEnvelope: JsonRpcEnvelope = matched;
      if (responseEnvelope.error !== undefined) {
        return yield* new AcpMcpOverAcpError({ message: errorMessage(responseEnvelope.error) });
      }
      return (responseEnvelope.result ?? null) as AcpSchema.MessageMcpResponse;
    }),
    notification: Effect.fn("mcpOverAcpBridge.notification")(function* (request) {
      const connection = yield* connectionFor(request.connectionId);
      yield* send(
        connection,
        {
          jsonrpc: "2.0",
          method: request.method,
          ...(request.params == null ? {} : { params: request.params }),
        },
        () => Effect.succeed(false),
      );
    }),
    disconnect,
    dispose: Effect.suspend(() =>
      Effect.forEach(
        [...connections.keys()],
        (connectionId) => disconnect({ connectionId }).pipe(Effect.ignore),
        { discard: true },
      ),
    ),
  };
});

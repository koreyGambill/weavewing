import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Socket from "effect/socket/Socket";

/**
 * How long a WebSocket may go without a frame from its client. Clients ping every few seconds, and
 * a throttled background tab still does once a minute, so a socket silent this long belongs to a
 * client that went away without closing it, and would otherwise hold its session's slot.
 */
export const IDLE_SOCKET_TIMEOUT = Duration.minutes(5);

/**
 * Ends the socket's reads once its client has been silent too long. The RPC server treats that as
 * the client leaving and returns normally, so the listener closes the socket with code 1000.
 */
export const closeIdleSocket = (socket: Socket.Socket): Socket.Socket =>
  Socket.make({
    reader: Effect.map(socket.reader, (reader) => ({
      ...reader,
      pull: reader.pull.pipe(
        Effect.timeoutOrElse({
          duration: IDLE_SOCKET_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new Socket.SocketError({
                reason: new Socket.SocketCloseError({ code: 1000, closeReason: "idle" }),
              }),
            ),
        }),
      ),
    })),
    writer: socket.writer,
  });

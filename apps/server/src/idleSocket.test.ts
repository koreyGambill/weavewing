import { expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Socket from "effect/socket/Socket";
import * as TestClock from "effect/testing/TestClock";

import { closeIdleSocket, IDLE_SOCKET_TIMEOUT } from "./idleSocket.ts";

it.effect(
  "closes a socket once its client has been silent for the timeout since its last frame",
  () =>
    Effect.gen(function* () {
      const frames = yield* Queue.unbounded<string>();
      const socket = closeIdleSocket(
        Socket.make({
          reader: Effect.succeed({
            pull: Queue.take(frames).pipe(Effect.map((frame) => [frame] as const)),
            upgrade: Socket.SocketUpgradeError.unsupported,
          }),
          writer: Effect.die("The test never writes."),
        }),
      );
      const reader = yield* socket.reader;
      const almostIdle = Duration.subtract(IDLE_SOCKET_TIMEOUT, Duration.seconds(1));

      const answered = yield* reader.pull.pipe(Effect.forkScoped({ startImmediately: true }));
      yield* TestClock.adjust(almostIdle);
      yield* Queue.offer(frames, "ping");
      expect(yield* Fiber.join(answered)).toEqual(["ping"]);

      const silent = yield* reader.pull.pipe(
        Effect.flip,
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* TestClock.adjust(IDLE_SOCKET_TIMEOUT);
      const { reason } = yield* Fiber.join(silent);
      expect(reason).toMatchObject({ _tag: "SocketCloseError", code: 1001 });
    }).pipe(Effect.scoped),
);

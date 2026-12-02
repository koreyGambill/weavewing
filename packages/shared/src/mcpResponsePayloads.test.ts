import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

import { responsePayloads } from "./mcpResponsePayloads.ts";

it.effect("reads SSE line endings across byte-chunk boundaries without splitting CRLF", () =>
  Effect.gen(function* () {
    for (const separator of [
      "\n\n",
      "\r\r",
      "\r\n\r\n",
      "\r\n\n",
      "\n\r",
      "\n\r\n",
      "\r\r\n",
      "\r\n\r",
    ]) {
      for (const dataLineSeparator of ["\n", "\r", "\r\n"]) {
        const bytes = new TextEncoder().encode(
          `: keep-alive${separator}data: {"id":1,${dataLineSeparator}data: "result":{"text":"café😀"}}${separator}` +
            'data: {"id":2,"result":{}}\n\ndata: {"id":3}',
        );
        for (let cut = 0; cut <= bytes.length; cut += 1) {
          const response = new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(bytes.subarray(0, cut));
                controller.enqueue(bytes.subarray(cut));
                controller.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
          const payloads = yield* Stream.runCollect(
            responsePayloads(response, (cause) => ({
              _tag: "ResponsePayloadError" as const,
              cause,
              separator,
              dataLineSeparator,
              cut,
            })),
          );
          expect(
            Array.from(payloads),
            JSON.stringify({ separator, dataLineSeparator, cut }),
          ).toEqual([
            { id: 1, result: { text: "café😀" } },
            { id: 2, result: {} },
          ]);
        }
      }
      const response = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(`data: {"id":4}${separator}`));
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
      const payloads = yield* Stream.runCollect(
        responsePayloads(response, (cause) => ({
          _tag: "ResponsePayloadError" as const,
          cause,
          separator,
        })).pipe(Stream.take(1)),
      );
      expect(Array.from(payloads)).toEqual([{ id: 4 }]);
    }
  }),
);

it.effect("picks the SSE reader from the media type alone, whatever its case", () =>
  Effect.gen(function* () {
    const response = new Response('data: {"id":1}\n\n', {
      headers: { "content-type": "Text/Event-Stream; charset=utf-8" },
    });
    const payloads = yield* Stream.runCollect(
      responsePayloads(response, (cause) => ({ _tag: "ResponsePayloadError" as const, cause })),
    );
    expect(Array.from(payloads)).toEqual([{ id: 1 }]);

    const json = new Response('{"jsonrpc":"2.0","id":1,"result":{}}', {
      headers: {
        "content-type": 'application/json; profile="https://example.com/Text/Event-Stream"',
      },
    });
    const jsonPayloads = yield* Stream.runCollect(
      responsePayloads(json, (cause) => ({ _tag: "ResponsePayloadError" as const, cause })),
    );
    expect(Array.from(jsonPayloads)).toEqual([{ jsonrpc: "2.0", id: 1, result: {} }]);
  }),
);

it.effect(
  "releases the SSE reader lock on EOF, early return, and interruption even when cancel() never resolves",
  () =>
    Effect.gen(function* () {
      const encoder = new TextEncoder();

      // 1. End of stream (EOF)
      const eofStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"id":1}\n\n'));
          controller.close();
        },
      });
      const eofResponse = new Response(eofStream, {
        headers: { "content-type": "text/event-stream" },
      });
      const eofPayloads = yield* Stream.runCollect(
        responsePayloads(eofResponse, (cause) => ({
          _tag: "ResponsePayloadError" as const,
          cause,
        })),
      );
      expect(Array.from(eofPayloads)).toEqual([{ id: 1 }]);
      expect(eofStream.locked).toBe(false);

      // 2. Early return with a cancel() promise that never resolves
      let earlyCancelCalled = false;
      const earlyStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"id":2}\n\n'));
        },
        cancel() {
          earlyCancelCalled = true;
          return new Promise<void>(() => {});
        },
      });
      const earlyResponse = new Response(earlyStream, {
        headers: { "content-type": "text/event-stream" },
      });
      const earlyPayloads = yield* Stream.runCollect(
        responsePayloads(earlyResponse, (cause) => ({
          _tag: "ResponsePayloadError" as const,
          cause,
        })).pipe(Stream.take(1)),
      );
      expect(Array.from(earlyPayloads)).toEqual([{ id: 2 }]);
      expect(earlyCancelCalled).toBe(true);
      expect(earlyStream.locked).toBe(false);

      // 3. Interruption mid-stream with a cancel() promise that never resolves
      const pullStarted = Promise.withResolvers<void>();
      let interruptCancelCalled = false;
      const interruptStream = new ReadableStream<Uint8Array>(
        {
          pull() {
            pullStarted.resolve();
            return new Promise<void>(() => {});
          },
          cancel() {
            interruptCancelCalled = true;
            return new Promise<void>(() => {});
          },
        },
        { highWaterMark: 0 },
      );
      const interruptResponse = new Response(interruptStream, {
        headers: { "content-type": "text/event-stream" },
      });
      const fiber = yield* Stream.runDrain(
        responsePayloads(interruptResponse, (cause) => ({
          _tag: "ResponsePayloadError" as const,
          cause,
        })),
      ).pipe(Effect.forkChild);
      yield* Effect.promise(() => pullStarted.promise);
      yield* Fiber.interrupt(fiber);
      expect(interruptCancelCalled).toBe(true);
      expect(interruptStream.locked).toBe(false);
    }),
);

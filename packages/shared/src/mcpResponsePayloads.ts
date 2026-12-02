// @effect-diagnostics globalJsonInEffect:off
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const SSE_EVENT_SEPARATOR = /(?:\r\n|\r(?!\n)|\n){2}/u;

function extractSseEvents(buffered: string): {
  readonly events: ReadonlyArray<string>;
  readonly rest: string;
} {
  const events: Array<string> = [];
  let remaining = buffered;
  let separator = SSE_EVENT_SEPARATOR.exec(remaining);
  while (separator !== null) {
    const rawEvent = remaining.slice(0, separator.index);
    remaining = remaining.slice(separator.index + separator[0].length);
    const data = rawEvent
      .split(/\r\n|\r|\n/u)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trimStart())
      .join("\n");
    if (data.length > 0) events.push(data);
    separator = SSE_EVENT_SEPARATOR.exec(remaining);
  }
  return { events, rest: remaining };
}

export interface ResponsePayloadsOptions {
  /** Invoked before cancelling an unfinished response body (early stop or interruption). */
  readonly onCancel?: () => void;
}

function sseDataLines<E>(
  response: Response,
  onError: (cause: unknown) => E,
  options?: ResponsePayloadsOptions,
): Stream.Stream<string, E> {
  if (response.body === null) return Stream.empty;
  const body = response.body;
  return Stream.unwrap(
    Effect.suspend(() => {
      let reachedEof = false;
      return Effect.acquireRelease(
        Effect.sync(() => body.getReader()),
        (reader) =>
          Effect.sync(() => {
            try {
              if (!reachedEof) {
                options?.onCancel?.();
                void reader.cancel().catch(() => undefined);
              }
            } finally {
              reader.releaseLock();
            }
          }),
      ).pipe(
        Effect.map((reader) => {
          const decoder = new TextDecoder();
          return Stream.unfold({ buffered: "", done: false }, (state) =>
            state.done
              ? Effect.undefined
              : Effect.tryPromise({
                  try: () => reader.read(),
                  catch: onError,
                }).pipe(
                  Effect.map((chunk) => {
                    if (chunk.done) {
                      reachedEof = true;
                      const flushed = state.buffered + decoder.decode();
                      const { events } = extractSseEvents(flushed);
                      return events.length > 0
                        ? ([events, { buffered: "", done: true }] as const)
                        : undefined;
                    }
                    const nextBuffered =
                      state.buffered + decoder.decode(chunk.value, { stream: true });
                    const { events, rest } = extractSseEvents(nextBuffered);
                    return [events, { buffered: rest, done: false }] as const;
                  }),
                ),
          ).pipe(Stream.flatMap((events) => Stream.fromIterable(events)));
        }),
      );
    }),
  );
}

export const discardResponseBody = (response: Response): Effect.Effect<void> =>
  Effect.sync(() => {
    void response.body?.cancel().catch(() => undefined);
  });

export function responsePayloads<E>(
  response: Response,
  onError: (cause: unknown) => E,
  options?: ResponsePayloadsOptions,
): Stream.Stream<unknown, E> {
  if (response.status === 202 || response.status === 204) {
    return Stream.unwrap(discardResponseBody(response).pipe(Effect.as(Stream.empty)));
  }
  const mediaType = (response.headers.get("content-type") ?? "").split(";", 1)[0]!.trim();
  if (mediaType.toLowerCase() === "text/event-stream") {
    return sseDataLines(response, onError, options).pipe(
      Stream.mapEffect((data) => Effect.try({ try: () => JSON.parse(data), catch: onError })),
    );
  }
  return Stream.unwrap(
    Effect.tryPromise({ try: () => response.text(), catch: onError }).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          options?.onCancel?.();
          void response.body?.cancel().catch(() => undefined);
        }),
      ),
      Effect.flatMap((text) =>
        text.trim().length === 0
          ? Effect.succeed(Stream.empty)
          : Effect.try({ try: () => JSON.parse(text) as unknown, catch: onError }).pipe(
              Effect.map((payload) => Stream.fromIterable([payload])),
            ),
      ),
    ),
  );
}

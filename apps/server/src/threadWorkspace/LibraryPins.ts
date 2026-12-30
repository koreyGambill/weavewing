import {
  LIBRARY_PINS_LIMIT,
  LibraryPin,
  LibraryPinError,
  LibraryPinnedThing,
  type LibraryPinsListInput,
  type LibraryPinsUpdateInput,
  ThreadId,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { makeStoreReads } from "../profiles/homes.ts";
import * as LibrarySearch from "./LibrarySearch.ts";

const MAX_TITLE_CHARS = 500;
const EVERYWHERE = "";

/** What the user keeps at the top of the Library. No MCP tool or provider context reads this. */
export class LibraryPins extends Context.Service<
  LibraryPins,
  {
    /** The thread's pins, then those everywhere, each with the one pinned last first. */
    readonly list: (
      input: LibraryPinsListInput,
    ) => Effect.Effect<ReadonlyArray<LibraryPin>, LibraryPinError>;
    readonly update: (input: LibraryPinsUpdateInput) => Effect.Effect<void, LibraryPinError>;
  }
>()("weave/threadWorkspace/LibraryPins") {}

const PinRow = Schema.Struct({
  pinId: Schema.String,
  pinnedIn: Schema.String,
  pinnedAt: LibraryPin.fields.pinnedAt,
  key: Schema.String,
  kind: LibraryPinnedThing.fields.kind,
  title: Schema.String,
  at: LibraryPinnedThing.fields.at,
  threadId: ThreadId,
  messageId: Schema.NullOr(Schema.String),
  artifactId: Schema.NullOr(Schema.String),
  attachmentId: Schema.NullOr(Schema.String),
  target: Schema.NullOr(Schema.String),
  line: Schema.NullOr(Schema.Number),
  endLine: Schema.NullOr(Schema.Number),
});
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(PinRow));
const decodeThing = Schema.decodeUnknownEffect(LibraryPinnedThing);

const storageError = (cause: unknown) => new LibraryPinError({ reason: "storage", cause });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const library = yield* LibrarySearch.LibrarySearch;

  const list = Effect.fn("LibraryPins.list")(function* ({ threadId }: LibraryPinsListInput) {
    // A deleted thread's own pins go with it. Nothing else can show them.
    const places = threadId === undefined ? [EVERYWHERE] : [threadId, EVERYWHERE];
    const rows = yield* sql`
      SELECT pin_id AS "pinId", pinned_in AS "pinnedIn", pinned_at AS "pinnedAt", item_key AS key, kind, title,
        item_at AS at, thread_id AS "threadId", message_id AS "messageId",
        artifact_id AS "artifactId", attachment_id AS "attachmentId", target, line,
        end_line AS "endLine"
      FROM library_pins
      WHERE pinned_in IN ${sql.in(places)}
        AND (pinned_in = ${EVERYWHERE} OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads
          WHERE thread_id = pinned_in AND deleted_at IS NULL
        ))
      ORDER BY pinned_in = ${EVERYWHERE}, pinned_at DESC, rowid DESC
    `.pipe(Effect.flatMap(decodeRows));
    const things = yield* Effect.forEach(
      rows,
      ({ pinId: _, pinnedIn: __, pinnedAt: ___, line, endLine, ...row }) =>
        decodeThing({
          ...Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)),
          ...(line === null ? {} : { range: { line, ...(endLine === null ? {} : { endLine }) } }),
        }),
    );
    const current = yield* library.current(things);
    return rows.map(({ pinId, pinnedIn, pinnedAt }, index): LibraryPin => ({
      ...current[index]!,
      pinId,
      pinnedAt,
      pinnedIn: pinnedIn === EVERYWHERE ? null : ThreadId.make(pinnedIn),
    }));
  }, Effect.mapError(storageError));

  const update = Effect.fn("LibraryPins.update")(
    function* (input: LibraryPinsUpdateInput) {
      if (input._tag === "unpin") {
        yield* sql`DELETE FROM library_pins WHERE pin_id = ${input.pinId}`;
        return;
      }
      const { thing, pinnedIn } = input;
      const threads = [...new Set([thing.threadId, ...(pinnedIn === null ? [] : [pinnedIn])])];
      const known = yield* sql`
        SELECT 1 FROM orchestration_v2_projection_threads
        WHERE thread_id IN ${sql.in(threads)} AND deleted_at IS NULL
      `;
      if (known.length < threads.length)
        return yield* new LibraryPinError({ reason: "thread-not-found" });
      const pinId = yield* random.uuidV4();
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            DELETE FROM library_pins WHERE item_key = ${thing.key}
              ${pinnedIn === null ? sql`` : sql`AND pinned_in IN ${sql.in([pinnedIn, EVERYWHERE])}`}
          `;
          const [held] = yield* sql<{ readonly pins: number }>`
            SELECT COUNT(*) AS pins FROM library_pins WHERE pinned_in = ${pinnedIn ?? EVERYWHERE}
          `;
          if ((held?.pins ?? 0) >= LIBRARY_PINS_LIMIT)
            return yield* new LibraryPinError({ reason: "too-many" });
          yield* sql`INSERT INTO library_pins ${sql.insert({
            pin_id: pinId,
            pinned_in: pinnedIn ?? EVERYWHERE,
            pinned_at: now,
            item_key: thing.key,
            kind: thing.kind,
            title: thing.title.slice(0, MAX_TITLE_CHARS),
            item_at: thing.at,
            thread_id: thing.threadId,
            message_id: thing.messageId ?? null,
            artifact_id: thing.artifactId ?? null,
            attachment_id: thing.attachmentId ?? null,
            target: thing.target ?? null,
            line: thing.range?.line ?? null,
            end_line: thing.range?.endLine ?? null,
          })}`;
        }),
      );
    },
    Effect.catchTags({ SqlError: (cause) => Effect.fail(storageError(cause)) }),
  );

  const store = LibraryPins.of({ list, update });
  return makeStoreReads(sql, storageError).declareStore(store, { forServer: ["list", "update"] });
});

export const layer = Layer.effect(LibraryPins, make).pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
);

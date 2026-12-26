import * as Schema from "effect/Schema";
import { IsoDateTime, MessageId, NonNegativeInt, PositiveInt, ThreadId } from "./baseSchemas.ts";
import { LinkLineRange } from "./links.ts";

/** What an agent made or pointed to: a document, a rendered page, a picture, another file, a link. */
export const LibraryKind = Schema.Literals(["artifact", "page", "picture", "file", "link"]);
export type LibraryKind = typeof LibraryKind.Type;

export const LibrarySearchInput = Schema.Struct({
  /** Case-insensitive. Absent or blank lists everything. */
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  /** Kinds to include; absent includes every kind. */
  kinds: Schema.optional(Schema.Array(LibraryKind)),
  /** The previous page's `nextCursor`, with every other field unchanged. */
  cursor: Schema.optional(Schema.String),
  /** At most 100; 50 when absent. */
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(100))),
});
export type LibrarySearchInput = typeof LibrarySearchInput.Type;

export const LibraryEntry = Schema.Struct({
  /** Stable within the environment; opaque to clients. */
  key: Schema.String,
  kind: LibraryKind,
  title: Schema.String,
  /** When it was made, or last mentioned for a picture, file or link. */
  at: IsoDateTime,
  threadId: ThreadId,
  threadTitle: Schema.String,
  glyphSeed: Schema.optional(NonNegativeInt),
  /** The message that names it. Absent for artifacts and pages: ask `library.place`. */
  messageId: Schema.optional(MessageId),
  /** An artifact's id in its thread. */
  artifactId: Schema.optional(Schema.String),
  /** A page's attachment. */
  attachmentId: Schema.optional(Schema.String),
  /** A picture's or file's path, or a link's address. */
  target: Schema.optional(Schema.String),
  range: Schema.optional(LinkLineRange),
});
export type LibraryEntry = typeof LibraryEntry.Type;

export const LibrarySearchResult = Schema.Struct({
  /** Newest first. */
  entries: Schema.Array(LibraryEntry),
  nextCursor: Schema.NullOr(Schema.String),
  /** True while older things are still being read: these entries are right, and asking again finds more. */
  looking: Schema.Boolean,
});
export type LibrarySearchResult = typeof LibrarySearchResult.Type;

/** Where in its thread something made at `at` belongs. */
export const LibraryPlaceInput = Schema.Struct({ threadId: ThreadId, at: IsoDateTime });
export type LibraryPlaceInput = typeof LibraryPlaceInput.Type;

/** The last message written by then; null when the thread holds none. */
export const LibraryPlaceResult = Schema.Struct({ messageId: Schema.NullOr(MessageId) });
export type LibraryPlaceResult = typeof LibraryPlaceResult.Type;

export class LibraryError extends Schema.TaggedError<LibraryError>()("LibraryError", {
  reason: Schema.Literals(["invalid-cursor", "query"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason === "invalid-cursor"
      ? "This page of results is no longer valid; search again."
      : "Could not search the library.";
  }
}

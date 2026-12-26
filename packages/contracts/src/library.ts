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
  /** The previous page's `nextCursor`, with the same query and kinds. */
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
  /** The message that names it. Absent for artifacts and pages, whose message is not recorded. */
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
  /**
   * Newest first. A request looks back only so far, so a page may hold few entries or none, and a
   * later page may repeat a key with an older time.
   */
  entries: Schema.Array(LibraryEntry),
  /** Where the next page goes on; null once everything was searched. */
  nextCursor: Schema.NullOr(Schema.String),
  /** Every match newer than this has been returned; null with `nextCursor`. */
  reached: Schema.NullOr(IsoDateTime),
  /**
   * On a first page, true until everything there is to search has been read: these entries are
   * right, and only asking for the first page again finds the rest.
   */
  looking: Schema.Boolean,
});
export type LibrarySearchResult = typeof LibrarySearchResult.Type;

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

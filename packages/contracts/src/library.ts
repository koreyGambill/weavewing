import * as Schema from "effect/Schema";
import { IsoDateTime, MessageId, NonNegativeInt, PositiveInt, ThreadId } from "./baseSchemas.ts";
import { LinkLineRange } from "./links.ts";
import { ThreadArtifactVersion } from "./threadWorkspace.ts";
import { ThreadPullRequestKey, ThreadPullRequestSnapshot } from "./threadPullRequest.ts";

/**
 * What an agent made or pointed to: a document, a rendered page, a picture, another file, a link, a
 * pull request or a ticket. A search returns the last two only where it asks for them, as older
 * clients know only the others.
 */
export const LibraryKind = Schema.Literals([
  "artifact",
  "page",
  "picture",
  "file",
  "link",
  "pull-request",
  "ticket",
]);
export type LibraryKind = typeof LibraryKind.Type;

export const LibrarySearchInput = Schema.Struct({
  /** Case-insensitive. Absent or blank lists everything. */
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  /**
   * Kinds to include; absent includes all but pull requests and tickets. Links leave pull requests
   * out only with `pullRequestsApart`.
   */
  kinds: Schema.optional(Schema.Array(LibraryKind)),
  /** Pull requests are a kind of their own, not links. */
  pullRequestsApart: Schema.optional(Schema.Boolean),
  /** Only what this thread made or mentions. Gate on `capabilities.libraryFilters`. */
  threadId: Schema.optional(ThreadId),
  /** Made or mentioned at or after this time. */
  since: Schema.optional(IsoDateTime),
  /** Made or mentioned before this time. */
  until: Schema.optional(IsoDateTime),
  /** `newest` when absent. With `oldest`, a mentioned thing stands at its first mention. */
  order: Schema.optional(Schema.Literals(["newest", "oldest"])),
  /** Only documents with questions the user has not answered. */
  unanswered: Schema.optional(Schema.Boolean),
  /** The previous page's `nextCursor`, with every other field but `limit` unchanged. */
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
  /** An artifact's format, latest version and questions without an answer. */
  format: Schema.optional(ThreadArtifactVersion.fields.format),
  version: Schema.optional(PositiveInt),
  unansweredQuestions: Schema.optional(NonNegativeInt),
  /** How often it is mentioned within the search's thread and times. */
  mentions: Schema.optional(PositiveInt),
  /** The keys `links.occurrences` lists its mentions by: one, or one per address of a pull request. */
  linkKeys: Schema.optional(Schema.Array(Schema.String)),
  pullRequest: Schema.optional(
    Schema.Struct({
      ...ThreadPullRequestKey.fields,
      /** As the thread that linked it last saw it. */
      title: Schema.optional(ThreadPullRequestSnapshot.fields.title),
      state: Schema.optional(ThreadPullRequestSnapshot.fields.state),
      headBranch: Schema.optional(ThreadPullRequestSnapshot.fields.headBranch),
    }),
  ),
});
export type LibraryEntry = typeof LibraryEntry.Type;

export const LibrarySearchResult = Schema.Struct({
  /**
   * In the order asked for. A request looks back only so far, so a page may hold few entries or none, and a
   * later page may repeat a key, whose first entry is the one that counts.
   */
  entries: Schema.Array(LibraryEntry),
  /** Where the next page goes on; null once everything was searched. */
  nextCursor: Schema.NullOr(Schema.String),
  /** Every match that comes before this time has been returned; null with `nextCursor`. */
  reached: Schema.NullOr(IsoDateTime),
  /**
   * On a first page, true until everything there is to search has been read: these entries are
   * right, and only asking for the first page again finds the rest.
   */
  looking: Schema.Boolean,
  /** On a first page, the questions without an answer in the thread searched, or in all of them. */
  unanswered: Schema.optional(
    Schema.Struct({ documents: NonNegativeInt, questions: NonNegativeInt }),
  ),
});
export type LibrarySearchResult = typeof LibrarySearchResult.Type;

export const LibraryCountsInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  /** What the thread lists itself, counted once whether or not a message mentions it too. */
  also: Schema.optional(
    Schema.Array(
      Schema.Struct({
        kind: Schema.Literals(["link", "pull-request", "ticket"]),
        target: Schema.String,
      }),
    ),
  ),
});
export type LibraryCountsInput = typeof LibraryCountsInput.Type;

/** How many things of each kind there are, with pull requests apart from links. */
export const LibraryCounts = Schema.Struct({
  artifact: NonNegativeInt,
  page: NonNegativeInt,
  picture: NonNegativeInt,
  file: NonNegativeInt,
  link: NonNegativeInt,
  "pull-request": NonNegativeInt,
  ticket: NonNegativeInt,
});
export type LibraryCounts = typeof LibraryCounts.Type;

export class LibraryError extends Schema.TaggedError<LibraryError>()("LibraryError", {
  reason: Schema.Literals(["invalid-cursor", "invalid-date", "query"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "invalid-cursor":
        return "This page of results is no longer valid; search again.";
      case "invalid-date":
        return "The date bounds are not valid dates.";
      case "query":
        return "Could not search the library.";
    }
  }
}

import * as Schema from "effect/Schema";
import { IsoDateTime, MessageId, PositiveInt, RunId, ThreadId } from "./baseSchemas.ts";

/**
 * What a linked target is: a file, a web link on a recognized service, any other web link, or a
 * Bitwing ticket key named in plain text.
 */
export const LinkKind = Schema.Literals([
  "file",
  "github",
  "linear",
  "slack",
  "notion",
  "web",
  "ticket",
]);
export type LinkKind = typeof LinkKind.Type;

/** One thread, or every thread the connection may read in this environment. */
export const LinkScope = Schema.Union([
  Schema.TaggedStruct("thread", { threadId: ThreadId }),
  Schema.TaggedStruct("all", {}),
]);
export type LinkScope = typeof LinkScope.Type;

const LinkLimit = PositiveInt.check(Schema.isLessThanOrEqualTo(200));

const LinksFilterFields = {
  scope: LinkScope,
  /** Case-insensitive text the link's target or label contains. */
  query: Schema.optional(Schema.String),
  /** Kinds to include; absent includes every kind. */
  kinds: Schema.optional(Schema.Array(LinkKind)),
  /** Occurrences at or after this time. */
  since: Schema.optional(IsoDateTime),
  /** Occurrences before this time. */
  until: Schema.optional(IsoDateTime),
  /** `newest` orders by the latest occurrence first, `oldest` by the earliest occurrence first. */
  order: Schema.Literals(["newest", "oldest"]),
  /** The previous page's `nextCursor`, with every other field unchanged. */
  cursor: Schema.optional(Schema.String),
  /** At most 200; 50 when absent. */
  limit: Schema.optional(LinkLimit),
};

export const LinksSearchInput = Schema.Struct(LinksFilterFields);
export type LinksSearchInput = typeof LinksSearchInput.Type;

/** The message an occurrence came from. */
export const LinkSource = Schema.Struct({
  threadId: ThreadId,
  threadTitle: Schema.String,
  messageId: MessageId,
  runId: Schema.NullOr(RunId),
  role: Schema.Literals(["user", "assistant"]),
  occurredAt: IsoDateTime,
});
export type LinkSource = typeof LinkSource.Type;

export const LinkLineRange = Schema.Struct({
  line: PositiveInt,
  endLine: Schema.optional(PositiveInt),
});
export type LinkLineRange = typeof LinkLineRange.Type;

/** One distinct link with its occurrences inside the filter folded together. */
export const LinkEntry = Schema.Struct({
  /** Identifies the link for `links.occurrences`; opaque to clients. */
  key: Schema.String,
  kind: LinkKind,
  /**
   * The canonical URL, a file's workspace-relative path (its host path outside the workspace), or
   * a ticket key.
   */
  target: Schema.String,
  label: Schema.String,
  file: Schema.optional(
    Schema.Struct({
      /** What a file panel opens: workspace-relative inside the workspace, else the host path. */
      panelPath: Schema.String,
      basename: Schema.String,
      /** Distinct cited ranges in line order. */
      ranges: Schema.Array(LinkLineRange),
    }),
  ),
  firstSeenAt: IsoDateTime,
  lastSeenAt: IsoDateTime,
  occurrenceCount: PositiveInt,
  threadCount: PositiveInt,
  latest: LinkSource,
});
export type LinkEntry = typeof LinkEntry.Type;

const LinkPageFields = {
  nextCursor: Schema.NullOr(Schema.String),
  /** True while history is still being indexed, so older links may be missing. */
  indexing: Schema.Boolean,
};

export const LinksSearchResult = Schema.Struct({
  entries: Schema.Array(LinkEntry),
  ...LinkPageFields,
});
export type LinksSearchResult = typeof LinksSearchResult.Type;

/** Every occurrence of one link from `links.search`, under the same filter. */
export const LinksOccurrencesInput = Schema.Struct({ ...LinksFilterFields, key: Schema.String });
export type LinksOccurrencesInput = typeof LinksOccurrencesInput.Type;

export const LinkOccurrence = Schema.Struct({
  source: LinkSource,
  range: Schema.optional(LinkLineRange),
});
export type LinkOccurrence = typeof LinkOccurrence.Type;

export const LinksOccurrencesResult = Schema.Struct({
  occurrences: Schema.Array(LinkOccurrence),
  ...LinkPageFields,
});
export type LinksOccurrencesResult = typeof LinksOccurrencesResult.Type;

export class LinksError extends Schema.TaggedError<LinksError>()("LinksError", {
  reason: Schema.Literals(["invalid-cursor", "invalid-date", "thread-not-found", "query"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "invalid-cursor":
        return "This page of links is no longer valid; search again.";
      case "invalid-date":
        return "The date bounds are not valid dates.";
      case "thread-not-found":
        return "This thread was not found or was deleted.";
      case "query":
        return "Could not search links.";
    }
  }
}

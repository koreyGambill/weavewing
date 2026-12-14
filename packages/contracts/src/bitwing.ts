import * as Schema from "effect/Schema";

export const BitwingTicketKey = Schema.String.check(Schema.isPattern(/^BW-\d+$/));
export type BitwingTicketKey = typeof BitwingTicketKey.Type;
export const BitwingGroupKey = Schema.String.check(Schema.isPattern(/^G-\d+$/));
export type BitwingGroupKey = typeof BitwingGroupKey.Type;

/** The longest search Bitwing is asked for. */
export const BITWING_SEARCH_MAX_LENGTH = 200;

/** The most tickets one list returns; `total` says how many matched. */
export const BITWING_TICKET_LIST_LIMIT = 200;

/** A ticket as a list row shows it. */
export const BitwingTicketSummary = Schema.Struct({
  key: BitwingTicketKey,
  title: Schema.String,
  /** Bitwing's status: triage, ready, in_flight, done or cancelled. */
  status: Schema.String,
  priority: Schema.optional(Schema.String),
  repo: Schema.optional(Schema.String),
  labels: Schema.Array(Schema.String),
  group: Schema.optional(BitwingGroupKey),
  /** Which party the ticket waits on: agent, owner or none. */
  turn: Schema.optional(Schema.String),
  updatedAt: Schema.String,
});
export type BitwingTicketSummary = typeof BitwingTicketSummary.Type;

export const BitwingTicketListInput = Schema.Struct({
  /** Bitwing's plaintext search over key, title and body; a `-term` excludes. */
  search: Schema.optional(Schema.String.check(Schema.isMaxLength(BITWING_SEARCH_MAX_LENGTH))),
  /** Only this group and its child groups. */
  group: Schema.optional(BitwingGroupKey),
  /** Include done and cancelled tickets. */
  includeClosed: Schema.optional(Schema.Boolean),
});
export type BitwingTicketListInput = typeof BitwingTicketListInput.Type;

export const BitwingTicketList = Schema.Struct({
  tickets: Schema.Array(BitwingTicketSummary),
  total: Schema.Number,
});
export type BitwingTicketList = typeof BitwingTicketList.Type;

export const BitwingTicketInput = Schema.Struct({ key: BitwingTicketKey });
export type BitwingTicketInput = typeof BitwingTicketInput.Type;

export const BitwingComment = Schema.Struct({
  id: Schema.Number,
  author: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
});

export const BitwingTicketDetail = Schema.Struct({
  ...BitwingTicketSummary.fields,
  /** The workflow state's label, such as "in flight". */
  stage: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
  comments: Schema.Array(BitwingComment),
});
export type BitwingTicketDetail = typeof BitwingTicketDetail.Type;

export const BitwingGroup = Schema.Struct({
  key: BitwingGroupKey,
  parent: Schema.optional(BitwingGroupKey),
  title: Schema.String,
  status: Schema.String,
  complete: Schema.Boolean,
  /** Tickets in this group and its child groups, as opening the group lists them. */
  ticketCount: Schema.Number,
  openTicketCount: Schema.Number,
  updatedAt: Schema.String,
});
export type BitwingGroup = typeof BitwingGroup.Type;

export const BitwingGroupListInput = Schema.Struct({
  /** Include cancelled groups; done groups are always listed. */
  includeClosed: Schema.optional(Schema.Boolean),
});
export type BitwingGroupListInput = typeof BitwingGroupListInput.Type;

export const BitwingGroupList = Schema.Struct({ groups: Schema.Array(BitwingGroup) });
export type BitwingGroupList = typeof BitwingGroupList.Type;

export const BitwingErrorReason = Schema.Literals(["off", "not-found", "failed"]);
export type BitwingErrorReason = typeof BitwingErrorReason.Type;

const BITWING_ERROR_MESSAGES = {
  off: "Bitwing is off or not installed on this computer.",
  "not-found": "Bitwing has no ticket with that key.",
  failed: "Bitwing could not answer. Try again, or run the bitwing CLI to see its error.",
} satisfies Record<BitwingErrorReason, string>;

export class BitwingError extends Schema.TaggedError<BitwingError>()("BitwingError", {
  reason: BitwingErrorReason,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return BITWING_ERROR_MESSAGES[this.reason];
  }
}

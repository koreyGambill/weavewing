import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { SecretReference } from "./secretReference.ts";

const Name = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
const Timestamp = Schema.String.check(Schema.isMaxLength(64));

export const CalendarSubscriptionId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(200),
);
export type CalendarSubscriptionId = typeof CalendarSubscriptionId.Type;

/** A `#rrggbb` color. */
export const CalendarColor = Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/));
export type CalendarColor = typeof CalendarColor.Type;

/** A calendar day, `YYYY-MM-DD`. */
export const CalendarDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));
export type CalendarDate = typeof CalendarDate.Type;

/** An IANA time zone name such as `Europe/Paris`; the server checks that it exists. */
export const CalendarTimeZone = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100));

/**
 * The feed link as written (http, https, or webcal), or the secret reference to read it from.
 * A private feed link is a credential, so the server keeps a literal in its secret store.
 */
export const CalendarFeedUrlInput = Schema.Union([
  TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
  SecretReference,
]);
export type CalendarFeedUrlInput = typeof CalendarFeedUrlInput.Type;

/** How clients see a feed: a stored link only in masked form, a reference as written. */
export const CalendarFeedSource = Schema.Union([
  Schema.TaggedStruct("Link", { masked: Schema.String.check(Schema.isMaxLength(300)) }),
  Schema.TaggedStruct("Reference", { reference: SecretReference }),
]);
export type CalendarFeedSource = typeof CalendarFeedSource.Type;

export const CalendarFeedErrorKind = Schema.Literals([
  "network",
  "timeout",
  "http",
  "too-large",
  "not-calendar",
  "secret",
]);
export type CalendarFeedErrorKind = typeof CalendarFeedErrorKind.Type;

export const CalendarFeedError = Schema.Struct({
  kind: CalendarFeedErrorKind,
  /** Set for `http`. */
  status: Schema.optionalKey(Schema.Int),
  /** A fixed, link-free explanation for people. */
  message: Schema.String.check(Schema.isMaxLength(500)),
  at: Timestamp,
});
export type CalendarFeedError = typeof CalendarFeedError.Type;

export const CalendarSubscriptionStatus = Schema.Struct({
  /** When the feed last answered with a calendar, unchanged or new. */
  lastRefreshedAt: Schema.NullOr(Timestamp),
  refreshing: Schema.Boolean,
  /** The latest attempt's failure; older events stay in use until a fetch succeeds. */
  error: Schema.NullOr(CalendarFeedError),
  /** Events and exceptions in the last fetched feed; null before the first fetch. */
  eventCount: Schema.NullOr(Schema.Int),
});
export type CalendarSubscriptionStatus = typeof CalendarSubscriptionStatus.Type;

export const CalendarSubscription = Schema.Struct({
  id: CalendarSubscriptionId,
  name: Name,
  color: CalendarColor,
  source: CalendarFeedSource,
  status: CalendarSubscriptionStatus,
});
export type CalendarSubscription = typeof CalendarSubscription.Type;
export const CalendarSubscriptionList = Schema.Array(CalendarSubscription);

export const CalendarSubscriptionUpsertInput = Schema.Struct({
  id: Schema.optionalKey(CalendarSubscriptionId),
  name: Name,
  color: CalendarColor,
  /** Required to add; left out to keep the saved link. */
  url: Schema.optionalKey(CalendarFeedUrlInput),
});
export type CalendarSubscriptionUpsertInput = typeof CalendarSubscriptionUpsertInput.Type;

export const CalendarSubscriptionDeleteInput = Schema.Struct({ id: CalendarSubscriptionId });
export type CalendarSubscriptionDeleteInput = typeof CalendarSubscriptionDeleteInput.Type;

/** Fetches now, past the cache; one subscription, or every one when `id` is left out. */
export const CalendarRefreshInput = Schema.Struct({
  id: Schema.optionalKey(CalendarSubscriptionId),
});
export type CalendarRefreshInput = typeof CalendarRefreshInput.Type;

export const CalendarAgendaInput = Schema.Struct({
  /** First day, inclusive, in `timeZone`. */
  startDate: CalendarDate,
  /** Day after the last, exclusive, in `timeZone`. At most 92 days after `startDate`. */
  endDate: CalendarDate,
  /** Reads floating times and day bounds; the server's own zone when left out. */
  timeZone: Schema.optionalKey(CalendarTimeZone),
});
export type CalendarAgendaInput = typeof CalendarAgendaInput.Type;

// A click opens it outside the app, so no other scheme may ever pass.
const MeetingUrl = Schema.String.check(Schema.isMaxLength(2000), Schema.isPattern(/^https?:\/\//));

export const CalendarEvent = Schema.Struct({
  /** Stable per occurrence: subscription, UID, and recurrence. */
  id: Schema.String,
  subscriptionId: CalendarSubscriptionId,
  title: Schema.String,
  /** `YYYY-MM-DD` days when `allDay`, else ISO instants in UTC. `end` is exclusive. */
  allDay: Schema.Boolean,
  start: Schema.String,
  end: Schema.String,
  status: Schema.Literals(["confirmed", "tentative"]),
  recurring: Schema.Boolean,
  location: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  /** The feed marks the event as private or confidential. */
  private: Schema.optionalKey(Schema.Boolean),
  /** Where to join: a link to a known meeting service. */
  meetingUrl: Schema.optionalKey(MeetingUrl),
});
export type CalendarEvent = typeof CalendarEvent.Type;

/** A timed event as it may be announced on screen, where others can see it too. */
export const UpcomingEvent = Schema.Struct({
  /** The event's own id. Its last segment names the occurrence, the rest its series. */
  id: Schema.String.check(Schema.isMaxLength(1000)),
  /** "Private event" for one its feed marks as private. */
  title: Schema.String.check(Schema.isMaxLength(2000)),
  /** Epoch milliseconds. */
  start: Schema.Number,
  end: Schema.Number,
  tentative: Schema.Boolean,
  calendar: Name,
  color: CalendarColor,
  place: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
  meetingUrl: Schema.optionalKey(MeetingUrl),
  /** When its calendar last answered; set only while fetching it fails. */
  staleSince: Schema.optionalKey(Timestamp),
});
export type UpcomingEvent = typeof UpcomingEvent.Type;

export const CalendarAgenda = Schema.Struct({
  startDate: CalendarDate,
  endDate: CalendarDate,
  timeZone: Schema.String,
  /** Sorted by start; all-day events first on their day. */
  events: Schema.Array(CalendarEvent),
  /** True when the range held more events than one answer carries. */
  truncated: Schema.Boolean,
  subscriptions: CalendarSubscriptionList,
});
export type CalendarAgenda = typeof CalendarAgenda.Type;

export const CalendarErrorReason = Schema.Literals([
  "not-found",
  "invalid-url",
  "url-required",
  "limit",
  "invalid-range",
  "invalid-time-zone",
  "storage",
  "secret-storage",
]);
export type CalendarErrorReason = typeof CalendarErrorReason.Type;

const CALENDAR_ERROR_MESSAGES = {
  "not-found": "That calendar subscription no longer exists.",
  "invalid-url": "Enter an http, https, or webcal link to an iCal (.ics) feed.",
  "url-required": "Enter the calendar's iCal link.",
  limit: "This environment already has the most calendar subscriptions it keeps.",
  "invalid-range": "Choose a range of 1 to 92 days.",
  "invalid-time-zone": "That time zone is not known on this server.",
  storage: "Could not save calendar subscriptions.",
  "secret-storage": "Could not store the calendar link securely.",
} satisfies Record<CalendarErrorReason, string>;

export class CalendarError extends Schema.TaggedError<CalendarError>()("CalendarError", {
  reason: CalendarErrorReason,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return CALENDAR_ERROR_MESSAGES[this.reason];
  }
}

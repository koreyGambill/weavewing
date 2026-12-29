import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { MonitoringFindingId } from "./monitoring.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

export const NotificationId = TrimmedNonEmptyString.pipe(Schema.brand("NotificationId"));
export type NotificationId = typeof NotificationId.Type;

export const OVERRIDE_NOTIFICATION_PREFIX = "override-change:";

export function overrideNotificationId(threadId: ThreadId, entryId: string, revision: number) {
  return NotificationId.make(
    OVERRIDE_NOTIFICATION_PREFIX + JSON.stringify([threadId, entryId, revision]),
  );
}

export const NotificationImportance = Schema.Literals(["urgent", "important"]);

export const NotificationSeverity = Schema.Literals(["info", "warning", "critical"]);
export type NotificationSeverity = typeof NotificationSeverity.Type;

export const NotificationTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(120));
export const NotificationBody = TrimmedNonEmptyString.check(Schema.isMaxLength(4000));

/**
 * Where a feed message was written, which decides whether it may wake the feed's listening thread:
 * on this machine by a person, the server or its command line; outside it, through a sign-in or by
 * work a linked machine started; or by an agent here, with what that agent was allowed to do.
 */
export const FeedMessageOrigin = Schema.Union([
  Schema.Literals(["here", "outside"]),
  Schema.Struct({
    runtimeMode: RuntimeMode,
    interactionMode: ProviderInteractionMode,
    /** It ran under an automation's limits, which keep its work in its own threads. */
    limited: Schema.optionalKey(Schema.Literal(true)),
  }),
]);
export type FeedMessageOrigin = typeof FeedMessageOrigin.Type;

export const NotificationSource = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("report"),
    authorKind: Schema.Literals(["user", "agent", "system"]),
    authorId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
    /** A Post-to-feeds grant posted it; `authorId` is the name the grant was issued under. */
    postedThrough: Schema.optionalKey(Schema.Literal("feed-grant")),
    /** A script on this machine wrote it, named by `authorId`; what it says can be anyone's text. */
    script: Schema.optionalKey(Schema.Literal(true)),
    origin: Schema.optionalKey(FeedMessageOrigin),
  }),
  Schema.Struct({
    kind: Schema.Literal("automation"),
    scheduledTaskId: ScheduledTaskId,
    runId: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("review"),
    scheduledTaskId: ScheduledTaskId,
    runId: TrimmedNonEmptyString,
    findingId: MonitoringFindingId,
  }),
  /** Any agent, through `weave_notify`. */
  Schema.Struct({
    kind: Schema.Literal("agent"),
    threadId: ThreadId,
    origin: Schema.optionalKey(FeedMessageOrigin),
  }),
  /** A due reminder on a saved message; the notification's `threadId` holds the message. */
  Schema.Struct({
    kind: Schema.Literal("bookmark"),
    bookmarkId: TrimmedNonEmptyString,
    messageId: MessageId,
    /** The start of the marked text, for the app alone: system notifications and agents never get it. */
    excerpt: Schema.optionalKey(Schema.String),
  }),
]);
export type NotificationSource = typeof NotificationSource.Type;

export const NotificationVerification = Schema.Struct({
  status: Schema.Literals(["pending", "confirmed", "rejected", "unverified"]),
  model: Schema.optional(
    Schema.Struct({ instanceId: ProviderInstanceId, model: TrimmedNonEmptyString }),
  ),
  note: Schema.optional(Schema.String.check(Schema.isMaxLength(4000))),
});
export type NotificationVerification = typeof NotificationVerification.Type;

export const Notification = Schema.Struct({
  id: NotificationId,
  createdAt: IsoDateTime,
  /** When it was last raised; a repeat moves it, reading or snoozing does not. */
  updatedAt: IsoDateTime,
  severity: NotificationSeverity,
  title: NotificationTitle,
  body: Schema.optional(NotificationBody),
  source: NotificationSource,
  /** The thread "Open thread" goes to. */
  threadId: Schema.NullOr(ThreadId),
  projectId: Schema.NullOr(ProjectId),
  readAt: Schema.NullOr(IsoDateTime),
  dismissedAt: Schema.NullOr(IsoDateTime),
  snoozedUntil: Schema.NullOr(IsoDateTime),
  verification: Schema.optional(NotificationVerification),
  repeatCount: NonNegativeInt,
  /** What the user has to do about it, said by its sender or by the agent that took it on. */
  need: Schema.optional(Schema.String),
});
export type Notification = typeof Notification.Type;

const NotificationCounts = {
  /** Delivered, unread, not dismissed and not snoozed at the time of the event. */
  unreadCount: NonNegativeInt,
  maxUnreadSeverity: Schema.NullOr(NotificationSeverity),
};

/** A snapshot of the newest delivered notifications, then each change as an upsert. */
export const NotificationStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    ...NotificationCounts,
    items: Schema.Array(Notification),
    /** The last mute of Alerts ended then. What came in before it is shown without a pop-up. */
    quietThrough: Schema.optionalKey(IsoDateTime),
  }),
  Schema.Struct({
    type: Schema.Literal("upsert"),
    ...NotificationCounts,
    items: Schema.Array(Notification),
  }),
]);
export type NotificationStreamEvent = typeof NotificationStreamEvent.Type;

export const NotificationAction = Schema.Union([
  Schema.Struct({
    type: Schema.Literals(["read", "unread", "dismiss", "restore", "unsnooze", "acknowledge"]),
  }),
  Schema.Struct({ type: Schema.Literal("snooze"), until: IsoDateTime }),
]);
export type NotificationAction = typeof NotificationAction.Type;

export const NotificationUpdateInput = Schema.Struct({
  ids: Schema.Array(NotificationId).check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  action: NotificationAction,
});
export type NotificationUpdateInput = typeof NotificationUpdateInput.Type;

export const NotificationUpdateResult = Schema.Struct({ items: Schema.Array(Notification) });
export type NotificationUpdateResult = typeof NotificationUpdateResult.Type;

export const NotificationMarkAllReadResult = Schema.Struct({ count: NonNegativeInt });
export type NotificationMarkAllReadResult = typeof NotificationMarkAllReadResult.Type;

export class NotificationError extends Schema.TaggedError<NotificationError>()(
  "NotificationError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return `Notification ${this.operation} failed.`;
  }
}

export class NotificationRateLimitedError extends Schema.TaggedError<NotificationRateLimitedError>()(
  "NotificationRateLimitedError",
  {
    limit: NonNegativeInt,
    retryAt: IsoDateTime,
  },
) {
  override get message() {
    return `Alerts takes at most ${this.limit} posts an hour. Try again after ${this.retryAt}.`;
  }
}

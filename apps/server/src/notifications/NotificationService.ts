// @effect-diagnostics-next-line nodeBuiltinImport:off -- a short synchronous fingerprint, not a secret.
import * as NodeCrypto from "node:crypto";
import {
  Channel,
  channelSlugFor,
  MAX_CHANNEL_BODY_BYTES,
  ChannelDispatchInput,
  ChannelError,
  type ChannelIncident,
  ChannelIncidentUpdate,
  ChannelPost,
  ChannelPostEvent,
  ChannelPostInput,
  ChannelPostPage,
  ChannelPostTaken,
  ChannelPostsInput,
  ChannelReply,
  ChannelSubscription,
  type ChannelEventKind,
  ChannelBanner,
  ChannelPostGoalCheck,
  type ChannelList,
  type ChannelPostsPage,
  MAX_CHANNEL_REPLIES,
  Notification,
  OVERRIDE_NOTIFICATION_PREFIX,
  NotificationError,
  NotificationRateLimitedError,
  NotificationSource,
  NotificationVerification,
  type NotificationMarkAllReadResult,
  type NotificationSeverity,
  type NotificationStreamEvent,
  type NotificationUpdateInput,
  type NotificationUpdateResult,
  type FeedMessageOrigin,
  type GroupId,
  ProjectId,
  ScheduledTaskId,
  type ProfileId,
  ThreadId,
} from "@weave/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import type * as Statement from "effect/sql/Statement";
import * as Stream from "effect/Stream";

import { cleanSenderName, LOCAL_CLI_LABEL } from "@weave/shared/feedSender";
import { feedListenerTitle } from "@weave/shared/feedListenerPrompt";

import { reviewNotificationDedupeKey } from "../monitoring/reviewNotification.ts";
import {
  dropRefusedMessages,
  forgetFeedMessages,
  releaseKeptMessages,
} from "../scheduledTasks/EventTriggers.ts";
import {
  feedsWithoutFolder,
  forgetFormerListeners,
  listenerStates,
  restartListenerCount,
  setHearsOutside,
  stopListenersOutside,
} from "../scheduledTasks/FeedListeners.ts";
import { channelPostMarks } from "./channelPostMarks.ts";
import { channelReading } from "./channelReading.ts";
import { storeChannelWake } from "./ChannelWakes.ts";
import { ALERTS_ID, belongsTo, partiesJson, storeParties } from "../profiles/channels.ts";
import {
  agentHome,
  groupHome,
  makeStoreReads,
  threadHome,
  threadsElsewhere,
} from "../profiles/homes.ts";
import { countMove } from "../profiles/moves.ts";
import {
  defaultBanner,
  ENDED_INCIDENT_SHOWN_MS,
  incidentRefusal,
  incidentStore,
  isLoudNews,
  toIncident,
  WORKER_FAILED_NEED,
  type IncidentNews,
  type IncidentRow,
} from "./Incidents.ts";

export const ALERTS_POSTS_PER_HOUR = 20;
const WAKE_RETRY = Duration.minutes(1);

/** A raise whose fields a notification cannot hold, refused before anything is written. */
export class NotificationInvalidError extends Schema.TaggedError<NotificationInvalidError>()(
  "NotificationInvalidError",
  { detail: Schema.String },
) {
  override get message() {
    return `Invalid notification: ${this.detail}`;
  }
}
const HOUR_MS = 60 * 60 * 1000;
const DEDUPE_WINDOW_MS = 24 * HOUR_MS;
const SNAPSHOT_LIMIT = 200;

export interface RaiseInput {
  readonly severity: NotificationSeverity;
  readonly title: string;
  readonly body?: string | undefined;
  readonly source: NotificationSource;
  readonly threadId: ThreadId | null;
  readonly projectId: ProjectId | null;
  /** Defaults to the target thread and title. Scoped to the source, so two threads never share a key. */
  readonly dedupeKey?: string | undefined;
  /**
   * Only delivered notifications take repeats, so a raise behind a pending or rejected one makes a
   * new row. A repeat keeps the delivered row's verification.
   */
  readonly verification?: NotificationVerification | undefined;
  /** What the user has to do. A repeat without it keeps what was said before. */
  readonly need?: string | undefined;
}

/** A server event to post to every channel that subscribes to it. */
export type ChannelEventInput = {
  /** The thread or group name a post shows beside the event kind. */
  readonly subject: string;
  readonly title: string;
  readonly body?: string | undefined;
  readonly threadId: ThreadId | null;
  readonly projectId: ProjectId | null;
  /** Groups the event belongs to, matched against initiative subscriptions. */
  readonly groupIds: ReadonlyArray<GroupId>;
} & (
  | { readonly kind: ChannelEventKind; readonly groupId: GroupId | null }
  | {
      /** News of a goal's daily check, which goes wherever finished goals are posted. */
      readonly kind: "goal-check";
      readonly groupId: GroupId;
      readonly arcId: GroupId | null;
      readonly outcome: "none" | "warn" | "fail";
      /**
       * Runs in the transaction that stores the posts. False means they were posted before, so a
       * caller that records it there posts exactly once.
       */
      readonly claim: Effect.Effect<boolean, SqlError.SqlError>;
    }
);

export interface KeptPostInput {
  /** Whom the post names as its sender. */
  readonly scriptName: string;
  readonly taskId: ScheduledTaskId;
  readonly channelId: string;
  readonly title: string;
  readonly body: string;
  readonly page?: ChannelPostPage | undefined;
}

export interface RaiseResult {
  readonly notification: Notification;
  readonly status: "delivered" | "pending_verification" | "repeat";
}

/** Whether a feed's change also changed one of its tasks, such as making its run due. */
interface TaskNews {
  readonly tasksChanged: boolean;
}

export class NotificationService extends Context.Service<
  NotificationService,
  {
    /** The owner's notes on the channels that this thread's profile reads. */
    readonly channelGuidance: (
      threadId: ThreadId,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly slug: string; readonly guidance: string }>,
      ChannelError
    >;
    readonly listChannels: (inApp?: boolean) => Effect.Effect<ChannelList, ChannelError>;
    readonly subscribeChannels: () => Stream.Stream<ChannelList, ChannelError>;
    readonly pageChannel: (
      input: ChannelPostsInput,
    ) => Effect.Effect<ChannelPostsPage, ChannelError>;
    readonly pageChannelByName: (
      name: string,
      input: Omit<ChannelPostsInput, "channelId">,
    ) => Effect.Effect<ChannelPostsPage, ChannelError>;
    readonly postChannel: (
      input: ChannelPostInput,
      author: ChannelPost["author"],
      options?: {
        readonly suppressNotification?: boolean;
        readonly sourceIdentity?: string;
        /** Limits the post to a Post-to-feeds grant's feeds and hourly rate, and marks it. */
        readonly feedGrant?: FeedGrant;
        /** A stored HTML page the post shows in place of its body, which must still say it in text. */
        readonly page?: ChannelPostPage;
        /** Where it was written. Without one, anything but a person's post counts as outside. */
        readonly origin?: FeedMessageOrigin;
        /** Posts to this channel and refuses when it is gone, whatever the name says. */
        readonly channelId?: string | undefined;
        /** Names the send: a repeat returns the post it stored, or fails if that one is gone. */
        readonly requestId?: string | undefined;
      },
    ) => Effect.Effect<ChannelPost, ChannelError>;
    /** An agent's answer under a post, or where the listening thread passed the post to. */
    readonly answerPost: (
      input: {
        readonly channelId: string;
        readonly postId: number;
        readonly body?: string | undefined;
        readonly passedTo?: ThreadId | undefined;
        readonly origin: FeedMessageOrigin;
      },
      threadId: ThreadId,
    ) => Effect.Effect<ChannelPost, ChannelError>;
    /** Sends clients the channels as stored, after the scheduler changed one. */
    readonly publishChannels: () => Effect.Effect<void>;
    /**
     * Starts the count over when a listener was added, changed or removed. Only a thread that still
     * listens keeps the owner's permission to be woken from outside.
     */
    readonly resetListeners: (channelId: string) => Effect.Effect<void, ChannelError>;
    /** Records on each post the listening thread that its message reached. */
    readonly markTaken: (
      channelId: string,
      postIds: ReadonlyArray<number>,
      threadId: ThreadId,
    ) => Effect.Effect<void, ChannelError>;
    /**
     * Stores what an automation's run found, in the one post it keeps. The post keeps its number, so
     * links and answers stay with it and it does not become unread again. It wakes no listener, so a
     * script and the thread that answers it cannot keep each other going. False: the automation was
     * deleted, and nothing was stored.
     */
    readonly keepPost: (input: KeptPostInput) => Effect.Effect<boolean, ChannelError>;
    /** Says on the kept post, if there is one, that a run could not renew it, and why. */
    readonly keptPostFailed: (
      taskId: ScheduledTaskId,
      problem: string,
    ) => Effect.Effect<void, ChannelError>;
    /** What a post says, for a mark on it. Null when it is gone. */
    readonly markedPost: (
      channelId: string,
      postId: number,
    ) => Effect.Effect<{ readonly text: string } | null, ChannelError>;
    /** Whether a stored post shows this page. */
    readonly hasPage: (attachmentId: string) => Effect.Effect<boolean, ChannelError>;
    readonly dispatchChannel: (
      input: ChannelDispatchInput,
      author: ChannelPost["author"],
    ) => Effect.Effect<void, ChannelError>;
    /** Posts an event to its subscribed channels, creating Progress for the first finished goal. */
    readonly postEvent: (input: ChannelEventInput) => Effect.Effect<void, ChannelError>;
    /**
     * Emits from now on when `channel_wakes` may hold something for tasks to hear, and says whether
     * a task itself was changed here. The subscription starts when this runs.
     */
    readonly subscribeWakes: () => Effect.Effect<Stream.Stream<TaskNews>, never, Scope.Scope>;
    readonly raise: (
      input: RaiseInput,
    ) => Effect.Effect<
      RaiseResult,
      NotificationError | NotificationRateLimitedError | NotificationInvalidError
    >;
    /**
     * An alert's sender says that its incident is over. Null when none is open, which is no error:
     * a program may say so after every run that went well.
     */
    readonly resolveAlert: (
      input: {
        readonly dedupeKey: string;
        readonly title: string;
        readonly body?: string | undefined;
      },
      sourceIdentity: string,
    ) => Effect.Effect<ChannelPost | null, ChannelError>;
    /**
     * The one way an agent takes an incident on, adds news to it or ends it. The caller has checked
     * that the thread is this environment's own; `works` tells whether another thread still works.
     */
    readonly updateIncident: (
      input: ChannelIncidentUpdate,
      threadId: ThreadId,
      works: (threadId: ThreadId) => Effect.Effect<boolean>,
    ) => Effect.Effect<ChannelIncident, ChannelError>;
    /**
     * How the turn of an agent goes that may be on an incident. A turn that failed, or that a usage
     * limit cut off, calls the user once; one that starts again takes that call back.
     */
    readonly incidentWorkerRan: (
      threadId: ThreadId,
      runId: string,
      turn: "failed" | "running",
    ) => Effect.Effect<void>;
    /** Catches up with incidents after time in which nobody followed them, such as a restart. */
    readonly checkIncidentWorkers: () => Effect.Effect<void>;
    readonly taskRunFinished: (taskId: ScheduledTaskId) => Effect.Effect<void>;
    readonly update: (
      input: NotificationUpdateInput,
    ) => Effect.Effect<NotificationUpdateResult, NotificationError>;
    readonly markAllRead: () => Effect.Effect<NotificationMarkAllReadResult, NotificationError>;
    /** Keeps historical dismissed review reports up to date. */
    readonly reviseFinding: (input: {
      readonly scheduledTaskId: ScheduledTaskId;
      readonly findingId: string;
      readonly body: string;
    }) => Effect.Effect<void, NotificationError>;
    readonly subscribe: () => Stream.Stream<NotificationStreamEvent, NotificationError>;
    readonly commitOverrideWrite: <A, E, R>(
      write: Effect.Effect<A, E, R>,
      notificationId: (result: A) => string | undefined,
    ) => Effect.Effect<A, E, R>;
  }
>()("weave/notifications/NotificationService") {}

interface ReplyRow {
  readonly refused_by: string | null;
  readonly author_profile_id: ProfileId | null;
  readonly id: number;
  readonly notification_id: string;
  readonly source_json: string;
  readonly body: string;
  readonly created_at: string;
}

interface Row {
  /** The automation that keeps the post, or `mark:<id>` while a mark of the user does. */
  readonly kept_by: string | null;
  readonly kept_at: string | null;
  readonly kept_failed_at: string | null;
  readonly kept_problem: string | null;
  readonly outcome: string;
  readonly flagged: number;
  /** Read only with a page of posts. */
  readonly mark?: string | null;
  readonly channel_notify_suppressed: number;
  readonly acknowledged_by: string | null;
  readonly channel_id: string;
  readonly channel_sequence: number;
  readonly source_url: string | null;
  readonly source_label: string | null;
  readonly id: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly severity: string;
  readonly title: string;
  readonly body: string | null;
  readonly source_json: string;
  readonly thread_id: string | null;
  readonly project_id: string | null;
  readonly read_at: string | null;
  readonly dismissed_at: string | null;
  readonly snoozed_until: string | null;
  readonly verification_json: string | null;
  readonly repeat_count: number;
  readonly event_json: string | null;
  readonly page_json: string | null;
  readonly taken_json: string | null;
  readonly refused_by: string | null;
  readonly author_profile_id: ProfileId | null;
  readonly need: string | null;
  readonly dedupe_key: string;
  /** Read with a page of posts, for clients only. */
  readonly incident_open?: number;
}

const bannerJson = Schema.fromJsonString(ChannelBanner);
const decodeBanner = Schema.decodeUnknownEffect(bannerJson);
const encodeBanner = Schema.encodeEffect(bannerJson);
const isChannelError = Schema.is(ChannelError);
const decodeIncidentUpdate = Schema.decodeUnknownEffect(ChannelIncidentUpdate);
const decodeChannel = Schema.decodeUnknownEffect(Channel);
const decodeParties = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ kind: Schema.String, id: Schema.String }))),
);
/** Nothing for a channel of the first profile alone, as nothing is stored for it. */
const profilesOf = (parties: ReadonlyArray<{ readonly kind: string; readonly id: string }>) =>
  parties.length === 0
    ? {}
    : parties.some(({ kind }) => kind === "all")
      ? { belongsTo: { kind: "all" as const } }
      : { belongsTo: { kind: "profiles" as const, ids: parties.map(({ id }) => id) } };
const channelAuthorJson = Schema.fromJsonString(ChannelPost.fields.author);
const decodeChannelAuthor = Schema.decodeUnknownEffect(channelAuthorJson);
const encodeChannelAuthor = Schema.encodeEffect(channelAuthorJson);
const decodePost = Schema.decodeUnknownEffect(ChannelPost);
const decodeReply = Schema.decodeUnknownEffect(ChannelReply);
const takenJson = Schema.fromJsonString(ChannelPostTaken);
const decodeTaken = Schema.decodeUnknownEffect(takenJson);
const encodeTaken = Schema.encodeEffect(takenJson);
type PostTaker = Pick<ChannelPostTaken, "threadId" | "passedTo">;
const takersOf = (taken: ChannelPostTaken | undefined): ReadonlyArray<PostTaker> => {
  if (taken === undefined) return [];
  const { alsoBy = [], ...first } = taken;
  return [first, ...alsoBy];
};
const takenBy = ([first, ...alsoBy]: ReadonlyArray<PostTaker>): ChannelPostTaken | undefined =>
  first === undefined ? undefined : { ...first, ...(alsoBy.length === 0 ? {} : { alsoBy }) };
const pageJson = Schema.fromJsonString(ChannelPostPage);
const decodePage = Schema.decodeUnknownEffect(pageJson);
const encodePage = Schema.encodeEffect(pageJson);
const decodePostInput = Schema.decodeUnknownEffect(ChannelPostInput);
const subscriptionsJson = Schema.fromJsonString(Schema.Array(ChannelSubscription));
const decodeSubscriptions = Schema.decodeUnknownEffect(subscriptionsJson);
const encodeSubscriptions = Schema.encodeEffect(subscriptionsJson);
const eventJson = Schema.fromJsonString(
  Schema.Union([
    ChannelPostEvent,
    Schema.Struct({ kind: Schema.Literal("goal-check"), ...ChannelPostGoalCheck.fields }),
  ]),
);
const decodeEvent = Schema.decodeUnknownEffect(eventJson);
const encodeEvent = Schema.encodeEffect(eventJson);
const decodeNotification = Schema.decodeUnknownEffect(Notification);
const decodeSource = Schema.decodeUnknownEffect(Schema.fromJsonString(NotificationSource));
const decodeVerification = Schema.decodeUnknownEffect(
  Schema.fromJsonString(NotificationVerification),
);
const encodeSource = Schema.encodeEffect(Schema.fromJsonString(NotificationSource));
const encodeKey = Schema.encodeSync(Schema.fromJsonString(Schema.String));
const encodeVerification = Schema.encodeEffect(Schema.fromJsonString(NotificationVerification));

const SEVERITY_RANK: Record<NotificationSeverity, number> = { info: 0, warning: 1, critical: 2 };

const slugForChannelName = channelSlugFor;

/** A Post-to-feeds grant as a post sees it: its session, which its rate is counted by, and feeds. */
export interface FeedGrant {
  readonly key: string;
  readonly channels: ReadonlyArray<string>;
}
const MAX_POSTS = 500;
const MAX_CHANNELS = 100;
const MAX_UNACKNOWLEDGED = 1000;
const FEED_POSTS_PER_HOUR = 100;
/** How often one Post-to-feeds grant may post, across all its feeds. */
export const FEED_GRANT_POSTS_PER_HOUR = 30;
export const THREAD_EVENT_POSTS_PER_HOUR = 10;
/** How much news one incident takes, so a runaway agent cannot keep the banner moving. */
const INCIDENT_UPDATES_PER_HOUR = 60;
const PROGRESS = { slug: "progress", name: "Progress" } as const;
const EVENT_AUTHOR_ID = "weave";

function channelBody(body: string | null) {
  const bytes = new TextEncoder().encode(body ?? "");
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    bytes.subarray(0, MAX_CHANNEL_BODY_BYTES),
    { stream: true },
  );
}

function outsideAlertTitle(label: string, title: string) {
  return `${cleanSenderName(label) || "MCP client"}: ${title}`.slice(0, 120).toWellFormed();
}

const sourceKey = (source: NotificationSource) => {
  switch (source.kind) {
    case "report":
      return `report:${source.authorKind}:${source.authorId}`;
    case "agent":
      return `agent:${source.threadId}`;
    case "automation":
      return `task:${source.scheduledTaskId}`;
    case "review":
      return `review:${source.scheduledTaskId}:${source.findingId}`;
    case "bookmark":
      return `bookmark:${source.bookmarkId}`;
  }
};

const isDelivered = (verification: NotificationVerification | undefined) =>
  verification === undefined ||
  verification.status === "confirmed" ||
  verification.status === "unverified";

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const withSql = Effect.provideService(SqlClient.SqlClient, sql);
  const incidents = yield* incidentStore.pipe(withSql);
  const reading = yield* channelReading.pipe(withSql);
  const marks = yield* channelPostMarks.pipe(withSql);
  const random = yield* SecureRandom.SecureRandom;
  const changes = yield* PubSub.unbounded<NotificationStreamEvent>();
  const channelChanges = yield* PubSub.sliding<ChannelList>(1);
  const taskNews = yield* PubSub.unbounded<TaskNews>();
  const mutations = yield* Semaphore.make(1);
  // Post times per channel. A restart forgets them, which only loosens the limit once.
  const postTimes = new Map<string, Array<number>>();
  // Event posts about each thread, so one busy thread cannot fill a channel's hour.
  const threadEventTimes = new Map<string, Array<number>>();
  const failed = (operation: string) => (cause: unknown) =>
    new NotificationError({ operation, cause });
  const raiseFailed = (cause: unknown) => Effect.fail(failed("raise")(cause));
  const serialized = <A, E, R>(effect: Effect.Effect<A, E, R>) => mutations.withPermits(1)(effect);

  // Runs per row inside the traced reads below.
  const toNotification = Effect.fnUntraced(function* (row: Row) {
    const source = yield* decodeSource(row.source_json);
    const verification =
      row.verification_json === null ? undefined : yield* decodeVerification(row.verification_json);
    return yield* decodeNotification({
      id: row.id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      severity: row.severity,
      title:
        source.kind === "report" &&
        row.channel_id === ALERTS_ID &&
        // Only a post from here is known to come from this machine's own command line.
        !(source.origin === "here" && source.authorId === LOCAL_CLI_LABEL)
          ? outsideAlertTitle(source.authorId, row.title)
          : row.title,
      ...(row.body === null || row.body.trim() === ""
        ? {}
        : {
            body: source.kind === "report" ? row.body.trim().slice(0, 4000) : row.body,
          }),
      source:
        source.kind === "report" && row.channel_id === ALERTS_ID
          ? {
              kind: "automation",
              scheduledTaskId: ScheduledTaskId.make("channel:alerts"),
              runId: row.id,
            }
          : source,
      threadId: row.thread_id,
      projectId: row.project_id,
      readAt: row.read_at,
      dismissedAt: row.dismissed_at,
      snoozedUntil: row.snoozed_until,
      ...(verification === undefined ? {} : { verification }),
      repeatCount: row.repeat_count,
      ...(row.need === null ? {} : { need: row.need }),
    });
  });
  // One row that no longer decodes must not hide the others, so it is logged and left out.
  const toNotifications = (rows: ReadonlyArray<Row>) =>
    Effect.forEach(rows, (row) =>
      toNotification(row).pipe(
        Effect.asSome,
        Effect.catch((cause) =>
          Effect.logWarning("Skipping a notification row that does not decode", {
            id: row.id,
            errorTag: cause._tag,
          }).pipe(Effect.as(Option.none<Notification>())),
        ),
      ),
    ).pipe(Effect.map((decoded) => decoded.flatMap(Option.toArray)));

  const delivered = sql`(verification_json IS NULL OR CASE WHEN json_valid(verification_json) THEN
    json_extract(verification_json, '$.status') IN ('confirmed', 'unverified') ELSE 0 END)`;
  const severityRank = sql`(CASE severity WHEN 'critical' THEN 2 WHEN 'warning' THEN 1 ELSE 0 END)`;
  const awake = (now: string, column = sql`snoozed_until`) =>
    sql`(${column} IS NULL OR julianday(${column}) <= julianday(${now}))`;
  const unread = (now: string) =>
    sql`${delivered} AND read_at IS NULL AND dismissed_at IS NULL AND ${awake(now)}`;
  const hasOpenIncident = sql`EXISTS (SELECT 1 FROM incidents
    WHERE incidents.ended_at IS NULL AND incidents.channel_id = notifications.channel_id
      AND incidents.channel_sequence = notifications.channel_sequence)`;
  const retained = (now: string) => sql`(channel_id IN (
    SELECT id FROM channels WHERE slug = 'alerts'
      OR (must_acknowledge = 1 AND notifications.read_at IS NULL)
      OR julianday(notifications.created_at) >= julianday(${now}) - history_days
  ) OR ${hasOpenIncident} OR notifications.kept_by IS NOT NULL)`;
  const authorKind = (source: Statement.Fragment) =>
    sql`CASE WHEN json_valid(${source}) THEN json_extract(${source}, '$.authorKind') END`;
  /** Answers to the user they have not seen: under their own post, or after they first answered. */
  const newAnswers = sql`channel_replies r JOIN notifications n
    ON n.id = r.notification_id AND r.id > n.answers_seen_through
    AND ${authorKind(sql`r.source_json`)} IS NOT 'user'
    AND (${authorKind(sql`n.source_json`)} = 'user' OR EXISTS (
      SELECT 1 FROM channel_replies own WHERE own.notification_id = n.id AND own.id < r.id
        AND ${authorKind(sql`own.source_json`)} = 'user'
    ))`;
  const pruneChannel = Effect.fn("NotificationService.pruneChannel")(function* (
    channelId: string,
    now: string,
  ) {
    if (channelId === ALERTS_ID) return;
    yield* sql`DELETE FROM notifications WHERE channel_id = ${channelId} AND NOT (${retained(now)})`;
    yield* sql`DELETE FROM notifications WHERE id IN (
      SELECT n.id FROM notifications n JOIN channels c ON n.channel_id = c.id
      WHERE c.id = ${channelId} AND (c.must_acknowledge = 0 OR n.read_at IS NOT NULL)
        AND n.kept_by IS NULL
      ORDER BY n.channel_sequence DESC LIMIT -1 OFFSET ${MAX_POSTS}
    ) AND NOT (${hasOpenIncident})`;
  });
  /** The wake loop clears `muted_until` once it has passed. */
  const mutedChannel = sql`unread_dot = 'muted' OR muted_until IS NOT NULL`;
  const notifies = sql`channel_notify_suppressed = 0 AND channel_id IN (
    SELECT id FROM channels WHERE NOT (${mutedChannel}) AND
      (notify = 'every-post' OR (notify = 'failures-and-warnings' AND
        (notifications.outcome IN ('warn', 'fail') OR notifications.severity IN ('warning', 'critical'))))
  )`;
  const ringing = sql`channel_notify_suppressed = 0 AND channel_id IN (
    SELECT id FROM channels WHERE raise_bell = 1 AND NOT (${mutedChannel})
  )`;
  const legacy = sql`CASE WHEN json_valid(source_json) THEN
    CASE json_extract(source_json, '$.kind')
      WHEN 'report' THEN channel_id = ${ALERTS_ID}
      ELSE json_extract(source_json, '$.kind') IN ('agent', 'automation', 'review', 'bookmark')
    END ELSE 0 END`;
  const isOverrideAlert = (column = sql`id`) =>
    sql`${column} GLOB ${OVERRIDE_NOTIFICATION_PREFIX + "*"}`;
  const overrideAlert = isOverrideAlert();
  /**
   * What only the app shows: override alerts, and reminders of a channel's message, which would tell
   * agents and programs of the user's marks. Reminders of a thread's message have always shown.
   */
  const onlyInApp = sql`(${overrideAlert} OR CASE WHEN json_valid(source_json) THEN
    json_extract(source_json, '$.kind') = 'bookmark'
      AND json_extract(source_json, '$.messageId') GLOB 'channel-post:*' ELSE 0 END)`;
  const recentWindow = sql`SELECT * FROM notifications WHERE ${delivered}
      AND (id IN (
        SELECT id FROM notifications WHERE ${delivered} AND ${overrideAlert} AND read_at IS NULL
        ORDER BY updated_at DESC, rowid DESC LIMIT ${SNAPSHOT_LIMIT}
      ) OR id IN (
        SELECT id FROM notifications WHERE ${delivered} AND ${notifies} AND ${legacy}
          AND NOT (${overrideAlert})
        ORDER BY updated_at DESC, rowid DESC LIMIT ${SNAPSHOT_LIMIT}
      )) ORDER BY updated_at DESC, rowid DESC`;

  const counts = Effect.fn("NotificationService.counts")(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const rows = yield* sql<{
      severity: NotificationSeverity;
      count: number;
    }>`SELECT severity, count(*) AS count FROM notifications
      WHERE ${unread(now)} AND (${ringing} OR ${overrideAlert}) AND ${retained(now)} AND ${legacy}
      AND (channel_id = ${ALERTS_ID} OR (seen IS NOT 1 AND channel_sequence > (
        SELECT read_through FROM channels WHERE channels.id = notifications.channel_id
      ))) GROUP BY severity`;
    let maxUnreadSeverity: NotificationSeverity | null = null;
    for (const row of rows) {
      if (
        maxUnreadSeverity === null ||
        SEVERITY_RANK[row.severity] > SEVERITY_RANK[maxUnreadSeverity]
      )
        maxUnreadSeverity = row.severity;
    }
    return {
      unreadCount: rows.reduce((total, row) => total + row.count, 0),
      maxUnreadSeverity,
    };
  });

  /** When the last mute of Alerts ended. */
  let quietThrough: string | undefined;
  const snapshot = Effect.fn("NotificationService.snapshot")(function* () {
    const items = yield* sql<Row>`${recentWindow}`.pipe(Effect.flatMap(toNotifications));
    return {
      type: "snapshot",
      ...(yield* counts()),
      items,
      ...(quietThrough === undefined ? {} : { quietThrough }),
    } satisfies NotificationStreamEvent;
  });

  const publishChannelSnapshot = Effect.fn("NotificationService.publishChannelSnapshot")(
    function* () {
      // For the user's clients, whoever's work caused it.
      const snapshot = yield* readChannels(true).pipe(Effect.option);
      if (Option.isSome(snapshot)) yield* PubSub.publish(channelChanges, snapshot.value);
    },
  );

  const publish = Effect.fn("NotificationService.publish")(function* (
    items: ReadonlyArray<Notification>,
    countsChanged = false,
    replaceLegacy = false,
  ) {
    const eligible = items.filter((item) => isDelivered(item.verification));
    if (eligible.length > 0 || countsChanged) yield* publishChannelSnapshot();
    if (replaceLegacy) {
      yield* PubSub.publish(changes, yield* snapshot());
      return;
    }
    const visibleIds =
      eligible.length === 0
        ? []
        : yield* sql<Pick<Row, "id">>`
      SELECT id FROM notifications WHERE id IN ${sql.in(eligible.map((item) => item.id))}
        AND (${notifies} OR ${overrideAlert}) AND ${legacy}`;
    const visible = eligible.filter((item) => visibleIds.some((row) => row.id === item.id));
    if (visible.length > 0 || countsChanged)
      yield* PubSub.publish(changes, { type: "upsert", ...(yield* counts()), items: visible });
  });

  const channelBacklogFull = Effect.fn("NotificationService.channelBacklogFull")(function* (
    id: string,
  ) {
    const [row] =
      yield* sql`SELECT 1 FROM notifications INDEXED BY idx_notifications_channel_unacknowledged
      WHERE channel_id = ${id} AND read_at IS NULL AND dismissed_at IS NULL
        AND NOT (${overrideAlert})
        AND EXISTS (SELECT 1 FROM channels WHERE id = ${id} AND (must_acknowledge = 1 OR slug = 'alerts'))
      LIMIT 1 OFFSET ${MAX_UNACKNOWLEDGED - 1}`;
    return row !== undefined;
  });

  // At the Alerts cap a post displaces the oldest pending post of the lowest priority, never a more
  // urgent one, so a full backlog cannot shut out a P0 or P1 (the hourly limit still can). Callers
  // skip this for a repeat of a pending post, which adds nothing. Other feeds stay fail-closed.
  // Undefined means room; null means refuse.
  const backlogVictim = Effect.fn("NotificationService.backlogVictim")(function* (
    id: string,
    severity: NotificationSeverity,
  ) {
    if (!(yield* channelBacklogFull(id))) return undefined;
    if (id !== ALERTS_ID) return null;
    const [victim] = yield* sql<Pick<Row, "id">>`SELECT id FROM notifications
      WHERE channel_id = ${id} AND read_at IS NULL AND dismissed_at IS NULL
        AND NOT (${overrideAlert}) AND ${severityRank} <= ${SEVERITY_RANK[severity]}
      ORDER BY ${severityRank}, created_at, rowid LIMIT 1`;
    return victim?.id ?? null;
  });

  const displace = Effect.fn("NotificationService.displace")(function* (
    victim: string | undefined,
    now: string,
  ) {
    if (victim === undefined) return [];
    yield* sql`UPDATE notifications SET dismissed_at = ${now} WHERE id = ${victim}`;
    return yield* sql<Row>`SELECT * FROM notifications WHERE id = ${victim} AND ${notifies}`;
  });

  // Every post to a channel, from any sender, counts toward its hourly limit, so a runaway
  // script cannot flood the feed.
  const reservePost = Effect.fn("NotificationService.reservePost")(function* (
    channelId: string,
    limit: number,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const recent = (postTimes.get(channelId) ?? []).filter((at) => at > now - HOUR_MS);
    if (recent.length >= limit) {
      postTimes.set(channelId, recent);
      return yield* new NotificationRateLimitedError({
        limit,
        retryAt: DateTime.formatIso(DateTime.makeUnsafe(recent[0]! + HOUR_MS)),
      });
    }
    postTimes.set(channelId, [...recent, now]);
    for (const [other, times] of postTimes)
      if (times.every((at) => at <= now - HOUR_MS)) postTimes.delete(other);
  });

  /** Whether the feed's hour has room to call the user once more. Beyond it, news is kept quietly. */
  const mayRing = Effect.fnUntraced(function* (channelId: string) {
    const [channel] = yield* sql<{ posts_per_hour: number }>`
      SELECT posts_per_hour FROM channels WHERE id = ${channelId}`;
    return yield* reservePost(channelId, channel?.posts_per_hour ?? 0).pipe(
      Effect.as(true),
      Effect.catchTags({ NotificationRateLimitedError: () => Effect.succeed(false) }),
    );
  });

  const wakes = yield* FiberHandle.make<void, never>();
  // Snooze ends need no polling worker: one timer sleeps to the earliest end, then publishes the
  // rows woken since its last publish with fresh counts, so badges never go stale. A failed pass
  // keeps that point and retries, so no wake is lost.
  const wakeLoop = Effect.gen(function* () {
    let since = DateTime.formatIso(yield* DateTime.now);
    while (true) {
      const pass = Effect.gen(function* () {
        const wokeAt = yield* DateTime.now;
        const woke = DateTime.formatIso(wokeAt);
        // Publishing last keeps the step from it to the next sleep free of I/O.
        const delayMs = yield* serialized(
          Effect.gen(function* () {
            const woken = sql`${delivered} AND dismissed_at IS NULL
              AND julianday(snoozed_until) > julianday(${since}) AND julianday(snoozed_until) <= julianday(${woke})`;
            const changed = yield* sql`UPDATE channels SET posts_revision = posts_revision + 1
              WHERE id IN (SELECT channel_id FROM notifications WHERE ${woken}) RETURNING id`;
            const rows = yield* sql<Row>`SELECT * FROM notifications WHERE ${woken}
              ORDER BY updated_at DESC, rowid DESC LIMIT ${SNAPSHOT_LIMIT}`;
            const items = yield* toNotifications(rows);
            const ended = sql`julianday(muted_until) <= julianday(${woke})`;
            const unmuted = yield* sql<{ id: string; muted_until: string }>`
              SELECT id, muted_until FROM channels WHERE ${ended}`;
            if (unmuted.length > 0)
              yield* sql`UPDATE channels SET muted_until = NULL WHERE ${ended}`;
            quietThrough = unmuted.find(({ id }) => id === ALERTS_ID)?.muted_until ?? quietThrough;
            // Offsets can differ, so the earliest is picked by its instant.
            const next = yield* sql<{ at: string }>`SELECT at FROM (
                SELECT snoozed_until AS at FROM notifications WHERE ${delivered} AND dismissed_at IS NULL
                UNION ALL SELECT muted_until FROM channels
              ) WHERE julianday(at) > julianday(${woke}) ORDER BY julianday(at) LIMIT 1`;
            const at = Option.flatMap(Option.fromNullishOr(next[0]?.at), DateTime.make);
            if (unmuted.length > 0) yield* publish([], true, true);
            else if (changed.length > 0) yield* publish(items, true);
            return Option.isNone(at)
              ? null
              : DateTime.toEpochMillis(at.value) - DateTime.toEpochMillis(wokeAt);
          }),
        );
        since = woke;
        return delayMs;
      });
      const delayMs = yield* pass.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Notification snooze wake failed; retrying", { cause }).pipe(
            Effect.as(Duration.toMillis(WAKE_RETRY)),
          ),
        ),
      );
      if (delayMs === null) return;
      yield* Effect.sleep(Duration.millis(Math.max(1, Math.ceil(delayMs))));
    }
  });
  const scheduleWake = FiberHandle.run(wakes, wakeLoop).pipe(Effect.asVoid);
  yield* scheduleWake;

  const showsBanner = Effect.fnUntraced(function* (channelId: string) {
    const [row] = yield* sql`SELECT 1 FROM channels WHERE id = ${channelId}
      AND CASE WHEN json_valid(banner_json) THEN json_extract(banner_json, '$.size') <> 'off' ELSE 0 END`;
    return row !== undefined;
  });

  /**
   * When a loud alert counts as raised. Clients announce only what is newer than all they had, so
   * two in the same millisecond must differ.
   */
  const ringTime = Effect.fnUntraced(function* (now: string) {
    const [inbox] = yield* sql<{ newest: string | null }>`
      SELECT max(updated_at) AS newest FROM notifications WHERE channel_id = ${ALERTS_ID}`;
    const newest = Option.flatMap(Option.fromNullishOr(inbox?.newest), DateTime.make);
    return Option.isSome(newest) && DateTime.formatIso(newest.value) >= now
      ? DateTime.formatIso(DateTime.add(newest.value, { milliseconds: 1 }))
      : now;
  });

  /**
   * The user or a new failure closed it, or it is over, so nothing waits for the user any more. The
   * next failure gets a post of its own, because no report finds this one by its key again.
   */
  const settlePost = (channelId: string, postId: number, now: string) =>
    sql`UPDATE notifications SET read_at = coalesce(read_at, ${now}), need = NULL,
      dedupe_key = dedupe_key || ${`\nover:${postId}`}
      WHERE channel_id = ${channelId} AND channel_sequence = ${postId}`;

  /** Ends an incident that nobody said is over, so it shows no green banner. */
  const closeIncident = Effect.fnUntraced(function* (open: IncidentRow, now: string) {
    yield* incidents.forget(open.channel_id, open.channel_sequence);
    yield* settlePost(open.channel_id, open.channel_sequence, now);
  });

  /** Incidents that everybody left alone for a week end, so old ones neither show nor pile up. */
  const closeAbandoned = Effect.fnUntraced(function* (now: string) {
    for (const open of yield* incidents.abandoned(now)) yield* closeIncident(open, now);
  });

  /** The open incident that a new failure belongs to, unless everybody left that one alone. */
  const incidentOfFailure = Effect.fnUntraced(function* (
    channelId: string,
    key: string,
    now: string,
    from?: { readonly home: ProfileId | undefined },
  ) {
    const open = yield* incidents.openByKey(channelId, key, from);
    if (open === undefined || !(yield* incidents.isForgotten(open, now))) return open;
    yield* closeIncident(open, now);
    return undefined;
  });

  /** Opens the incident of a stored report, or tells the open one what the report says. */
  const followIncident = Effect.fnUntraced(function* (
    row: Row | undefined,
    open: IncidentRow | undefined,
    report: {
      readonly title: string;
      readonly body?: string | undefined;
      readonly need?: string | undefined;
    },
    now: string,
  ) {
    if (row === undefined) return;
    // An alert that still waits to be checked shows nowhere yet.
    const [shows] = yield* sql`SELECT 1 FROM notifications WHERE id = ${row.id} AND ${delivered}`;
    if (shows === undefined) return;
    const { title, body, need } = report;
    if (open === undefined)
      yield* incidents.open(
        {
          id: `incident:${yield* random.uuidV4()}`,
          channelId: row.channel_id,
          postId: row.channel_sequence,
          key: row.dedupe_key,
          title,
          summary: body ?? "",
          by: row.source_json,
          home: row.author_profile_id,
          need: need ?? null,
        },
        now,
      );
    else
      yield* incidents.change(
        open,
        {
          title,
          summary: body,
          need,
          by: row.source_json,
          postId: row.channel_sequence,
          home: row.author_profile_id,
        },
        now,
        isLoudNews(open, report),
      );
  });

  const validate = Effect.fn("NotificationService.validate")(function* (input: RaiseInput) {
    // Warning means important; critical means urgent. Routine work belongs in its thread.
    if (
      input.severity === "info" ||
      input.source.kind === "review" ||
      input.dedupeKey?.startsWith("evidence:")
    )
      return yield* new NotificationInvalidError({
        detail:
          "The inbox is only for urgent problems or important things the human must not miss.",
      });
    const checked = yield* decodeNotification({
      id: "notification:candidate",
      createdAt: "",
      updatedAt: "",
      severity: input.severity,
      title: input.title,
      ...(input.body === undefined ? {} : { body: input.body }),
      source: input.source,
      threadId: input.threadId,
      projectId: input.projectId,
      readAt: null,
      dismissedAt: null,
      snoozedUntil: null,
      ...(input.verification === undefined ? {} : { verification: input.verification }),
      repeatCount: 0,
    }).pipe(Effect.mapError((cause) => new NotificationInvalidError({ detail: cause.message })));
    return {
      severity: checked.severity,
      title: checked.title,
      body: checked.body,
      source: checked.source,
      threadId: checked.threadId,
      projectId: checked.projectId,
      dedupeKey: input.dedupeKey,
      verification: checked.verification,
      need: input.need,
    } satisfies RaiseInput;
  });

  const raise = Effect.fn("NotificationService.raise")(
    function* (raw: RaiseInput) {
      const input = yield* validate(raw);
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const windowStart = DateTime.formatIso(
        DateTime.subtract(now, { milliseconds: DEDUPE_WINDOW_MS }),
      );
      const dedupeKey = `${sourceKey(input.source)}\n${input.dedupeKey ?? `${input.threadId ?? ""}\n${input.title}`}`;
      const sourceJson = yield* encodeSource(input.source).pipe(Effect.mapError(failed("encode")));
      const verificationJson =
        input.verification === undefined
          ? null
          : yield* encodeVerification(input.verification).pipe(Effect.mapError(failed("encode")));
      const { notification, displaced, repeated } = yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* closeAbandoned(nowIso);
          const incident =
            input.severity === "critical" && isDelivered(input.verification)
              ? yield* incidentOfFailure(ALERTS_ID, dedupeKey, nowIso)
              : yield* incidents.openByKey(ALERTS_ID, dedupeKey);
          const quiet = incident !== undefined && !isLoudNews(incident, input);
          // While its incident is open an alert takes repeats however old it is.
          const [existing] = yield* sql<{ id: string; pending: number }>`SELECT id,
            (read_at IS NULL AND dismissed_at IS NULL) AS pending FROM notifications
            WHERE dedupe_key = ${dedupeKey} AND channel_id = ${ALERTS_ID} AND ${delivered}
              AND (created_at > ${windowStart} OR channel_sequence = ${incident?.channel_sequence ?? null})
            ORDER BY created_at DESC LIMIT 1`;
          const victim =
            quiet || existing?.pending === 1
              ? undefined
              : yield* backlogVictim(ALERTS_ID, input.severity);
          if (victim === null) {
            return yield* new NotificationInvalidError({
              detail: "Acknowledge existing alerts before posting more.",
            });
          }
          const [alerts] = yield* sql<{
            posts_per_hour: number;
          }>`SELECT posts_per_hour FROM channels WHERE id = ${ALERTS_ID}`;
          yield* reservePost(ALERTS_ID, alerts?.posts_per_hour ?? ALERTS_POSTS_PER_HOUR);
          // Of the agent that raises it, else of the thread the server raises it about.
          const home = (
            (yield* agentHome(sql)) ??
            (input.threadId === null
              ? undefined
              : { homeProfileId: yield* threadHome(sql, input.threadId) })
          )?.homeProfileId;
          const displaced = yield* displace(victim, nowIso);
          const id = existing?.id ?? `notification:${yield* random.uuidV4()}`;
          const at = quiet ? nowIso : yield* ringTime(nowIso);
          if (existing === undefined) {
            yield* sql`INSERT INTO notifications (id, created_at, updated_at, severity, title, body, source_json, thread_id, project_id, verification_json, dedupe_key, repeat_count, need, author_profile_id)
            VALUES (${id}, ${nowIso}, ${at}, ${input.severity}, ${input.title}, ${input.body ?? null}, ${sourceJson}, ${input.threadId}, ${input.projectId}, ${verificationJson}, ${dedupeKey}, 0, ${input.need ?? null}, ${home ?? null})`;
          } else if (quiet) {
            yield* sql`UPDATE notifications SET title = ${input.title},
              body = coalesce(${input.body ?? null}, body), source_json = ${sourceJson},
              thread_id = ${input.threadId}, project_id = ${input.projectId},
              author_profile_id = ${home ?? null},
              repeat_count = repeat_count + 1 WHERE id = ${id}`;
          } else {
            // New activity resurfaces a dismissed one but keeps a snooze; unread, it keeps its highest severity.
            yield* sql`UPDATE notifications SET updated_at = ${at},
            severity = CASE WHEN read_at IS NULL AND ${severityRank} > ${SEVERITY_RANK[input.severity]} THEN severity ELSE ${input.severity} END,
            title = ${input.title}, body = coalesce(${input.body ?? null}, body), source_json = ${sourceJson},
            thread_id = ${input.threadId}, project_id = ${input.projectId}, author_profile_id = ${home ?? null},
            need = coalesce(${input.need ?? null}, need),
            read_at = NULL, acknowledged_by = NULL, dismissed_at = NULL, repeat_count = repeat_count + 1 WHERE id = ${id}`;
          }
          const rows = yield* sql<Row>`SELECT * FROM notifications WHERE id = ${id}`;
          if (input.severity === "critical" || incident !== undefined)
            yield* followIncident(rows[0], incident, input, at);
          const [notification] = yield* toNotifications(rows);
          if (notification === undefined)
            return yield* new NotificationError({ operation: "raise" });
          return {
            notification,
            displaced: yield* toNotifications(displaced),
            repeated: existing !== undefined,
          };
        }),
      );
      yield* publish([notification, ...displaced], displaced.length > 0);
      if (repeated) yield* scheduleWake;
      return {
        notification,
        status: repeated
          ? "repeat"
          : isDelivered(notification.verification)
            ? "delivered"
            : "pending_verification",
      } satisfies RaiseResult;
    },
    Effect.catchTags({ SqlError: raiseFailed, SchemaError: raiseFailed }),
  );

  const channelStorageError = () => new ChannelError({ reason: "storage" });
  const failChannelStorage = (operation: string) => (error: { readonly _tag: string }) =>
    Effect.logWarning("Channel storage operation failed", {
      operation,
      errorTag: error._tag,
      ...("reason" in error &&
      typeof error.reason === "object" &&
      error.reason !== null &&
      "_tag" in error.reason
        ? { storageReason: error.reason._tag }
        : {}),
    }).pipe(Effect.andThen(Effect.fail(channelStorageError())));

  /** Keeps a refusal a caller can act on, and reports anything else as storage. */
  const failChannelStorageUnlessKnown =
    (operation: string) =>
    (error: { readonly _tag: string }): Effect.Effect<never, ChannelError> =>
      isChannelError(error) ? Effect.fail(error) : failChannelStorage(operation)(error);

  /** Says on the incident's own post how it stands, and tells every client. */
  const publishIncident = Effect.fnUntraced(function* (channelId: string, postId: number) {
    const rows = yield* sql<Row>`SELECT * FROM notifications
      WHERE channel_id = ${channelId} AND channel_sequence = ${postId}`;
    if (channelId === ALERTS_ID) yield* publish(yield* toNotifications(rows), true);
    else yield* publishChannelSnapshot();
    return rows[0];
  });

  const endIncident = Effect.fnUntraced(function* (
    open: IncidentRow,
    news: IncidentNews,
    now: string,
  ) {
    yield* incidents.end(open, news, now);
    yield* settlePost(open.channel_id, open.channel_sequence, now);
  });

  /**
   * Whose alerts a program's key names. Agents of every profile sign in as the same command line, so
   * each other profile has keys of its own.
   */
  const keyOwner = Effect.fnUntraced(function* (sourceIdentity: string) {
    const home = (yield* agentHome(sql))?.homeProfileId;
    return { home, identity: home === undefined ? sourceIdentity : `${sourceIdentity}\n${home}` };
  });
  /** Lines part the owner from the key, so a key of several lines is encoded as one. */
  const ownedKey = (identity: string, key: string) =>
    `${identity}\n${key.includes("\n") ? encodeKey(key) : key}`;

  const resolveAlert = Effect.fn("NotificationService.resolveAlert")(
    function* (
      raw: {
        readonly dedupeKey: string;
        readonly title: string;
        readonly body?: string | undefined;
      },
      sourceIdentity: string,
    ) {
      const { title, body } = yield* decodePostInput({
        name: "alerts",
        title: raw.title,
        ...(raw.body === undefined ? {} : { body: raw.body }),
      }).pipe(Effect.mapError(() => new ChannelError({ reason: "invalid-input" })));
      const now = DateTime.formatIso(yield* DateTime.now);
      const open = yield* sql.withTransaction(
        Effect.gen(function* () {
          const owner = yield* keyOwner(sourceIdentity);
          const open = yield* incidents.openByKey(
            ALERTS_ID,
            ownedKey(owner.identity, raw.dedupeKey.trim()),
            owner,
          );
          if (open === undefined) return undefined;
          // The key belongs to one sender, so its alert says who that is.
          const [sent] = yield* sql<Pick<Row, "source_json">>`SELECT source_json FROM notifications
            WHERE channel_id = ${ALERTS_ID} AND channel_sequence = ${open.channel_sequence}`;
          const by = sent?.source_json ?? open.said_by_json;
          yield* endIncident(open, { title, summary: body, by }, now);
          return open;
        }),
      );
      if (open === undefined) return null;
      const row = yield* publishIncident(ALERTS_ID, open.channel_sequence);
      return row === undefined ? null : yield* toPost(row);
    },
    (effect) => serialized(effect).pipe(Effect.catch(failChannelStorageUnlessKnown("resolve"))),
  );

  const updateIncident = Effect.fn("NotificationService.updateIncident")(
    function* (
      raw: ChannelIncidentUpdate,
      threadId: ThreadId,
      works: (threadId: ThreadId) => Effect.Effect<boolean>,
    ) {
      const input = yield* decodeIncidentUpdate(raw).pipe(
        Effect.mapError(() => new ChannelError({ reason: "invalid-input" })),
      );
      const now = DateTime.formatIso(yield* DateTime.now);
      const ended = yield* sql.withTransaction(
        Effect.gen(function* () {
          const open = yield* incidents.openByPost(input.channelId, input.postId);
          const caller = yield* agentHome(sql);
          if (
            open === undefined ||
            !(yield* reaches(open.channel_id)) ||
            (open.channel_id === ALERTS_ID &&
              caller !== undefined &&
              (open.author_profile_id ?? undefined) !== caller.homeProfileId)
          )
            return yield* new ChannelError({ reason: "incident-over" });
          const worker =
            open.worker_thread_id === null ? null : ThreadId.make(open.worker_thread_id);
          const refusal = incidentRefusal({
            step: input.takeOn === true ? "take-on" : input.resolved === true ? "end" : "news",
            threadId,
            isSender: [`agent:${threadId}\n`, `report:agent:${threadId}\n`].some((sender) =>
              open.incident_key.startsWith(sender),
            ),
            workerThreadId: worker,
            workerWorks: worker !== null && worker !== threadId && (yield* works(worker)),
          });
          if (refusal !== null) return yield* new ChannelError({ reason: refusal });
          yield* reservePost(`incident:${open.id}`, INCIDENT_UPDATES_PER_HOUR).pipe(
            Effect.mapError(
              () =>
                new ChannelError({
                  reason: "rate-limited",
                  channel: "This alert",
                  postsPerHour: INCIDENT_UPDATES_PER_HOUR,
                }),
            ),
          );
          const news = {
            title: input.title,
            summary: input.body,
            need: input.need,
            by: yield* encodeSource({ kind: "agent", threadId }),
          };
          const loud =
            input.resolved !== true && isLoudNews(open, news) && (yield* mayRing(open.channel_id));
          const at = loud ? yield* ringTime(now) : now;
          yield* incidents.change(
            open,
            { ...news, ...(input.takeOn === true ? { workerThreadId: threadId } : {}) },
            at,
            loud,
          );
          if (input.resolved === true) {
            yield* endIncident(open, news, now);
            return open;
          }
          if (input.need !== undefined)
            yield* sql`UPDATE notifications SET need = ${input.need}
              WHERE channel_id = ${open.channel_id} AND channel_sequence = ${open.channel_sequence}`;
          if (loud)
            yield* sql`UPDATE notifications SET updated_at = ${at}, read_at = NULL,
              acknowledged_by = NULL, dismissed_at = NULL
              WHERE channel_id = ${open.channel_id} AND channel_sequence = ${open.channel_sequence}`;
          return open;
        }),
      );
      yield* publishIncident(ended.channel_id, ended.channel_sequence);
      const [row] =
        yield* sql<IncidentRow>`SELECT *, NULL AS seen_at FROM incidents WHERE id = ${ended.id}`;
      if (row === undefined) return yield* channelStorageError();
      return yield* toIncident(row);
    },
    (effect) =>
      serialized(Effect.uninterruptible(effect)).pipe(
        Effect.catch(failChannelStorageUnlessKnown("update incident")),
      ),
  );

  const followWorkers = <E extends { readonly _tag: string }>(effect: Effect.Effect<void, E>) =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not follow the agent on an incident", { errorTag: error._tag }),
      ),
    );

  const tellWorkerIncidents = Effect.fnUntraced(function* (
    threadId: ThreadId,
    runId: string,
    turn: "failed" | "running",
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    for (const open of yield* incidents.openByWorker(threadId)) {
      const alert = sql`channel_id = ${open.channel_id} AND channel_sequence = ${open.channel_sequence}`;
      if (turn === "running") {
        if (open.need !== WORKER_FAILED_NEED) continue;
        yield* incidents.change(open, { need: null, by: open.said_by_json }, now, false);
        yield* sql`UPDATE notifications SET need = NULL WHERE ${alert}`;
      } else {
        // A failed turn is stored several times, and a restart meets it again.
        if (open.worker_failed_run_id === runId) continue;
        const loud = yield* mayRing(open.channel_id);
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const at = loud ? yield* ringTime(now) : now;
            yield* incidents.workerFailed(open, runId, at, loud);
            yield* sql`UPDATE notifications SET need = coalesce(need, ${WORKER_FAILED_NEED})
              WHERE ${alert}`;
            if (loud)
              yield* sql`UPDATE notifications SET updated_at = ${at}, read_at = NULL,
                acknowledged_by = NULL, dismissed_at = NULL WHERE ${alert}`;
          }),
        );
      }
      yield* publishIncident(open.channel_id, open.channel_sequence);
    }
  });

  const checkIncidentWorkers = Effect.fn("NotificationService.checkIncidentWorkers")(
    function* () {
      const now = DateTime.formatIso(yield* DateTime.now);
      if ((yield* incidents.abandoned(now)).length > 0) {
        yield* sql.withTransaction(closeAbandoned(now));
        yield* publishChannelSnapshot();
      }
      for (const { thread_id, run_id, status } of yield* incidents.workerRuns())
        if (status === "failed" || status === "running")
          yield* tellWorkerIncidents(ThreadId.make(thread_id), run_id, status);
    },
    (effect) => serialized(Effect.uninterruptible(effect)).pipe(followWorkers),
  );

  const incidentWorkerRan = Effect.fn("NotificationService.incidentWorkerRan")(function* (
    threadId: ThreadId,
    runId: string,
    turn: "failed" | "running",
  ) {
    // Nearly every turn is of a thread on no incident, so it asks before it waits for its place.
    if ((yield* incidents.openByWorker(threadId)).length > 0)
      yield* serialized(Effect.uninterruptible(tellWorkerIncidents(threadId, runId, turn)));
  }, followWorkers);

  const taskRunFinished = Effect.fn("NotificationService.taskRunFinished")(
    function* (taskId: ScheduledTaskId) {
      const runs = yield* sql<{
        id: string;
        status: string;
      }>`SELECT id, status FROM scheduled_task_runs
      WHERE task_id = ${taskId} AND ended_at IS NOT NULL AND status != 'skipped'
      ORDER BY started_at DESC, rowid DESC LIMIT 3`;
      if (
        runs[0]?.status !== "failed" ||
        runs[1]?.status !== "failed" ||
        runs[2]?.status === "failed"
      )
        return;
      const dedupeKey = `repeated-failure:${runs[0].id}`;
      const existing = yield* sql`SELECT id FROM notifications
        WHERE dedupe_key = ${`task:${taskId}\n${dedupeKey}`} LIMIT 1`;
      if (existing.length > 0) return;
      const [task] = yield* sql<{
        title: string;
        thread_id: string | null;
        project_id: string | null;
      }>`SELECT title, thread_id, CASE WHEN json_extract(agent_json, '$.type') = 'script'
          THEN NULL ELSE project_id END AS project_id
        FROM scheduled_tasks WHERE task_id = ${taskId}`;
      if (!task) return;
      yield* raise({
        severity: "warning",
        title: `Repeated task failure: ${task.title}`.slice(0, 120),
        body: "The last two scheduled runs failed. Open Automations to inspect their run history.",
        source: { kind: "automation", scheduledTaskId: taskId, runId: runs[0]!.id },
        threadId: task.thread_id === null ? null : ThreadId.make(task.thread_id),
        projectId: task.project_id === null ? null : ProjectId.make(task.project_id),
        dedupeKey,
      });
    },
    (effect) =>
      serialized(effect).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not raise repeated task failure", { cause }),
        ),
      ),
  );

  const update = Effect.fn("NotificationService.update")(
    function* (input: NotificationUpdateInput) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const ids = sql.in(input.ids);
      const action = input.action;
      const targets = sql`id IN ${ids} AND ${delivered} AND ${legacy} AND ${
        action.type === "acknowledge" ? overrideAlert : sql`NOT (${overrideAlert})`
      }`;
      switch (action.type) {
        case "acknowledge":
        case "read":
          yield* sql`UPDATE notifications SET read_at = coalesce(read_at, ${now}) WHERE ${targets}`;
          break;
        case "unread":
          yield* sql`UPDATE notifications SET read_at = NULL, acknowledged_by = NULL WHERE ${targets}`;
          break;
        case "dismiss":
          yield* sql`UPDATE notifications SET dismissed_at = coalesce(dismissed_at, ${now}) WHERE ${targets}`;
          break;
        case "restore":
          yield* sql`UPDATE notifications SET dismissed_at = NULL WHERE ${targets}`;
          break;
        case "snooze":
          yield* sql`UPDATE notifications SET snoozed_until = ${action.until} WHERE ${targets}`;
          break;
        case "unsnooze":
          yield* sql`UPDATE notifications SET snoozed_until = NULL WHERE ${targets}`;
          break;
      }
      const items =
        yield* sql<Row>`SELECT * FROM notifications WHERE ${targets} ORDER BY updated_at DESC, rowid DESC`.pipe(
          Effect.flatMap(toNotifications),
        );
      yield* publish(items);
      yield* scheduleWake;
      return { items };
    },
    (effect) => serialized(Effect.uninterruptible(effect)).pipe(Effect.mapError(failed("update"))),
  );

  const markAllRead = Effect.fn("NotificationService.markAllRead")(
    function* () {
      const now = DateTime.formatIso(yield* DateTime.now);
      const targets = sql`${unread(now)} AND ${ringing} AND ${legacy} AND NOT (${overrideAlert})`;
      const { count, preview } = yield* sql.withTransaction(
        Effect.gen(function* () {
          const preview = yield* sql<Row>`SELECT * FROM (${recentWindow}) WHERE ${targets}`;
          yield* sql`UPDATE notifications SET read_at = ${now} WHERE ${targets}`;
          const [row] = yield* sql<{ count: number }>`SELECT changes() AS count`;
          const count = row?.count ?? 0;
          if (count > 0) {
            yield* reading.readTo(ALERTS_ID, sql`last_sequence`, now);
          }
          return { count, preview };
        }),
      );
      if (count > 0) {
        const readItems = yield* toNotifications(preview.map((row) => ({ ...row, read_at: now })));
        yield* publish(readItems, true);
      }
      return { count };
    },
    (effect) =>
      serialized(Effect.uninterruptible(effect)).pipe(Effect.mapError(failed("mark all read"))),
  );

  const reviseFinding = Effect.fn("NotificationService.reviseFinding")(
    function* (input: {
      readonly scheduledTaskId: ScheduledTaskId;
      readonly findingId: string;
      readonly body: string;
    }) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const rows =
        yield* sql<Row>`UPDATE notifications SET body = ${input.body}, updated_at = ${now}
        WHERE dedupe_key = ${reviewNotificationDedupeKey(input.scheduledTaskId, input.findingId)}
        RETURNING *`;
      yield* publish(yield* toNotifications(rows), rows.length > 0);
    },
    (effect) => serialized(effect).pipe(Effect.mapError(failed("revise"))),
  );

  /** Where a stored message came from, as far as it was recorded; an older one may not say. */
  const recordedOrigin = (source: NotificationSource, byServer: boolean) => {
    // Only the server writes event posts, and every kind but a report and an agent's alert.
    if (byServer || (source.kind !== "report" && source.kind !== "agent"))
      return { origin: "here" as const };
    const grant = source.kind === "report" && source.postedThrough !== undefined;
    if (source.origin === "outside" || grant) return { origin: "outside" as const };
    return source.origin !== undefined || (source.kind === "report" && source.authorKind === "user")
      ? { origin: "here" as const }
      : {};
  };

  // Decoding runs per row under the span for the page or the write.
  const toPost = Effect.fnUntraced(function* (row: Row) {
    const source = yield* decodeSource(row.source_json);
    const author =
      source.kind === "report"
        ? { kind: source.authorKind, id: source.authorId }
        : {
            kind: source.kind === "agent" ? "agent" : "system",
            id: sourceKey(source).slice(0, 256),
          };
    const event = row.event_json === null ? undefined : yield* decodeEvent(row.event_json);
    // A post keeps its text when the reference to its page is damaged.
    const page =
      row.page_json === null
        ? Option.none<ChannelPostPage>()
        : yield* decodePage(row.page_json).pipe(Effect.option);
    const taken =
      row.taken_json === null
        ? Option.none<ChannelPostTaken>()
        : yield* decodeTaken(row.taken_json).pipe(Effect.option);
    return yield* decodePost({
      ...(event === undefined
        ? {}
        : event.kind === "goal-check"
          ? { goalCheck: event }
          : { event }),
      ...(Option.isNone(page) ? {} : { page: page.value }),
      ...(Option.isNone(taken) ? {} : { taken: taken.value }),
      ...(row.kept_by === null || row.kept_at === null
        ? {}
        : {
            kept: {
              at: row.kept_at,
              ...(row.kept_failed_at === null ? {} : { failedAt: row.kept_failed_at }),
              ...(row.kept_problem === null ? {} : { problem: row.kept_problem }),
            },
          }),
      ...(row.refused_by === null ? {} : { refusedBy: row.refused_by }),
      ...recordedOrigin(source, row.event_json !== null),
      ...(row.author_profile_id === null ? {} : { authorProfileId: row.author_profile_id }),
      ...(source.kind === "report" && source.script ? { script: true } : {}),
      ...(source.kind === "report" && source.postedThrough === "feed-grant"
        ? { postedThrough: { kind: "feed-grant", name: source.authorId } }
        : {}),
      ...(source.kind === "bookmark"
        ? {
            reminder: {
              messageId: source.messageId,
              ...(source.excerpt === undefined ? {} : { excerpt: source.excerpt }),
            },
          }
        : {}),
      id: row.channel_sequence,
      channelId: row.channel_id,
      title: row.title,
      body: channelBody(row.body),
      outcome: row.outcome,
      flagged: row.flagged === 1,
      ...(row.mark == null ? {} : { mark: row.mark }),
      ...(row.incident_open === 1 ? { incidentOpen: true } : {}),
      ...(row.channel_notify_suppressed === 1 ? { notificationSuppressed: true } : {}),
      acknowledgedAt: row.read_at,
      acknowledgedBy:
        row.acknowledged_by === null ? null : yield* decodeChannelAuthor(row.acknowledged_by),
      ...(row.source_url === null ? {} : { link: row.source_url }),
      ...(row.source_label === null ? {} : { linkLabel: row.source_label }),
      author,
      createdAt: row.created_at,
      ...(row.channel_id !== ALERTS_ID && row.repeat_count > 0
        ? { repeat: { occurrences: row.repeat_count + 1, lastSeenAt: row.updated_at } }
        : {}),
      ...(row.channel_id === ALERTS_ID
        ? {
            alert: {
              importance: row.severity === "critical" ? "urgent" : "important",
              threadId: row.thread_id,
              dismissedAt: row.dismissed_at,
              snoozedUntil: row.snoozed_until,
              repeatCount: row.repeat_count,
              ...(row.need === null ? {} : { need: row.need }),
              ...(row.id.startsWith(OVERRIDE_NOTIFICATION_PREFIX)
                ? { requiresAcknowledgment: true }
                : {}),
            },
          }
        : {}),
    });
  });

  // An empty list stores null, so a channel without subscriptions reads the same either way.
  const subscriptionsColumn = (subscriptions: ReadonlyArray<ChannelSubscription> | undefined) =>
    subscriptions === undefined || subscriptions.length === 0
      ? Effect.succeed(null)
      : encodeSubscriptions(subscriptions).pipe(
          Effect.mapError(() => new ChannelError({ reason: "invalid-input" })),
        );

  const channelGuidance = Effect.fn("NotificationService.channelGuidance")(
    function* (threadId: ThreadId) {
      const home = yield* threadHome(sql, threadId);
      return yield* sql<{ slug: string; guidance: string }>`
        SELECT c.slug, c.guidance FROM channels c WHERE c.guidance IS NOT NULL
          AND ${belongsTo(sql, sql`c.id`, home)}
        ORDER BY (
          SELECT n.updated_at FROM notifications n WHERE n.channel_id = c.id
          ORDER BY n.updated_at DESC LIMIT 1
        ) DESC, c.slug`;
    },
    Effect.catch(failChannelStorage("read guidance")),
  );

  /** An agent reads the alerts of its own profile, though every agent may raise one. */
  const alertOf = (home: ProfileId | undefined) => sql`author_profile_id IS ${home ?? null}`;

  /** Whether the current work reaches a channel. The user, and work for the user, reaches all. */
  const reaches = Effect.fnUntraced(function* (channelId: string) {
    const caller = yield* agentHome(sql);
    if (caller === undefined) return true;
    const rows =
      yield* sql`SELECT 1 WHERE ${belongsTo(sql, sql`${channelId}`, caller.homeProfileId)}`;
    return rows.length > 0;
  });

  const hasSecondProfile = Effect.map(
    sql`SELECT 1 FROM profiles LIMIT 1`,
    (rows) => rows.length > 0,
  );

  /** All channels, as the user sees them, or those `reader` reads. */
  const readChannels = Effect.fn("NotificationService.listChannels")(
    function* (inApp: boolean, reader?: { readonly homeProfileId: ProfileId | undefined }) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const rows = yield* sql`SELECT c.id, c.slug, c.name,
      CASE WHEN c.slug = 'alerts' THEN 'alerts' ELSE 'feed' END AS kind,
      CASE WHEN ${mutedChannel} THEN 'muted' ELSE c.unread_dot END AS unread_dot,
      nullif(c.unread_dot, 'muted') AS dot_when_unmuted,
      c.muted_until, c.notify, c.history_days, c.raise_bell, c.must_acknowledge, c.posts_per_hour, c.guidance,
      c.subscriptions_json, c.banner_json,
      EXISTS (SELECT 1 FROM channel_profiles WHERE channel_id = c.id AND listener_wakes = 0)
        AS own_profile_wakes_only,
      ${partiesJson(sql, sql`c.id`)} AS parties_json,
      nullif(c.read_through, 0) AS readThroughPostId, c.posts_revision AS postsRevision,
      c.marks_revision AS marksRevision,
      max(n.updated_at) AS latestPostAt,
      count(CASE WHEN n.read_at IS NULL AND ${isOverrideAlert(sql`n.id`)} THEN n.id END) AS pendingOverrideCount,
      count(CASE
        WHEN n.channel_notify_suppressed = 0 AND c.slug = 'alerts' AND n.read_at IS NULL AND n.dismissed_at IS NULL AND ${awake(now, sql`n.snoozed_until`)} THEN n.id
        WHEN n.channel_notify_suppressed = 0 AND c.slug <> 'alerts' AND n.channel_sequence > c.read_through
          AND n.seen IS NOT 1 THEN n.id
      END) AS unreadCount,
      count(CASE WHEN n.channel_notify_suppressed = 0 AND ${awake(now, sql`n.snoozed_until`)}
        AND ${reading.isNew} THEN n.id END) AS newPostCount,
      count(CASE WHEN n.channel_notify_suppressed = 0 AND ${awake(now, sql`n.snoozed_until`)}
        AND ${reading.isNew} AND n.outcome IN ('warn', 'fail') THEN n.id END) AS newIssueCount,
      count(CASE WHEN n.channel_notify_suppressed = 0 AND c.slug <> 'alerts' AND n.channel_sequence > c.read_through
        AND n.seen IS NOT 1 AND n.outcome IN ('warn', 'fail') THEN n.id END) AS unreadIssues,
      count(CASE WHEN n.read_at IS NULL AND n.dismissed_at IS NULL AND ${awake(now, sql`n.snoozed_until`)}
        AND (n.channel_notify_suppressed = 0 OR c.must_acknowledge = 1 OR c.slug = 'alerts') THEN n.id END) AS unacknowledgedCount,
      count(CASE WHEN n.channel_notify_suppressed = 0 AND n.read_at IS NULL AND n.dismissed_at IS NULL
        AND ${awake(now, sql`n.snoozed_until`)} THEN n.id END) AS unacknowledgedAttentionCount,
      count(CASE WHEN n.channel_notify_suppressed = 0 AND n.read_at IS NULL AND n.dismissed_at IS NULL
        AND ${awake(now, sql`n.snoozed_until`)} AND n.severity = 'critical' THEN n.id END) AS urgent,
      count(CASE WHEN n.channel_notify_suppressed = 0 AND n.read_at IS NULL AND n.dismissed_at IS NULL
        AND ${awake(now, sql`n.snoozed_until`)} AND n.severity <> 'critical' THEN n.id END) AS important
      FROM channels c LEFT JOIN (SELECT * FROM notifications WHERE ${delivered} AND ${retained(now)}
        AND (${inApp && reader === undefined} OR NOT ${onlyInApp})
        AND ${reader === undefined ? sql`1 = 1` : sql`(channel_id <> ${ALERTS_ID} OR ${alertOf(reader.homeProfileId)})`}) n
        ON n.channel_id = c.id
      WHERE ${reader === undefined ? sql`1 = 1` : belongsTo(sql, sql`c.id`, reader.homeProfileId)}
      GROUP BY c.id ORDER BY c.slug <> 'alerts', c.name COLLATE NOCASE, c.slug`;
      const unseen = yield* sql<{ id: string; count: number; postId: number; answerId: number }>`
        SELECT n.channel_id AS id, count(*) AS count, min(n.channel_sequence) AS postId,
          max(r.id) AS answerId
        FROM ${newAnswers} WHERE n.id IN (
          SELECT id FROM notifications WHERE ${delivered} AND ${retained(now)}
        ) GROUP BY n.channel_id`;
      const single = yield* sql<{ id: string; post: number; seen: number }>`
        SELECT channel_id AS id, channel_sequence AS post, seen FROM notifications
        WHERE seen IS NOT NULL AND ${delivered} AND ${retained(now)}
          AND (${inApp && reader === undefined} OR NOT ${onlyInApp})
        ORDER BY channel_id, channel_sequence`;
      const singles = Map.groupBy(single, ({ id }) => id);
      const unreadAnswers = new Map(unseen.map(({ id, ...answers }) => [id, answers]));
      const withoutFolder = yield* feedsWithoutFolder().pipe(withSql);
      const listeners = yield* listenerStates().pipe(withSql);
      const shown = yield* incidents.shown(
        DateTime.formatIso(
          DateTime.subtract(yield* DateTime.now, { milliseconds: ENDED_INCIDENT_SHOWN_MS }),
        ),
        now,
        reader === undefined
          ? sql`1 = 1`
          : sql`(i.channel_id <> ${ALERTS_ID} OR i.${alertOf(reader.homeProfileId)})`,
      );
      return yield* Effect.forEach(rows, (row) =>
        Effect.gen(function* () {
          const subscriptions =
            typeof row.subscriptions_json === "string"
              ? yield* decodeSubscriptions(row.subscriptions_json)
              : undefined;
          const pendingOverrideCount = Number(row.pendingOverrideCount);
          const { pausedAfter, outsideThreadId } = listeners.get(String(row.id)) ?? {};
          const standing = shown.get(String(row.id));
          return yield* decodeChannel({
            ...row,
            settings: {
              ...(subscriptions === undefined ? {} : { subscriptions }),
              unreadDot: row.unread_dot,
              ...(row.dot_when_unmuted === null ? {} : { dotWhenUnmuted: row.dot_when_unmuted }),
              notify: row.notify,
              historyDays: row.history_days,
              raiseBell: row.raise_bell === 1,
              mustAcknowledge: row.must_acknowledge === 1,
              postsPerHour: row.posts_per_hour,
              ...(row.guidance === null ? {} : { guidance: row.guidance }),
              banner:
                typeof row.banner_json === "string"
                  ? yield* decodeBanner(row.banner_json)
                  : defaultBanner(row.kind === "alerts" && row.raise_bell === 1),
            },
            ...(standing === undefined ? {} : { incidents: standing.incidents }),
            ...(standing === undefined || standing.leftOut === 0
              ? {}
              : { incidentsLeftOut: standing.leftOut }),
            ...(row.muted_until === null ? {} : { mutedUntil: row.muted_until }),
            unreadHasIssues: Number(row.unreadIssues) > 0,
            ...profilesOf(yield* decodeParties(row.parties_json)),
            seenPosts: (singles.get(String(row.id)) ?? []).flatMap(({ post, seen }) =>
              seen === 1 ? [post] : [],
            ),
            unreadPosts: (singles.get(String(row.id)) ?? []).flatMap(({ post, seen }) =>
              seen < 0 ? [{ postId: post, mark: seen }] : [],
            ),
            ...(row.unread_dot !== "muted" && unreadAnswers.has(String(row.id))
              ? { unreadAnswers: unreadAnswers.get(String(row.id)) }
              : {}),
            ...(pausedAfter === undefined ? {} : { listenerPausedAfter: pausedAfter }),
            ...(row.own_profile_wakes_only === 1 ? { ownProfileWakesOnly: true } : {}),
            // Which thread listens is the user's to know, as it can be another profile's.
            ...(reader === undefined && withoutFolder.has(String(row.id))
              ? { listenerWithoutFolder: withoutFolder.get(String(row.id)) }
              : {}),
            ...(reader !== undefined || outsideThreadId === undefined
              ? {}
              : { listenerOutsideThreadId: outsideThreadId }),
            ...(row.kind === "alerts"
              ? {
                  ...(pendingOverrideCount > 0 ? { pendingOverrideCount } : {}),
                  unacknowledgedAlerts: { urgent: row.urgent, important: row.important },
                }
              : {}),
          });
        }),
      );
    },
    Effect.catch(failChannelStorage("list")),
  );
  const listChannels = (inApp = true) =>
    agentHome(sql).pipe(
      Effect.catch(failChannelStorage("list")),
      Effect.flatMap((caller) => readChannels(inApp, caller)),
    );

  // Decoding runs per row under the span for the page.
  const toReply = Effect.fnUntraced(function* (row: ReplyRow) {
    const source = yield* decodeSource(row.source_json);
    if (source.kind !== "report") return null;
    return yield* decodeReply({
      id: row.id,
      author: { kind: source.authorKind, id: source.authorId },
      body: row.body,
      createdAt: row.created_at,
      ...(row.refused_by === null ? {} : { refusedBy: row.refused_by }),
      ...recordedOrigin(source, false),
      ...(row.author_profile_id === null ? {} : { authorProfileId: row.author_profile_id }),
      ...(source.postedThrough === "feed-grant"
        ? { postedThrough: { kind: "feed-grant", name: source.authorId } }
        : {}),
    });
  });

  const repliesFor = Effect.fn("NotificationService.repliesFor")(function* (
    postIds: ReadonlyArray<string>,
  ) {
    const replies = new Map<string, Array<ChannelReply>>();
    if (postIds.length === 0) return replies;
    const rows =
      yield* sql<ReplyRow>`SELECT * FROM channel_replies WHERE ${sql.in("notification_id", postIds)} ORDER BY id`;
    for (const row of rows) {
      const reply = yield* toReply(row).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Skipping a channel answer that does not decode", {
            id: row.id,
            errorTag: error._tag,
          }).pipe(Effect.as(null)),
        ),
      );
      if (reply === null) continue;
      const answers = replies.get(row.notification_id);
      if (answers === undefined) replies.set(row.notification_id, [reply]);
      else answers.push(reply);
    }
    return replies;
  });

  /**
   * Posts as an agent reads them. One from another profile is text under the name of its thread and
   * profile, without anything that leads there; one from its own names no thread elsewhere.
   */
  const asReadBy = Effect.fn("NotificationService.asReadBy")(function* (
    reader: { readonly homeProfileId: ProfileId | undefined } | undefined,
    posts: ReadonlyArray<ChannelPost>,
  ) {
    if (reader === undefined || !(yield* hasSecondProfile)) return posts;
    const home = reader.homeProfileId;
    const threadIds = posts.flatMap((post) =>
      [
        post.author,
        ...(post.replies ?? []).map(({ author }) => author),
        ...takersOf(post.taken).flatMap(({ threadId, passedTo }) => [
          { kind: "agent", id: threadId },
          { kind: "agent", id: passedTo },
        ]),
        { kind: "agent", id: post.refusedBy },
        ...(post.replies ?? []).map(({ refusedBy }) => ({ kind: "agent", id: refusedBy })),
      ].flatMap(({ kind, id }) => (kind === "agent" && id != null ? [ThreadId.make(id)] : [])),
    );
    const elsewhere = yield* threadsElsewhere(sql, home, threadIds);
    const names = new Map(
      (threadIds.length === 0
        ? []
        : yield* sql<{ id: string; title: string }>`SELECT thread_id AS id, title
            FROM orchestration_v2_projection_threads WHERE ${sql.in("thread_id", threadIds)}`
      ).map(({ id, title }) => [id, title]),
    );
    const profiles = yield* sql<{ id: ProfileId; name: string; is_first: number }>`
      SELECT profile_id AS id, name, is_first FROM profiles`;
    const isElsewhere = (id: string | null | undefined) =>
      id != null && elsewhere.has(ThreadId.make(id));
    const isForeign = ({
      author,
      authorProfileId,
    }: Pick<ChannelReply, "author" | "authorProfileId">) =>
      author.kind !== "user" &&
      (authorProfileId !== home || (author.kind === "agent" && isElsewhere(author.id)));
    const hidden = (said: Pick<ChannelReply, "author" | "authorProfileId">) =>
      said.author.kind === "agent" && isForeign(said);
    const authorElsewhere = (said: Pick<ChannelReply, "author" | "authorProfileId">) => {
      const profile = profiles.find(({ id, is_first }) =>
        said.authorProfileId === undefined ? is_first === 1 : id === said.authorProfileId,
      );
      const title = names.get(said.author.id) ?? "A thread";
      return {
        kind: "agent" as const,
        id: [...`${title} · ${profile?.name ?? "another profile"}`].slice(0, 200).join(""),
      };
    };
    const asReply = ({ refusedBy, ...reply }: ChannelReply): ChannelReply => ({
      ...reply,
      ...(refusedBy === undefined || isElsewhere(refusedBy) ? {} : { refusedBy }),
      ...(hidden(reply) ? { author: authorElsewhere(reply) } : {}),
    });
    return posts.map((post): ChannelPost => {
      const { taken: takenByAll, refusedBy, ...rest } = post;
      const taken = takenBy(
        takersOf(takenByAll).filter(
          ({ threadId, passedTo }) => !isElsewhere(threadId) && !isElsewhere(passedTo),
        ),
      );
      const replies = post.replies === undefined ? {} : { replies: post.replies.map(asReply) };
      if (!isForeign(post))
        return {
          ...rest,
          ...replies,
          ...(taken === undefined ? {} : { taken }),
          ...(refusedBy === undefined || isElsewhere(refusedBy) ? {} : { refusedBy }),
        };
      const {
        link: _link,
        linkLabel: _label,
        page: _page,
        event: _event,
        goalCheck: _check,
        reminder: _reminder,
        ...text
      } = rest;
      return { ...text, ...replies, ...(hidden(post) ? { author: authorElsewhere(post) } : {}) };
    });
  });

  const pageChannel = Effect.fn("NotificationService.pageChannel")(
    function* (input: ChannelPostsInput, inApp = true) {
      if (!(yield* reaches(input.channelId)))
        return yield* new ChannelError({ reason: "channel-not-found" });
      const reader = yield* agentHome(sql);
      const limit = input.limit ?? 50;
      const before = input.before ?? null;
      const postId = input.postId ?? null;
      const threadId = input.threadId ?? null;
      const notificationMatch =
        input.notificationId === undefined ? sql`1 = 1` : sql`id = ${input.notificationId}`;
      const now = DateTime.formatIso(yield* DateTime.now);
      const rows =
        yield* sql<Row>`SELECT *, ${hasOpenIncident} AS incident_open, ${marks.mark} AS mark FROM notifications
      WHERE channel_id = ${input.channelId} AND ${delivered}
        AND (${inApp && reader === undefined} OR NOT ${onlyInApp})
        AND (channel_id <> ${ALERTS_ID} OR ${reader === undefined ? sql`1 = 1` : alertOf(reader.homeProfileId)})
        AND ${notificationMatch}
        AND (${before} IS NULL OR channel_sequence < ${before})
        AND (${postId} IS NULL OR channel_sequence = ${postId})
        AND (${input.unacknowledged !== true} OR (read_at IS NULL AND dismissed_at IS NULL AND ${awake(now)}))
        AND (${input.flagged !== true} OR flagged = 1)
        AND (${input.todo !== true} OR ${marks.isOpenTodo})
        AND (${threadId} IS NULL OR thread_id = ${threadId} OR CASE WHEN json_valid(source_json)
          THEN json_extract(source_json, '$.authorKind') = 'agent'
            AND json_extract(source_json, '$.authorId') = ${threadId}
          ELSE 0 END)
        AND ${retained(now)}
      ORDER BY channel_sequence DESC LIMIT ${limit + 1}`;
      const pageRows = rows.slice(0, limit);
      const postIds = pageRows.map((row) => row.id);
      const replies = yield* repliesFor(postIds);
      const firstNew = new Map(
        (postIds.length === 0
          ? []
          : yield* sql<{ id: string; first: number }>`SELECT n.id, min(r.id) AS first
              FROM ${newAnswers} WHERE ${sql.in("n.id", postIds)} GROUP BY n.id`
        ).map(({ id, first }) => [id, { newAnswersFrom: first }]),
      );
      const decoded = yield* Effect.forEach(pageRows, (row) =>
        toPost(row).pipe(
          Effect.map((post) => {
            const answers = replies.get(row.id);
            return answers === undefined
              ? post
              : { ...post, replies: answers, ...firstNew.get(row.id) };
          }),
          Effect.asSome,
          Effect.catch((error) =>
            Effect.logWarning("Skipping a channel post that does not decode", {
              sequence: row.channel_sequence,
              errorTag: error._tag,
            }).pipe(Effect.as(Option.none<ChannelPost>())),
          ),
        ),
      );
      return {
        posts: yield* asReadBy(reader, decoded.flatMap(Option.toArray)),
        nextCursor: rows.length > limit ? (rows[limit - 1]?.channel_sequence ?? null) : null,
      };
    },
    Effect.catchIf((error) => !isChannelError(error), failChannelStorage("page")),
  );

  const findChannelByName = Effect.fn("NotificationService.findChannelByName")(function* (
    name: string,
  ) {
    const slug = slugForChannelName(name);
    const [row] = yield* sql<Pick<Channel, "id" | "slug" | "name"> & { posts_per_hour: number }>`
      SELECT id, slug, name, posts_per_hour FROM channels
      WHERE name = ${name} COLLATE NOCASE OR slug = ${slug} OR name = ${slug} COLLATE NOCASE
      ORDER BY (name = ${name} COLLATE NOCASE) DESC, (slug = ${slug}) DESC LIMIT 1`;
    return row;
  });

  const findChannelById = Effect.fn("NotificationService.findChannelById")(function* (id: string) {
    const [row] = yield* sql<Pick<Channel, "id" | "slug" | "name"> & { posts_per_hour: number }>`
      SELECT id, slug, name, posts_per_hour FROM channels WHERE id = ${id}`;
    return row;
  });

  const sentCommandId = (requestId: string) => `channel-send:${requestId.toLowerCase()}`;

  /** A send as its receipt names it: its kind, and a fingerprint of where it goes and what it says. */
  const sentAs = (
    kind: "post" | "answer",
    channelId: string,
    postId: number | null,
    content: ReadonlyArray<string | null>,
  ) => {
    const said = JSON.stringify([channelId, postId, ...content]);
    return `channel.${kind}:${NodeCrypto.createHash("sha256").update(said).digest("hex")}`;
  };

  /**
   * The post that a send with this id went to, also after it was deleted. An id that stands for
   * anything else is refused: "success" would lose the new words, and the old ones are not theirs.
   */
  const sentBefore = Effect.fnUntraced(function* (requestId: string, sent: string) {
    const [receipt] = yield* sql<{ sent: string; channel_id: string; sequence: number }>`
      SELECT command_type AS sent, aggregate_id AS channel_id, result_sequence AS sequence
      FROM orchestration_command_receipts WHERE command_id = ${sentCommandId(requestId)}`;
    if (receipt === undefined) return undefined;
    if (receipt.sent !== sent) return yield* new ChannelError({ reason: "request-mismatch" });
    return receipt;
  });

  /** Kept with the other command receipts, in the transaction that stores the message. */
  const rememberSent = Effect.fnUntraced(function* (
    send: { readonly requestId: string; readonly sent: string },
    channelId: string,
    postId: number,
    now: string,
  ) {
    yield* sql`INSERT INTO orchestration_command_receipts (command_id, aggregate_kind,
        aggregate_id, command_type, accepted_at, result_sequence, status, error)
      VALUES (${sentCommandId(send.requestId)}, 'channel', ${channelId}, ${send.sent}, ${now},
        ${postId}, 'accepted', NULL)`;
  });

  const pageChannelByName = Effect.fn("NotificationService.pageChannelByName")(function* (
    name: string,
    input: Omit<ChannelPostsInput, "channelId">,
  ) {
    const channel = yield* findChannelByName(name).pipe(Effect.catch(failChannelStorage("lookup")));
    const found =
      channel !== undefined &&
      (yield* reaches(channel.id).pipe(Effect.catch(failChannelStorage("lookup"))));
    if (!found) return yield* new ChannelError({ reason: "channel-not-found" });
    return yield* pageChannel({ ...input, channelId: channel.id }, false);
  });

  const requireChannelCapacity = Effect.fn("NotificationService.requireChannelCapacity")(
    function* () {
      const [row] = yield* sql<{ count: number }>`SELECT count(*) AS count FROM channels`;
      if ((row?.count ?? 0) >= MAX_CHANNELS) {
        return yield* new ChannelError({ reason: "channel-limit" });
      }
    },
  );

  const postChannel = Effect.fn("NotificationService.postChannel")(
    function* (
      raw: ChannelPostInput,
      author: ChannelPost["author"],
      options?: {
        readonly suppressNotification?: boolean;
        readonly sourceIdentity?: string;
        readonly feedGrant?: FeedGrant;
        readonly page?: ChannelPostPage;
        readonly origin?: FeedMessageOrigin;
        readonly channelId?: string | undefined;
        readonly requestId?: string | undefined;
      },
    ) {
      const page = options?.page;
      // An outside poster's page never reaches the feed, and a page always has text beside it.
      if (page !== undefined && (options?.feedGrant !== undefined || !raw.body?.trim())) {
        return yield* new ChannelError({ reason: "invalid-input" });
      }
      const pageColumn = page === undefined ? null : yield* encodePage(page);
      const input = yield* decodePostInput(raw).pipe(
        Effect.mapError(() => new ChannelError({ reason: "invalid-input" })),
      );
      const feedGrant = options?.feedGrant;
      const slug = slugForChannelName(input.name);
      // A channel a grant creates is named by its slug, not by the outside poster's wording.
      const newChannelName = feedGrant === undefined ? input.name : slug;
      const outcome = input.outcome ?? "none";
      // An outside poster never raises an urgent alert; its failures count as warnings.
      const severity =
        feedGrant === undefined && (input.importance === "urgent" || outcome === "fail")
          ? "critical"
          : input.importance !== undefined || outcome === "warn" || outcome === "fail"
            ? "warning"
            : "info";
      const id = `notification:${yield* random.uuidV4()}`;
      const channelId = yield* random.uuidV4();
      const timestamp = yield* DateTime.now;
      const now = DateTime.formatIso(timestamp);
      const windowStart = DateTime.formatIso(
        DateTime.subtract(timestamp, { milliseconds: DEDUPE_WINDOW_MS }),
      );
      const source = {
        kind: "report" as const,
        authorKind: author.kind,
        authorId: author.id,
        ...(feedGrant === undefined ? {} : { postedThrough: "feed-grant" as const }),
      };
      const authorJson = yield* encodeSource(source);
      const origin: FeedMessageOrigin =
        feedGrant !== undefined
          ? "outside"
          : (options?.origin ?? (author.kind === "user" ? "here" : "outside"));
      const sourceJson = yield* encodeSource({ ...source, origin });
      const owner =
        options?.sourceIdentity === undefined ? undefined : yield* keyOwner(options.sourceIdentity);
      const identity = owner?.identity ?? sourceKey(source);
      const posted = yield* sql.withTransaction(
        Effect.gen(function* () {
          const existing =
            options?.channelId === undefined
              ? yield* findChannelByName(input.name)
              : yield* findChannelById(options.channelId);
          if (existing === undefined && options?.channelId !== undefined) {
            return yield* new ChannelError({ reason: "channel-not-found" });
          }
          const poster = yield* agentHome(sql);
          if (existing !== undefined && !(yield* reaches(existing.id)))
            return yield* new ChannelError({
              reason:
                options?.channelId === undefined ? "channel-name-unavailable" : "channel-not-found",
            });
          const requestId = options?.requestId;
          const send =
            requestId === undefined
              ? undefined
              : {
                  requestId,
                  sent: sentAs("post", options?.channelId ?? slug, null, [
                    input.title,
                    input.body ?? "",
                    outcome,
                    input.importance ?? null,
                    input.link ?? null,
                    input.linkLabel ?? null,
                    // Only when given, so sends that an older version stored still match.
                    ...(input.need === undefined ? [] : [input.need]),
                  ]),
                };
          const before =
            send === undefined ? undefined : yield* sentBefore(send.requestId, send.sent);
          if (before !== undefined) {
            const [row] = yield* sql<Row>`SELECT * FROM notifications
              WHERE channel_id = ${before.channel_id} AND channel_sequence = ${before.sequence}`;
            if (row === undefined) return yield* new ChannelError({ reason: "post-not-found" });
            return { post: yield* toPost(row), repeated: true as const };
          }
          if (feedGrant !== undefined) {
            // The channel the name resolves to, or the one it would create, must be allowed.
            if (!feedGrant.channels.includes(existing?.slug ?? slug)) {
              return yield* new ChannelError({
                reason: "channel-not-allowed",
                channel: input.name,
                allowedChannels: feedGrant.channels.toSorted(),
              });
            }
          }
          const isAlert = (existing?.slug ?? slug) === "alerts";
          if (
            isAlert !== (input.importance !== undefined) ||
            (input.importance !== undefined && input.outcome !== undefined) ||
            (!isAlert && input.dedupeKey !== undefined)
          ) {
            return yield* new ChannelError({ reason: "invalid-input" });
          }
          // Counted once the post is valid, so a refused one does not use up the grant's hour.
          if (feedGrant !== undefined) {
            yield* reservePost(`grant:${feedGrant.key}`, FEED_GRANT_POSTS_PER_HOUR).pipe(
              Effect.mapError(
                () =>
                  new ChannelError({
                    reason: "poster-rate-limited",
                    postsPerHour: FEED_GRANT_POSTS_PER_HOUR,
                  }),
              ),
            );
          }
          // A feed folds a sender's linked report into its latest one for that link when nothing
          // about it changed, so a report that flips state and back still posts each change.
          // The incident comes first, because replacing a forgotten one retires the post to fold into.
          const linkedReport = !isAlert && input.link !== undefined;
          const dedupeKey = isAlert
            ? ownedKey(identity, input.dedupeKey ?? input.title)
            : linkedReport
              ? `link\n${identity}\n${authorJson}\n${input.link}`
              : id;
          // An automation that may not notify and an outside poster's grant open no incident.
          const mayOpen = feedGrant === undefined && options?.suppressNotification !== true;
          const incidentKey = isAlert ? dedupeKey : ownedKey(identity, input.link ?? input.title);
          const follows =
            existing !== undefined &&
            (isAlert ||
              (mayOpen &&
                (outcome === "ok" || (outcome === "fail" && (yield* showsBanner(existing.id))))));
          yield* closeAbandoned(now);
          const incident = !follows
            ? undefined
            : mayOpen && severity === "critical"
              ? yield* incidentOfFailure(existing.id, incidentKey, now, owner)
              : yield* incidents.openByKey(existing.id, incidentKey, owner);
          const [latestReport] =
            linkedReport && existing !== undefined
              ? yield* sql<{
                  id: string;
                  created_at: string;
                  title: string;
                  body: string | null;
                  source_label: string | null;
                  outcome: string;
                  page_json: string | null;
                }>`SELECT id, created_at, title, body, source_label, outcome, page_json FROM notifications
                  WHERE channel_id = ${existing.id} AND dedupe_key = ${dedupeKey} AND ${delivered}
                  ORDER BY channel_sequence DESC LIMIT 1`
              : [];
          const fold =
            latestReport !== undefined &&
            page === undefined &&
            latestReport.page_json === null &&
            latestReport.created_at > windowStart &&
            latestReport.title === input.title &&
            latestReport.body === (input.body ?? null) &&
            latestReport.source_label === (input.linkLabel ?? null) &&
            latestReport.outcome === outcome
              ? latestReport.id
              : undefined;
          const quiet = isAlert && incident !== undefined && !isLoudNews(incident, input);
          const [repeat] = isAlert
            ? yield* sql<{ id: string; pending: number }>`SELECT id,
                (read_at IS NULL AND dismissed_at IS NULL) AS pending FROM notifications
                WHERE channel_id = ${ALERTS_ID} AND dedupe_key = ${dedupeKey} AND ${delivered}
                  AND ${owner === undefined ? sql`1 = 1` : sql`author_profile_id IS ${owner.home ?? null}`}
                  AND (created_at > ${windowStart} OR channel_sequence = ${incident?.channel_sequence ?? null})
                ORDER BY created_at DESC LIMIT 1`
            : [];
          const victim =
            existing === undefined || quiet || repeat?.pending === 1 || fold !== undefined
              ? undefined
              : yield* backlogVictim(existing.id, severity);
          if (existing === undefined) yield* requireChannelCapacity();
          else if (victim === null) {
            return yield* new ChannelError({ reason: "unacknowledged-limit" });
          }
          const limit = existing?.posts_per_hour ?? FEED_POSTS_PER_HOUR;
          yield* reservePost(existing?.id ?? channelId, limit).pipe(
            Effect.mapError(
              () =>
                new ChannelError({
                  reason: "rate-limited",
                  channel: existing?.name ?? newChannelName,
                  postsPerHour: limit,
                }),
            ),
          );
          const displaced = yield* displace(victim ?? undefined, now);
          if (existing === undefined) {
            yield* sql`INSERT INTO channels (id, slug, name, unread_dot, posts_per_hour)
              VALUES (${channelId}, ${slug || `channel-${channelId}`}, ${newChannelName}, 'bell-and-list', ${FEED_POSTS_PER_HOUR})`;
            if (poster?.homeProfileId !== undefined)
              yield* storeParties(sql, channelId, {
                kind: "profiles",
                ids: [poster.homeProfileId],
              });
          }
          const postId = fold ?? repeat?.id ?? id;
          const at = isAlert && !quiet ? yield* ringTime(now) : now;
          if (fold !== undefined) {
            yield* sql`UPDATE notifications SET updated_at = ${now},
              repeat_count = repeat_count + 1 WHERE id = ${fold}`;
          } else if (repeat === undefined) {
            yield* sql`INSERT INTO notifications (
              id, created_at, updated_at, severity, title, body, source_json,
              dedupe_key, channel_id, source_url, source_label, outcome, channel_notify_suppressed,
              page_json, need, author_profile_id
            ) VALUES (
              ${id}, ${now}, ${at}, ${severity}, ${input.title}, ${input.body ?? null},
              ${sourceJson}, ${dedupeKey}, ${existing?.id ?? channelId},
              ${input.link ?? null}, ${input.linkLabel ?? null}, ${outcome}, ${options?.suppressNotification ?? false},
              ${pageColumn}, ${feedGrant === undefined ? (input.need ?? null) : null}, ${poster?.homeProfileId ?? null}
            )`;
          } else if (quiet) {
            yield* sql`UPDATE notifications SET title = ${input.title},
              body = coalesce(${input.body ?? null}, body),
              source_url = coalesce(${input.link ?? null}, source_url),
              source_label = coalesce(${input.linkLabel ?? null}, source_label),
              author_profile_id = ${poster?.homeProfileId ?? null},
              repeat_count = repeat_count + 1 WHERE id = ${postId}`;
            yield* sql`UPDATE channels SET posts_revision = posts_revision + 1 WHERE id = ${ALERTS_ID}`;
          } else {
            yield* sql`UPDATE notifications SET updated_at = ${at},
              severity = CASE WHEN read_at IS NULL AND ${severityRank} > ${SEVERITY_RANK[severity]}
                THEN severity ELSE ${severity} END,
              title = ${input.title}, body = coalesce(${input.body ?? null}, body),
              source_url = coalesce(${input.link ?? null}, source_url),
              source_label = coalesce(${input.linkLabel ?? null}, source_label),
              channel_notify_suppressed = ${options?.suppressNotification ?? false},
              need = coalesce(${input.need ?? null}, need),
              author_profile_id = ${poster?.homeProfileId ?? null},
              read_at = NULL, acknowledged_by = NULL, dismissed_at = NULL,
              repeat_count = repeat_count + 1 WHERE id = ${postId}`;
          }
          const [row] = yield* sql<Row>`SELECT * FROM notifications WHERE id = ${postId}`;
          if (row === undefined) return yield* channelStorageError();
          if (mayOpen && follows) {
            if (outcome === "ok") {
              if (incident !== undefined)
                yield* incidents.end(
                  incident,
                  { title: input.title, summary: input.body, by: row.source_json },
                  now,
                );
            } else if (severity === "critical" || incident !== undefined)
              yield* followIncident({ ...row, dedupe_key: incidentKey }, incident, input, at);
          }
          yield* pruneChannel(row.channel_id, now);
          const post = yield* toPost(row);
          if (send !== undefined) yield* rememberSent(send, post.channelId, post.id, now);
          const tasksChanged = author.kind === "user" && (yield* resumeListener(post.channelId));
          if (repeat === undefined) {
            yield* storeChannelWake({
              post,
              channelName: existing?.name ?? newChannelName,
              ...(fold === undefined ? {} : { repeat: true as const }),
              origin,
            }).pipe(withSql);
          }
          return { post, displaced, tasksChanged, repeated: false as const };
        }),
      );
      if (posted.repeated) return posted.post;
      const { post, displaced, tasksChanged } = posted;
      yield* PubSub.publish(taskNews, { tasksChanged });
      const rows =
        post.alert === undefined || post.notificationSuppressed === true
          ? []
          : yield* sql<Row>`SELECT * FROM notifications
          WHERE channel_id = ${post.channelId} AND channel_sequence = ${post.id}
            AND channel_id IN (SELECT id FROM channels WHERE NOT (${mutedChannel}))`;
      const changed = [...rows, ...displaced];
      if (changed.length === 0) {
        yield* publishChannelSnapshot();
      } else {
        yield* publish(yield* toNotifications(changed), true);
      }
      if ((post.alert?.repeatCount ?? 0) > 0) yield* scheduleWake;
      return post;
    },
    (effect) =>
      serialized(effect).pipe(
        Effect.catchTags({
          SqlError: failChannelStorage("post"),
          SchemaError: failChannelStorage("post"),
        }),
      ),
  );

  /** Starts the listening threads' counts over and makes what a paused one kept due, both or neither. */
  const resumeListener = Effect.fnUntraced(function* (channelId: string) {
    const now = yield* DateTime.now;
    const others = yield* restartListenerCount(channelId).pipe(withSql);
    let released = yield* releaseKeptMessages(channelId, now).pipe(withSql);
    for (const other of others)
      if (yield* releaseKeptMessages(other.channelId, now, other.threadId).pipe(withSql))
        released = true;
    return released;
  });

  /** Whether a stored post came from outside. Posts from before origins were kept name no origin. */
  const postCameFromOutside = Effect.fnUntraced(function* (row: Row) {
    const source = yield* decodeSource(row.source_json);
    if (source.kind !== "report") return false;
    if (source.origin !== undefined) return source.origin === "outside";
    return (
      source.postedThrough !== undefined ||
      (source.authorKind === "system" && row.event_json === null)
    );
  });

  const addReply = Effect.fnUntraced(function* (
    channelId: string,
    postId: string,
    author: ChannelPost["author"],
    body: string,
    now: string,
    origin: FeedMessageOrigin,
    send?: {
      readonly requestId: string;
      readonly sent: string;
      readonly postSequence: number;
    },
  ) {
    if (channelId === ALERTS_ID) return yield* new ChannelError({ reason: "invalid-input" });
    // In the transaction that stores it, so a move just before is seen.
    const writer = yield* agentHome(sql);
    if (!(yield* reaches(channelId)))
      return yield* new ChannelError({ reason: "channel-not-found" });
    // An expired post stays stored until the next post prunes it, but nobody can read it.
    const [row] = yield* sql<Row & { readonly channel_name: string }>`
      SELECT notifications.*, (SELECT name FROM channels WHERE id = channel_id) AS channel_name
      FROM notifications WHERE id = ${postId} AND ${retained(now)}`;
    if (row === undefined) return yield* new ChannelError({ reason: "post-not-found" });
    const [answered] = yield* sql<{
      count: number;
    }>`SELECT count(*) AS count FROM channel_replies WHERE notification_id = ${postId}`;
    if ((answered?.count ?? 0) >= MAX_CHANNEL_REPLIES) {
      return yield* new ChannelError({ reason: "invalid-input" });
    }
    const source = yield* encodeSource({
      kind: "report",
      authorKind: author.kind,
      authorId: author.id,
      origin,
    });
    const [added] = yield* sql<ReplyRow>`
      INSERT INTO channel_replies (notification_id, source_json, body, created_at, author_profile_id)
      VALUES (${postId}, ${source}, ${body}, ${now}, ${writer?.homeProfileId ?? null}) RETURNING *`;
    if (send !== undefined) yield* rememberSent(send, channelId, send.postSequence, now);
    const tasksChanged = author.kind === "user" && (yield* resumeListener(channelId));
    const answer = added === undefined ? null : yield* toReply(added);
    if (answer === null) return yield* channelStorageError();
    yield* storeChannelWake({
      post: yield* toPost(row),
      channelName: row.channel_name,
      answer,
      origin,
      ...((yield* postCameFromOutside(row)) ? { postOutside: true as const } : {}),
    }).pipe(withSql);
    return { tasksChanged };
  }, sql.withTransaction);

  const answerPost = Effect.fn("NotificationService.answerPost")(
    function* (
      input: {
        readonly channelId: string;
        readonly postId: number;
        readonly body?: string | undefined;
        readonly passedTo?: ThreadId | undefined;
        readonly origin: FeedMessageOrigin;
      },
      threadId: ThreadId,
    ) {
      const [channel] = yield* sql<{ id: string; name: string; posts_per_hour: number }>`
        SELECT id, name, posts_per_hour FROM channels WHERE id = ${input.channelId}`;
      if (channel === undefined || !(yield* reaches(channel.id)))
        return yield* new ChannelError({ reason: "channel-not-found" });
      const now = DateTime.formatIso(yield* DateTime.now);
      const [row] = yield* sql<Row>`SELECT * FROM notifications
        WHERE channel_id = ${channel.id} AND channel_sequence = ${input.postId}
          AND ${delivered} AND ${retained(now)}`;
      if (row === undefined) return yield* new ChannelError({ reason: "post-not-found" });
      if (input.passedTo !== undefined) {
        const { taken } = yield* toPost(row);
        // Only a thread the post reached can say where it went.
        const takers = takersOf(taken);
        if (!takers.some((taker) => taker.threadId === threadId)) {
          return yield* new ChannelError({ reason: "invalid-input" });
        }
        const { passedTo } = input;
        const passed = yield* encodeTaken(
          takenBy(
            takers.map((taker) => (taker.threadId === threadId ? { threadId, passedTo } : taker)),
          )!,
        );
        yield* sql`UPDATE notifications SET taken_json = ${passed} WHERE id = ${row.id}`;
      }
      if (input.body !== undefined) {
        yield* reservePost(channel.id, channel.posts_per_hour).pipe(
          Effect.mapError(
            () =>
              new ChannelError({
                reason: "rate-limited",
                channel: channel.name,
                postsPerHour: channel.posts_per_hour,
              }),
          ),
        );
        const news = yield* addReply(
          channel.id,
          row.id,
          { kind: "agent", id: threadId },
          input.body,
          now,
          input.origin,
        );
        yield* PubSub.publish(taskNews, news);
      }
      yield* publishChannelSnapshot();
      const [stored] = yield* sql<Row>`SELECT * FROM notifications WHERE id = ${row.id}`;
      if (stored === undefined) return yield* channelStorageError();
      const [answered] = yield* asReadBy(yield* agentHome(sql), [yield* toPost(stored)]);
      return answered!;
    },
    (effect) =>
      serialized(Effect.uninterruptible(effect)).pipe(
        Effect.catchTags({
          SqlError: failChannelStorage("answer"),
          SchemaError: failChannelStorage("answer"),
        }),
      ),
  );

  const resetListeners = Effect.fn("NotificationService.resetListeners")(
    function* (channelId: string) {
      yield* forgetFormerListeners(channelId).pipe(withSql);
      yield* dropRefusedMessages(channelId).pipe(withSql);
      yield* PubSub.publish(taskNews, {
        tasksChanged: yield* sql.withTransaction(resumeListener(channelId)),
      });
      yield* publishChannelSnapshot();
    },
    (effect) => serialized(effect).pipe(Effect.catch(failChannelStorage("reset listener"))),
  );

  const markTaken = Effect.fn("NotificationService.markTaken")(
    function* (channelId: string, postIds: ReadonlyArray<number>, threadId: ThreadId) {
      if (postIds.length === 0) return;
      const home = yield* threadHome(sql, threadId);
      const rows = yield* sql<Pick<Row, "id" | "taken_json">>`SELECT id, taken_json
        FROM notifications
        WHERE channel_id = ${channelId} AND ${sql.in("channel_sequence", postIds)}`;
      for (const row of rows) {
        const before =
          row.taken_json === null
            ? Option.none()
            : yield* decodeTaken(row.taken_json).pipe(Effect.option);
        const takers = takersOf(Option.getOrUndefined(before));
        // A follow-up reaches the thread again, which keeps where it passed the post before.
        if (takers.some((taker) => taker.threadId === threadId)) continue;
        // It takes the place of its own profile's former listener, not of another profile's.
        const elsewhere = yield* threadsElsewhere(
          sql,
          home,
          takers.map((taker) => ThreadId.make(taker.threadId)),
        );
        const others = takers.filter((taker) => elsewhere.has(ThreadId.make(taker.threadId)));
        const taken = yield* encodeTaken(takenBy([...others, { threadId }])!);
        yield* sql`UPDATE notifications SET taken_json = ${taken} WHERE id = ${row.id}`;
      }
      yield* publishChannelSnapshot();
    },
    (effect) => serialized(effect).pipe(Effect.catch(failChannelStorage("mark taken"))),
  );

  const keepPost = Effect.fn("NotificationService.keepPost")(
    function* (input: KeptPostInput) {
      const { taskId, channelId } = input;
      const { title, body } = yield* decodePostInput({
        name: "kept",
        title: input.title,
        body: input.body,
      }).pipe(Effect.mapError(() => new ChannelError({ reason: "invalid-input" })));
      const page = input.page === undefined ? null : yield* encodePage(input.page);
      const source = yield* encodeSource({
        kind: "report",
        authorKind: "system",
        authorId: input.scriptName,
        script: true,
        // Its text can come from strangers, so whatever decides about waking must not trust it.
        origin: "outside",
      });
      const id = `notification:${yield* random.uuidV4()}`;
      const now = DateTime.formatIso(yield* DateTime.now);
      const stored = yield* sql.withTransaction(
        Effect.gen(function* () {
          const [task] = yield* sql<{ home: ProfileId | null }>`
            SELECT home_profile_id AS home FROM scheduled_tasks WHERE task_id = ${taskId}`;
          if (task === undefined) return false;
          const channel = yield* findChannelById(channelId);
          const own =
            yield* sql`SELECT 1 WHERE ${belongsTo(sql, sql`${channelId}`, task.home ?? undefined)}`;
          if (channel === undefined || own.length === 0)
            return yield* new ChannelError({ reason: "channel-not-found" });
          // An alert waits for the user, which a page that renews itself cannot.
          if (channelId === ALERTS_ID) return yield* new ChannelError({ reason: "invalid-input" });
          yield* sql`UPDATE notifications SET kept_by = NULL, kept_failed_at = NULL, kept_problem = NULL
            WHERE kept_by = ${taskId} AND channel_id <> ${channelId}`;
          const renewed = yield* sql`UPDATE notifications SET title = ${title},
              body = ${body ?? null}, source_json = ${source}, page_json = ${page}, updated_at = ${now}, kept_at = ${now},
              author_profile_id = ${task.home},
              kept_failed_at = NULL, kept_problem = NULL
            WHERE kept_by = ${taskId} RETURNING id`;
          if (renewed.length > 0) return true;
          yield* sql`INSERT INTO notifications ${sql.insert({
            id,
            created_at: now,
            updated_at: now,
            severity: "info",
            title,
            body: body ?? null,
            source_json: source,
            dedupe_key: id,
            channel_id: channelId,
            page_json: page,
            kept_by: taskId,
            kept_at: now,
            author_profile_id: task.home,
          })}`;
          yield* pruneChannel(channelId, now);
          return true;
        }),
      );
      if (stored) yield* publishChannelSnapshot();
      return stored;
    },
    (effect) => serialized(effect).pipe(Effect.catch(failChannelStorageUnlessKnown("keep post"))),
  );

  const keptPostFailed = Effect.fn("NotificationService.keptPostFailed")(
    function* (taskId: ScheduledTaskId, problem: string) {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`UPDATE notifications SET kept_failed_at = ${now},
        kept_problem = ${problem.slice(0, 300)} WHERE kept_by = ${taskId}`;
      yield* publishChannelSnapshot();
    },
    (effect) => serialized(effect).pipe(Effect.catch(failChannelStorage("mark kept post"))),
  );

  const markedPost = Effect.fn("NotificationService.markedPost")(
    function* (channelId: string, postId: number) {
      const [post] = yield* sql<{ title: string }>`SELECT title FROM notifications
        WHERE channel_id = ${channelId} AND channel_sequence = ${postId} AND ${delivered}`;
      return post ? { text: post.title } : null;
    },
    Effect.catch(failChannelStorage("marked post")),
  );

  const hasPage = Effect.fn("NotificationService.hasPage")(
    function* (attachmentId: string) {
      const rows = yield* sql`SELECT 1 FROM notifications
        WHERE CASE WHEN json_valid(page_json)
          THEN json_extract(page_json, '$.attachmentId') = ${attachmentId} ELSE 0 END LIMIT 1`;
      return rows.length > 0;
    },
    Effect.catch(failChannelStorage("find page")),
  );

  const dispatchChannel = Effect.fn("NotificationService.dispatchChannel")(
    function* (input: ChannelDispatchInput, author: ChannelPost["author"]) {
      if (input.type === "channel.create") {
        const slug = slugForChannelName(input.name);
        if (slug === "alerts") return yield* new ChannelError({ reason: "channel-name-reserved" });
        if (yield* findChannelByName(input.name)) {
          return yield* new ChannelError({ reason: "channel-name-taken" });
        }
        yield* requireChannelCapacity();
        const id = yield* random.uuidV4();
        const settings = input.settings;
        const subscriptions = yield* subscriptionsColumn(settings?.subscriptions);
        const created = yield* sql`INSERT INTO channels (
          id, slug, name, unread_dot, notify, history_days, raise_bell, must_acknowledge, posts_per_hour, guidance,
          subscriptions_json, banner_json
        ) SELECT ${id}, ${slug || `channel-${id}`}, ${input.name},
          ${settings?.unreadDot ?? "bell-and-list"}, ${settings?.notify ?? "never"},
          ${settings?.historyDays ?? 90}, ${settings?.raiseBell ?? false},
          ${settings?.mustAcknowledge ?? false}, ${settings?.postsPerHour ?? FEED_POSTS_PER_HOUR}, ${settings?.guidance ?? null},
          ${subscriptions},
          ${settings?.banner === undefined ? null : yield* encodeBanner(settings.banner)}
        WHERE NOT EXISTS (
          SELECT 1 FROM channels WHERE name = ${input.name} COLLATE NOCASE
            OR slug = ${slug} OR name = ${slug} COLLATE NOCASE
        ) RETURNING id`;
        if (created.length === 0) return yield* new ChannelError({ reason: "channel-name-taken" });
        yield* publishChannelSnapshot();
        return;
      }
      const [channel] = yield* sql<{ name: string; muted: number }>`
        SELECT name, ${mutedChannel} AS muted FROM channels WHERE id = ${input.channelId}`;
      if (channel === undefined) return yield* new ChannelError({ reason: "channel-not-found" });
      const alerts = input.channelId === ALERTS_ID;
      switch (input.type) {
        case "channel.delete":
          if (alerts) return yield* new ChannelError({ reason: "built-in" });
          yield* sql.withTransaction(
            Effect.all([
              forgetFeedMessages(input.channelId).pipe(withSql),
              sql`DELETE FROM channel_profiles WHERE channel_id = ${input.channelId}`,
              sql`DELETE FROM channel_listeners WHERE channel_id = ${input.channelId}`,
              sql`DELETE FROM channels WHERE id = ${input.channelId}`,
            ]),
          );
          break;
        case "channel.resume-listener":
          yield* PubSub.publish(taskNews, {
            tasksChanged: yield* sql.withTransaction(resumeListener(input.channelId)),
          });
          break;
        case "channel.set-listener-outside":
          // Outside programs and linked machines reach only the first profile.
          if (
            input.threadId !== null &&
            (yield* threadHome(sql, ThreadId.make(input.threadId))) !== undefined
          )
            return yield* new ChannelError({ reason: "invalid-input" });
          yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* setHearsOutside(input.channelId, input.threadId).pipe(withSql);
              yield* dropRefusedMessages(input.channelId).pipe(withSql);
            }),
          );
          break;
        case "channel.set-profiles": {
          if (alerts) return yield* new ChannelError({ reason: "invalid-input" });
          const { stored, stopped } = yield* sql.withTransaction(
            Effect.gen(function* () {
              const stored = yield* storeParties(sql, input.channelId, input.belongsTo);
              yield* countMove(sql);
              const stopped = stored
                ? yield* stopListenersOutside(input.channelId).pipe(withSql)
                : false;
              return { stored, stopped };
            }),
          );
          if (!stored) return yield* new ChannelError({ reason: "invalid-input" });
          yield* PubSub.publish(taskNews, { tasksChanged: stopped });
          break;
        }
        case "channel.set-other-profiles-wake": {
          const set = yield* sql.withTransaction(
            Effect.gen(function* () {
              const parties = yield* sql`UPDATE channel_profiles
                SET listener_wakes = ${input.wake ? 1 : 0}
                WHERE channel_id = ${input.channelId} RETURNING party_id`;
              yield* dropRefusedMessages(input.channelId).pipe(withSql);
              return parties.length > 0;
            }),
          );
          // A channel that only the first profile ever had is not shared.
          if (!set) return yield* new ChannelError({ reason: "invalid-input" });
          break;
        }
        case "channel.rename": {
          if (alerts || slugForChannelName(input.name) === "alerts") {
            return yield* new ChannelError({ reason: "channel-name-reserved" });
          }
          const existing = yield* findChannelByName(input.name);
          if (existing !== undefined && existing.id !== input.channelId) {
            return yield* new ChannelError({ reason: "channel-name-taken" });
          }
          const renamed = yield* sql.withTransaction(
            Effect.gen(function* () {
              // The listener keeps a title the owner gave it, and follows the feed's name otherwise.
              const listeners =
                yield* sql`UPDATE scheduled_tasks SET title = ${feedListenerTitle(input.name)}
                WHERE json_extract(schedule_json, '$.listen') IS NOT NULL
                  AND json_extract(schedule_json, '$.channelId') = ${input.channelId}
                  AND title = ${feedListenerTitle(channel.name)} RETURNING task_id`;
              yield* sql`UPDATE channels SET name = ${input.name} WHERE id = ${input.channelId}`;
              return listeners.length > 0;
            }),
          );
          yield* PubSub.publish(taskNews, { tasksChanged: renamed });
          break;
        }
        case "channel.set-settings": {
          const settings = input.settings;
          if (alerts && settings.subscriptions !== undefined && settings.subscriptions.length > 0) {
            return yield* new ChannelError({ reason: "invalid-input" });
          }
          const subscriptions = yield* subscriptionsColumn(settings.subscriptions);
          const now = DateTime.formatIso(yield* DateTime.now);
          const keepNotify = input.keepNotify === true;
          const keep = keepNotify || input.keepUnreadDot === true;
          const muted = settings.unreadDot === "muted";
          // Null leaves what showed before.
          const dot = keepNotify
            ? null
            : keep || muted
              ? (settings.dotWhenUnmuted ?? null)
              : settings.unreadDot;
          yield* sql.withTransaction(
            Effect.gen(function* () {
              // "Muted" keeps what showed before. A client that only saw it saves it back.
              yield* sql`UPDATE channels SET
          muted_until = CASE WHEN ${!keep && !muted} THEN NULL
            WHEN unread_dot = 'muted' AND ${dot === null} THEN muted_until
            WHEN unread_dot = 'muted' OR ${!keep} THEN coalesce(muted_until, 'forever')
            ELSE muted_until END,
          unread_dot = coalesce(${dot}, unread_dot),
          notify = CASE WHEN ${keepNotify} THEN notify ELSE ${settings.notify} END,
          history_days = ${settings.historyDays},
          posts_revision = posts_revision + CASE WHEN history_days < ${settings.historyDays}
            OR (must_acknowledge = 0 AND ${settings.mustAcknowledge}) THEN 1 ELSE 0 END,
          raise_bell = ${settings.raiseBell}, must_acknowledge = ${settings.mustAcknowledge},
          posts_per_hour = coalesce(${settings.postsPerHour ?? null}, posts_per_hour),
          guidance = ${settings.guidance ?? null},
          subscriptions_json = CASE WHEN ${settings.subscriptions === undefined}
            THEN subscriptions_json ELSE ${subscriptions} END,
          banner_json = coalesce(${settings.banner === undefined ? null : yield* encodeBanner(settings.banner)}, banner_json)
          WHERE id = ${input.channelId}`;
              yield* pruneChannel(input.channelId, now);
            }),
          );
          break;
        }
        case "channel.mute": {
          const { forMinutes } = input;
          const until =
            typeof forMinutes === "number"
              ? DateTime.formatIso(DateTime.add(yield* DateTime.now, { minutes: forMinutes }))
              : forMinutes;
          // Muted before servers kept an end, a channel does not know what showed before.
          yield* sql`UPDATE channels SET muted_until = ${until},
            unread_dot = CASE WHEN unread_dot = 'muted' THEN 'bell-and-list' ELSE unread_dot END
            WHERE id = ${input.channelId}`;
          yield* scheduleWake;
          break;
        }
        case "channel.mark-read": {
          const now = DateTime.formatIso(yield* DateTime.now);
          const post = yield* sql`SELECT 1 FROM notifications
            WHERE channel_id = ${input.channelId} AND channel_sequence = ${input.postId}`;
          if (post.length === 0) return yield* new ChannelError({ reason: "post-not-found" });
          yield* sql.withTransaction(
            reading.readTo(input.channelId, sql`${input.postId}`, now, {
              everything: input.everything === true,
              decidedAt: DateTime.formatIso(
                DateTime.subtract(yield* DateTime.now, { milliseconds: input.decidedMsAgo ?? 0 }),
              ),
            }),
          );
          break;
        }
        case "channel.mark-seen":
          yield* sql.withTransaction(
            reading.markSeen(input.channelId, input.posts, DateTime.formatIso(yield* DateTime.now)),
          );
          break;
        case "channel.mark-post":
          yield* sql.withTransaction(
            reading.markPost(
              input.channelId,
              input.postId,
              input.seen,
              DateTime.formatIso(yield* DateTime.now),
            ),
          );
          break;
        case "channel.mark-answers-read": {
          const posts = sql`SELECT id FROM notifications
            WHERE channel_id = ${input.channelId}
              AND (${input.postId ?? null} IS NULL OR channel_sequence = ${input.postId ?? null})`;
          if (input.postId !== undefined && (yield* posts).length === 0)
            return yield* new ChannelError({ reason: "post-not-found" });
          // Devices report late and out of order, and none can have seen an answer still to come.
          const seen = yield* sql`UPDATE notifications SET answers_seen_through = latest.id
            FROM (SELECT notification_id, max(id) AS id FROM channel_replies
              WHERE id <= ${input.answerId} AND notification_id IN (${posts})
              GROUP BY notification_id) AS latest
            WHERE notifications.id = latest.notification_id
              AND answers_seen_through < latest.id
            RETURNING notifications.id`;
          if (seen.length === 0) return;
          break;
        }
        case "channel.post-action": {
          const now = DateTime.formatIso(yield* DateTime.now);
          const action = input.action;
          if (action.type === "end-incident") {
            if (author.kind !== "user") return yield* new ChannelError({ reason: "invalid-input" });
            const closed = yield* sql.withTransaction(
              Effect.gen(function* () {
                const closed = yield* incidents.forget(input.channelId, input.postId);
                if (closed.length > 0) yield* settlePost(input.channelId, input.postId, now);
                return closed;
              }),
            );
            // Its post may be gone; the incident is not over because of that.
            if (closed.length === 0) return yield* new ChannelError({ reason: "incident-over" });
            yield* publishIncident(input.channelId, input.postId);
            return;
          }
          const requestId = input.action.type === "reply" ? input.action.requestId : undefined;
          const send =
            input.action.type !== "reply" || requestId === undefined
              ? undefined
              : {
                  requestId,
                  sent: sentAs("answer", input.channelId, input.postId, [input.action.body]),
                  postSequence: input.postId,
                };
          if (send !== undefined && (yield* sentBefore(send.requestId, send.sent)) !== undefined)
            return;
          const [row] = yield* sql<Pick<Row, "id">>`SELECT id FROM notifications
          WHERE channel_id = ${input.channelId} AND channel_sequence = ${input.postId} AND ${delivered}`;
          if (row === undefined) return yield* new ChannelError({ reason: "post-not-found" });
          if (row.id.startsWith(OVERRIDE_NOTIFICATION_PREFIX) && action.type !== "acknowledge")
            return yield* new ChannelError({ reason: "invalid-input" });
          switch (action.type) {
            case "acknowledge": {
              const encodedAuthor = yield* encodeChannelAuthor(author).pipe(
                Effect.mapError(() => new ChannelError({ reason: "invalid-input" })),
              );
              yield* sql`UPDATE notifications SET read_at = coalesce(read_at, ${now}),
              acknowledged_by = coalesce(acknowledged_by, ${encodedAuthor}) WHERE id = ${row.id}`;
              break;
            }
            case "reply":
              yield* PubSub.publish(
                taskNews,
                yield* addReply(
                  input.channelId,
                  row.id,
                  author,
                  action.body,
                  now,
                  author.kind === "user" ? "here" : "outside",
                  send,
                ),
              );
              break;
            case "unacknowledge":
              yield* sql`UPDATE notifications SET read_at = NULL, acknowledged_by = NULL WHERE id = ${row.id}`;
              break;
            case "flag":
            case "unflag":
              yield* sql`UPDATE notifications SET flagged = ${action.type === "flag"} WHERE id = ${row.id}`;
              break;
            case "delete":
              yield* sql.withTransaction(
                Effect.andThen(
                  incidents.forget(input.channelId, input.postId),
                  sql`DELETE FROM notifications WHERE id = ${row.id}`,
                ),
              );
              break;
            case "dismiss":
            case "restore":
              if (!alerts) return yield* new ChannelError({ reason: "invalid-input" });
              yield* sql`UPDATE notifications SET dismissed_at = ${action.type === "dismiss" ? now : null}
              WHERE id = ${row.id}`;
              break;
            case "snooze":
            case "unsnooze":
              if (!alerts) return yield* new ChannelError({ reason: "invalid-input" });
              yield* sql`UPDATE notifications SET snoozed_until = ${action.type === "snooze" ? action.until : null}
              WHERE id = ${row.id}`;
              break;
          }
          if (!alerts) {
            yield* publishChannelSnapshot();
            return;
          }
          const rows =
            yield* sql<Row>`SELECT * FROM notifications WHERE id = ${row.id} AND (${notifies} OR ${overrideAlert})`;
          yield* publish(yield* toNotifications(rows), true, action.type === "delete");
          yield* scheduleWake;
          return;
        }
      }
      if (alerts && (input.type === "channel.set-settings" || input.type === "channel.mute")) {
        if (Number(channel.muted) === 1) quietThrough = DateTime.formatIso(yield* DateTime.now);
        yield* publish([], true, true);
      } else {
        yield* publishChannelSnapshot();
      }
    },
    (effect) =>
      serialized(Effect.uninterruptible(effect)).pipe(
        Effect.catchTags({
          SqlError: failChannelStorage("dispatch"),
          SchemaError: failChannelStorage("dispatch"),
        }),
      ),
  );

  const subscribes = (subscription: ChannelSubscription, event: ChannelEventInput) =>
    subscription.event === (event.kind === "goal-check" ? "goal-finished" : event.kind) &&
    (subscription.from === undefined ||
      (subscription.from.kind === "project"
        ? subscription.from.projectId === event.projectId
        : event.groupIds.includes(subscription.from.groupId)));

  const reserveThreadEvent = Effect.fnUntraced(function* (threadId: ThreadId) {
    const now = yield* Clock.currentTimeMillis;
    const recent = (threadEventTimes.get(threadId) ?? []).filter((at) => at > now - HOUR_MS);
    for (const [other, times] of threadEventTimes)
      if (times.every((at) => at <= now - HOUR_MS)) threadEventTimes.delete(other);
    if (recent.length >= THREAD_EVENT_POSTS_PER_HOUR) {
      threadEventTimes.set(threadId, recent);
      return false;
    }
    threadEventTimes.set(threadId, [...recent, now]);
    return true;
  });

  // Progress is created by the first finished goal rather than on install, and only once, so a
  // channel the owner deletes stays deleted.
  // A full channel list leaves the slot unclaimed, so a later goal can still create Progress.
  const ensureProgress = Effect.fn("NotificationService.ensureProgress")(function* (now: string) {
    const [seeded] = yield* sql`SELECT 1 FROM standard_channels WHERE slug = ${PROGRESS.slug}`;
    if (seeded !== undefined) return false;
    const taken = (yield* findChannelByName(PROGRESS.name)) !== undefined;
    if (!taken) {
      const [count] = yield* sql<{ count: number }>`SELECT count(*) AS count FROM channels`;
      if ((count?.count ?? 0) >= MAX_CHANNELS) return false;
    }
    yield* sql`INSERT INTO standard_channels (slug, created_at) VALUES (${PROGRESS.slug}, ${now})`;
    if (taken) return false;
    const id = yield* random.uuidV4();
    const subscriptions = yield* encodeSubscriptions([{ event: "goal-finished" }]);
    yield* sql`INSERT INTO channels (id, slug, name, unread_dot, notify, posts_per_hour, subscriptions_json)
      VALUES (${id}, ${PROGRESS.slug}, ${PROGRESS.name}, 'bell-and-list', 'never', ${FEED_POSTS_PER_HOUR}, ${subscriptions})`;
    return true;
  });

  const postEvent = Effect.fn("NotificationService.postEvent")(
    function* (event: ChannelEventInput) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const posted = yield* sql.withTransaction(
        Effect.gen(function* () {
          if (event.kind === "goal-check" && !(yield* event.claim)) return false;
          const home =
            event.threadId !== null
              ? yield* threadHome(sql, event.threadId)
              : event.groupIds[0] === undefined
                ? undefined
                : yield* groupHome(sql, event.groupIds[0]);
          // Progress belongs to the first profile, so another one's goal is no reason to create it.
          const created =
            home === undefined && event.kind !== "initiative-done" && (yield* ensureProgress(now));
          const channels = yield* sql<{
            id: string;
            name: string;
            posts_per_hour: number;
            subscriptions_json: string;
          }>`SELECT id, name, posts_per_hour, subscriptions_json FROM channels
            WHERE subscriptions_json IS NOT NULL AND id <> ${ALERTS_ID}
              AND ${belongsTo(sql, sql`channels.id`, home)} ORDER BY id`;
          const targets: Array<(typeof channels)[number]> = [];
          for (const channel of channels) {
            const subscriptions = yield* decodeSubscriptions(channel.subscriptions_json).pipe(
              Effect.orElseSucceed((): ReadonlyArray<ChannelSubscription> => []),
            );
            if (subscriptions.some((subscription) => subscribes(subscription, event)))
              targets.push(channel);
          }
          if (targets.length === 0) return created;
          // These are few, and an agent that posts much must not be able to push one out.
          const isLimited = event.kind !== "goal-check";
          if (
            isLimited &&
            event.threadId !== null &&
            !(yield* reserveThreadEvent(event.threadId))
          ) {
            yield* Effect.logInfo("Skipping an event post over its thread's hourly limit", {
              kind: event.kind,
            });
            return created;
          }
          const source = yield* encodeSource({
            kind: "report",
            authorKind: "system",
            authorId: EVENT_AUTHOR_ID,
            origin: "here",
          });
          const about = {
            subject: event.subject.trim().slice(0, 512) || event.title,
            threadId: event.threadId,
          };
          const eventColumn = yield* encodeEvent(
            event.kind === "goal-check"
              ? { ...about, kind: event.kind, groupId: event.groupId, arcId: event.arcId }
              : { ...about, kind: event.kind, groupId: event.groupId },
          );
          const title = event.title.trim().slice(0, 120);
          let wrote = false;
          for (const channel of targets) {
            if (isLimited && (yield* channelBacklogFull(channel.id))) {
              yield* Effect.logInfo("Skipping an event post to a channel awaiting acknowledgment", {
                channel: channel.name,
              });
              continue;
            }
            const reserved =
              !isLimited ||
              (yield* reservePost(channel.id, channel.posts_per_hour).pipe(
                Effect.as(true),
                Effect.catch(() =>
                  Effect.logInfo("Skipping an event post over its channel's hourly limit", {
                    channel: channel.name,
                  }).pipe(Effect.as(false)),
                ),
              ));
            if (!reserved) continue;
            const id = `notification:${yield* random.uuidV4()}`;
            yield* sql`INSERT INTO notifications (
              id, created_at, updated_at, severity, title, body, source_json, dedupe_key,
              thread_id, project_id, channel_id, outcome, event_json, author_profile_id
            ) VALUES (
              ${id}, ${now}, ${now}, 'info', ${title}, ${event.body ?? null}, ${source}, ${id},
              ${event.threadId}, ${event.projectId}, ${channel.id}, ${event.kind === "goal-check" ? event.outcome : "ok"},
              ${eventColumn}, ${home ?? null}
            )`;
            yield* pruneChannel(channel.id, now);
            wrote = true;
          }
          return wrote || created;
        }),
      );
      if (posted) yield* publishChannelSnapshot();
    },
    (effect) =>
      serialized(effect).pipe(
        Effect.catchTags({
          SqlError: failChannelStorage("post event"),
          SchemaError: failChannelStorage("post event"),
        }),
      ),
  );

  const store = NotificationService.of({
    channelGuidance,
    listChannels,
    pageChannel,
    pageChannelByName,
    postChannel,
    answerPost,
    publishChannels: publishChannelSnapshot,
    resetListeners,
    markTaken,
    keepPost,
    keptPostFailed,
    markedPost,
    hasPage,
    dispatchChannel,
    postEvent,
    subscribeWakes: Effect.fn("NotificationService.subscribeWakes")(function* () {
      return Stream.fromSubscription(yield* PubSub.subscribe(taskNews));
    }),
    subscribeChannels: () =>
      Stream.unwrap(
        serialized(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(channelChanges);
            const initial = yield* readChannels(true);
            return Stream.concat(Stream.succeed(initial), Stream.fromSubscription(subscription));
          }),
        ),
      ),

    // The raise above owns the span; observations already hold the mutation permit.
    raise: Effect.fnUntraced(function* (input: RaiseInput) {
      return yield* serialized(raise(input));
    }),
    resolveAlert,
    updateIncident,
    incidentWorkerRan,
    checkIncidentWorkers,
    taskRunFinished,
    update,
    markAllRead,
    reviseFinding,
    commitOverrideWrite: Effect.fn("NotificationService.commitOverrideWrite")(
      <A, E, R>(write: Effect.Effect<A, E, R>, notificationId: (result: A) => string | undefined) =>
        serialized(
          write.pipe(
            Effect.tap(
              Effect.fnUntraced(function* (result) {
                const id = notificationId(result);
                if (id === undefined) return;
                yield* Effect.gen(function* () {
                  const rows = yield* sql<Row>`SELECT * FROM notifications WHERE id = ${id}`;
                  yield* publish(yield* toNotifications(rows), true);
                }).pipe(
                  Effect.catch((cause) =>
                    Effect.logWarning("Could not publish committed override alert", {
                      errorTag: cause._tag,
                    }),
                  ),
                );
              }),
            ),
            Effect.uninterruptible,
          ),
        ),
    ),
    subscribe: () =>
      Stream.unwrap(
        serialized(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(changes);
            const first = yield* snapshot().pipe(Effect.mapError(failed("read")));
            return Stream.concat(
              Stream.succeed<NotificationStreamEvent>(first),
              Stream.fromSubscription(subscription),
            );
          }),
        ),
      ),
  });
  return makeStoreReads(sql, channelStorageError).declareStore(store, {
    checksItself: {
      "shows only channels of the caller": ["listChannels", "pageChannel", "pageChannelByName"],
      "posts only to channels of the caller": ["postChannel", "answerPost"],
      "picks the readers by the profile of the news": ["postEvent", "raise"],
      "answers yes or no to an id": ["hasPage"],
      "acts only on incidents the caller may know": ["updateIncident"],
      "ends an alert by the key of its own sender": ["resolveAlert"],
      "posts only where the automation's profile reads": ["keepPost"],
      "reads for the thread it names, whoever starts its turn": ["channelGuidance"],
    },
    forServer: [
      "subscribeChannels",
      "dispatchChannel",
      "subscribeWakes",
      "update",
      "markAllRead",
      "markedPost",
      "subscribe",
    ],
    ofNobody: [
      "publishChannels",
      "resetListeners",
      "markTaken",
      "taskRunFinished",
      "reviseFinding",
      "commitOverrideWrite",
      "keptPostFailed",
      "incidentWorkerRan",
      "checkIncidentWorkers",
    ],
  });
});

export const layer = Layer.effect(NotificationService, make);

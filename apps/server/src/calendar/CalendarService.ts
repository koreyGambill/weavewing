import {
  CalendarError,
  CalendarFeedSource,
  CalendarColor,
  CalendarSubscriptionId,
  isSecretReference,
  type CalendarAgenda,
  type CalendarAgendaInput,
  type CalendarEvent,
  type CalendarFeedError,
  type CalendarRefreshInput,
  type CalendarSubscription,
  type CalendarSubscriptionUpsertInput,
  type SecretReference,
} from "@weave/contracts";
import * as SecretResolver from "@weave/secret-provider-core/server/SecretResolver";
import { writeFileStringAtomically } from "@weave/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientRequest } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { maskCalendarFeedUrl, normalizeCalendarFeedUrl } from "./calendarFeedUrl.ts";
import {
  defaultTimeZone,
  expandIcs,
  isIcsParseError,
  isKnownTimeZone,
  parseIcs,
  utcDays,
  type ParsedCalendar,
} from "./icsCalendar.ts";

/** How long a fetched feed is served before the next read fetches it again. */
const CALENDAR_REFRESH_INTERVAL_MS = 10 * 60_000;
/** How long a failed feed waits before a read tries it again; Refresh does not wait. */
const FAILED_RETRY_MS = 60_000;
const FEED_LIMIT_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT = "30 seconds";
const MAX_SUBSCRIPTIONS = 32;
const MAX_RANGE_DAYS = 92;
const MAX_EVENTS = 2000;

export class CalendarService extends Context.Service<
  CalendarService,
  {
    readonly list: () => Effect.Effect<ReadonlyArray<CalendarSubscription>>;
    /** The list now, then again after each change, including refresh progress. */
    readonly subscribe: () => Stream.Stream<ReadonlyArray<CalendarSubscription>>;
    readonly upsert: (
      input: CalendarSubscriptionUpsertInput,
    ) => Effect.Effect<CalendarSubscription, CalendarError>;
    readonly remove: (input: { readonly id: string }) => Effect.Effect<void, CalendarError>;
    /** Fetches now, past the cache, and answers once the fetches end. */
    readonly refresh: (
      input: CalendarRefreshInput,
    ) => Effect.Effect<ReadonlyArray<CalendarSubscription>, CalendarError>;
    /**
     * Events overlapping the days, merged across subscriptions. A feed never fetched is fetched
     * first; a stale one answers from cache and refreshes behind the answer.
     */
    readonly agenda: (input: CalendarAgendaInput) => Effect.Effect<CalendarAgenda, CalendarError>;
  }
>()("weave/calendar/CalendarService") {}

const PersistedSubscription = Schema.Struct({
  id: CalendarSubscriptionId,
  name: Schema.String,
  color: CalendarColor,
  source: CalendarFeedSource,
});
type PersistedSubscription = typeof PersistedSubscription.Type;
const Persisted = Schema.Array(PersistedSubscription).check(Schema.isMaxLength(MAX_SUBSCRIPTIONS));
const decodePersisted = Schema.decodeUnknownEffect(Schema.fromJsonString(Persisted));
const encodePersisted = Schema.encodeEffect(Schema.fromJsonString(Persisted));

const secretName = (id: string) => `calendar-feed-${id}`;
const utf8 = new TextEncoder();
const text = new TextDecoder();

/** Why one fetch failed, before it becomes the status clients see. */
class FeedFailure extends Schema.TaggedError<FeedFailure>()("CalendarFeedFailure", {
  kind: Schema.Literals(["network", "timeout", "http", "too-large", "not-calendar", "secret"]),
  status: Schema.optional(Schema.Int),
  reason: Schema.optional(Schema.Literals(["unreadable", "not-link"])),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.kind) {
      case "network":
        return "Could not reach the calendar server.";
      case "timeout":
        return "The calendar server did not answer in time.";
      case "too-large":
        return "The calendar feed is larger than 10 MB.";
      case "not-calendar":
        return "The link did not return an iCal calendar.";
      case "secret":
        return this.reason === "not-link"
          ? "The secret does not hold an http, https, or webcal link."
          : "Could not read the calendar link from its secret provider.";
      case "http":
        if (this.status === 401 || this.status === 403)
          return `The calendar server refused the link (HTTP ${this.status}). It may have been reset; copy a new one.`;
        if (this.status === 404 || this.status === 410)
          return `The calendar link no longer exists (HTTP ${this.status}). Copy it again from your calendar.`;
        return `The calendar server answered with an error (HTTP ${this.status ?? "?"}).`;
    }
  }
}

interface FeedState {
  calendar: ParsedCalendar | undefined;
  etag: string | undefined;
  lastModified: string | undefined;
  fetchedAt: number | undefined;
  attemptedAt: number | undefined;
  error: CalendarFeedError | null;
  refreshing: boolean;
  readonly lock: Semaphore.Semaphore;
}

function compareEvents(a: CalendarEvent & { sortKey: number }, b: typeof a): number {
  if (a.sortKey !== b.sortKey) return a.sortKey - b.sortKey;
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
  return a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const server = yield* ServerConfig.ServerConfig;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const resolver = yield* SecretResolver.SecretResolver;
  const random = yield* SecureRandom.SecureRandom;
  const client = HttpClient.withScope(yield* HttpClient.HttpClient);
  const scope = yield* Scope.Scope;
  const mutations = yield* Semaphore.make(1);
  const changes = yield* PubSub.sliding<void>(1);
  const configPath = path.join(server.stateDir, "calendar-subscriptions.json");

  const loaded = yield* fs.readFileString(configPath).pipe(
    Effect.flatMap(decodePersisted),
    Effect.catchIf(
      (error) => error._tag === "PlatformError" && error.reason._tag === "NotFound",
      () => Effect.succeed([]),
    ),
    // A damaged file must not take the server down; the list starts empty and the next save
    // replaces it.
    Effect.catch((cause) =>
      Effect.logWarning("Could not read calendar subscriptions; starting with none.", {
        cause: cause._tag,
      }).pipe(Effect.as([])),
    ),
  );
  const entries = new Map<string, PersistedSubscription>(loaded.map((entry) => [entry.id, entry]));
  const states = new Map<string, FeedState>();

  const stateOf = (id: string): FeedState => {
    const existing = states.get(id);
    if (existing) return existing;
    const created: FeedState = {
      calendar: undefined,
      etag: undefined,
      lastModified: undefined,
      fetchedAt: undefined,
      attemptedAt: undefined,
      error: null,
      refreshing: false,
      lock: Semaphore.makeUnsafe(1),
    };
    states.set(id, created);
    return created;
  };

  const view = (entry: PersistedSubscription): CalendarSubscription => {
    const state = states.get(entry.id);
    return {
      id: entry.id,
      name: entry.name,
      color: entry.color,
      source: entry.source,
      status: {
        lastRefreshedAt:
          state?.fetchedAt === undefined
            ? null
            : DateTime.formatIso(DateTime.makeUnsafe(state.fetchedAt)),
        refreshing: state?.refreshing ?? false,
        error: state?.error ?? null,
        eventCount: state?.calendar?.eventCount ?? null,
      },
    };
  };
  const list = Effect.fn("CalendarService.list")(() =>
    Effect.sync(() => [...entries.values()].map(view)),
  );
  const emit = PubSub.publish(changes, undefined).pipe(Effect.asVoid);

  const persist = Effect.fn("CalendarService.persist")(
    function* (next: ReadonlyArray<PersistedSubscription>) {
      const contents = yield* encodePersisted(next);
      yield* writeFileStringAtomically({ filePath: configPath, contents }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
    },
    Effect.mapError((cause) => new CalendarError({ reason: "storage", cause })),
  );

  const feedUrl = Effect.fn("CalendarService.feedUrl")(function* (entry: PersistedSubscription) {
    let raw: string | undefined;
    if (entry.source._tag === "Reference") {
      const [value] = yield* resolver.read([entry.source.reference]);
      raw = value;
    } else {
      // An unreadable store reads as no link, which fails below like a missing one.
      const stored = yield* secrets
        .get(secretName(entry.id))
        .pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()));
      raw = Option.isSome(stored) ? text.decode(stored.value) : undefined;
    }
    if (raw === undefined || raw.trim() === "")
      return yield* new FeedFailure({ kind: "secret", reason: "unreadable" });
    const url = normalizeCalendarFeedUrl(raw);
    if (url === undefined) return yield* new FeedFailure({ kind: "secret", reason: "not-link" });
    return url;
  });

  // The enclosing fetch span records the outcome; this only reads the body.
  const readBounded = Effect.fnUntraced(function* <E, R>(stream: Stream.Stream<Uint8Array, E, R>) {
    const chunks: Array<Uint8Array> = [];
    let size = 0;
    yield* stream.pipe(
      Stream.runForEach((chunk) => {
        size += chunk.byteLength;
        if (size > FEED_LIMIT_BYTES) return Effect.fail(new FeedFailure({ kind: "too-large" }));
        chunks.push(chunk);
        return Effect.void;
      }),
    );
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  });

  // Transport errors carry the credential-bearing request; the enclosing fetch normalizes them.
  const get = Effect.fnUntraced(
    function* (url: URL, conditional: Readonly<Record<string, string>>) {
      return yield* client.execute(
        HttpClientRequest.get(url).pipe(
          HttpClientRequest.setHeaders({
            accept: "text/calendar, text/plain;q=0.9, */*;q=0.5",
            ...conditional,
          }),
        ),
      );
    },
    // The path and query hold the feed's token, beyond what standard redaction covers.
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
  );

  /** One fetch of one feed; records its outcome in the feed's state and never fails. */
  const fetchFeed = Effect.fn("CalendarService.fetchFeed")(function* (
    entry: PersistedSubscription,
    force: boolean,
  ) {
    const state = stateOf(entry.id);
    yield* state.lock.withPermits(1)(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if (!force) {
          if (state.fetchedAt !== undefined && now - state.fetchedAt < CALENDAR_REFRESH_INTERVAL_MS)
            return;
          if (
            state.error !== null &&
            state.attemptedAt !== undefined &&
            now - state.attemptedAt < FAILED_RETRY_MS
          )
            return;
        }
        state.refreshing = true;
        yield* emit;
        const outcome = yield* Effect.gen(function* () {
          const url = yield* feedUrl(entry);
          const conditional: Record<string, string> = {};
          if (state.calendar !== undefined && state.etag !== undefined)
            conditional["if-none-match"] = state.etag;
          if (state.calendar !== undefined && state.lastModified !== undefined)
            conditional["if-modified-since"] = state.lastModified;
          const response = yield* get(url, conditional).pipe(
            Effect.mapError((cause) => new FeedFailure({ kind: "network", cause })),
          );
          if (response.status === 304 && state.calendar !== undefined) {
            return { calendar: state.calendar, etag: state.etag, lastModified: state.lastModified };
          }
          if (response.status < 200 || response.status >= 300) {
            return yield* new FeedFailure({ kind: "http", status: response.status });
          }
          const bytes = yield* readBounded(response.stream).pipe(
            Effect.mapError((cause) =>
              cause._tag === "CalendarFeedFailure"
                ? cause
                : new FeedFailure({ kind: "network", cause }),
            ),
          );
          const calendar = yield* Effect.try({
            try: () => parseIcs(text.decode(bytes)),
            catch: (cause) =>
              new FeedFailure({
                kind: "not-calendar",
                cause: isIcsParseError(cause) ? cause.reason : cause,
              }),
          });
          return {
            calendar,
            etag: response.headers["etag"],
            lastModified: response.headers["last-modified"],
          };
        }).pipe(
          Effect.scoped,
          Effect.timeoutOrElse({
            duration: FETCH_TIMEOUT,
            orElse: () => Effect.fail(new FeedFailure({ kind: "timeout" })),
          }),
          Effect.result,
        );
        const finished = yield* Clock.currentTimeMillis;
        state.attemptedAt = finished;
        state.refreshing = false;
        if (outcome._tag === "Success") {
          state.calendar = outcome.success.calendar;
          state.etag = outcome.success.etag;
          state.lastModified = outcome.success.lastModified;
          state.fetchedAt = finished;
          state.error = null;
        } else {
          const failure = outcome.failure;
          state.error = {
            kind: failure.kind,
            ...(failure.status === undefined ? {} : { status: failure.status }),
            message: failure.message,
            at: DateTime.formatIso(DateTime.makeUnsafe(finished)),
          };
          yield* Effect.logInfo("Calendar feed refresh failed.", {
            subscriptionId: entry.id,
            kind: failure.kind,
            ...(failure.status === undefined ? {} : { status: failure.status }),
          });
        }
        yield* emit;
      }),
    );
  });

  const refreshInBackground = (entry: PersistedSubscription) =>
    fetchFeed(entry, false).pipe(Effect.forkIn(scope), Effect.asVoid);

  const requireEntry = (id: string) => {
    const entry = entries.get(id);
    return entry === undefined
      ? Effect.fail(new CalendarError({ reason: "not-found" }))
      : Effect.succeed(entry);
  };

  const upsert = Effect.fn("CalendarService.upsert")(
    function* (input: CalendarSubscriptionUpsertInput) {
      const previous = input.id === undefined ? undefined : yield* requireEntry(input.id);
      if (previous === undefined && entries.size >= MAX_SUBSCRIPTIONS)
        return yield* new CalendarError({ reason: "limit" });
      if (previous === undefined && input.url === undefined)
        return yield* new CalendarError({ reason: "url-required" });
      let link: URL | undefined;
      let reference: SecretReference | undefined;
      if (input.url !== undefined) {
        if (isSecretReference(input.url)) reference = input.url;
        else {
          link = normalizeCalendarFeedUrl(input.url);
          if (link === undefined) return yield* new CalendarError({ reason: "invalid-url" });
        }
      }
      const id =
        previous?.id ??
        (yield* random
          .uuidV4()
          .pipe(Effect.mapError((cause) => new CalendarError({ reason: "storage", cause }))));
      const source: CalendarFeedSource =
        link !== undefined
          ? { _tag: "Link", masked: maskCalendarFeedUrl(link) }
          : reference !== undefined
            ? { _tag: "Reference", reference }
            : previous!.source;
      const next: PersistedSubscription = { id, name: input.name, color: input.color, source };
      const oldSecret = yield* secrets
        .get(secretName(id))
        .pipe(Effect.mapError((cause) => new CalendarError({ reason: "secret-storage", cause })));
      yield* Effect.gen(function* () {
        if (link !== undefined) {
          yield* secrets
            .set(secretName(id), utf8.encode(link.toString()))
            .pipe(
              Effect.mapError((cause) => new CalendarError({ reason: "secret-storage", cause })),
            );
        } else if (reference !== undefined && Option.isSome(oldSecret)) {
          yield* secrets
            .remove(secretName(id))
            .pipe(
              Effect.mapError((cause) => new CalendarError({ reason: "secret-storage", cause })),
            );
        }
        yield* persist(
          previous === undefined
            ? [...entries.values(), next]
            : [...entries.values()].map((entry) => (entry.id === id ? next : entry)),
        );
      }).pipe(
        Effect.tapError(() =>
          (Option.isSome(oldSecret)
            ? secrets.set(secretName(id), oldSecret.value)
            : secrets.remove(secretName(id))
          ).pipe(Effect.ignore),
        ),
      );
      entries.set(id, next);
      const feedChanged = input.url !== undefined;
      if (feedChanged) states.delete(id);
      yield* emit;
      if (feedChanged) yield* refreshInBackground(next);
      return view(next);
    },
    Effect.uninterruptible,
    mutations.withPermits(1),
  );

  const remove = Effect.fn("CalendarService.remove")(
    function* ({ id }: { readonly id: string }) {
      yield* requireEntry(id);
      yield* persist([...entries.values()].filter((entry) => entry.id !== id));
      entries.delete(id);
      states.delete(id);
      yield* emit;
      yield* secrets
        .remove(secretName(id))
        .pipe(Effect.mapError((cause) => new CalendarError({ reason: "secret-storage", cause })));
    },
    Effect.uninterruptible,
    mutations.withPermits(1),
  );

  const refresh = Effect.fn("CalendarService.refresh")(function* (input: CalendarRefreshInput) {
    const targets =
      input.id === undefined ? [...entries.values()] : [yield* requireEntry(input.id)];
    yield* Effect.forEach(targets, (entry) => fetchFeed(entry, true), {
      concurrency: 4,
      discard: true,
    });
    return yield* list();
  });

  const agenda = Effect.fn("CalendarService.agenda")(function* (input: CalendarAgendaInput) {
    const timeZone = input.timeZone ?? defaultTimeZone();
    if (!isKnownTimeZone(timeZone))
      return yield* new CalendarError({ reason: "invalid-time-zone" });
    const span = utcDays(input.endDate) - utcDays(input.startDate);
    if (!Number.isFinite(span) || span < 1 || span > MAX_RANGE_DAYS)
      return yield* new CalendarError({ reason: "invalid-range" });
    const current = [...entries.values()];
    // A feed with nothing cached is fetched before answering; a stale one refreshes behind it.
    yield* Effect.forEach(
      current,
      (entry) =>
        states.get(entry.id)?.calendar === undefined
          ? fetchFeed(entry, false)
          : refreshInBackground(entry),
      { concurrency: 4, discard: true },
    );
    const collected: Array<CalendarEvent & { sortKey: number }> = [];
    for (const entry of current) {
      const calendar = states.get(entry.id)?.calendar;
      if (calendar === undefined) continue;
      for (const occurrence of expandIcs(calendar, {
        startDate: input.startDate,
        endDate: input.endDate,
        timeZone,
      })) {
        collected.push({
          id: `${entry.id}/${occurrence.uid}/${occurrence.occurrenceKey}`,
          subscriptionId: entry.id,
          title: occurrence.title,
          allDay: occurrence.allDay,
          start: occurrence.start,
          end: occurrence.end,
          status: occurrence.status,
          recurring: occurrence.recurring,
          ...(occurrence.location === undefined ? {} : { location: occurrence.location }),
          ...(occurrence.description === undefined ? {} : { description: occurrence.description }),
          ...(occurrence.url === undefined ? {} : { url: occurrence.url }),
          ...(occurrence.private ? { private: true } : {}),
          ...(occurrence.meetingUrl === undefined ? {} : { meetingUrl: occurrence.meetingUrl }),
          sortKey: occurrence.sortKey,
        });
      }
    }
    collected.sort(compareEvents);
    const events = collected.slice(0, MAX_EVENTS).map(({ sortKey: _sortKey, ...event }) => event);
    return {
      startDate: input.startDate,
      endDate: input.endDate,
      timeZone,
      events,
      truncated: collected.length > MAX_EVENTS,
      subscriptions: current.map(view),
    };
  });

  return CalendarService.of({
    list,
    upsert,
    remove,
    refresh,
    agenda,
    subscribe: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          return Stream.fromEffect(list()).pipe(
            Stream.concat(Stream.fromSubscription(subscription).pipe(Stream.mapEffect(list))),
          );
        }),
      ),
  });
});

export const layer = Layer.effect(CalendarService, make);

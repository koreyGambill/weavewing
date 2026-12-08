import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  CalendarSubscriptionList,
  SecretProviderId,
  type CalendarSubscription,
} from "@weave/contracts";
import * as SecretResolver from "@weave/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as CalendarService from "./CalendarService.ts";

const PRIVATE_LINK =
  "webcal://calendar.example.com/calendar/ical/team%40example.com/private-9f8e7d6c5b4a39281706/basic.ics";
const FETCHED_LINK =
  "https://calendar.example.com/calendar/ical/team%40example.com/private-9f8e7d6c5b4a39281706/basic.ics";

const feed = (summary: string) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:review@example.com",
    "DTSTART:20261207T150000Z",
    "DTEND:20261207T160000Z",
    `SUMMARY:${summary}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

interface Reply {
  readonly status: number;
  readonly body?: string;
  readonly headers?: Record<string, string>;
}

const encodeList = Schema.encodeEffect(CalendarSubscriptionList);

const setup = Effect.gen(function* () {
  const requests = yield* Queue.unbounded<{ url: string; headers: Record<string, string> }>();
  const replies: Array<Reply> = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.gen(function* () {
        yield* Queue.offer(requests, { url: request.url, headers: { ...request.headers } });
        const reply = replies.shift() ?? { status: 500 };
        return HttpClientResponse.fromWeb(
          request,
          new Response(reply.body ?? null, {
            status: reply.status,
            headers: reply.headers ?? {},
          }),
        );
      }),
    ),
  );
  const resolver = Layer.mock(SecretResolver.SecretResolver)({
    read: (references) =>
      Effect.succeed(
        references.map((reference) =>
          reference.reference === "op://Private/Calendar/link" ? PRIVATE_LINK : undefined,
        ),
      ),
  });
  const context = yield* Layer.build(
    CalendarService.layer.pipe(Layer.provide(http), Layer.provide(resolver)),
  );
  const service = Context.get(context, CalendarService.CalendarService);
  const updates = yield* Queue.unbounded<ReadonlyArray<CalendarSubscription>>();
  yield* Stream.runForEach(service.subscribe(), (value) => Queue.offer(updates, value)).pipe(
    Effect.forkScoped,
  );
  yield* Queue.take(updates);
  /** The first published list, at or after now, whose settled statuses all pass `done`. */
  const settled = (done: (status: CalendarSubscription["status"]) => boolean) =>
    Effect.gen(function* () {
      while (true) {
        const list = yield* Queue.take(updates);
        if (list.every((entry) => !entry.status.refreshing && done(entry.status))) return list;
      }
    });
  return { service, requests, replies, settled };
});

const testLayer = ServerSecretStore.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "calendar-" })),
  Layer.provideMerge(
    Layer.mergeAll(NodeServices.layer, PlatformNodeCrypto.layer, Sqlite.layerMemory),
  ),
);

const week = { startDate: "2026-12-07", endDate: "2026-12-14", timeZone: "UTC" } as const;

describe("CalendarService", () => {
  it.effect(
    "keeps the feed link out of config, clients, and the list; fetches webcal as https",
    () =>
      Effect.gen(function* () {
        const { service, requests, replies, settled } = yield* setup;
        replies.push({ status: 200, body: feed("Design review"), headers: { etag: '"v1"' } });
        const created = yield* service.upsert({
          name: "Team",
          color: "#3366ff",
          url: PRIVATE_LINK,
        });
        expect(created.source).toEqual({
          _tag: "Link",
          masked: "https://calendar.example.com/…/basic.ics",
        });
        const request = yield* Queue.take(requests);
        expect(request.url).toBe(FETCHED_LINK);
        yield* settled((status) => status.lastRefreshedAt !== null);

        const config = yield* (yield* FileSystem.FileSystem).readFileString(
          (yield* Path.Path).join(
            (yield* ServerConfig.ServerConfig).stateDir,
            "calendar-subscriptions.json",
          ),
        );
        const listed = JSON.stringify(yield* encodeList(yield* service.list()));
        for (const text of [config, listed]) {
          expect(text).not.toContain("private-9f8e7d6c5b4a39281706");
          expect(text).not.toContain("team%40example.com");
        }
        const stored = yield* (yield* ServerSecretStore.ServerSecretStore).get(
          `calendar-feed-${created.id}`,
        );
        expect(Option.map(stored, (bytes) => new TextDecoder().decode(bytes))).toEqual(
          Option.some(FETCHED_LINK),
        );

        yield* service.remove({ id: created.id });
        expect(
          yield* (yield* ServerSecretStore.ServerSecretStore).get(`calendar-feed-${created.id}`),
        ).toEqual(Option.none());
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "serves the cache for ten minutes, then revalidates with the ETag, and keeps events through a failure",
    () =>
      Effect.gen(function* () {
        const { service, requests, replies, settled } = yield* setup;
        replies.push({ status: 200, body: feed("Design review"), headers: { etag: '"v1"' } });
        const created = yield* service.upsert({
          name: "Team",
          color: "#3366ff",
          url: PRIVATE_LINK,
        });
        yield* Queue.take(requests);
        const fetched = yield* settled((status) => status.lastRefreshedAt !== null);

        const first = yield* service.agenda(week);
        expect(first.events.map((event) => [event.title, event.start])).toEqual([
          ["Design review", "2026-12-07T15:00:00.000Z"],
        ]);
        expect(first.subscriptions[0]?.status.lastRefreshedAt).not.toBeNull();

        // Within the interval: answered from cache, no request.
        yield* TestClock.adjust("9 minutes");
        yield* service.agenda(week);
        expect(yield* Queue.size(requests)).toBe(0);

        // Stale: the answer comes from cache and a conditional request follows it.
        yield* TestClock.adjust("2 minutes");
        replies.push({ status: 304 });
        const stale = yield* service.agenda(week);
        expect(stale.events).toHaveLength(1);
        const revalidation = yield* Queue.take(requests);
        expect(revalidation.headers["if-none-match"]).toBe('"v1"');
        yield* settled((status) => status.lastRefreshedAt !== fetched[0]?.status.lastRefreshedAt);

        // A failed manual refresh reports a link-free error and keeps the last events.
        replies.push({ status: 404 });
        const [failed] = yield* service.refresh({ id: created.id });
        expect(failed?.status.error).toMatchObject({ kind: "http", status: 404 });
        expect(failed?.status.error?.message).not.toContain("example.com");
        expect((yield* service.agenda(week)).events.map((event) => event.title)).toEqual([
          "Design review",
        ]);

        // A later success replaces the events and clears the error.
        replies.push({ status: 200, body: feed("Design review (moved)") });
        const [recovered] = yield* service.refresh({});
        expect(recovered?.status.error).toBeNull();
        expect((yield* service.agenda(week)).events.map((event) => event.title)).toEqual([
          "Design review (moved)",
        ]);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "reads a feed link from a secret reference and reports a page that is not a calendar",
    () =>
      Effect.gen(function* () {
        const { service, requests, replies, settled } = yield* setup;
        replies.push({ status: 200, body: "<html>Sign in</html>" });
        const created = yield* service.upsert({
          name: "Vault",
          color: "#22aa55",
          url: { provider: SecretProviderId.make("op"), reference: "op://Private/Calendar/link" },
        });
        expect(created.source).toMatchObject({ _tag: "Reference" });
        expect((yield* Queue.take(requests)).url).toBe(FETCHED_LINK);
        const [status] = yield* settled((status) => status.error !== null);
        expect(status?.status.error?.kind).toBe("not-calendar");
        expect(status?.status.eventCount).toBeNull();
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("rejects links that are not http, https, or webcal, and bad ranges", () =>
    Effect.gen(function* () {
      const { service } = yield* setup;
      const invalid = yield* service
        .upsert({ name: "Local", color: "#000000", url: "file:///etc/calendar.ics" })
        .pipe(Effect.flip);
      expect(invalid.reason).toBe("invalid-url");
      const range = yield* service
        .agenda({ startDate: "2026-12-07", endDate: "2027-06-01" })
        .pipe(Effect.flip);
      expect(range.reason).toBe("invalid-range");
      const zone = yield* service
        .agenda({ startDate: "2026-12-07", endDate: "2026-12-08", timeZone: "Mars/Olympus" })
        .pipe(Effect.flip);
      expect(zone.reason).toBe("invalid-time-zone");
    }).pipe(Effect.provide(testLayer)),
  );
});

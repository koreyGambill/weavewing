import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  type Channel,
  type ChannelPost,
  type NotificationStreamEvent,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2StoredEvent,
  ThreadId,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Sqlite from "../persistence/Sqlite.ts";
import { OrchestratorDomainEventStreamError } from "../orchestration-v2/Orchestrator.ts";
import { followIncidentWorkers } from "./followIncidentWorkers.ts";
import {
  incidentRefusal,
  isLoudNews,
  MAX_OPEN_INCIDENTS_PER_SENDER,
  WORKER_FAILED_NEED,
} from "./Incidents.ts";
import * as Service from "./NotificationService.ts";

const testLayer = Service.layer.pipe(
  Layer.provideMerge(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer)),
);
const user = { kind: "user", id: "alex" } as const;
const script = { kind: "system", id: "deploy script" } as const;
const SCRIPT = "mcp:local-cli";
const failed = {
  name: "Alerts",
  title: "Deploy of acme-shop failed",
  body: "The health check got no answer.",
  importance: "urgent",
  dedupeKey: "deploy:acme-shop",
} as const;
const helper = ThreadId.make("thread-helper");
const other = ThreadId.make("thread-other");
const nobodyWorks = () => Effect.succeed(false);
const everyoneWorks = () => Effect.succeed(true);

const setup = Effect.gen(function* () {
  const service = yield* Service.NotificationService;
  const events = yield* Queue.unbounded<NotificationStreamEvent>();
  yield* Stream.runForEach(service.subscribe(), (event) => Queue.offer(events, event)).pipe(
    Effect.forkScoped({ startImmediately: true }),
  );
  yield* Queue.take(events);
  const channel = (slug: string) =>
    service
      .listChannels()
      .pipe(Effect.map((channels): Channel => channels.find((entry) => entry.slug === slug)!));
  const send = (more: object = {}) =>
    service.postChannel({ ...failed, ...more }, script, { sourceIdentity: SCRIPT });
  const incident = channel("alerts").pipe(Effect.map(({ incidents }) => incidents?.[0]));
  /** The alert as clients hear of it; they announce it again only when `updatedAt` has moved. */
  const announced = Queue.take(events).pipe(Effect.map(({ items }) => items[0]!));
  const act = (
    post: Pick<ChannelPost, "channelId" | "id">,
    type: "acknowledge" | "end-incident" | "delete",
  ) =>
    service.dispatchChannel(
      { type: "channel.post-action", channelId: post.channelId, postId: post.id, action: { type } },
      user,
    );
  const say = (post: Pick<ChannelPost, "channelId" | "id">, more: object, threadId = helper) =>
    service.updateIncident(
      { channelId: post.channelId, postId: post.id, ...more },
      threadId,
      everyoneWorks,
    );
  return { service, channel, send, incident, announced, act, say };
});

/** The latest turn of the helper as the orchestrator stores it. */
const storeRun = Effect.fnUntraced(function* (id: string, status: string, ordinal: number) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT OR IGNORE INTO orchestration_v2_projection_threads (thread_id, project_id, title,
      default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES (${helper}, 'project', 'Helper', 'codex', 'full-access', 'default', '', '', '{}')`;
  yield* sql`INSERT OR REPLACE INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal,
      provider, status, requested_at, payload_json)
    VALUES (${id}, ${helper}, ${ordinal}, 'codex', ${status}, '', '{}')`;
});
/** Turns as the orchestrator streams them after a position. */
const streams = (turns: Stream.Stream<OrchestrationV2DomainEvent, never>) => ({
  latestDomainEventSequence: Effect.succeed(0),
  streamDomainEventsFrom: () =>
    turns.pipe(Stream.map((event) => ({ event }) as unknown as OrchestrationV2StoredEvent)),
});
const ran = (id: string, status: string, threadId = helper) =>
  ({
    type: "run.updated",
    threadId,
    payload: { id, status },
  }) as unknown as OrchestrationV2DomainEvent;

describe("the rules", () => {
  it("calls only a new need loud", () => {
    assert.isTrue(isLoudNews({ need: null }, { need: "Store the password" }));
    assert.isTrue(isLoudNews({ need: "Look at it" }, { need: "Store the password" }));
    assert.isFalse(isLoudNews({ need: "Look at it" }, { need: "Look at it" }));
    assert.isFalse(isLoudNews({ need: "Look at it" }, { need: null }));
    assert.isFalse(isLoudNews({ need: null }, {}));
  });

  it("leaves news and the end to the sender and the worker, and a working agent its place", () => {
    const base = { threadId: helper, isSender: false, workerThreadId: null, workerWorks: false };
    assert.isNull(incidentRefusal({ ...base, step: "take-on" }));
    for (const step of ["news", "end"] as const) {
      assert.strictEqual(incidentRefusal({ ...base, step }), "not-your-incident");
      assert.isNull(incidentRefusal({ ...base, step, isSender: true }));
      assert.isNull(incidentRefusal({ ...base, step, workerThreadId: helper }));
    }
    const taken = { ...base, workerThreadId: other, step: "take-on" } as const;
    assert.strictEqual(incidentRefusal({ ...taken, workerWorks: true }), "incident-taken");
    assert.isNull(incidentRefusal(taken));
  });
});

describe("an urgent alert", () => {
  it.effect(
    "is one incident while it is reported, and rings again only when the user is newly needed",
    () =>
      Effect.gen(function* () {
        const { service, send, incident, announced } = yield* setup;
        const post = yield* send();
        const opened = (yield* incident)!;
        assert.deepInclude(opened, { title: failed.title, summary: failed.body, need: null });
        const first = yield* announced;
        yield* service.dispatchChannel(
          {
            type: "channel.post-action",
            channelId: post.channelId,
            postId: post.id,
            action: { type: "acknowledge" },
          },
          user,
        );
        yield* announced;
        // Seen is not solved.
        assert.strictEqual((yield* incident)?.endedAt, null);
        assert.isNotNull((yield* incident)?.seenAt);

        yield* TestClock.adjust("11 hours");
        const quiet = yield* send({ body: "The second try failed too." });
        assert.strictEqual(quiet.id, post.id);
        assert.isNotNull(quiet.acknowledgedAt);
        const unchanged = yield* announced;
        assert.strictEqual(unchanged.updatedAt, first.updatedAt);
        assert.deepInclude(yield* incident, {
          id: opened.id,
          summary: "The second try failed too.",
          openedAt: opened.openedAt,
          loudAt: opened.loudAt,
        });

        yield* TestClock.adjust("1 minute");
        const loud = yield* send({ need: "Store the new password" });
        assert.isNull(loud.acknowledgedAt);
        const again = yield* announced;
        assert.isAbove(Date.parse(again.updatedAt), Date.parse(first.updatedAt));
        assert.strictEqual(again.need, "Store the new password");
        assert.isAbove(Date.parse((yield* incident)!.loudAt), Date.parse(opened.loudAt));
        assert.isNull((yield* incident)?.seenAt);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect(
    "is over when its sender says so, which counts for nobody else and for nothing open",
    () =>
      Effect.gen(function* () {
        const { service, send, incident } = yield* setup;
        const over = { dedupeKey: failed.dedupeKey, title: "acme-shop is deployed again" };
        assert.isNull(yield* service.resolveAlert(over, SCRIPT));
        assert.isUndefined(yield* incident);
        yield* send({ need: "Look at it" });
        assert.isNull(yield* service.resolveAlert(over, "mcp:session:someone-else"));
        assert.strictEqual((yield* incident)?.endedAt, null);
        const post = yield* service.resolveAlert(over, SCRIPT);
        assert.isNotNull(post?.acknowledgedAt);
        assert.deepInclude(yield* incident, { title: over.title, need: null });
        assert.isNotNull((yield* incident)?.endedAt);
        // Clients hear of it for a day, so what recovered overnight is still news.
        yield* TestClock.adjust("23 hours");
        assert.isDefined(yield* incident);
        yield* TestClock.adjust("61 minutes");
        assert.isUndefined(yield* incident);

        // The next failure is a new incident, and rings.
        const next = yield* send();
        assert.strictEqual((yield* incident)?.endedAt, null);
        assert.isNull(next.acknowledgedAt);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("takes one agent at a time, whose news leaves the sender's words alone", () =>
    Effect.gen(function* () {
      const { service, send, incident } = yield* setup;
      const { channelId, id: postId } = yield* send();
      const at = { channelId, postId };
      const refused = (effect: ReturnType<typeof service.updateIncident>) =>
        effect.pipe(
          Effect.flip,
          Effect.map(({ reason }) => reason),
        );
      assert.strictEqual(
        yield* refused(service.updateIncident({ ...at, body: "I looked" }, helper, everyoneWorks)),
        "not-your-incident",
      );
      yield* service.updateIncident({ ...at, takeOn: true }, helper, everyoneWorks);
      yield* service.updateIncident(
        { ...at, body: "Reading the logs.", need: "Store the new password" },
        helper,
        everyoneWorks,
      );
      assert.deepInclude(yield* incident, {
        workerThreadId: helper,
        summary: "Reading the logs.",
        need: "Store the new password",
      });
      const [post] = (yield* service.pageChannel({ channelId })).posts;
      assert.strictEqual(post?.body, failed.body);
      assert.strictEqual(post?.alert?.need, "Store the new password");

      const takeOver = { ...at, takeOn: true };
      assert.strictEqual(
        yield* refused(service.updateIncident(takeOver, other, everyoneWorks)),
        "incident-taken",
      );
      yield* service.updateIncident(takeOver, other, nobodyWorks);
      assert.strictEqual(
        yield* refused(service.updateIncident({ ...at, resolved: true }, helper, everyoneWorks)),
        "not-your-incident",
      );
      const ended = yield* service.updateIncident(
        { ...at, title: "Deployed again", resolved: true },
        other,
        everyoneWorks,
      );
      assert.isNotNull(ended.endedAt);
      assert.strictEqual(ended.title, "Deployed again");
      assert.strictEqual(
        yield* refused(service.updateIncident({ ...at, body: "More" }, other, everyoneWorks)),
        "incident-over",
      );
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("can always be closed by the user, and by nobody in the user's name", () =>
    Effect.gen(function* () {
      const { service, send, incident } = yield* setup;
      const { channelId, id: postId } = yield* send();
      const close = {
        type: "channel.post-action",
        channelId,
        postId,
        action: { type: "end-incident" },
      } as const;
      yield* service.dispatchChannel(close, { kind: "agent", id: helper }).pipe(Effect.flip);
      assert.isDefined(yield* incident);
      yield* service.dispatchChannel(close, user);
      assert.isUndefined(yield* incident);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("leaves an important one without a banner, until it becomes urgent", () =>
    Effect.gen(function* () {
      const { send, incident } = yield* setup;
      const important = yield* send({ importance: "important" });
      assert.isUndefined(yield* incident);
      const urgent = yield* send();
      assert.strictEqual(urgent.id, important.id);
      assert.isDefined(yield* incident);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});

describe("one failure after another", () => {
  it.effect("tells a client exactly once about a new failure and once about a new need", () =>
    Effect.gen(function* () {
      const { service, send, announced, act, say } = yield* setup;
      // A client pops up for an unread item whose time moved, unless it is a feed's report.
      let newest = "";
      const popsUp = announced.pipe(
        Effect.map(({ source, readAt, updatedAt }) => {
          const rings = source.kind !== "report" && readAt === null && updatedAt > newest;
          if (updatedAt > newest) newest = updatedAt;
          return rings;
        }),
      );
      const post = yield* send();
      assert.isTrue(yield* popsUp);
      const step = <E>(effect: Effect.Effect<unknown, E>) =>
        TestClock.adjust("1 minute").pipe(Effect.andThen(effect), Effect.andThen(popsUp));
      assert.isFalse(yield* step(send({ body: "The second try failed too." })));
      assert.isFalse(yield* step(say(post, { takeOn: true, body: "Reading the logs." })));
      assert.isTrue(yield* step(say(post, { need: "Store the new password" })));
      assert.isFalse(yield* step(say(post, { need: null, body: "Trying again." })));
      assert.isFalse(yield* step(act(post, "acknowledge")));
      assert.isFalse(
        yield* step(
          service.resolveAlert({ dedupeKey: failed.dedupeKey, title: "Deployed again" }, SCRIPT),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("tells about both of two failures in the same millisecond", () =>
    Effect.gen(function* () {
      const { service, send, announced, say } = yield* setup;
      const first = yield* send();
      const times = [(yield* announced).updatedAt];
      yield* send({ dedupeKey: "deploy:acme-blog" });
      times.push((yield* announced).updatedAt);
      yield* say(first, { takeOn: true, need: "Store the new password" });
      times.push((yield* announced).updatedAt);
      yield* service.incidentWorkerRan(helper, "a", "failed");
      times.push((yield* announced).updatedAt);
      yield* service.raise({
        severity: "critical",
        title: "Rotate the keys",
        source: { kind: "agent", threadId: helper },
        threadId: helper,
        projectId: null,
      });
      times.push((yield* announced).updatedAt);
      assert.deepEqual(times, [...new Set(times)].toSorted());
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("ends by itself after a week in which everybody left it alone", () =>
    Effect.gen(function* () {
      const { service, send, channel, act, say } = yield* setup;
      const open = channel("alerts").pipe(
        Effect.map(({ incidents }) => (incidents ?? []).map(({ postId }) => postId)),
      );
      const unseen = yield* send({ dedupeKey: "unseen" });
      const worked = yield* send({ dedupeKey: "worked" });
      const left = yield* send({ dedupeKey: "left" });
      yield* say(worked, { takeOn: true });
      yield* storeRun("run", "running", 1);
      yield* act(worked, "acknowledge");
      yield* act(left, "acknowledge");
      yield* TestClock.adjust("6 days");
      yield* service.checkIncidentWorkers();
      assert.lengthOf(yield* open, 3);
      yield* TestClock.adjust("25 hours");
      yield* service.checkIncidentWorkers();
      assert.sameMembers(yield* open, [unseen.id, worked.id]);
      // Any other alert does the same, so it needs no restart.
      yield* act(unseen, "acknowledge");
      const next = yield* send({ dedupeKey: "next" });
      assert.sameMembers(yield* open, [worked.id, next.id]);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("takes a report after half a silent day for a new failure once the user saw it", () =>
    Effect.gen(function* () {
      const { service, send, channel, act, say } = yield* setup;
      const incidents = channel("alerts").pipe(Effect.map(({ incidents }) => incidents ?? []));
      const first = yield* send();
      // Nobody has seen it, so it goes on calling as it is.
      yield* TestClock.adjust("13 hours");
      assert.strictEqual((yield* send()).id, first.id);
      yield* act(first, "acknowledge");
      yield* TestClock.adjust("13 hours");
      const second = yield* send();
      assert.notStrictEqual(second.id, first.id);
      assert.isNull(second.acknowledgedAt);
      // The old one leaves no green banner, because nobody said that it was over.
      const open = yield* incidents;
      assert.lengthOf(open, 1);
      assert.deepInclude(open[0], { postId: second.id, endedAt: null, seenAt: null });

      // An agent at work on it, or its news, keeps it one incident.
      yield* say(second, { takeOn: true });
      yield* act(second, "acknowledge");
      yield* storeRun("run", "running", 1);
      yield* TestClock.adjust("13 hours");
      assert.strictEqual((yield* send()).id, second.id);
      yield* storeRun("run", "completed", 1);
      yield* TestClock.adjust("13 hours");
      assert.notStrictEqual((yield* send()).id, second.id);
      assert.lengthOf((yield* service.pageChannel({ channelId: first.channelId })).posts, 3);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("gives a failure soon after the last one's end a post and an end of its own", () =>
    Effect.gen(function* () {
      const { service, send, channel, act } = yield* setup;
      const states = channel("alerts").pipe(
        Effect.map(({ incidents }) =>
          (incidents ?? []).map(({ postId, endedAt }) => [postId, endedAt === null]),
        ),
      );
      const over = { dedupeKey: failed.dedupeKey, title: "acme-shop is deployed again" };
      const first = yield* send();
      yield* TestClock.adjust("1 minute");
      yield* service.resolveAlert(over, SCRIPT);
      yield* TestClock.adjust("1 minute");
      const second = yield* send();
      assert.notStrictEqual(second.id, first.id);
      assert.deepEqual(yield* states, [
        [second.id, true],
        [first.id, false],
      ]);
      yield* act(second, "end-incident");
      assert.deepEqual(yield* states, [[first.id, false]]);
      const third = yield* send();
      assert.notInclude([first.id, second.id], third.id);
      assert.isNull(third.acknowledgedAt);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});

describe("the agent on an incident", () => {
  it.effect("calls the user once when its turn fails, and takes that back when it goes on", () =>
    Effect.gen(function* () {
      const { service, send, incident, announced } = yield* setup;
      const { channelId, id: postId } = yield* send();
      const first = yield* announced;
      yield* service.updateIncident({ channelId, postId, takeOn: true }, helper, everyoneWorks);
      assert.strictEqual((yield* announced).updatedAt, first.updatedAt);

      yield* TestClock.adjust("1 minute");
      const runs = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      yield* followIncidentWorkers(streams(Stream.fromQueue(runs))).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      const run = (...turn: Parameters<typeof ran>) => Queue.offer(runs, ran(...turn));
      // Somebody else's failure, a stop by the user and a normal end say nothing.
      yield* run("x", "failed", other);
      yield* run("a", "interrupted");
      yield* run("a", "completed");
      yield* run("b", "failed");
      const rang = yield* announced;
      assert.isAbove(Date.parse(rang.updatedAt), Date.parse(first.updatedAt));
      assert.strictEqual(rang.need, WORKER_FAILED_NEED);
      assert.strictEqual((yield* incident)?.loudAt, rang.updatedAt);
      // The same failed turn is stored again, and then the agent goes on.
      yield* TestClock.adjust("1 minute");
      yield* run("b", "failed");
      yield* run("c", "running");
      const quiet = yield* announced;
      assert.strictEqual(quiet.updatedAt, rang.updatedAt);
      assert.isUndefined(quiet.need);
      assert.isNull((yield* incident)?.need);
      // What it had asked the user for stays asked when it fails.
      const need = "Store the new password";
      yield* service.updateIncident({ channelId, postId, need }, helper, everyoneWorks);
      yield* announced;
      yield* run("d", "failed");
      assert.strictEqual((yield* announced).need, need);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});

describe("following the agents", () => {
  it.effect("calls once for a turn that failed while nobody followed, also after a restart", () =>
    Effect.gen(function* () {
      const { service, send, incident, announced, say } = yield* setup;
      const post = yield* send();
      yield* say(post, { takeOn: true });
      const opened = (yield* incident)!;
      yield* announced;
      yield* announced;
      yield* storeRun("a", "completed", 1);
      yield* storeRun("b", "failed", 2);
      yield* storeRun("c", "queued", 3);
      yield* TestClock.adjust("1 minute");
      yield* followIncidentWorkers(streams(Stream.empty));
      const rang = yield* announced;
      assert.strictEqual(rang.need, WORKER_FAILED_NEED);
      assert.isAbove(Date.parse((yield* incident)!.loudAt), Date.parse(opened.loudAt));
      assert.isNull((yield* incident)?.needBy);
      yield* TestClock.adjust("1 minute");
      yield* followIncidentWorkers(streams(Stream.empty));
      yield* service.incidentWorkerRan(helper, "b", "failed");
      assert.strictEqual((yield* incident)?.loudAt, rang.updatedAt);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("goes on after the stream of turns broke, and looks at what it missed", () =>
    Effect.gen(function* () {
      const { send, incident, announced, say } = yield* setup;
      yield* say(yield* send(), { takeOn: true });
      yield* announced;
      yield* announced;
      let tries = 0;
      const broken = new OrchestratorDomainEventStreamError({ cause: "broken" });
      yield* followIncidentWorkers({
        ...streams(Stream.never),
        latestDomainEventSequence: Effect.suspend(() =>
          tries++ === 0 ? Effect.fail(broken) : Effect.succeed(0),
        ),
      }).pipe(Effect.forkScoped({ startImmediately: true }));
      yield* storeRun("a", "failed", 1);
      assert.isNull((yield* incident)?.need);
      yield* TestClock.adjust("30 seconds");
      assert.strictEqual((yield* announced).need, WORKER_FAILED_NEED);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("misses no turn that ends between the check at the start and the events", () =>
    Effect.gen(function* () {
      const { service, send, incident, say } = yield* setup;
      yield* say(yield* send(), { takeOn: true });
      // Everything after the position it starts from comes, so it must take that before it checks.
      const stored: Array<OrchestrationV2DomainEvent> = [];
      const checked = {
        ...service,
        checkIncidentWorkers: () =>
          service
            .checkIncidentWorkers()
            .pipe(Effect.andThen(Effect.sync(() => void stored.push(ran("a", "failed"))))),
      };
      yield* followIncidentWorkers({
        latestDomainEventSequence: Effect.sync(() => stored.length),
        streamDomainEventsFrom: ({ afterSequence }) =>
          streams(
            Stream.suspend(() => Stream.fromIterable(stored.slice(afterSequence))),
          ).streamDomainEventsFrom(),
      }).pipe(Effect.provideService(Service.NotificationService, checked));
      assert.strictEqual((yield* incident)?.need, WORKER_FAILED_NEED);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("keeps an open incident in a muted channel, without the bell", () =>
    Effect.gen(function* () {
      const { service, channel, send, incident } = yield* setup;
      const { channelId } = yield* send();
      const bell = Effect.gen(function* () {
        const events = yield* Queue.unbounded<NotificationStreamEvent>();
        yield* Stream.runForEach(service.subscribe(), (event) => Queue.offer(events, event)).pipe(
          Effect.forkScoped({ startImmediately: true }),
        );
        return (yield* Queue.take(events)).unreadCount;
      });
      assert.strictEqual(yield* bell, 1);
      const open = yield* incident;
      assert.strictEqual(open?.endedAt, null);

      yield* service.dispatchChannel(
        { type: "channel.mute", channelId, forMinutes: "forever" },
        user,
      );
      assert.deepStrictEqual(yield* incident, open);
      assert.strictEqual((yield* channel("alerts")).settings.unreadDot, "muted");
      assert.strictEqual(yield* bell, 0);
      yield* service.dispatchChannel({ type: "channel.mute", channelId, forMinutes: null }, user);
      assert.strictEqual(yield* bell, 1);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("finds the incidents of a thread by an index, because every turn asks", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const plan = yield* sql<{ detail: string }>`EXPLAIN QUERY PLAN SELECT * FROM incidents
        WHERE worker_thread_id = ${helper} AND ended_at IS NULL`;
      assert.include(plan[0]?.detail, "idx_incidents_worker");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("keeps news quiet once the hour of the feed is used up", () =>
    Effect.gen(function* () {
      const { service, send, incident, say } = yield* setup;
      const post = yield* send();
      yield* say(post, { takeOn: true });
      for (let repeat = 1; repeat < Service.ALERTS_POSTS_PER_HOUR - 1; repeat++) yield* send();
      yield* TestClock.adjust("1 minute");
      yield* say(post, { need: "Store the new password" });
      const { loudAt } = (yield* incident)!;
      assert.isAbove(Date.parse(loudAt), Date.parse(post.createdAt));
      yield* TestClock.adjust("1 minute");
      yield* say(post, { need: "Store the other password" });
      assert.deepInclude(yield* incident, { need: "Store the other password", loudAt });
      yield* say(post, { need: null });
      yield* service.incidentWorkerRan(helper, "a", "failed");
      assert.deepInclude(yield* incident, { need: WORKER_FAILED_NEED, loudAt });
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});

describe("what others write", () => {
  it.effect("names for the text, the need and the end whoever really said it", () =>
    Effect.gen(function* () {
      const { service, send, incident, say } = yield* setup;
      const program = { kind: "program", name: "deploy script" } as const;
      const agent = { kind: "agent", threadId: helper } as const;
      const post = yield* send({ need: "Look at the logs" });
      assert.deepInclude(yield* incident, { saidBy: program, needBy: program, endedBy: null });
      yield* say(post, { takeOn: true, need: "Store the new password" });
      assert.deepInclude(yield* incident, { saidBy: program, needBy: agent });
      yield* say(post, { body: "Reading the logs." });
      yield* send({ body: "The second try failed too." });
      assert.deepInclude(yield* incident, { saidBy: program, needBy: agent });
      yield* say(post, { body: "Trying again.", need: null });
      assert.deepInclude(yield* incident, { saidBy: agent, needBy: null });
      yield* service.resolveAlert({ dedupeKey: failed.dedupeKey, title: "Over" }, SCRIPT);
      assert.deepInclude(yield* incident, { title: "Over", saidBy: program, endedBy: program });

      yield* TestClock.adjust("1 minute");
      const next = yield* send();
      yield* say(next, { takeOn: true });
      yield* TestClock.adjust("1 minute");
      yield* say(next, { resolved: true });
      assert.deepInclude(yield* incident, { saidBy: program, endedBy: agent });
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("is one plain, short line under its author's name", () =>
    Effect.gen(function* () {
      const { service, incident } = yield* setup;
      const post = (author: { kind: "system"; id: string }, origin: "here" | "outside") =>
        service.postChannel(
          {
            ...failed,
            body: `Line one\n\u202e${"and so on ".repeat(200)}`,
            dedupeKey: `${author.id}:${origin}`,
          },
          author,
          { sourceIdentity: `mcp:${author.id}:${origin}`, origin },
        );
      yield* post({ kind: "system", id: "deploy-bot" }, "outside");
      const shown = (yield* incident)!;
      assert.deepEqual(shown.saidBy, { kind: "program", name: "deploy-bot" });
      assert.match(shown.summary, /^Line one and so on .*…$/);
      assert.isAtMost(shown.summary.length, 600);
      yield* TestClock.adjust("1 minute");
      yield* post({ kind: "system", id: "Weavewing" }, "outside");
      assert.deepEqual((yield* incident)?.saidBy, { kind: "program", name: "Unknown sender" });
      yield* TestClock.adjust("1 minute");
      yield* post({ kind: "system", id: "weave thread cli" }, "here");
      assert.deepEqual((yield* incident)?.saidBy, { kind: "program", name: null });
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("opens at most ten incidents for one sender, and still arrives as an alert", () =>
    Effect.gen(function* () {
      const { service, channel, send } = yield* setup;
      for (let index = 0; index < 12; index++) yield* send({ dedupeKey: `key ${index}` });
      const open = channel("alerts").pipe(Effect.map(({ incidents }) => incidents?.length));
      assert.strictEqual(yield* open, MAX_OPEN_INCIDENTS_PER_SENDER);
      assert.strictEqual((yield* channel("alerts")).unacknowledgedAlerts?.urgent, 12);
      yield* service.postChannel(failed, script, { sourceIdentity: "mcp:another" });
      assert.strictEqual(yield* open, MAX_OPEN_INCIDENTS_PER_SENDER + 1);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("counts only what the user has not seen, and sends that first", () =>
    Effect.gen(function* () {
      const { service, channel, send, act } = yield* setup;
      const seen: Array<number> = [];
      for (let index = 0; index < 23; index++) {
        // The feed takes 20 posts an hour.
        if (index % 15 === 0) yield* TestClock.adjust("61 minutes");
        const post = yield* send({ dedupeKey: `key ${index}` });
        if (index >= 5) yield* act(post, "acknowledge").pipe(Effect.as(seen.push(post.id)));
      }
      const { id: channelId, incidents, incidentsLeftOut } = yield* channel("alerts");
      // The posts of those left out say so themselves, so the user can close them there.
      const { posts } = yield* service.pageChannel({ channelId });
      assert.strictEqual(posts.filter(({ incidentOpen }) => incidentOpen).length, 23);
      yield* act(posts.at(-1)!, "end-incident");
      const [closed] = (yield* service.pageChannel({ channelId, postId: posts.at(-1)!.id })).posts;
      assert.isUndefined(closed?.incidentOpen);
      assert.lengthOf(incidents!, 20);
      assert.strictEqual(incidentsLeftOut, 3);
      assert.deepEqual(
        incidents!.slice(0, 6).map(({ seenAt }) => seenAt === null),
        [true, true, true, true, true, false],
      );
      assert.notIncludeMembers(
        incidents!.slice(0, 5).map(({ postId }) => postId),
        seen,
      );
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});

describe("a pop-up's title", () => {
  it.effect("names a program, but not this machine's own command line", () =>
    Effect.gen(function* () {
      const { service, announced } = yield* setup;
      const title = (id: string, origin: "here" | "outside") =>
        service
          .postChannel(
            { ...failed, dedupeKey: `${id} ${origin}` },
            { kind: "system", id },
            { sourceIdentity: `mcp:${id}:${origin}`, origin },
          )
          .pipe(
            Effect.andThen(announced),
            Effect.map((item) => item.title),
          );
      assert.strictEqual(yield* title("weave thread cli", "here"), failed.title);
      assert.strictEqual(yield* title("deploy-bot", "outside"), `deploy-bot: ${failed.title}`);
      // A program from outside cannot pass for it by taking its name.
      assert.strictEqual(
        yield* title("weave thread cli", "outside"),
        `weave thread cli: ${failed.title}`,
      );
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});

describe("another feed", () => {
  it.effect("keeps the post of an open incident past its history, and folds no new failure", () =>
    Effect.gen(function* () {
      const { service, channel, act } = yield* setup;
      const banner = { size: "compact", color: "neutral", priority: "normal" } as const;
      const { settings } = yield* channel("alerts");
      yield* service.dispatchChannel(
        {
          type: "channel.create",
          name: "Builds",
          settings: { ...settings, mustAcknowledge: false, historyDays: 1, banner },
        },
        user,
      );
      const post = (more: object = {}) =>
        service.postChannel(
          { name: "Builds", title: "Build failed", outcome: "fail", ...more },
          script,
        );
      const link = "https://ci.example.com/acme-shop";
      const first = yield* post({ link });
      yield* TestClock.adjust("3 days");
      yield* post({ title: "Something else", outcome: "none" });
      const kept = (yield* service.pageChannel({ channelId: first.channelId })).posts;
      assert.include(
        kept.map(({ id }) => id),
        first.id,
      );
      yield* act(first, "end-incident");
      assert.isUndefined((yield* channel("builds")).incidents);

      const forgotten = yield* post({ link });
      yield* act(forgotten, "acknowledge");
      yield* TestClock.adjust("13 hours");
      const second = yield* post({ link });
      assert.notStrictEqual(second.id, forgotten.id);
      yield* act(second, "end-incident");
      const third = yield* post({ link });
      assert.notStrictEqual(third.id, second.id);
      // Even without its post the incident is there to be closed.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DELETE FROM notifications WHERE channel_sequence = ${third.id}
        AND channel_id = ${third.channelId}`;
      assert.lengthOf((yield* channel("builds")).incidents!, 1);
      yield* act(third, "end-incident");
      assert.isUndefined((yield* channel("builds")).incidents);
      assert.strictEqual(
        (yield* act(third, "end-incident").pipe(Effect.flip)).reason,
        "incident-over",
      );
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect(
    "shows an incident only with a banner of its own, from a failure to the next success",
    () =>
      Effect.gen(function* () {
        const { service, channel } = yield* setup;
        const link = "https://ci.example.com/acme-shop";
        const report = (outcome: "fail" | "ok", title: string) =>
          service.postChannel({ name: "Builds", title, outcome, link }, script, {
            sourceIdentity: SCRIPT,
          });
        yield* report("fail", "Build 1 failed");
        const { id: channelId, settings } = yield* channel("builds");
        assert.deepEqual(settings.banner, { size: "off", color: "neutral", priority: "normal" });
        assert.isUndefined((yield* channel("builds")).incidents);

        const banner = { size: "compact", color: "neutral", priority: "normal" } as const;
        yield* service.dispatchChannel(
          { type: "channel.set-settings", channelId, settings: { ...settings, banner } },
          user,
        );
        // An app that does not know banners saves the settings without one.
        const { banner: _unknown, ...older } = settings;
        yield* service.dispatchChannel(
          { type: "channel.set-settings", channelId, settings: older },
          user,
        );
        assert.deepEqual((yield* channel("builds")).settings.banner, banner);

        yield* report("fail", "Build 2 failed");
        yield* report("fail", "Build 3 failed");
        const { incidents } = yield* channel("builds");
        assert.lengthOf(incidents!, 1);
        assert.deepInclude(incidents![0], { title: "Build 3 failed", endedAt: null });
        yield* report("ok", "Build 4 passed");
        assert.isNotNull((yield* channel("builds")).incidents![0]!.endedAt);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("takes no incident from an outside poster's grant", () =>
    Effect.gen(function* () {
      const { service, channel } = yield* setup;
      yield* service.dispatchChannel(
        {
          type: "channel.create",
          name: "Builds",
          settings: {
            ...(yield* channel("alerts")).settings,
            banner: { size: "large", color: "red", priority: "high" },
          },
        },
        user,
      );
      yield* service.postChannel(
        { name: "Builds", title: "Build failed", outcome: "fail", need: "Pay me" },
        script,
        { feedGrant: { key: "grant", channels: ["builds"] } },
      );
      assert.isUndefined((yield* channel("builds")).incidents);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});

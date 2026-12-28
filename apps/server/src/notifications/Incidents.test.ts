import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  type Channel,
  type NotificationStreamEvent,
  type OrchestrationV2DomainEvent,
  ThreadId,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Sqlite from "../persistence/Sqlite.ts";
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
  return { service, channel, send, incident, announced };
});

describe("the rules", () => {
  it("calls only a new need loud", () => {
    assert.isTrue(isLoudNews({ need: null }, { need: "Store the password" }));
    assert.isTrue(isLoudNews({ need: "Look at it" }, { need: "Store the password" }));
    assert.isFalse(isLoudNews({ need: "Look at it" }, { need: "Look at it" }));
    assert.isFalse(isLoudNews({ need: "Look at it" }, { need: null }));
    assert.isFalse(isLoudNews({ need: null }, { title: "Failed again" }));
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
  it.effect("is one incident for days, and rings again only when the user is newly needed", () =>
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

      yield* TestClock.adjust("3 days");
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
      yield* followIncidentWorkers(Stream.fromQueue(runs)).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      const run = (id: string, status: string, threadId = helper) =>
        Queue.offer(runs, {
          type: "run.updated",
          threadId,
          payload: { id, status },
        } as unknown as OrchestrationV2DomainEvent);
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

describe("what others write", () => {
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
});

describe("another feed", () => {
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

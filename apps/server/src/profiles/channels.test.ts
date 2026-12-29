import { assert, it } from "@effect/vitest";
import { ChannelId, type ChannelProfiles, type ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as Notifications from "../notifications/NotificationService.ts";
import { ALERTS_ID } from "./channels.ts";
import { as, layer, personal, projectId, setUp, start, work } from "./profiles.testkit.ts";

const reasonOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, {
    onSuccess: () => "done",
    onFailure: (error) => ("reason" in error ? String(error.reason) : error._tag),
  });

const world = Effect.gen(function* () {
  yield* setUp;
  const service = yield* Notifications.NotificationService;
  const office = yield* start("office", { title: "Release desk" });
  const mine = yield* start("mine-id", { title: "Budget tracker", homeProfileId: personal });
  const post = (threadId: ThreadId, name: string, title: string, rest: object = {}) =>
    service
      .postChannel(
        { name, title, body: `About ${title}`, ...rest },
        { kind: "agent", id: threadId },
        { origin: { runtimeMode: "full-access", interactionMode: "default" } },
      )
      .pipe(as({ thread: threadId }));
  const share = (channelId: string, belongsTo: ChannelProfiles) =>
    service.dispatchChannel(
      { type: "channel.set-profiles", channelId: ChannelId.make(channelId), belongsTo },
      { kind: "user", id: "user" },
    );
  const names = Effect.map(service.listChannels(false), (all) => all.map(({ name }) => name));
  return { service, office, mine, post, share, names };
});

it.effect("keeps the agents of a profile to its channels, and shows the user every one", () =>
  Effect.gen(function* () {
    const { service, office, mine, post, names } = yield* world;
    const budget = yield* post(mine, "budget", "Rent");
    const builds = yield* post(office, "builds", "Green");

    assert.deepEqual(yield* names, ["Alerts", "budget", "builds"]);
    assert.deepEqual(yield* names.pipe(as({ thread: mine })), ["Alerts", "budget"]);
    assert.deepEqual(yield* names.pipe(as({ thread: office })), ["Alerts", "builds"]);
    // A program from outside counts as the first profile.
    assert.deepEqual(yield* names.pipe(as({ postingIdentity: "someone" })), ["Alerts", "builds"]);

    const read = (name: string) => reasonOf(service.pageChannelByName(name, {}));
    assert.equal(yield* read("budget").pipe(as({ thread: mine })), "done");
    assert.equal(yield* read("budget").pipe(as({ thread: office })), "channel-not-found");
    assert.equal(yield* read("nothing").pipe(as({ thread: office })), "channel-not-found");
    const byId = reasonOf(service.pageChannel({ channelId: budget.channelId }));
    assert.equal(yield* byId.pipe(as({ thread: mine })), "done");
    assert.equal(yield* byId.pipe(as({ thread: office })), "channel-not-found");
    // The name stays taken, and nothing says by whom.
    assert.equal(yield* reasonOf(post(office, "budget", "Sneaky")), "channel-name-unavailable");
    const answer = (thread: ThreadId) =>
      reasonOf(
        service
          .answerPost(
            { channelId: budget.channelId, postId: budget.id, body: "Hi", origin: "here" },
            thread,
          )
          .pipe(as({ thread })),
      );
    assert.equal(yield* answer(office), "channel-not-found");
    assert.equal(yield* answer(mine), "done");
    const page = yield* service.pageChannel({ channelId: budget.channelId });
    assert.deepEqual(
      page.posts.map(({ title, replies, authorProfileId }) => [
        title,
        replies?.length,
        authorProfileId,
      ]),
      [["Rent", 1, personal]],
    );
    assert.isUndefined(builds.authorProfileId);
    const [, stored, plain] = yield* service.listChannels();
    assert.deepEqual(stored!.belongsTo, { kind: "profiles", ids: [personal] });
    assert.isUndefined(plain!.belongsTo);
  }).pipe(Effect.provide(layer)),
);

it.effect("sends the user's clients every channel when an agent changes one", () =>
  Effect.gen(function* () {
    const { service, office, mine, post } = yield* world;
    yield* post(mine, "budget", "Rent");
    const lists = yield* service
      .subscribeChannels()
      .pipe(Stream.take(2), Stream.runCollect, Effect.forkScoped({ startImmediately: true }));
    yield* post(office, "builds", "Green");
    const [, changed] = yield* Fiber.join(lists);
    assert.deepEqual(
      changed!.map(({ name }) => name),
      ["Alerts", "budget", "builds"],
    );
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("shares a channel with other profiles, whose agents read its posts as text only", () =>
  Effect.gen(function* () {
    const { service, office, mine, post, share, names } = yield* world;
    const { channelId } = yield* post(mine, "shared", "Rent", {
      link: "https://example.com/private",
      linkLabel: "Sheet",
    });
    for (const belongsTo of [
      { kind: "profiles", ids: [work, personal] },
      { kind: "all" },
    ] as const) {
      yield* share(channelId, belongsTo);
      assert.include(yield* names.pipe(as({ thread: office })), "shared");
      assert.include(yield* names.pipe(as({ thread: mine })), "shared");
    }
    const answered = yield* service
      .answerPost({ channelId, postId: 1, body: "Paid", origin: "here" }, office)
      .pipe(as({ thread: office }));
    assert.deepEqual(answered.author, { kind: "agent", id: `Budget tracker · ${personal}` });

    const read = (thread: ThreadId) =>
      Effect.map(service.pageChannelByName("shared", {}), ({ posts }) => posts[0]!).pipe(
        as({ thread }),
      );
    const there = yield* read(office);
    assert.equal(there.title, "Rent");
    assert.notInclude(JSON.stringify(there), mine);
    assert.isUndefined(there.link);
    assert.isUndefined(there.linkLabel);
    assert.deepEqual(there.replies?.[0]?.author, { kind: "agent", id: office });
    const here = yield* read(mine);
    assert.deepEqual(here.author, { kind: "agent", id: mine });
    assert.equal(here.link, "https://example.com/private");
    assert.deepEqual(here.replies?.[0]?.author, { kind: "agent", id: `Release desk · ${work}` });

    // The user takes it back, and a profile that does not exist is refused.
    yield* share(channelId, { kind: "profiles", ids: [personal] });
    assert.notInclude(yield* names.pipe(as({ thread: office })), "shared");
    assert.equal(
      yield* reasonOf(share(channelId, { kind: "profiles", ids: ["gone" as never] })),
      "invalid-input",
    );
    assert.include(yield* names.pipe(as({ thread: mine })), "shared");
    assert.equal(yield* reasonOf(share(ALERTS_ID, { kind: "all" })), "invalid-input");
  }).pipe(Effect.provide(layer)),
);

it.effect("lets every agent raise an alert and read those of its own profile", () =>
  Effect.gen(function* () {
    const { service, office, mine } = yield* world;
    const raise = (threadId: ThreadId, title: string) =>
      service.raise({
        severity: "warning",
        title,
        source: { kind: "agent", threadId, origin: "here" },
        threadId,
        projectId,
      } as never);
    yield* raise(office, "Build broke").pipe(as({ thread: office }));
    yield* raise(mine, "Rent is due").pipe(as({ thread: mine }));
    // The server raises this one itself, about a private thread.
    yield* raise(mine, "Thread is stuck");
    const titles = Effect.map(service.pageChannelByName("alerts", {}), ({ posts }) =>
      posts.map(({ title }) => title).toSorted(),
    );
    assert.deepEqual(yield* titles, ["Build broke", "Rent is due", "Thread is stuck"]);
    assert.deepEqual(yield* titles.pipe(as({ thread: office })), ["Build broke"]);
    assert.deepEqual(yield* titles.pipe(as({ thread: mine })), ["Rent is due", "Thread is stuck"]);
    const [alerts] = yield* service.listChannels(false).pipe(as({ thread: office }));
    assert.equal(alerts!.unacknowledgedCount, 1);
  }).pipe(Effect.provide(layer)),
);

it.effect("tells a new turn only the notes on channels its thread reads", () =>
  Effect.gen(function* () {
    const { service, office, mine, post } = yield* world;
    const sql = yield* SqlClient.SqlClient;
    yield* post(mine, "budget", "Rent");
    yield* post(office, "builds", "Green");
    yield* sql`UPDATE channels SET guidance = 'Note on ' || slug`;
    const notes = (threadId: ThreadId) =>
      Effect.map(service.channelGuidance(threadId), (all) =>
        all.map(({ slug }) => slug).toSorted(),
      );
    assert.deepEqual(yield* notes(office), ["alerts", "builds"]);
    // Whoever causes the turn makes no difference.
    assert.deepEqual(yield* notes(mine).pipe(as({ thread: office })), ["alerts", "budget"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("posts what happened in a profile only to channels that belong to it", () =>
  Effect.gen(function* () {
    const { service, office, mine, post, share } = yield* world;
    const sql = yield* SqlClient.SqlClient;
    const { channelId } = yield* post(mine, "private goals", "First");
    yield* post(office, "office goals", "First");
    yield* sql`UPDATE channels SET subscriptions_json = '[{"event":"goal-finished"}]'
      WHERE id <> ${ALERTS_ID}`;
    const finished = (threadId: ThreadId, title: string) =>
      service.postEvent({
        kind: "goal-finished",
        subject: title,
        title,
        threadId,
        projectId,
        groupId: null,
        groupIds: [],
      } as never);
    const titles = (name: string) =>
      Effect.map(service.pageChannelByName(name, {}), ({ posts }) =>
        posts.map(({ title }) => title),
      );
    yield* finished(mine, "Saved enough");
    // Progress belongs to the first profile, whose first finished goal creates it.
    assert.notInclude(
      (yield* service.listChannels()).map(({ slug }) => slug),
      "progress",
    );
    yield* finished(office, "Shipped");
    assert.deepEqual(yield* titles("private goals"), ["Saved enough", "First"]);
    assert.deepEqual(yield* titles("office goals"), ["Shipped", "First"]);
    assert.deepEqual(yield* titles("progress"), ["Shipped"]);
    yield* share(channelId, { kind: "all" });
    yield* finished(office, "Shipped again");
    const [latest] = (yield* service
      .pageChannelByName("private goals", {})
      .pipe(as({ thread: mine }))).posts;
    assert.equal(latest!.title, "Shipped again");
    assert.isUndefined(latest!.event, "it leads nowhere for another profile");
  }).pipe(Effect.provide(layer)),
);

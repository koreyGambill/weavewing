import { assert, it } from "@effect/vitest";
import { ProfileId, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { actingFor, theServer, theUser } from "./callerHome.ts";
import { type DeclaredReads, makeReads } from "./declaredReads.ts";

const personal = ProfileId.make("personal");
const [office, mine] = [ThreadId.make("office"), ThreadId.make("mine")];
const world = (profiles = true) => {
  const homesRead: Array<ThreadId> = [];
  const reads = makeReads<string>({
    getHome: (threadId) =>
      Effect.sync(() => {
        homesRead.push(threadId);
        return threadId === mine ? { homeProfileId: personal } : {};
      }),
    hasProfiles: Effect.succeed(profiles),
    elsewhere: (home) => Effect.succeed(new Set(home === personal ? [office] : [mine])),
    notFound: (threadId) => `no ${threadId}`,
  });
  return { homesRead, reads };
};

it.effect("answers for a thread behind the wall as for one that does not exist", () =>
  Effect.gen(function* () {
    const { reads } = world();
    const title = reads.ofThread((threadId: ThreadId) => Effect.succeed(`About ${threadId}`));
    const shell = reads.ofThread(
      (input: { readonly threadId: ThreadId }) => Effect.succeed<string | null>(input.threadId),
      null,
    );
    assert.equal(yield* title(office).pipe(actingFor({ threadId: office })), "About office");
    assert.equal(
      yield* Effect.flip(
        title(mine).pipe(actingFor({ threadId: office })) as Effect.Effect<string, string>,
      ),
      "no mine",
    );
    assert.isNull(yield* shell({ threadId: mine }).pipe(actingFor({ homeProfileId: undefined })));
    for (const actor of [theUser, theServer("a reason")])
      assert.equal(yield* title(mine).pipe(actingFor(actor)), "About mine");
  }),
);

it.effect("leaves threads of another profile out of a list", () =>
  Effect.gen(function* () {
    const { reads } = world();
    const list = reads.ofThreads(
      () => Effect.succeed([office, mine]),
      (all, isKnown) => all.filter(isKnown),
    );
    assert.deepEqual(yield* list().pipe(actingFor({ threadId: mine })), [mine]);
    assert.deepEqual(yield* list().pipe(actingFor(theUser)), [office, mine]);
  }),
);

it.effect("gives an agent's work a list of everybody only for a stated reason", () =>
  Effect.gen(function* () {
    const { reads } = world();
    const count = reads.forServer(() => Effect.succeed(2));
    const refused = yield* Effect.exit(count().pipe(actingFor({ threadId: mine })));
    assert.equal(refused._tag, "Failure");
    assert.equal(yield* count().pipe(actingFor(theServer("counts"))), 2);
  }),
);

it.effect("reads no home for an agent's own thread, nor while there is one profile", () =>
  Effect.gen(function* () {
    for (const [profiles, about] of [
      [true, mine],
      [false, office],
    ] as const) {
      const { homesRead, reads } = world(profiles);
      yield* reads
        .ofThread((threadId: ThreadId) => Effect.succeed(threadId))(about)
        .pipe(actingFor({ threadId: mine }));
      assert.deepEqual(homesRead, []);
    }
  }),
);

it.effect("lets no agent's work through a read that names no thread", () =>
  Effect.gen(function* () {
    const { reads } = world();
    const read = (input: { readonly threadId?: ThreadId }) => Effect.succeed(input.threadId);
    // @ts-expect-error -- its input may leave the thread out.
    const nameless = reads.ofThread(read) as typeof read;
    // @ts-expect-error -- a stream has to name one too.
    reads.ofThread((title: string) => Stream.succeed(title));
    const asked = yield* Effect.exit(nameless({}).pipe(actingFor({ threadId: office })));
    assert.equal(asked._tag, "Failure");
    assert.isUndefined(yield* nameless({}).pipe(actingFor(theUser)));
  }),
);

it.effect("walls every method of a store that does not say otherwise", () =>
  Effect.gen(function* () {
    const { reads } = world();
    const echo = (threadId: ThreadId): Effect.Effect<string, string> => Effect.succeed(threadId);
    const store = {
      title: echo,
      owes: echo as (threadId: ThreadId) => Effect.Effect<string>,
      follow: (threadId: ThreadId): Stream.Stream<string, string> => Stream.succeed(threadId),
      count: Effect.succeed(2),
      search: (_query: string) => Effect.succeed("own"),
    };
    const said = {
      absent: { owes: "nothing" },
      forServer: ["count"],
      checksItself: { "in the query": ["search"] },
    } as const;
    const { title, owes, follow, count, search } = reads.declareStore(store, said);
    const asOffice = actingFor({ threadId: office });
    assert.equal(yield* title(office).pipe(asOffice), "office");
    assert.equal(yield* Effect.flip(title(mine).pipe(asOffice)), "no mine");
    assert.equal(yield* owes(mine).pipe(asOffice), "nothing");
    assert.equal(yield* Effect.flip(Stream.runCollect(follow(mine)).pipe(asOffice)), "no mine");
    assert.equal((yield* Effect.exit(count.pipe(asOffice)))._tag, "Failure");
    assert.equal(yield* count.pipe(actingFor(theUser)), 2);
    assert.equal(yield* search("any").pipe(asOffice), "own");
    // @ts-expect-error -- `search` names no thread and says nothing.
    reads.declareStore(store, { absent: said.absent, forServer: said.forServer });
    // @ts-expect-error -- `owes` cannot fail, so it has to say what it answers.
    reads.declareStore(store, { forServer: ["count"], checksItself: said.checksItself });
  }),
);

it("takes no store with a read that says nothing", () => {
  const { reads } = world();
  type Store = { readonly title: (threadId: ThreadId) => Effect.Effect<string, string> };
  const title: Store["title"] = (threadId) => Effect.succeed(threadId);
  const store = { title: reads.ofThread(title) } satisfies DeclaredReads<Store>;
  // @ts-expect-error -- `title` does not say whose words it holds.
  const silent = { title } satisfies DeclaredReads<Store>;
  assert.deepEqual(Object.keys(silent), Object.keys(store));
});

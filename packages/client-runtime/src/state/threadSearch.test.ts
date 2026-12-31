import {
  EnvironmentId,
  ProfileId,
  ProjectId,
  ThreadId,
  type OrchestrationSearchThreadsResult,
  type OrchestrationV2SearchThreadsInput,
  type OrchestrationV2ThreadShell,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import {
  claimThreadOpen,
  nextShownOrder,
  createThreadSearchResultsAtomFamily,
  makeThreadSearchKey,
  threadSearchMatchKey,
  threadSearchSubject,
  visibleThreadSearch,
} from "./threadSearch.ts";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");

it("creates keys without array methods unavailable in Hermes", () => {
  const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, "toSorted");
  Reflect.deleteProperty(Array.prototype, "toSorted");

  try {
    expect(makeThreadSearchKey([envB, envA], "needle")).toBe('[["env-a","env-b"],"needle"]');
  } finally {
    if (descriptor !== undefined) {
      Reflect.defineProperty(Array.prototype, "toSorted", descriptor);
    }
  }
});

it("encodes scoped thread keys without delimiter collisions", () => {
  const first = threadSearchMatchKey({
    environmentId: EnvironmentId.make("env\u0000thread"),
    threadId: ThreadId.make("id"),
  });
  const second = threadSearchMatchKey({
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("thread\u0000id"),
  });

  expect(first).not.toBe(second);
});

it("ignores invalid search keys", () => {
  let searchCount = 0;
  const searchAtom = createThreadSearchResultsAtomFamily<Error>({
    getSearchAtom: () => {
      searchCount += 1;
      return Atom.make(AsyncResult.success({ matches: [] }));
    },
    labelPrefix: "test:thread-search",
  }).results;
  const registry = AtomRegistry.make();

  try {
    const state = registry.get(searchAtom(makeThreadSearchKey([envA], "a".repeat(201))));
    const malformedState = registry.get(searchAtom("not json{{"));

    expect(state).toEqual({ matches: [], isLoading: false, failed: false, rows: [] });
    expect(malformedState).toEqual({ matches: [], isLoading: false, failed: false, rows: [] });
    expect(searchCount).toBe(0);
  } finally {
    registry.dispose();
  }
});

it("keeps matches when an environment fails, says so, and asks only that one again", () => {
  const result: OrchestrationSearchThreadsResult = {
    matches: [
      {
        threadId: ThreadId.make("thread-a"),
        projectId: ProjectId.make("project-a"),
        source: "user",
        snippet: "needle",
        messageCreatedAt: "2026-07-30T00:00:00.000Z",
      },
    ],
  };
  const asked: EnvironmentId[] = [];
  const searches = {
    [envA]: Atom.make(() => {
      asked.push(envA);
      return AsyncResult.success(result);
    }),
    [envB]: Atom.make((): AsyncResult.AsyncResult<OrchestrationSearchThreadsResult, Error> => {
      asked.push(envB);
      return asked.length === 2
        ? AsyncResult.failure(Cause.fail(new Error("connection lost")))
        : AsyncResult.success({ matches: [] });
    }),
  };
  const searchAtom = createThreadSearchResultsAtomFamily<Error>({
    getSearchAtom: (environmentId) => searches[environmentId]!,
    labelPrefix: "test:thread-search",
  }).results;
  const registry = AtomRegistry.make();

  const results = searchAtom(makeThreadSearchKey([envB, envA], "needle"));
  const unmount = registry.mount(results);
  const state = registry.get(results);
  expect(state).toEqual({
    matches: [{ ...result.matches[0], environmentId: envA }],
    isLoading: false,
    failed: true,
    rows: [],
  });
  expect(threadSearchMatchKey(state.matches[0]!)).toBe('["env-a","thread-a"]');

  registry.refresh(results);
  expect(registry.get(results)).toEqual({ ...state, failed: false });
  expect(asked).toEqual([envA, envB, envB]);
  unmount();

  registry.dispose();
});

it("asks environments that omit older settled threads for their rows, with the caller's scope", () => {
  const inputs: Array<readonly [EnvironmentId, OrchestrationV2SearchThreadsInput]> = [];
  const row = { id: ThreadId.make("thread-old") } as OrchestrationV2ThreadShell;
  const search = createThreadSearchResultsAtomFamily<Error>({
    getSearchAtom: (environmentId, input) => {
      inputs.push([environmentId, input]);
      return Atom.make(AsyncResult.success({ matches: [], snapshotSequence: 9, threads: [row] }));
    },
    olderSettledBefore: (environmentId) =>
      Atom.make(environmentId === envA ? "2026-10-01T00:00:00.000Z" : null),
    labelPrefix: "test:thread-search",
  });
  const registry = AtomRegistry.make();
  const scope = {
    projectIds: [ProjectId.make("project-a")],
    environmentLabels: { [envA]: "Laptop" },
    limit: 50,
  };

  // Too short to match messages: only the environment with older rows is asked, for titles.
  const key = makeThreadSearchKey([envA, envB], "ui", scope);
  expect(registry.get(search.results(key)).rows).toEqual([
    { environmentId: envA, read: { snapshotSequence: 9, threads: [row] } },
  ]);
  expect(registry.get(search.rows(key, envA))).toEqual([{ snapshotSequence: 9, threads: [row] }]);
  expect(inputs).toEqual([
    [
      envA,
      {
        query: "ui",
        limit: 50,
        olderSettledBefore: "2026-10-01T00:00:00.000Z",
        projectIds: scope.projectIds,
        environmentLabel: "Laptop",
        titlesOnly: true,
      },
    ],
  ]);
  inputs.length = 0;
  registry.get(search.results(makeThreadSearchKey([envB], "needle")));
  expect(inputs).toEqual([[envB, { query: "needle" }]]);

  registry.dispose();
});

it("asks for other profiles' hits once the open one's are in, and only where it is known", () => {
  const inputs: Array<readonly [EnvironmentId, OrchestrationV2SearchThreadsInput]> = [];
  const waiting = () =>
    Atom.make<AsyncResult.AsyncResult<OrchestrationSearchThreadsResult, Error>>(
      AsyncResult.initial(true),
    );
  const [own, others] = [waiting(), waiting()];
  const linkedAnswer = Atom.make(AsyncResult.success({ matches: [] }));
  const hit = {
    threadId: ThreadId.make("thread-a"),
    projectId: ProjectId.make("project-a"),
    source: "user" as const,
    snippet: "needle",
    messageCreatedAt: null,
  };
  const search = createThreadSearchResultsAtomFamily<Error>({
    getSearchAtom: (environmentId, input) => {
      inputs.push([environmentId, input]);
      return input.elsewhere ? others : input.profileId ? own : linkedAnswer;
    },
    labelPrefix: "test:thread-search",
  });
  const registry = AtomRegistry.make();
  const id = ProfileId.make("personal");
  const scope = { profile: { environmentId: envA, id } };
  const results = search.results(makeThreadSearchKey([envA, envB], "needle", scope));
  const unmount = registry.mount(results);
  expect(registry.get(results).isLoading).toBe(true);
  const [first, linked] = [
    [envA, { query: "needle", profileId: id }],
    [envB, { query: "needle" }],
  ];
  expect(inputs).toEqual([first, linked]);
  inputs.length = 0;
  registry.set(own, AsyncResult.success({ matches: [] }));
  expect(registry.get(results)).toMatchObject({ isLoading: true, awaitsOthers: true });
  expect(inputs).toEqual([
    first,
    [envA, { query: "needle", profileId: id, elsewhere: true }],
    linked,
  ]);
  registry.set(others, AsyncResult.success({ matches: [hit] }));
  expect(registry.get(results)).toEqual({
    matches: [{ ...hit, environmentId: envA, isElsewhere: true }],
    isLoading: false,
    failed: false,
    rows: [],
  });
  unmount();
  registry.dispose();
});

it("keeps the previous results visible only while a refined or widened query is pending", () => {
  const previous = {
    query: "websock",
    matches: [
      {
        environmentId: envA,
        threadId: ThreadId.make("thread-a"),
        projectId: ProjectId.make("project-a"),
        source: "user" as const,
        snippet: "websocket reconnect",
        messageCreatedAt: null,
      },
    ],
  };
  expect(visibleThreadSearch("websocke", null, previous)).toBe(previous);
  expect(visibleThreadSearch("webso", null, previous)).toBe(previous);
  expect(visibleThreadSearch("billing", null, previous)).toEqual({ query: "", matches: [] });
  const ready = { query: "websocke", matches: [] };
  expect(visibleThreadSearch("websocke", ready, previous)).toBe(ready);

  // Other profiles' hits stay until the new ones are in.
  const other = { ...previous.matches[0]!, isElsewhere: true as const };
  const both = { query: "websock", matches: [...previous.matches, other] };
  const half = { ...ready, awaitsOthers: true as const };
  expect(visibleThreadSearch("websocke", half, both).matches).toEqual([other]);
  expect(visibleThreadSearch("websocke", ready, both)).toBe(ready);
  expect(visibleThreadSearch("billing", { ...half, query: "billing" }, both).matches).toEqual([]);
});

it("ranks recent threads by this client's own latest open", () => {
  const thread = {
    environmentId: envA,
    id: ThreadId.make("thread-local"),
    title: "Local",
    branch: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    latestUserMessageAt: null,
    opens: { openedAt: 1_000, score: 1, picks: [] },
  };
  claimThreadOpen(envA, "thread-local", 5_000);
  expect(threadSearchSubject(thread, null).opens?.openedAt).toBe(5_000);
  // Also when the server has no record of opens, as an older server would not.
  claimThreadOpen(envA, "thread-unrecorded", 6_000);
  expect(
    threadSearchSubject({ ...thread, id: ThreadId.make("thread-unrecorded"), opens: null }, null)
      .opens,
  ).toEqual({ openedAt: 6_000, score: 1, picks: [] });
  // A subject built before the open does not hide it.
  claimThreadOpen(envA, "thread-local", 7_000);
  expect(threadSearchSubject(thread, null).opens?.openedAt).toBe(7_000);
  expect(threadSearchSubject(thread, "Project").projectTitle).toBe("Project");
});

it("counts recency from what the user wrote, else from when the thread began", () => {
  const thread = {
    environmentId: envA,
    id: ThreadId.make("thread-agent"),
    title: "Launched by an agent",
    branch: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-20T00:00:00.000Z",
    latestUserMessageAt: "2026-10-20T00:00:00.000Z",
    opens: null,
  };
  expect(
    threadSearchSubject({ ...thread, latestUserAuthoredMessageAt: null }, null).activityAt,
  ).toBe(Date.parse("2026-10-01T00:00:00.000Z"));
  expect(
    threadSearchSubject(
      { ...thread, latestUserAuthoredMessageAt: "2026-10-05T00:00:00.000Z" },
      null,
    ).activityAt,
  ).toBe(Date.parse("2026-10-05T00:00:00.000Z"));
  // An older server omits the field.
  expect(threadSearchSubject(thread, null).activityAt).toBe(Date.parse("2026-10-20T00:00:00.000Z"));
});

it("keeps shown message rows in place and leaves room for a slower environment", () => {
  // The fast environment answers first and fills the limit.
  const fast = Array.from({ length: 12 }, (_, index) => `a${index}`);
  const first = nextShownOrder(null, "rust", fast, 10);
  expect(first.keys.slice(0, first.shown)).toEqual(fast.slice(0, 10));
  // The slow one's matches rank first: shown rows hold, and its best few come next.
  const slow = ["b0", "b1", "b2", "b3"];
  const second = nextShownOrder(first, "rust", [...slow, ...fast], 10);
  expect(second.keys.slice(0, second.shown)).toEqual([...fast.slice(0, 10), "b0", "b1", "b2"]);
  // Nothing new: nothing moves and nothing grows.
  expect(nextShownOrder(second, "rust", [...slow, ...fast], 10)).toBe(second);
  // A third environment gets no more room past the limit.
  const third = nextShownOrder(second, "rust", ["c0", ...slow, ...fast], 10);
  expect(third.shown).toBe(13);
  expect(third.keys.slice(0, 13)).toEqual(second.keys.slice(0, 13));
  // A new query starts from its own ranking.
  expect(nextShownOrder(second, "rusty", ["b0"], 10).keys).toEqual(["b0"]);
});

it("sends one open per thread every ten minutes by this client's clock", () => {
  const minute = 60_000;
  expect(claimThreadOpen(envA, "thread-open", 0)).toBe(true);
  expect(claimThreadOpen(envA, "thread-open", 9 * minute)).toBe(false);
  expect(claimThreadOpen(envB, "thread-open", 9 * minute)).toBe(true);
  expect(claimThreadOpen(envA, "thread-open", 10 * minute)).toBe(true);
});

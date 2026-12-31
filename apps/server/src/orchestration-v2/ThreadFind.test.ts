import { assert, it, describe } from "@effect/vitest";
import { searchableMessageSegments } from "@weave/shared/threadFindText";
import {
  ComposerContextId,
  EventId,
  MessageId,
  THREAD_QUESTIONS_ARTIFACT_ID,
  PlanId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
  UNKNOWN_SENDER_EVENT,
  type OrchestrationV2TurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadHistoryPage,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import { vi } from "vite-plus/test";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as EventStore from "./EventStore.ts";
import {
  encodeThreadHistoryCursor,
  selectHistoryPageFromCursor,
  THREAD_HISTORY_PAGE_POLICY,
} from "./threadHistoryPaging.ts";
import { projectTurnItemForWire } from "./WireProjection.ts";

vi.mock("@weave/shared/threadFindText", { spy: true });

const layerTest = Layer.mergeAll(EventStore.layer, ProjectionStore.layer, ProjectStore.layer).pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const providerInstanceId = ProviderInstanceId.make("codex");
const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 8, 27, 0, minute));

const createProject = (projectId: ProjectId) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`created:${projectId}`),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: DateTime.formatIso(at(0)),
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId,
        title: projectId,
        workspaceRoot: `/work/${projectId}`,
        defaultModelSelection: null,
        scripts: [],
        createdAt: DateTime.formatIso(at(0)),
        updatedAt: DateTime.formatIso(at(0)),
      },
    }),
  );

const thread = (
  threadId: ThreadId,
  projectId: ProjectId,
  overrides: { readonly archivedAt?: DateTime.Utc; readonly deletedAt?: DateTime.Utc } = {},
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`created:${threadId}`),
  type: "thread.created",
  threadId,
  providerInstanceId,
  occurredAt: at(0),
  payload: {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: threadId,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: at(0),
    updatedAt: at(0),
    archivedAt: overrides.archivedAt ?? null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: overrides.deletedAt ?? null,
  },
});

const threadId = ThreadId.make("thread:find");
const projectId = ProjectId.make("project:find");
const runId = RunId.make("run:find");

function item(
  id: string,
  ordinal: number,
  text: string,
  kind: "user_message" | "assistant_message" | "proposed_plan" = "assistant_message",
  owner = threadId,
): Extract<
  OrchestrationV2TurnItem,
  { type: "user_message" | "assistant_message" | "proposed_plan" }
> {
  const base = {
    id: TurnItemId.make(id),
    threadId: owner,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: at(100 - ordinal),
    completedAt: at(100 - ordinal),
    updatedAt: at(1),
  };
  if (kind === "proposed_plan")
    return { ...base, type: kind, planId: PlanId.make(id), markdown: text, streaming: false };
  if (kind === "user_message")
    return {
      ...base,
      type: kind,
      messageId: MessageId.make(id),
      text,
      inputIntent: "turn_start",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    };
  return { ...base, type: kind, messageId: MessageId.make(id), text, streaming: false };
}

function run(
  owner = threadId,
  id = runId,
  ordinal = 1,
  status: OrchestrationV2Run["status"] = "completed",
): Extract<OrchestrationV2DomainEvent, { type: "run.created" }> {
  return {
    id: EventId.make(`run:${owner}:${id}:${status}`),
    threadId: owner,
    occurredAt: at(1),
    type: "run.created",
    payload: {
      id,
      threadId: owner,
      ordinal,
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "gpt-6" },
      providerThreadId: null,
      userMessageId: MessageId.make("prompt"),
      rootNodeId: null,
      activeAttemptId: null,
      status,
      requestedAt: at(1),
      startedAt: status === "queued" || status === "cancelled" ? null : at(1),
      completedAt: at(2),
      checkpointId: null,
      contextHandoffId: null,
    },
  };
}

const commit = Effect.fn("ThreadFindTest.commit")(function* (
  events: readonly OrchestrationV2DomainEvent[],
) {
  const store = yield* EventStore.EventStoreV2;
  const projection = yield* ProjectionStore.ProjectionStoreV2;
  yield* store.append({ events });
  yield* Effect.forEach(events, projection.apply, { discard: true });
});
const putItems = (items: readonly OrchestrationV2TurnItem[], version = "initial") =>
  commit(
    items.map((payload) => ({
      id: EventId.make(`${payload.threadId}:${payload.id}:${version}`),
      threadId: payload.threadId,
      occurredAt: at(1),
      type: "turn-item.updated" as const,
      payload,
    })),
  );
const setup = Effect.gen(function* () {
  yield* createProject(projectId);
  yield* commit([thread(threadId, projectId), run()]);
  return yield* ProjectionStore.ProjectionStoreV2;
});

/** Code on one line, as the text that renders fastest. */
const longCode = (length: number) => `\n\n\`\`\`\n${"x".repeat(length)}\n\`\`\``;

const tracePayloadLoads = () => {
  let batches = 0;
  const tracer = Tracer.make({
    span(options) {
      if (options.name === "ThreadFind.load") batches++;
      return new Tracer.NativeSpan(options);
    },
  });
  return { tracer, batches: () => batches };
};

const step = (id: string, ordinal: number, fields: Record<string, unknown>) => {
  const {
    messageId: _id,
    text: _text,
    streaming: _streaming,
    ...base
  } = item(id, ordinal, "") as Extract<OrchestrationV2TurnItem, { type: "assistant_message" }>;
  return { ...base, ...fields } as OrchestrationV2TurnItem;
};

describe("V2 thread find", () => {
  it.effect("finds a work step by what its row stands for, and never by its output", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const plan = { type: "todo_list", planId: PlanId.make("plan") };
      yield* putItems([
        item("reply", 1, "A needle and another needle"),
        step("command", 2, { type: "command_execution", input: "grep NEEDLE; echo needle" }),
        step("thought", 3, { type: "reasoning", text: "The needle is lost", streaming: false }),
        step("tasks", 4, {
          ...plan,
          steps: [{ id: "one", text: "Thread the needle", status: "completed" }],
        }),
        step("edit", 5, {
          type: "file_change",
          fileName: "hay.ts",
          changes: [{ path: "src/needle.ts", operation: "update" }],
        }),
        step("read", 6, {
          type: "dynamic_tool",
          toolName: "Read",
          input: { file_path: "docs/needle.md" },
          output: "hay",
        }),
        step("output", 7, { type: "command_execution", input: "cat hay", output: "needle" }),
        step("stopped", 8, {
          type: "command_execution",
          input: "needle",
          status: "cancelled",
        }),
      ]);
      const search = { threadId, query: "needle" } as const;
      assert.equal((yield* projection.searchThread(search)).totalMatches, 2);
      const found = yield* projection.searchThread({ ...search, work: "showAll" });
      assert.deepEqual(
        found.navigation?.map(({ entryId, count }) => [entryId, count]),
        [
          ["reply", 2],
          ["command", 1],
          ["thought", 1],
          ["tasks", 1],
          ["edit", 1],
          ["read", 1],
        ],
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect.each([
    ["showAll", ["failed", "passed", "thought"]],
    ["hideSuccessful", ["failed", "thought"]],
    ["hideAll", ["thought"]],
    ["zen", ["thought"]],
  ] as const)("counts only the steps a timeline set to %s shows", ([work, shown]) =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const command = { type: "command_execution", input: "needle" };
      yield* putItems([
        step("failed", 1, { ...command, exitCode: 1 }),
        step("passed", 2, { ...command, exitCode: 0 }),
        step("thought", 3, { type: "reasoning", text: "needle", streaming: false }),
      ]);
      const found = yield* projection.searchThread({ threadId, query: "needle", work });
      assert.deepEqual(
        found.navigation?.map(({ entryId }) => entryId),
        [...shown],
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("selects the same first match when a search is repeated", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      yield* putItems([
        item("read", 1, "nothing here"),
        step("early", 2, { type: "command_execution", input: "needle" }),
        item("reply", 3, "needle"),
      ]);
      const search = { threadId, query: "needle", work: "showAll" } as const;
      for (const input of [search, { ...search, start: { entryId: "read", occurrence: 0 } }]) {
        for (const _ of ["fresh", "cached"])
          assert.equal((yield* projection.searchThread(input)).match?.entryId, "reply");
      }
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("sends every message match before it reads the work, and keeps the selection", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const running = step("running", 3, {
        type: "command_execution",
        input: "build",
        status: "running",
      });
      yield* putItems([
        step("early", 1, { type: "command_execution", input: "needle" }),
        item("reply", 2, "needle needle"),
        running,
      ]);
      const search = { threadId, query: "needle", work: "showAll" } as const;
      const frames = yield* Stream.runCollect(projection.searchThreadStream(search));
      assert.deepEqual(
        frames.map(({ complete, searchingWork, totalMatches, activeIndex, match }) => [
          complete,
          searchingWork,
          totalMatches,
          activeIndex,
          match?.entryId,
        ]),
        [
          [false, undefined, 1, 0, "reply"],
          [false, true, 2, 0, "reply"],
          [undefined, undefined, 3, 1, "reply"],
        ],
      );
      const start = { entryId: "early", occurrence: 0 };
      const refreshed = yield* Stream.runCollect(
        projection.searchThreadStream({ ...search, start }),
      );
      assert.deepEqual(
        refreshed.map(({ match }) => match?.entryId),
        ["early"],
      );
      yield* putItems([{ ...running, input: "build needle" } as typeof running], "grown");
      assert.equal((yield* projection.searchThread(search)).totalMatches, 4);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("names the nearest match each way before it counts, and never a farther one", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      // Every other kind of spot, with none, one or two matches, and long stretches without any.
      const spots = Array.from({ length: 36 }, (_, i) => {
        const matches = i % 19 < 11 ? 0 : i % 3;
        return i % 4 === 3
          ? step(`spot:${i}`, i, {
              type: "command_execution",
              input: matches > 0 ? "run needle" : "run",
            })
          : item(
              `spot:${i}`,
              i,
              matches > 0 ? "a needle ".repeat(matches) : i % 5 === 0 ? "" : "nothing",
              i % 4 === 0 ? "user_message" : "assistant_message",
            );
      });
      yield* putItems(spots);
      const search = { threadId, query: "needle", work: "showAll" } as const;
      const { totalMatches } = yield* projection.searchThread(search);
      const all = yield* Effect.forEach(Array.from({ length: totalMatches }), (_, index) =>
        projection.searchThread({ ...search, index }).pipe(Effect.map(({ match }) => match!)),
      );
      const orderOf = (entryId: string) => Number(entryId.slice("spot:".length));
      for (const [edge, more] of [
        [false, {}],
        [true, { offset: -1 }],
      ] as const)
        for (let at = 0; at < spots.length; at += 1)
          for (const occurrence of [0, 1]) {
            // Other skills make the thread look new. A first word leaves its messages kept.
            const skills = [{ name: `${edge}-${at}-${occurrence}` }];
            if (occurrence === 1)
              yield* projection.searchThread({ ...search, skills, query: "run" });
            const start = { entryId: `spot:${at}`, occurrence };
            const frames = yield* Stream.runCollect(
              projection.searchThreadStream({ ...search, skills, start, ...more }),
            );
            const place = (match: (typeof all)[number]) =>
              (orderOf(match.entryId) - at) * 10 + match.occurrence - occurrence;
            const above = all.findLast((match) => place(match) < 0) ?? null;
            const below =
              all.find((match) => (edge ? place(match) >= 0 : place(match) > 0)) ?? null;
            const sent = frames.flatMap(({ nearest }) => (nearest ? [nearest] : []));
            assert.deepEqual(sent.at(-1), { above, below }, `${at}.${occurrence} ${edge}`);
            for (const { above: first, below: second } of sent) {
              if (first !== undefined) assert.deepEqual(first, above);
              if (second !== undefined) assert.deepEqual(second, below);
            }
            assert.equal(frames.at(-1)?.complete, undefined);
            assert.equal(frames.at(-1)?.totalMatches, totalMatches);
          }
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("looks up and down from the thread's end, and stops when nobody listens", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      yield* putItems(
        Array.from({ length: 200 }, (_, i) => item(`far:${i}`, i, `stops here needle ${i}`)),
      );
      const parses = () =>
        vi
          .mocked(searchableMessageSegments)
          .mock.calls.filter(([message]) => message.text.startsWith("stops here")).length;
      const [first] = yield* projection
        .searchThreadStream({ threadId, query: "needle", offset: -1 })
        .pipe(Stream.take(1), Stream.runCollect);
      assert.deepEqual(first?.nearest, {
        above: { entryId: "far:199", runId, occurrence: 0 },
      });
      assert.equal(parses(), 1);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("starts beside a plan and in imported messages without a run", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      yield* putItems([
        { ...item("imported:1", 1, "needle one"), runId: null },
        { ...item("imported:2", 2, "nothing", "user_message"), runId: null },
        item("plan", 3, "# Nothing here", "proposed_plan"),
        item("reply", 4, "needle two"),
      ]);
      for (const entryId of ["imported:2", "plan"]) {
        const frames = yield* Stream.runCollect(
          projection.searchThreadStream({
            threadId,
            query: "needle",
            // A search with the same skills would be answered from the last one's counts.
            skills: [{ name: entryId }],
            start: { entryId, occurrence: 0 },
          }),
        );
        const early = frames.findLast(({ nearest }) => nearest)?.nearest;
        assert.equal(early?.above?.entryId, "imported:1", entryId);
        assert.equal(early?.below?.entryId, "reply", entryId);
      }
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("never names a match past one that streams in while it looks", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const streaming = item("streams", 60, "still nothing");
      yield* putItems([
        item("above", 1, "needle"),
        item("start", 2, "nothing"),
        ...Array.from({ length: 50 }, (_, i) => item(`fill:${i}`, 3 + i, "nothing")),
        streaming,
        item("far", 200, "needle"),
      ]);
      // The messages of an earlier word are kept.
      yield* projection.searchThread({ threadId, query: "still" });
      const frames = yield* projection
        .searchThreadStream({
          threadId,
          query: "needle",
          start: { entryId: "start", occurrence: 0 },
        })
        .pipe(
          Stream.tap(({ nearest }) =>
            nearest?.above && nearest.below === undefined
              ? putItems([{ ...streaming, text: "now a needle" } as typeof streaming], "grown")
              : Effect.void,
          ),
          Stream.runCollect,
        );
      assert.equal(frames[0]?.nearest?.above?.entryId, "above");
      assert.deepEqual(
        frames.flatMap(({ nearest }) => (nearest?.below ? [nearest.below.entryId] : [])),
        [],
      );
      assert.equal(frames.at(-1)?.totalMatches, 3);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("counts a message that came in after the nearest matches were sent", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      yield* putItems([item("one", 1, "needle"), item("two", 2, "nothing")]);
      const frames = yield* projection
        .searchThreadStream({ threadId, query: "needle", offset: -1 })
        .pipe(
          Stream.tap(({ nearest }) =>
            nearest?.below === null ? putItems([item("three", 3, "needle")]) : Effect.void,
          ),
          Stream.runCollect,
        );
      assert.equal(frames.at(-1)?.totalMatches, 2);
      assert.equal(frames.at(-1)?.match?.entryId, "three");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect.each([
    ["rendered text", 1, "keeps"],
    ["source text", 1, "keeps"],
    ["rendered text", 16, "drops"],
    ["source text", 16, "drops"],
  ] as const)(
    "with much %s (%i times 2 MB) between two words %s what it rendered",
    ([limit, times, outcome]) =>
      Effect.gen(function* () {
        const projection = yield* setup;
        yield* putItems(
          Array.from({ length: 65 }, (_, i) =>
            item(
              `message:${i}`,
              i,
              limit === "rendered text"
                ? "needle ".repeat(2500 * times)
                : `needle ![image](data:image/png;base64,${"a".repeat(35_000 * times)})`,
            ),
          ),
        );
        const loads = tracePayloadLoads();
        const first = yield* projection
          .searchThread({ threadId, query: "needle" })
          .pipe(Effect.withTracer(loads.tracer));
        const initialBatches = loads.batches();
        const second = yield* projection
          .searchThread({ threadId, query: "need" })
          .pipe(Effect.withTracer(loads.tracer));
        assert.equal(second.totalMatches, first.totalMatches);
        assert.isAbove(initialBatches, 0);
        assert.equal(loads.batches(), outcome === "keeps" ? initialBatches : initialBatches * 2);
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("finds a moved message whose writer nobody confirmed", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const moved = item("moved", 1, "Ship the needle", "user_message");
      yield* putItems([
        {
          ...moved,
          createdBy: "system",
          origin: { kind: "system", event: UNKNOWN_SENDER_EVENT },
        } as typeof moved,
      ]);
      const found = yield* projection.searchThread({ threadId, query: "needle" });
      assert.equal(found.totalMatches, 1);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("finishes one snapshot while later searches include newly inserted matches", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      yield* putItems([
        item("selected", 1, "snapshot needle"),
        item("last", 2, "snapshot last needle"),
      ]);
      yield* projection.searchThread({ threadId, query: "snapshot" });
      const frames = yield* projection.searchThreadStream({ threadId, query: "needle" }).pipe(
        Stream.tap((frame) =>
          frame.complete === false
            ? putItems([item("inserted", 0, "snapshot inserted needle")], "during-search")
            : Effect.void,
        ),
        Stream.runCollect,
      );
      assert.equal(frames.length, 2);
      assert.equal(frames[1]!.totalMatches, 2);
      assert.deepEqual(frames[1]!.match, frames[0]!.match);
      const updated = yield* projection.searchThread({
        threadId,
        query: "needle",
        start: { entryId: "selected", occurrence: 0 },
      });
      assert.equal(updated.totalMatches, 3);
      assert.equal(updated.activeIndex, 1);
      assert.equal(updated.match?.entryId, "selected");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("returns bounded navigation counts around the selection, including wraparound", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      yield* putItems(
        Array.from({ length: 30 }, (_, i) =>
          item(`message:${i}`, i, "needle ".repeat((i % 3) + 1)),
        ),
      );
      const current = yield* projection.searchThread({
        threadId,
        query: "needle",
        start: { entryId: "message:14", occurrence: 1 },
      });
      assert.equal(current.totalMatches, 60);
      assert.equal(current.activeIndex, 28);
      assert.equal(current.navigation?.length, 17);
      assert.deepEqual(
        current.navigation?.map((entry) => entry.entryId),
        Array.from({ length: 17 }, (_, i) => `message:${i + 6}`),
      );
      assert.deepEqual(
        current.navigation?.find((entry) => entry.entryId === "message:14"),
        {
          entryId: "message:14",
          runId,
          startIndex: 27,
          count: 3,
        },
      );
      const first = yield* projection.searchThread({ threadId, query: "needle" });
      assert.equal(first.navigation?.length, 17);
      assert.include(first.navigation?.map((entry) => entry.entryId) ?? [], "message:29");
      const empty = yield* projection.searchThread({ threadId, query: "absent" });
      assert.deepEqual(empty.navigation, []);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps navigation compact for a message with thousands of occurrences", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      yield* putItems([item("many", 1, "needle ".repeat(5000))]);
      const result = yield* projection.searchThread({ threadId, query: "needle", index: 2000 });
      assert.equal(result.totalMatches, 5000);
      assert.equal(result.match?.occurrence, 2000);
      assert.deepEqual(result.navigation, [{ entryId: "many", runId, startIndex: 0, count: 5000 }]);
      assert.isBelow(JSON.stringify(result).length, 500);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("cycles relative to the current match when new matches are inserted", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      yield* putItems([
        item("first", 10, "needle"),
        item("current", 20, "needle"),
        item("last", 30, "needle"),
      ]);
      const initial = yield* projection.searchThread({ threadId, query: "needle", index: 1 });
      assert.equal(initial.match?.entryId, "current");
      yield* putItems([
        item("new-before", 15, "needle"),
        item("new-after", 25, "needle"),
        item("new-last", 40, "needle"),
      ]);
      const start = { entryId: "current", occurrence: 0 };
      const refreshed = yield* projection.searchThread({ threadId, query: "needle", start });
      assert.equal(refreshed.totalMatches, 6);
      assert.equal(refreshed.activeIndex, 2);
      assert.equal(refreshed.match?.entryId, "current");
      const next = yield* projection.searchThread({ threadId, query: "needle", start, offset: 1 });
      assert.equal(next.match?.entryId, "new-after");
      const previous = yield* projection.searchThread({
        threadId,
        query: "needle",
        start,
        offset: -1,
      });
      assert.equal(previous.match?.entryId, "new-before");
      const end = yield* projection.searchThread({
        threadId,
        query: "needle",
        start: { entryId: "last", occurrence: 0 },
        offset: 1,
      });
      assert.equal(end.match?.entryId, "new-last");
      const wrapped = yield* projection.searchThread({
        threadId,
        query: "needle",
        start: { entryId: "new-last", occurrence: 0 },
        offset: 1,
      });
      assert.equal(wrapped.match?.entryId, "first");
      const backwards = yield* projection.searchThread({
        threadId,
        query: "needle",
        start: { entryId: "first", occurrence: 0 },
        offset: -1,
      });
      assert.equal(backwards.match?.entryId, "new-last");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("searches visible rendered messages and plans in canonical item order", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      yield* putItems([
        item("user", 1, "Check **the build**", "user_message"),
        item("assistant", 2, "check the build twice: check the build"),
        item("plan-item", 3, "# Check the build\nShip it", "proposed_plan"),
        item("url", 4, "[documentation](https://hidden.example/needle)"),
      ]);
      const matches = [];
      for (let index = 0; index < 4; index++) {
        const result = yield* projection.searchThread({
          threadId,
          query: "CHECK THE BUILD",
          index,
        });
        assert.equal(result.totalMatches, 4);
        matches.push(result.match);
      }
      assert.deepEqual(matches, [
        { entryId: "user", runId, occurrence: 0 },
        { entryId: "assistant", runId, occurrence: 0 },
        { entryId: "assistant", runId, occurrence: 1 },
        { entryId: "plan-item", runId, occurrence: 0 },
      ]);
      assert.equal(
        (yield* projection.searchThread({ threadId, query: "hidden.example" })).totalMatches,
        0,
      );
      assert.equal(
        (yield* projection.searchThread({ threadId, query: "check", index: 99 })).activeIndex,
        3,
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("searches what a user message's references sent, after its text", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const sent = item(
        "sent",
        1,
        "Rollout plan [Q1](weave-context://v1/artifact-answer/answer_q1) [Logs](weave-context://v1/terminal/terminal_logs)",
        "user_message",
      ) as Extract<OrchestrationV2TurnItem, { type: "user_message" }>;
      yield* putItems([
        {
          ...sent,
          context: {
            version: 1,
            records: [
              {
                version: 1,
                kind: "artifact-answer",
                contextId: ComposerContextId.make("answer_q1"),
                label: "Q1",
                artifactId: THREAD_QUESTIONS_ARTIFACT_ID,
                questionId: "Q1",
                answerRevision: 0,
                title: "Q1: Rollout",
                artifactVersion: 1,
                question: "Which rollout should ship?",
                choice: "Staged rollout",
                note: "Start the rollout on Monday",
              },
              {
                version: 1,
                kind: "terminal",
                contextId: ComposerContextId.make("terminal_logs"),
                label: "Logs",
                terminalId: "term-1",
                terminalLabel: "Terminal 1",
                lineStart: 1,
                lineEnd: 2,
                text: "rollout started\nrollout done",
              },
            ],
          },
        },
      ]);
      assert.equal(
        (yield* projection.searchThread({ threadId, query: "rollout" })).totalMatches,
        6,
      );
      // Section labels such as "Note" and the terminal heading are not part of what was sent.
      assert.equal((yield* projection.searchThread({ threadId, query: "note" })).totalMatches, 0);
      assert.equal(
        (yield* projection.searchThread({ threadId, query: "terminal 1" })).totalMatches,
        0,
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("skips the empty-response fallback the timeline hides beside an HTML render", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const shownRunId = RunId.make("run:shown");
      yield* commit([run(threadId, shownRunId, 2)]);
      yield* putItems([
        {
          ...item("render", 0, ""),
          type: "dynamic_tool",
          toolName: "html_render",
          input: {},
          output: { htmlRender: { attachmentId: "visual", title: "Result", height: 120 } },
        },
        item("hidden", 1, ""),
        { ...item("shown", 2, ""), runId: shownRunId },
      ]);
      const result = yield* projection.searchThread({ threadId, query: "empty" });
      assert.equal(result.totalMatches, 1);
      assert.equal(result.match?.entryId, "shown");
      const changed = yield* projection.searchThread({ threadId, query: "response" });
      assert.equal(changed.totalMatches, 1);
      assert.equal(changed.match?.entryId, "shown");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("searches displayed skill labels and invalidates parsed text when labels change", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      yield* putItems([item("skill", 1, "Use $test-weave-app now")]);
      const input = {
        threadId,
        query: "Weave App Testing",
        skills: [{ name: "test-weave-app", displayName: "Weave App Testing" }],
      };
      assert.equal((yield* projection.searchThread(input)).totalMatches, 1);
      assert.equal((yield* projection.searchThread({ ...input, skills: [] })).totalMatches, 0);
      yield* putItems(
        [item("skill-plan", 2, "# Verify\nUse $test-weave-app now", "proposed_plan")],
        "plan",
      );
      assert.equal((yield* projection.searchThread(input)).totalMatches, 1);
      assert.equal(
        (yield* projection.searchThread({ ...input, query: "$test-weave-app" })).totalMatches,
        1,
      );
      assert.equal((yield* projection.searchThread({ ...input, query: "App" })).totalMatches, 2);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("refreshes file labels when the project cwd changes without a thread event", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      yield* putItems([item("paths", 1, "[local](src/main.ts) [other](/elsewhere/src/main.ts)")]);
      assert.equal(
        (yield* projection.searchThread({ threadId, query: "project:find/src" })).totalMatches,
        1,
      );
      yield* sql`UPDATE projection_projects SET workspace_root = '/elsewhere'
        WHERE project_id = ${projectId}`;
      assert.equal(
        (yield* projection.searchThread({ threadId, query: "project:find" })).totalMatches,
        0,
      );
      assert.equal(
        (yield* projection.searchThread({ threadId, query: "main.ts" })).totalMatches,
        2,
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("never mixes message versions when the searched thread changes during a scan", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const items = Array.from({ length: 260 }, (_, i) => item(`message:${i}`, i, "needle"));
      yield* putItems(items);
      const updated = items.map((item) =>
        item.type === "assistant_message" ? { ...item, text: "needle needle" } : item,
      );
      const [during] = yield* Effect.all(
        [
          projection.searchThread({ threadId, query: "needle" }),
          sql.withTransaction(putItems(updated, "concurrent")),
        ],
        { concurrency: "unbounded" },
      );
      assert.include([260, 520], during.totalMatches);
      assert.equal(
        (yield* projection.searchThread({ threadId, query: "needle" })).totalMatches,
        520,
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("starts at the reading position and wraps when no later match exists", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      yield* putItems([
        item("first", 1, "needle"),
        item("reading", 2, "needle above, needle below"),
        item("between", 3, "nothing"),
        item("last", 4, "needle"),
        item("end", 5, "nothing"),
      ]);
      const from = (entryId: string, occurrence = 0) =>
        projection.searchThread({ threadId, query: "needle", start: { entryId, occurrence } });
      assert.equal((yield* from("reading")).activeIndex, 1);
      const below = yield* from("reading", 1);
      assert.equal(below.activeIndex, 2);
      assert.equal(below.match?.occurrence, 1);
      assert.equal((yield* from("between")).match?.entryId, "last");
      assert.equal((yield* from("reading", 2)).activeIndex, 3);
      assert.equal((yield* from("end")).match?.entryId, "first");
      assert.equal((yield* from("missing")).activeIndex, 0);
      const explicit = yield* projection.searchThread({
        threadId,
        query: "needle",
        start: { entryId: "last", occurrence: 0 },
        index: 1,
      });
      assert.equal(explicit.match?.entryId, "reading");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("finds matches beyond the recent history window", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const items = Array.from({ length: 520 }, (_, i) =>
        item(`message:${i}`, i + 1, i === 8 || i === 510 ? "sentinel" : "other message"),
      );
      yield* putItems(items);
      const loads = tracePayloadLoads();
      const first = yield* projection
        .searchThread({ threadId, query: "sentinel" })
        .pipe(Effect.withTracer(loads.tracer));
      assert.equal(loads.batches(), 5);
      const changed = yield* projection
        .searchThread({ threadId, query: "other message" })
        .pipe(Effect.withTracer(loads.tracer));
      assert.equal(changed.totalMatches, 518);
      assert.equal(changed.match?.entryId, "message:0");
      assert.equal(loads.batches(), 5);
      const last = yield* projection.searchThread({ threadId, query: "sentinel", index: 1 });
      assert.equal(first.totalMatches, 2);
      assert.equal(first.match?.entryId, "message:8");
      assert.equal(last.match?.entryId, "message:510");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps its caches while Find is in use and drops them after one idle minute", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      yield* putItems([item("one", 1, "idle needle one"), item("two", 2, "idle needle two")]);
      const parses = () =>
        vi
          .mocked(searchableMessageSegments)
          .mock.calls.filter(([message]) => message.text.startsWith("idle needle")).length;
      const search = (query: string) => projection.searchThread({ threadId, query });
      // One idle minute passes inside this search. The later counts fail if it let the caches go.
      yield* projection.searchThreadStream({ threadId, query: "needle" }).pipe(
        Stream.tap((frame) =>
          frame.complete === false ? TestClock.adjust("1 minute") : Effect.void,
        ),
        Stream.runDrain,
      );
      assert.equal(parses(), 2);
      yield* TestClock.adjust("40 seconds");
      yield* search("idle");
      yield* TestClock.adjust("40 seconds");
      // A repeated query is answered from the completed scan and still counts as use.
      const repeated = yield* projection
        .searchThreadStream({ threadId, query: "needle" })
        .pipe(Stream.runCollect);
      assert.equal(repeated.length, 1);
      yield* TestClock.adjust("40 seconds");
      yield* search("one");
      assert.equal(parses(), 2);
      yield* TestClock.adjust("1 minute");
      yield* search("needle");
      assert.equal(parses(), 4);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("renders only the messages that may hold the words, and the others once they may", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      yield* putItems([
        item("pier", 1, "rule out: the **pier** was walked", "user_message"),
        item("boat", 2, "rule out: a boat came in"),
        item("unsure", 3, "rule out: caf&eacute;"),
      ]);
      const parses = () =>
        vi
          .mocked(searchableMessageSegments)
          .mock.calls.filter(([message]) => message.text.startsWith("rule out")).length;
      const search = (query: string) => projection.searchThread({ threadId, query });
      const pier = yield* search("pier was");
      assert.deepInclude(pier, { totalMatches: 1, activeIndex: 0 });
      assert.equal(pier.match?.entryId, "pier");
      assert.equal(parses(), 2);
      assert.equal((yield* search("boat")).match?.entryId, "boat");
      assert.equal(parses(), 3);
      assert.equal((yield* search("rule out")).totalMatches, 3);
      yield* putItems([item("boat", 2, "rule out: a ferry came in")], "edited");
      assert.equal((yield* search("boat")).totalMatches, 0);
      assert.equal((yield* search("ferry")).match?.entryId, "boat");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("never searches an edited message of a long thread in its old text", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const filler = longCode(35_000);
      yield* putItems(
        Array.from({ length: 65 }, (_, i) => item(`long:${i}`, i, `lantern ${i} ${filler}`)),
      );
      const total = (query: string) =>
        projection
          .searchThread({ threadId, query })
          .pipe(Effect.map(({ totalMatches }) => totalMatches));
      assert.equal(yield* total("lantern"), 65);
      yield* putItems([item("long:7", 7, `harbour ${filler}`)], "edited");
      assert.equal(yield* total("lantern"), 64);
      assert.equal(yield* total("harbour"), 1);
      yield* putItems([item("long:new", 70, "a lantern in the harbour")]);
      assert.equal(yield* total("harbour"), 2);
      assert.equal(yield* total("lantern"), 65);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("drops the texts of the thread searched longest ago once they add up", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const others = ["thread:second", "thread:huge"].map((id) => ThreadId.make(id));
      for (const [index, other] of others.entries())
        yield* commit([thread(other, projectId), run(other, RunId.make(`run:${index}`))]);
      const [second, huge] = others as [ThreadId, ThreadId];
      // Source and rendered text count both: together 36 million, over the limit; the last two not.
      const put = (owner: ThreadId, name: string, count: number) =>
        putItems(
          Array.from({ length: count }, (_, i) =>
            item(`${owner}:${i}`, i, `${name} ${i} ${longCode(500_000)}`, undefined, owner),
          ),
        );
      yield* put(threadId, "sum first", 4);
      yield* put(second, "sum second", 4);
      yield* put(huge, "sum huge", 28);
      const parses = (name: string) =>
        vi
          .mocked(searchableMessageSegments)
          .mock.calls.filter(([message]) => message.text.startsWith(name)).length;
      const search = (owner: ThreadId, query: string) =>
        projection.searchThread({ threadId: owner, query });
      for (const owner of [threadId, second, huge]) yield* search(owner, "sum");
      yield* search(second, "second");
      assert.equal(parses("sum second"), 4);
      yield* search(threadId, "first");
      assert.equal(parses("sum first"), 8);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("invalidates cached counts when streamed text changes or a run rolls back", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const original = item("streaming", 1, "needle");
      yield* putItems([original]);
      assert.equal((yield* projection.searchThread({ threadId, query: "needle" })).totalMatches, 1);
      if (original.type !== "assistant_message") return;
      yield* putItems([{ ...original, text: "needle needle", streaming: true }], "streaming");
      assert.equal((yield* projection.searchThread({ threadId, query: "needle" })).totalMatches, 2);
      assert.equal((yield* projection.searchThread({ threadId, query: "need" })).totalMatches, 2);
      const updated = run(threadId, runId, 1, "rolled_back");
      yield* commit([{ ...updated, type: "run.updated" }]);
      assert.equal((yield* projection.searchThread({ threadId, query: "needle" })).totalMatches, 0);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "does not search undispatched inputs, cancelled queue rows, or folded question answers",
    () =>
      Effect.gen(function* () {
        const projection = yield* setup;
        const queuedRunId = RunId.make("queued:cancelled");
        yield* commit([run(threadId, queuedRunId, 2, "cancelled")]);
        const queued = item("cancelled", 1, "needle", "user_message");
        if (queued.type !== "user_message") return;
        const answer = item("async-answer:question", 2, "needle", "user_message");
        const question: OrchestrationV2TurnItem = {
          ...item("question", 3, ""),
          type: "user_input_request",
          requestId: RuntimeRequestId.make("question"),
          questions: [],
          questionAnswer: { requestId: "question", answers: {}, attachmentsByQuestionId: {} },
        };
        yield* putItems([
          { ...queued, runId: queuedRunId, inputIntent: "queued_turn" },
          answer,
          question,
        ]);
        const event: OrchestrationV2DomainEvent = {
          id: EventId.make("undispatched"),
          threadId,
          occurredAt: at(2),
          type: "message.updated",
          payload: {
            id: MessageId.make("undispatched"),
            threadId,
            runId: null,
            nodeId: null,
            role: "user",
            text: "needle",
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "web",
            createdAt: at(2),
            updatedAt: at(2),
          },
        };
        yield* commit([event]);
        const result = yield* projection.searchThread({ threadId, query: "needle" });
        assert.equal(result.totalMatches, 0);
        assert.isNull(result.match);
        assert.equal((yield* projection.searchThread({ threadId, query: "need" })).totalMatches, 0);
        yield* putItems([{ ...question, questionAnswer: undefined }], "unfolded");
        assert.equal((yield* projection.searchThread({ threadId, query: "need" })).totalMatches, 1);
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("finds an async answer that started a later run", () =>
    Effect.gen(function* () {
      yield* createProject(projectId);
      const projection = yield* ProjectionStore.ProjectionStoreV2;
      const queuedRun = RunId.make("run:queued");
      const answerRun = RunId.make("run:answer");
      yield* commit([
        thread(threadId, projectId),
        run(),
        run(threadId, queuedRun, 2),
        run(threadId, answerRun, 3),
      ]);
      const requestId = RuntimeRequestId.make("late");
      const question: OrchestrationV2TurnItem = {
        ...item("question", 1, ""),
        type: "user_input_request",
        requestId,
        questions: [],
        questionAnswer: { requestId, answers: {}, attachmentsByQuestionId: {} },
      };
      const items = [
        question,
        { ...item("queued", 2, "queued follow-up", "user_message"), runId: queuedRun },
        { ...item(`async-answer:${requestId}`, 3, "needle", "user_message"), runId: answerRun },
      ];
      yield* commit(
        items.map((payload) => ({
          id: EventId.make(`${payload.id}:initial`),
          threadId,
          occurredAt: at(1),
          type: "turn-item.updated" as const,
          payload,
        })),
      );
      const result = yield* projection.searchThread({ threadId, query: "needle" });
      assert.equal(result.totalMatches, 1);
      assert.deepEqual(result.match, {
        entryId: `async-answer:${requestId}`,
        runId: answerRun,
        occurrence: 0,
      });
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "searches inherited fork history through the fork boundary, using source item identities",
    () =>
      Effect.gen(function* () {
        const projection = yield* setup;
        const parent = ThreadId.make("thread:parent");
        const laterRun = RunId.make("run:later");
        const parentRun = RunId.make("run:parent");
        yield* commit([
          thread(parent, projectId),
          run(parent, parentRun),
          run(parent, laterRun, 2),
        ]);
        yield* putItems([
          { ...item("inherited", 1, "needle", "assistant_message", parent), runId: parentRun },
          { ...item("after-fork", 2, "needle", "assistant_message", parent), runId: laterRun },
        ]);
        const child = thread(threadId, projectId);
        if (child.type !== "thread.created") return;
        yield* commit([
          {
            ...child,
            id: EventId.make("child:fork"),
            type: "thread.metadata-updated",
            payload: {
              ...child.payload,
              forkedFrom: { type: "run", threadId: parent, runId: parentRun },
            },
          },
        ]);
        yield* putItems([item("local", 1, "needle")]);
        const inherited = yield* projection.searchThread({ threadId, query: "needle" });
        assert.equal(inherited.totalMatches, 2);
        assert.equal(inherited.match?.entryId, "inherited");
        assert.equal(
          (yield* projection.searchThread({ threadId, query: "needle", index: 1 })).match?.entryId,
          "local",
        );
        assert.equal((yield* projection.searchThread({ threadId, query: "need" })).totalMatches, 2);
        const snapshot = yield* projection.getThreadSnapshot(threadId);
        const history = yield* projection.getThreadHistoryPage(
          threadId,
          encodeThreadHistoryCursor({
            snapshotSequence: snapshot.snapshotSequence,
            sourceThreadId: threadId,
            sourceItemId: "local",
            position: 2,
          }),
        );
        assert.deepEqual(
          history.items,
          snapshot.projection.visibleTurnItems
            .slice(0, -1)
            .map((row) => ({ ...row, item: projectTurnItemForWire(row.item) })),
        );
        assert.equal(history.items[0]?.sourceThreadId, parent);
        assert.equal(history.items.at(-1)?.item.type, "fork");
        yield* putItems(
          [{ ...item("inherited", 1, "gone", "assistant_message", parent), runId: parentRun }],
          "parent-update",
        );
        assert.equal(
          (yield* projection.searchThread({ threadId, query: "needle" })).totalMatches,
          1,
        );
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("rejects deleted threads and keeps results scoped to their thread", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const other = ThreadId.make("thread:other");
      yield* commit([thread(other, projectId), run(other, RunId.make("run:other"))]);
      yield* putItems([
        item("shared-id", 1, "needle"),
        item("other-id", 1, "other text", "assistant_message", other),
      ]);
      assert.equal((yield* projection.searchThread({ threadId, query: "needle" })).totalMatches, 1);
      assert.equal(
        (yield* projection.searchThread({ threadId: other, query: "needle" })).totalMatches,
        0,
      );
      const deleted = thread(threadId, projectId, { deletedAt: at(3) });
      if (deleted.type !== "thread.created") return;
      yield* commit([{ ...deleted, id: EventId.make("deleted"), type: "thread.deleted" }]);
      const error = yield* Effect.flip(projection.searchThread({ threadId, query: "needle" }));
      assert.equal(error._tag, "ProjectionStoreThreadNotFoundError");
      const historyError = yield* Effect.flip(
        projection.getThreadHistoryPage(
          threadId,
          encodeThreadHistoryCursor({
            snapshotSequence: 0,
            sourceThreadId: threadId,
            sourceItemId: "shared-id",
            position: 0,
          }),
        ),
      );
      assert.equal(historyError._tag, "ProjectionStoreThreadNotFoundError");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("invalidates a cached fork search when its empty source gains its first message", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const parent = ThreadId.make("thread:empty-parent");
      const parentRun = RunId.make("run:empty-parent");
      yield* commit([thread(parent, projectId), run(parent, parentRun)]);
      const child = thread(threadId, projectId);
      if (child.type !== "thread.created") return;
      yield* commit([
        {
          ...child,
          id: EventId.make("child:empty-fork"),
          type: "thread.metadata-updated",
          payload: {
            ...child.payload,
            forkedFrom: { type: "run", threadId: parent, runId: parentRun },
          },
        },
      ]);
      yield* putItems([item("local", 1, "needle")]);
      assert.equal((yield* projection.searchThread({ threadId, query: "needle" })).totalMatches, 1);
      yield* putItems([
        { ...item("inherited", 1, "needle", "assistant_message", parent), runId: parentRun },
      ]);
      const updated = yield* projection.searchThread({ threadId, query: "needle" });
      assert.equal(updated.totalMatches, 2);
      assert.equal(updated.match?.entryId, "inherited");
    }).pipe(Effect.provide(layerTest)),
  );
});

describe("V2 history materialization", () => {
  it.effect(
    "combines history pages through a match's message identity without skipping intervening turns",
    () =>
      Effect.gen(function* () {
        const projection = yield* setup;
        const items = Array.from({ length: 45 }, (_, turn) => [
          item(`user:${turn}`, turn * 3, `turn ${turn}`, "user_message"),
          {
            ...item(`answer:${turn}`, turn * 3 + 1, `answer ${turn}`),
            messageId: MessageId.make(`message:${turn}`),
          },
          {
            ...item(`tool:${turn}`, turn * 3 + 2, ""),
            type: "command_execution" as const,
            input: "pwd",
            output: "huge output".repeat(1000),
            exitCode: 0,
          },
        ]).flat();
        yield* putItems(items);
        const snapshot = yield* projection.getThreadSnapshot(threadId);
        const cursor = encodeThreadHistoryCursor({
          snapshotSequence: snapshot.snapshotSequence,
          sourceThreadId: threadId,
          sourceItemId: "absent",
          position: items.length,
        });
        const ordinary = yield* projection.getThreadHistoryPage(threadId, cursor);
        assert.equal(ordinary.items[0]?.sourceItemId, "user:25");
        const targeted = yield* projection.getThreadHistoryPage(threadId, cursor, "message:10");
        assert.equal(targeted.items[0]?.sourceItemId, "user:10");
        assert.isUndefined(ordinary.throughEntry);
        assert.deepEqual(targeted.throughEntry, { turnsAway: 34 });
        assert.deepEqual(
          targeted.items.map((row) => row.sourceItemId),
          items.slice(30).map((entry) => entry.id),
        );
        const conversation = yield* projection.getThreadHistoryPage(
          threadId,
          cursor,
          "message:10",
          true,
        );
        assert.equal(conversation.nextCursor, targeted.nextCursor);
        assert.equal(conversation.hasMoreHistory, targeted.hasMoreHistory);
        assert.deepEqual(
          conversation.items.map((row) => row.sourceItemId),
          targeted.items
            .filter((row) => row.item.type !== "command_execution")
            .map((row) => row.sourceItemId),
        );
        assert.equal(conversation.items.length, 70);
        assert.equal(targeted.items.length, 105);
        assert.isTrue(targeted.hasMoreHistory);
        const earlier = yield* projection.getThreadHistoryPage(threadId, targeted.nextCursor!);
        assert.deepEqual(
          earlier.items.map((row) => row.sourceItemId),
          items.slice(0, 30).map((entry) => entry.id),
        );
        assert.isFalse(earlier.hasMoreHistory);
        const capped = yield* projection.getThreadHistoryPage(threadId, cursor, "message:0");
        assert.equal(capped.items[0]?.sourceItemId, "user:5");
        assert.deepEqual(capped.throughEntry, { turnsAway: 44 });
        const onward = yield* projection.getThreadHistoryPage(
          threadId,
          capped.nextCursor!,
          "message:0",
        );
        assert.deepEqual(onward.throughEntry, { turnsAway: 4 });
        const absent = yield* projection.getThreadHistoryPage(
          threadId,
          cursor,
          "another-thread-message",
        );
        assert.deepEqual(absent, { ...ordinary, throughEntry: null });
        // The way to a far entry: the first page finds it, the next ones only have to be as large.
        const wide = yield* projection.getThreadHistoryPage(
          threadId,
          cursor,
          undefined,
          false,
          undefined,
          true,
        );
        const { throughEntry: _throughEntry, ...towardEntry } = capped;
        assert.deepEqual(wide, towardEntry);
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("pages long turns without duplicating or skipping messages", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      const items = Array.from({ length: 45 }, (_, turn) => [
        item(`user:${turn}`, turn * 3, `turn ${turn}`, "user_message"),
        {
          ...item(`steer:${turn}`, turn * 3 + 1, "steer", "user_message"),
          inputIntent: "steer" as const,
        },
        item(
          `answer:${turn}`,
          turn * 3 + 2,
          turn === 40 ? "large ".repeat(200_000) : `answer ${turn}`,
        ),
      ]).flat();
      yield* putItems(items);
      const snapshot = yield* projection.getThreadSnapshot(threadId);
      const rows = snapshot.projection.visibleTurnItems.map((row) => ({
        ...row,
        item: projectTurnItemForWire(row.item),
      }));
      let cursor: string | null = encodeThreadHistoryCursor({
        snapshotSequence: snapshot.snapshotSequence,
        sourceThreadId: threadId,
        sourceItemId: "absent",
        position: rows.length,
      });
      const collected: string[] = [];
      while (cursor !== null) {
        const page: OrchestrationV2ThreadHistoryPage = yield* projection.getThreadHistoryPage(
          threadId,
          cursor,
        );
        assert.deepEqual(page, {
          snapshotSequence: snapshot.snapshotSequence,
          ...selectHistoryPageFromCursor({
            items: rows,
            cursor,
            snapshotSequence: snapshot.snapshotSequence,
          }),
        });
        // A turn larger than the byte budget is split, but only a lone oversized item may exceed it.
        assert.isTrue(
          page.items.length === 1 ||
            Buffer.byteLength(JSON.stringify(page.items), "utf8") <=
              THREAD_HISTORY_PAGE_POLICY.maxEncodedBytes,
        );
        collected.unshift(...page.items.map((row) => String(row.sourceItemId)));
        cursor = page.nextCursor;
      }
      assert.deepEqual(
        collected,
        items.map((entry) => String(entry.id)),
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("enforces fallback item and byte limits and always admits an oversized row", () =>
    Effect.gen(function* () {
      const projection = yield* setup;
      yield* putItems(
        Array.from({ length: 305 }, (_, ordinal) =>
          item(`row:${ordinal}`, ordinal, ordinal < 303 ? "small" : "large ".repeat(200_000)),
        ),
      );
      const snapshot = yield* projection.getThreadSnapshot(threadId);
      const rows = snapshot.projection.visibleTurnItems.map((row) => ({
        ...row,
        item: projectTurnItemForWire(row.item),
      }));
      let cursor: string | null = encodeThreadHistoryCursor({
        snapshotSequence: snapshot.snapshotSequence,
        sourceThreadId: threadId,
        sourceItemId: "absent",
        position: rows.length,
      });
      const sizes: number[] = [];
      while (cursor !== null) {
        const page: OrchestrationV2ThreadHistoryPage = yield* projection.getThreadHistoryPage(
          threadId,
          cursor,
        );
        assert.deepEqual(page, {
          snapshotSequence: snapshot.snapshotSequence,
          ...selectHistoryPageFromCursor({
            items: rows,
            cursor,
            snapshotSequence: snapshot.snapshotSequence,
          }),
        });
        sizes.push(page.items.length);
        cursor = page.nextCursor;
      }
      assert.deepEqual(sizes, [1, 1, 300, 3]);
    }).pipe(Effect.provide(layerTest)),
  );
});

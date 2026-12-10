import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type DecisionCreateInput,
} from "@weave/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Decisions from "./Decisions.ts";

const layer = Decisions.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));

const proposal = (threadId: ThreadId): DecisionCreateInput => ({
  threadId,
  text: "The snapshot suite moves to nightly, except changes under ui/.",
  condition: "only if it still runs on anything touching ui/",
  scope: "thread",
  expiry: { kind: "replaced" },
  questionId: "Q3",
});

const createThread = Effect.fn("Decisions.test.createThread")(function* (
  threadId: ThreadId,
  projectId = "project",
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, provider_instance_id,
        runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES (${threadId}, ${projectId}, 'Thread', 'codex', 'codex', 'auto', 'default', ${now}, ${now}, '{}')
  `;
});

const joinGroup = Effect.fn("Decisions.test.joinGroup")(function* (
  groupId: string,
  threadId: ThreadId,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT OR IGNORE INTO orchestration_group_projection (group_id, payload_json)
    VALUES (${groupId}, ${JSON.stringify({ name: `Group ${groupId.slice(0, 1)}`, kind: "initiative" })})
  `;
  yield* sql`
    INSERT INTO orchestration_group_membership_projection
      (membership_id, group_id, thread_id, thread_environment_id, payload_json)
    VALUES (${`${groupId}:${threadId}`}, ${groupId}, ${threadId}, 'env', '{"relation":"member"}')
  `;
});

it.effect("takes effect only once confirmed, and then reaches the threads its scope names", () =>
  Effect.gen(function* () {
    const decisions = yield* Decisions.Decisions;
    const source = ThreadId.make("decision-source");
    const sibling = ThreadId.make("decision-sibling");
    const elsewhere = ThreadId.make("decision-elsewhere");
    yield* createThread(source);
    yield* createThread(sibling);
    yield* createThread(elsewhere, "other-project");

    const recorded = yield* decisions.create(proposal(source));
    expect(recorded).toMatchObject({
      id: "D-1",
      state: "awaiting",
      scope: { kind: "thread" },
      condition: "only if it still runs on anything touching ui/",
      source: { threadId: source, questionId: "Q3" },
    });
    expect(yield* decisions.inForce(source)).toEqual([]);

    const { scopes } = yield* decisions.list({ threadId: source });
    expect(scopes.map(({ scope, threadCount }) => [scope.kind, threadCount])).toEqual([
      ["thread", 1],
      ["project", 2],
      ["everywhere", 3],
    ]);
    const project = scopes.find(({ scope }) => scope.kind === "project")!.scope;
    const confirmed = yield* decisions.confirm({ id: recorded.id, scope: project });
    expect(confirmed).toMatchObject({ state: "confirmed", scope: project });
    expect((yield* decisions.inForce(sibling)).map(({ id }) => id)).toEqual(["D-1"]);
    expect(yield* decisions.inForce(elsewhere)).toEqual([]);
    expect((yield* decisions.list({ threadId: source })).decisions).toEqual([confirmed]);
    expect((yield* decisions.create(proposal(sibling))).id).toBe("D-2");
  }).pipe(Effect.provide(layer)),
);

it.effect("marks the replaced decision once its replacement is confirmed", () =>
  Effect.gen(function* () {
    const decisions = yield* Decisions.Decisions;
    const threadId = ThreadId.make("decision-replace");
    yield* createThread(threadId);
    const first = yield* decisions.correct({
      id: (yield* decisions.create(proposal(threadId))).id,
      text: "The snapshot suite runs nightly.",
    });
    expect(first).toMatchObject({ state: "confirmed", text: "The snapshot suite runs nightly." });

    const proposed = yield* decisions.create({ ...proposal(threadId), replaces: first.id });
    expect((yield* decisions.inForce(threadId)).map(({ id }) => id)).toEqual([first.id]);
    yield* decisions.confirm({ id: proposed.id });
    expect((yield* decisions.inForce(threadId)).map(({ id }) => id)).toEqual([proposed.id]);

    const third = yield* decisions.replace({ id: proposed.id, text: "Snapshots run weekly." });
    const { decisions: all } = yield* decisions.list({ threadId });
    expect(all.map(({ id, state, replacedBy }) => [id, state, replacedBy])).toEqual([
      [first.id, "replaced", proposed.id],
      [proposed.id, "replaced", third.id],
      [third.id, "confirmed", undefined],
    ]);
    expect(third.replaces).toBe(proposed.id);
  }).pipe(Effect.provide(layer)),
);

it.effect("rejects settling a decision twice, unknown scopes and past expiry dates", () =>
  Effect.gen(function* () {
    const decisions = yield* Decisions.Decisions;
    const threadId = ThreadId.make("decision-errors");
    const outsider = ThreadId.make("decision-outsider");
    yield* createThread(threadId);
    yield* createThread(outsider);
    yield* joinGroup("11111111-1111-4111-8111-111111111111", outsider);
    const code = <A>(effect: Effect.Effect<A, { readonly code: string }>) =>
      Effect.flip(effect).pipe(Effect.map((error) => error.code));

    expect(yield* code(decisions.create({ ...proposal(threadId), scope: "group" }))).toBe("scope");
    const past = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days: 1 }));
    expect(
      yield* code(decisions.create({ ...proposal(threadId), expiry: { kind: "date", at: past } })),
    ).toBe("expiry");

    const recorded = yield* decisions.create(proposal(threadId));
    const otherGroup = (yield* decisions.list({ threadId: outsider })).scopes.find(
      ({ scope }) => scope.kind === "group",
    )!.scope;
    expect(yield* code(decisions.confirm({ id: recorded.id, scope: otherGroup }))).toBe("scope");
    expect(yield* code(decisions.replace({ id: recorded.id, text: "Too early." }))).toBe("state");
    yield* decisions.discard({ id: recorded.id });
    expect(yield* code(decisions.confirm({ id: recorded.id }))).toBe("state");
    expect(yield* code(decisions.confirm({ id: "D-99" }))).toBe("not_found");
    expect(yield* code(decisions.list({ threadId: ThreadId.make("missing") }))).toBe("not_found");
  }).pipe(Effect.provide(layer)),
);

it.effect("reaches the thread's group and lapses on its date", () =>
  Effect.gen(function* () {
    const decisions = yield* Decisions.Decisions;
    const threadId = ThreadId.make("decision-group");
    const member = ThreadId.make("decision-member");
    const nonMember = ThreadId.make("decision-non-member");
    const groupId = "22222222-2222-4222-8222-222222222222";
    for (const id of [threadId, member, nonMember]) yield* createThread(id);
    yield* joinGroup(groupId, threadId);
    yield* joinGroup(groupId, member);

    const at = DateTime.formatIso(DateTime.add(yield* DateTime.now, { days: 1 }));
    const recorded = yield* decisions.create({
      ...proposal(threadId),
      scope: "group",
      expiry: { kind: "date", at },
    });
    expect(recorded.scope).toEqual({ kind: "group", groupId, label: "Group 2" });
    expect(
      (yield* decisions.list({ threadId })).scopes.find(({ scope }) => scope.kind === "group")
        ?.threadCount,
    ).toBe(2);
    yield* decisions.confirm({ id: recorded.id });
    expect((yield* decisions.inForce(member)).map(({ id }) => id)).toEqual([recorded.id]);
    expect(yield* decisions.inForce(nonMember)).toEqual([]);

    yield* TestClock.adjust("1 day");
    expect(yield* decisions.inForce(member)).toEqual([]);
    expect((yield* decisions.list({ threadId })).decisions[0]?.state).toBe("expired");
  }).pipe(Effect.provide(layer)),
);

it.effect("records through MCP for the calling thread and lists only confirmed decisions", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("decision-mcp");
    yield* createThread(threadId);
    const decisions = yield* Decisions.Decisions;
    const server = yield* McpServer.McpServer;
    const clientInfo = { name: "decision-test", version: "1" };
    const client = McpSchema.McpServerClient.of({
      clientId: 1,
      protocolVersion: "2025-06-18",
      clientCapabilities: {},
      clientInfo,
      initializePayload: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo },
      getClient: Effect.die("unused"),
    });
    const call = (name: string, args: Record<string, unknown>) =>
      server.callTool({ name, arguments: args }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("test"),
          requestNamespace: "decision-test",
          issuedAt: 0,
          capabilities: new Set(["orchestration" as const, "questions" as const]),
          client: undefined,
          thread: {
            threadId,
            providerSessionId: "decision-test",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
        }),
        Effect.provideService(McpSchema.McpServerClient, client),
      );

    const recorded = yield* call("decision_record", {
      text: "Benchmarks run only on the shared runner.",
      condition: "never on laptops",
      questionId: "Q1",
    });
    expect(recorded.structuredContent).toEqual({ id: "D-1", state: "awaiting" });
    expect((yield* call("decision_list", {})).structuredContent).toEqual({ decisions: [] });
    yield* decisions.confirm({ id: "D-1" });
    expect((yield* call("decision_list", {})).structuredContent).toEqual({
      decisions: [
        {
          id: "D-1",
          text: "Benchmarks run only on the shared runner.",
          condition: "never on laptops",
          appliesTo: "this thread",
          until: "replaced",
        },
      ],
    });
  }).pipe(
    Effect.provide(
      McpHttpServer.layerDecisionToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(layer),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
          }),
        ),
      ),
    ),
  ),
);

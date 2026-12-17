import {
  CommandId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type RuntimeMode,
  ThreadId,
  ThreadRecordAppliedEntry,
} from "@weave/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer } from "effect/ai";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { addFromUser, steerOverride } from "./overrideSteering.ts";
import * as ThreadRecord from "./ThreadRecord.ts";

const decodeAppliedSync = Schema.decodeUnknownSync(ThreadRecordAppliedEntry);
const decodeApplied = Schema.decodeUnknownEffect(ThreadRecordAppliedEntry);

type SendFailure = ThreadManagement.ThreadManagementError | Orchestrator.OrchestratorV2Error;

/** A fake send path that records each send and, like command receipts, remembers accepted ids. */
const fakeThreads = (
  options: {
    readonly fail?: (threadId: ThreadId) => SendFailure | undefined;
    readonly runtimeMode?: (threadId: ThreadId) => RuntimeMode;
  } = {},
) => {
  const sends: Array<ThreadManagement.ThreadManagementSendInput> = [];
  const accepted = new Set<CommandId>();
  const layer = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Effect.succeed(
        liveThreadShell(threadId, { runtimeMode: options.runtimeMode?.(threadId) ?? "auto" }),
      ),
    commandAccepted: (commandId) => Effect.succeed(accepted.has(commandId)),
    sendToThread: (input) => {
      sends.push(input);
      const failure = options.fail?.(input.threadId);
      if (failure !== undefined) return Effect.fail(failure);
      accepted.add(input.commandId);
      return Effect.succeed({ delivery: "steered" } as never);
    },
  });
  return { sends, layer };
};

const createThread = Effect.fn("overrideSteering.test.createThread")(function* (
  threadId: string,
  options: {
    readonly projectId?: string;
    readonly running?: boolean;
    readonly archived?: boolean;
  } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const projectId = options.projectId ?? "project-a";
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT OR IGNORE INTO projection_projects
      (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, ${`Project ${projectId}`}, ${`/work/${projectId}`}, '[]', ${now}, ${now})
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, provider_instance_id,
        runtime_mode, interaction_mode, created_at, updated_at, archived_at, payload_json)
    VALUES (${threadId}, ${projectId}, 'Thread', 'codex', 'codex', 'auto', 'default', ${now}, ${now},
      ${options.archived === true ? now : null}, '{}')
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
    VALUES (${`run:${threadId}`}, ${threadId}, 1, 'codex',
      ${options.running === false ? "completed" : "running"}, ${now}, '{}')
  `;
  return ThreadId.make(threadId);
});

const override = Effect.fn("overrideSteering.test.override")(function* () {
  const until = DateTime.formatIso(DateTime.add(yield* DateTime.now, { days: 2 }));
  return {
    label: "Stop pushing to main",
    appliesTo: "Pushes in this project",
    text: "Push no commits to main until the release is cut.",
    until,
  };
});

const steeredThreads = (sends: ReadonlyArray<ThreadManagement.ThreadManagementSendInput>) =>
  sends.map(({ threadId }) => threadId);

it.effect("steers an override into the running turns its committed scope reaches", () => {
  const threads = fakeThreads();
  return Effect.gen(function* () {
    const caller = yield* createThread("caller");
    const peer = yield* createThread("peer");
    yield* createThread("idle-peer", { running: false });
    yield* createThread("archived-peer", { archived: true });
    const elsewhere = yield* createThread("elsewhere", { projectId: "project-b" });
    const record = yield* ThreadRecord.ThreadRecord;

    const own = yield* record.applyOverride(
      {
        threadId: caller,
        override: yield* override(),
        reason: "Release freeze",
      },
      caller,
      Effect.void,
    );
    expect(yield* steerOverride(own, { skipThreadId: caller })).toEqual({ threads: [] });
    expect((yield* steerOverride(own)).threads).toEqual([{ threadId: caller, outcome: "steered" }]);

    const project = yield* record.applyOverride(
      {
        threadId: caller,
        override: { ...(yield* override()), label: "Project freeze" },
        scope: "project",
        reason: "Release freeze",
      },
      caller,
      Effect.void,
    );
    const projectDelivery = yield* steerOverride(project, { skipThreadId: caller });
    expect(projectDelivery.threads).toEqual([{ threadId: peer, outcome: "steered" }]);

    const everywhere = yield* record.add(
      { threadId: caller, entry: { kind: "decision", ...(yield* override()), label: "All" } },
      "user",
    );
    const widened = yield* record.rescope(
      {
        threadId: caller,
        id: everywhere.id,
        expectedRevision: everywhere.revision,
        scope: { kind: "everywhere" },
        widening: { threadCount: 4 },
      },
      "user",
    );
    expect((yield* steerOverride(widened)).threads.map(({ threadId }) => threadId)).toEqual([
      caller,
      elsewhere,
      peer,
    ]);

    const sent = threads.sends.at(-1)!;
    expect(sent).toMatchObject({
      origin: { kind: "system", event: "override applied" },
      mode: "steer",
      advisoryOnly: true,
      attachments: [],
      createdBy: "system",
      creationSource: "server",
    });
    expect(sent.replyRequested).toBeUndefined();
    expect(sent.idleCheckin).toBeUndefined();
    expect(sent.text).toContain("All");
    expect(sent.text).toContain("No reply is needed.");
  }).pipe(
    Effect.provide(
      ThreadRecord.layer.pipe(Layer.provideMerge(Sqlite.layerMemory), Layer.merge(threads.layer)),
    ),
  );
});

it.effect("reports each thread's outcome and keeps the override when sends fail", () => {
  const failures: Record<string, SendFailure> = {
    "ended-before-lock": new ThreadManagement.ThreadManagementNoSteerableRunError({
      threadId: ThreadId.make("ended-before-lock"),
      mode: "steer",
    }),
    "ended-under-lock": new Orchestrator.OrchestratorAdvisorySkippedError({
      threadId: ThreadId.make("ended-under-lock"),
      reason: "idle",
    }),
    "waiting-on-user": new Orchestrator.OrchestratorAdvisorySkippedError({
      threadId: ThreadId.make("waiting-on-user"),
      reason: "unavailable",
    }),
    "above-limit": new Orchestrator.OrchestratorThreadAboveModeLimitError({
      commandId: CommandId.make("command"),
      threadId: ThreadId.make("above-limit"),
      mode: "runtime",
      runtimeMode: "full-access",
      interactionMode: "default",
    }),
    broken: new ThreadManagement.ThreadManagementProjectionLoadError({
      projectId: ProjectId.make("project-a"),
      threadId: ThreadId.make("broken"),
      cause: "unreadable",
    }),
  };
  const threads = fakeThreads({ fail: (threadId) => failures[threadId] });
  return Effect.gen(function* () {
    const caller = yield* createThread("caller", { running: false });
    for (const threadId of Object.keys(failures)) yield* createThread(threadId);
    const record = yield* ThreadRecord.ThreadRecord;
    const applied = yield* record.applyOverride(
      {
        threadId: caller,
        override: yield* override(),
        scope: "project",
        reason: "Release freeze",
      },
      caller,
      Effect.void,
    );

    const delivery = yield* steerOverride(applied);

    expect(Object.fromEntries(delivery.threads.map((t) => [t.threadId, t.outcome]))).toEqual({
      "above-limit": "not_permitted",
      broken: "failed",
      "ended-before-lock": "turn_ended",
      "ended-under-lock": "turn_ended",
      "waiting-on-user": "unavailable",
    });
    const page = yield* record.read({ threadId: caller });
    expect(page.entries.map(({ id, state }) => [id, state])).toEqual([[applied.id, "active"]]);
  }).pipe(
    Effect.provide(
      ThreadRecord.layer.pipe(Layer.provideMerge(Sqlite.layerMemory), Layer.merge(threads.layer)),
    ),
  );
});

it.effect("sends nothing twice on retry and nothing for an override no longer in force", () => {
  const threads = fakeThreads();
  return Effect.gen(function* () {
    const caller = yield* createThread("caller");
    const peer = yield* createThread("peer");
    const record = yield* ThreadRecord.ThreadRecord;
    const input = {
      threadId: caller,
      id: "33333333-3333-4333-8333-333333333333",
      override: yield* override(),
      scope: "project" as const,
      reason: "Release freeze",
    };

    const first = yield* steerOverride(yield* record.applyOverride(input, caller, Effect.void), {
      skipThreadId: caller,
    });
    const retried = yield* steerOverride(yield* record.applyOverride(input, caller, Effect.void), {
      skipThreadId: caller,
    });
    expect(first.threads).toEqual([{ threadId: peer, outcome: "steered" }]);
    expect(retried).toEqual(first);
    expect(steeredThreads(threads.sends)).toEqual([peer]);

    const ended = yield* record.endOverride(
      {
        threadId: caller,
        id: input.id,
        expectedRevision: 1,
        reason: "Released",
      },
      caller,
      Effect.void,
    );
    expect(yield* steerOverride(ended)).toEqual({ threads: [] });
    expect(threads.sends).toHaveLength(1);
  }).pipe(
    Effect.provide(
      ThreadRecord.layer.pipe(Layer.provideMerge(Sqlite.layerMemory), Layer.merge(threads.layer)),
    ),
  );
});

it.effect("replays an agent's override as first applied after the user edits and widens it", () => {
  const threads = fakeThreads();
  return Effect.gen(function* () {
    const lead = yield* createThread("lead");
    const workerThread = yield* createThread("worker");
    const peer = yield* createThread("peer");
    const record = yield* ThreadRecord.ThreadRecord;
    const noBroadAccess = Effect.fail("no environment access" as const);
    const applyFor = (id: string) => ({
      threadId: workerThread,
      id,
      override: {
        label: "Stop pushing to main",
        appliesTo: "Pushes in this project",
        text: "Push no commits to main until the release is cut.",
        until: "2999-01-01T00:00:00.000Z",
      },
      reason: "Release freeze",
    });
    const editAndWiden = Effect.fn("editAndWiden")(function* (id: string) {
      const revised = yield* record.revise(
        {
          threadId: workerThread,
          id,
          expectedRevision: 1,
          entry: {
            kind: "decision",
            label: "Push freely",
            appliesTo: "Pushes in this project",
            text: "Push anything to main.",
            until: "2999-01-01T00:00:00.000Z",
          },
        },
        "user",
      );
      return yield* record.rescope(
        {
          threadId: workerThread,
          id,
          expectedRevision: revised.revision,
          scope: { kind: "everywhere" },
          widening: { threadCount: 3 },
        },
        "user",
      );
    });

    // Delivered once, then edited and widened: the retry reports the first revision and sends
    // nothing more.
    const delivered = applyFor("55555555-5555-4555-8555-555555555555");
    const first = yield* record.applyOverride(delivered, lead, Effect.void);
    const firstDelivery = yield* steerOverride(first, { skipThreadId: lead });
    expect(firstDelivery.threads).toEqual([{ threadId: workerThread, outcome: "steered" }]);
    yield* editAndWiden(delivered.id);
    const retried = yield* record.applyOverride(delivered, lead, noBroadAccess);
    expect(retried).toMatchObject({ revision: 1, state: "active", text: first.text });
    expect(retried.scope).toBeUndefined();
    expect(yield* steerOverride(retried, { skipThreadId: lead })).toEqual(firstDelivery);

    // Never delivered before the edit: the retry sends neither the old nor the new wording.
    const undelivered = applyFor("66666666-6666-4666-8666-666666666666");
    yield* record.applyOverride(undelivered, lead, Effect.void);
    const widened = yield* editAndWiden(undelivered.id);
    const late = yield* record.applyOverride(undelivered, lead, noBroadAccess);
    expect(late).toMatchObject({ revision: 1, state: "active" });
    expect(late.scope).toBeUndefined();
    expect((yield* steerOverride(late, { skipThreadId: lead })).threads).toEqual([
      { threadId: workerThread, outcome: "unavailable" },
    ]);
    expect(steeredThreads(threads.sends)).toEqual([workerThread]);
    expect(threads.sends.some(({ threadId }) => threadId === peer)).toBe(false);

    // Withdrawn by the user: the retry reports it withdrawn and sends nothing.
    yield* record.retire(
      { threadId: workerThread, id: undelivered.id, expectedRevision: widened.revision },
      "user",
    );
    const withdrawn = yield* record.applyOverride(undelivered, lead, Effect.void);
    expect(withdrawn.state).toBe("retired");
    expect(yield* steerOverride(withdrawn, { skipThreadId: lead })).toEqual({ threads: [] });

    // A project-wide retry still needs the caller's access to reach beyond one thread.
    const projectWide = {
      ...applyFor("77777777-7777-4777-8777-777777777777"),
      scope: "project" as const,
    };
    yield* record.applyOverride(projectWide, lead, Effect.void);
    expect(yield* Effect.flip(record.applyOverride(projectWide, lead, noBroadAccess))).toBe(
      "no environment access",
    );
    expect(threads.sends).toHaveLength(1);
  }).pipe(
    Effect.provide(
      ThreadRecord.layer.pipe(Layer.provideMerge(Sqlite.layerMemory), Layer.merge(threads.layer)),
    ),
  );
});

it.effect("replays a user's widened override after its reach changes, but never a new one", () => {
  const threads = fakeThreads();
  return Effect.gen(function* () {
    const own = yield* createThread("own");
    const peer = yield* createThread("peer");
    const record = yield* ThreadRecord.ThreadRecord;
    const project = {
      kind: "project" as const,
      projectId: ProjectId.make("project-a"),
      label: "Project project-a",
    };
    const input = {
      threadId: own,
      id: "88888888-8888-4888-8888-888888888888",
      entry: { kind: "decision" as const, ...(yield* override()) },
      scope: project,
      widening: { threadCount: 2 },
      sendImmediately: true,
    };
    const first = yield* addFromUser(input);
    expect(decodeAppliedSync(first).immediateDelivery?.threads).toEqual([
      { threadId: own, outcome: "steered" },
      { threadId: peer, outcome: "steered" },
    ]);
    yield* createThread("joined", { running: false });

    const retried = yield* addFromUser(input);
    expect(retried).toMatchObject({ id: first.id, revision: 1, scope: project });
    expect(threads.sends).toHaveLength(2);
    const moved = yield* Effect.flip(
      addFromUser({ ...input, scope: { kind: "everywhere" }, widening: { threadCount: 3 } }),
    );
    expect(moved.code).toBe("conflict");
    const fresh = yield* Effect.flip(
      addFromUser({ ...input, id: "99999999-9999-4999-8999-999999999999" }),
    );
    expect(fresh.code).toBe("widen");
    expect((yield* record.read({ threadId: own })).entries.map(({ id }) => id)).toEqual([first.id]);
  }).pipe(
    Effect.provide(
      ThreadRecord.layer.pipe(Layer.provideMerge(Sqlite.layerMemory), Layer.merge(threads.layer)),
    ),
  );
});

it.effect("sends a user's override at once only when asked and only when it ends", () => {
  const threads = fakeThreads();
  return Effect.gen(function* () {
    const threadId = yield* createThread("user-thread");
    const record = yield* ThreadRecord.ThreadRecord;
    const { until: _until, ...undated } = yield* override();

    const refused = yield* Effect.flip(
      addFromUser({
        threadId,
        entry: { kind: "instruction", ...undated },
        sendImmediately: true,
      }),
    );
    expect(refused.code).toBe("invalid");
    expect((yield* record.read({ threadId })).entries).toEqual([]);

    const later = yield* addFromUser({
      threadId,
      entry: { kind: "decision", ...(yield* override()), label: "Later" },
    });
    expect("immediateDelivery" in later).toBe(false);
    expect(threads.sends).toEqual([]);

    const now = yield* addFromUser({
      threadId,
      entry: { kind: "decision", ...(yield* override()) },
      sendImmediately: true,
    });
    expect(now).toMatchObject({ state: "active", author: "user" });
    expect(now).toHaveProperty("immediateDelivery", {
      threads: [{ threadId, outcome: "steered" }],
    });
  }).pipe(
    Effect.provide(
      ThreadRecord.layer.pipe(Layer.provideMerge(Sqlite.layerMemory), Layer.merge(threads.layer)),
    ),
  );
});

it.effect("writes a user's override in the scope asked for and sends it only there", () => {
  const threads = fakeThreads();
  return Effect.gen(function* () {
    const own = yield* createThread("own");
    const peer = yield* createThread("peer");
    const elsewhere = yield* createThread("elsewhere", { projectId: "project-b" });
    const record = yield* ThreadRecord.ThreadRecord;
    const project = {
      kind: "project" as const,
      projectId: ProjectId.make("project-a"),
      label: "Project project-a",
    };
    const entry = { kind: "decision" as const, ...(yield* override()) };
    const sentTo = (delivery: unknown) =>
      decodeAppliedSync(delivery).immediateDelivery?.threads.map(({ threadId }) => threadId);

    const thread = yield* addFromUser({
      threadId: own,
      entry: { ...entry, label: "Thread" },
      sendImmediately: true,
    });
    expect(thread.scope).toBeUndefined();
    expect(sentTo(thread)).toEqual([own]);

    const unconfirmed = yield* Effect.flip(
      addFromUser({ threadId: own, entry: { ...entry, label: "Project" }, scope: project }),
    );
    expect(unconfirmed.code).toBe("widen");
    const stale = yield* Effect.flip(
      addFromUser({
        threadId: own,
        entry: { ...entry, label: "Project" },
        scope: project,
        widening: { threadCount: 3 },
      }),
    );
    expect(stale.code).toBe("widen");
    const { until: _until, ...undated } = entry;
    const standing = yield* Effect.flip(
      addFromUser({
        threadId: own,
        entry: { ...undated, label: "Standing" },
        scope: project,
        widening: { threadCount: 2 },
      }),
    );
    expect(standing.code).toBe("scope");
    expect((yield* record.read({ threadId: own })).entries.map(({ label }) => label)).toEqual([
      "Thread",
    ]);

    const projectInput = {
      threadId: own,
      id: "44444444-4444-4444-8444-444444444444",
      entry: { ...entry, label: "Project" },
      scope: project,
      widening: { threadCount: 2 },
      sendImmediately: true,
    };
    const projectWide = yield* addFromUser(projectInput);
    expect(projectWide).toMatchObject({ scope: project, revision: 1, state: "active" });
    expect(sentTo(projectWide)).toEqual([own, peer]);
    const retried = yield* addFromUser(projectInput);
    expect(retried).toMatchObject({ id: projectWide.id, revision: 1, scope: project });
    expect(sentTo(retried)).toEqual([own, peer]);
    const moved = yield* Effect.flip(
      addFromUser({ ...projectInput, scope: { kind: "everywhere" }, widening: { threadCount: 3 } }),
    );
    expect(moved.code).toBe("conflict");

    const everywhere = yield* addFromUser({
      threadId: own,
      entry: { ...entry, label: "Everywhere" },
      scope: { kind: "everywhere" },
      widening: { threadCount: 3 },
      sendImmediately: true,
    });
    expect(everywhere.scope).toEqual({ kind: "everywhere" });
    expect(sentTo(everywhere)).toEqual([elsewhere, own, peer]);
    expect(threads.sends.filter(({ threadId }) => threadId === peer)).toHaveLength(2);
  }).pipe(
    Effect.provide(
      ThreadRecord.layer.pipe(Layer.provideMerge(Sqlite.layerMemory), Layer.merge(threads.layer)),
    ),
  );
});

/** Calls override_apply as an agent in `threadId`. */
const mcpCaller = Effect.fn("overrideSteering.test.mcpCaller")(function* (threadId: ThreadId) {
  const server = yield* McpServer.McpServer;
  const clientInfo = { name: "override-test", version: "1" };
  const client = McpSchema.McpServerClient.of({
    clientId: 1,
    protocolVersion: "2025-06-18",
    clientCapabilities: {},
    clientInfo,
    initializePayload: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo },
    getClient: Effect.die("unused"),
  });
  return (args: Record<string, unknown>) =>
    server.callTool({ name: "override_apply", arguments: args }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("test"),
        requestNamespace: "override-test",
        issuedAt: 0,
        capabilities: new Set(["orchestration" as const]),
        client: undefined,
        thread: {
          threadId,
          providerSessionId: "override-test",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
      }),
      Effect.provideService(McpSchema.McpServerClient, client),
    );
});

it.effect("lets an agent send its override at once only where it may reach every thread", () => {
  const threads = fakeThreads({
    runtimeMode: (threadId) => (threadId === "limited-caller" ? "auto" : "full-access"),
  });
  return Effect.gen(function* () {
    const caller = yield* createThread("agent-caller");
    const limited = yield* createThread("limited-caller");
    const peer = yield* createThread("peer");
    const input = { override: yield* override(), scope: "project", reason: "Release freeze" };

    const refused = yield* (yield* mcpCaller(limited))({ ...input, sendImmediately: true });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain("full-access/default");
    expect(threads.sends).toEqual([]);

    const call = yield* mcpCaller(caller);
    const apply = (args: Record<string, unknown>) =>
      call(args).pipe(Effect.flatMap((result) => decodeApplied(result.structuredContent)));
    const quiet = yield* apply(input);
    expect(quiet.immediateDelivery).toBeUndefined();
    expect(threads.sends).toEqual([]);

    const sent = yield* apply({
      ...input,
      override: { ...input.override, label: "Now" },
      sendImmediately: true,
    });
    expect(sent).toMatchObject({ state: "active", author: "agent", overrideChange: {} });
    expect(sent.immediateDelivery?.threads).toEqual([
      { threadId: limited, outcome: "steered" },
      { threadId: peer, outcome: "steered" },
    ]);
    expect(steeredThreads(threads.sends)).toEqual([limited, peer]);
  }).pipe(
    Effect.provide(
      McpHttpServer.layerThreadRecordToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(ThreadRecord.layer.pipe(Layer.provideMerge(Sqlite.layerMemory))),
        Layer.provideMerge(threads.layer),
      ),
    ),
  );
});

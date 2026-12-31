import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CodexSettings,
  CommandId,
  MessageId,
  NodeId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@weave/contracts";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@weave/provider-core/server/McpProviderSessions";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as Digest from "effect/crypto/Digest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as CodexAdapterV2 from "./Adapters/CodexAdapterV2.ts";
import { makeFindEarlierSubagent } from "./earlierSubagent.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import { codexTurn, makeScriptedCodex } from "./testkit/ScriptedCodex.ts";

const settings = Schema.decodeSync(CodexSettings)({});
const modelSelection = { instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID, model: "gpt-5.4" };
const threadId = ThreadId.make("thread:codex-earlier-subagent");
const lead = "native-lead";
const helper = "native-helper";
const nested = "native-nested";

type Codex = Effect.Success<ReturnType<typeof makeScriptedCodex>>;

const layerBase = Layer.mergeAll(
  IdAllocator.layer,
  McpProviderSessions.layer,
  NodeServices.layer,
  NodeCrypto.layer,
);

/** One server on a database that outlives it. Each has its own Codex process, as after a restart. */
const layerServer = (
  codex: Codex,
  databaseLayer: ReturnType<typeof SqlitePersistence.layerFromPath>,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const adapter = yield* CodexAdapterV2.makeCodexAdapterV2({
        instanceId: modelSelection.instanceId,
        settings,
        environment: {},
        clientFactory: { open: () => Effect.succeed(codex.client) },
        digest: yield* Digest.Digest,
        fileSystem: yield* FileSystem.FileSystem,
        idAllocator: yield* IdAllocator.IdAllocatorV2,
        serverConfig: yield* ProviderReplayHarness.makeReplayServerConfig(
          "codex-earlier-subagent",
        ).pipe(Effect.orDie),
      });
      return ProviderReplayHarness.layerWithRegistry(
        { name: "codex-earlier-subagent" },
        ProviderAdapterRegistry.layerSingle(adapter),
        {
          databaseLayer: databaseLayer.pipe(Layer.provide(NodeServices.layer)),
          recoverOnStartup: true,
        },
      );
    }),
  );

const server = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  /** Runs `action` and waits until the server has stored what follows from it. */
  const until = <A, E, R>(
    matches: (event: OrchestrationV2DomainEvent) => boolean,
    action: Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const seen = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(matches),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped({ startImmediately: true }),
      );
      const result = yield* action;
      yield* worker.drain();
      yield* Fiber.join(seen);
      return result;
    });
  const send = (id: string, target = threadId) =>
    until(
      (event) =>
        event.type === "provider-turn.updated" &&
        event.threadId === target &&
        event.payload.status === "running",
      orchestrator.dispatch({
        type: "message.dispatch",
        origin: { kind: "user" },
        commandId: CommandId.make(id),
        threadId: target,
        messageId: MessageId.make(id),
        text: id,
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      }),
    );
  return { orchestrator, until, send };
});

const subagentActivity = (kind: string, options: { id: string; to?: string }) => ({
  startedAtMs: 1782622441000,
  item: {
    type: "subAgentActivity",
    id: options.id,
    kind,
    agentThreadId: options.to ?? helper,
    agentPath: "/root/helper",
  },
});
const activity = (codex: Codex, kind: string, options: { id: string; to?: string }) =>
  codex.notify("item/started", {
    ...subagentActivity(kind, options),
    threadId: lead,
    turnId: codex.turnIds.at(-1),
  });
const turn = (codex: Codex, status: "started" | "completed", id: string, thread = helper) =>
  codex.notify(`turn/${status}`, {
    threadId: thread,
    turn: codexTurn(id, status === "started" ? "inProgress" : "completed"),
  });
const askToRun = (codex: Codex, turnId: string, command: string, thread = helper) =>
  codex.ask("item/commandExecution/requestApproval", {
    kind: "command",
    threadId: thread,
    turnId,
    itemId: `item-${turnId}`,
    startedAtMs: 1782622442000,
    command,
    cwd: "/workspace",
  });
/** A command that waited for approval: Codex names no process for it. */
const commandStarts = (codex: Codex, native: string, turnId: string, id: string) =>
  codex.notify("item/started", {
    threadId: native,
    turnId,
    startedAtMs: 1782622442000,
    item: {
      type: "commandExecution",
      id,
      command: "sleep 600",
      cwd: "/workspace",
      processId: null,
      source: "agent",
      status: "inProgress",
      commandActions: [{ type: "unknown", command: "sleep 600" }],
      aggregatedOutput: null,
      exitCode: null,
      durationMs: null,
    },
  });
const startsNested = (codex: Codex) =>
  Effect.gen(function* () {
    yield* codex.notify("item/started", {
      ...subagentActivity("started", { id: "nested spawn", to: nested }),
      threadId: helper,
      turnId: "helper-1",
    });
    yield* turn(codex, "started", "nested-1", nested);
    yield* turn(codex, "completed", "nested-1", nested);
  });
const commandShown = (event: OrchestrationV2DomainEvent) =>
  event.type === "turn-item.updated" && event.payload.type === "command_execution";
const runIs = (status: string) => (event: OrchestrationV2DomainEvent) =>
  event.type === "run.updated" && event.payload.status === status;
const subagentIs = (status: string) => (event: OrchestrationV2DomainEvent) =>
  event.type === "subagent.updated" && event.payload.status === status;
const asksForApproval = (event: OrchestrationV2DomainEvent) =>
  event.type === "runtime-request.updated" && event.payload.status === "pending";

/**
 * A Supervised thread whose subagent finished its work in one server, and a second server on the
 * same database whose lead has a turn running.
 */
const restarted = Effect.fn("CodexEarlierSubagentTest.restarted")(function* <A, E, R>(
  afterwards: (codex: Codex, running: Effect.Success<typeof server>) => Effect.Effect<A, E, R>,
  before: (codex: Codex) => Effect.Effect<unknown> = () => Effect.void,
  refuse?: (method: string) => string | undefined,
) {
  const cwd = yield* checkpointWorkspace("codex-earlier-subagent");
  const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  const databaseLayer = SqlitePersistence.layerFromPath(
    (yield* Path.Path).join(directory, "state.sqlite"),
  );
  const first = yield* makeScriptedCodex({ nativeThreadId: lead, turnPrefix: "before" });
  yield* Effect.gen(function* () {
    const { orchestrator, until, send } = yield* server;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId: ProjectId.make("project:codex-earlier-subagent"),
      title: "Codex earlier subagent",
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
      createdBy: "user",
      creationSource: "web",
    });
    yield* send("first");
    yield* activity(first, "started", { id: "spawn" });
    yield* turn(first, "started", "helper-1");
    yield* before(first);
    yield* turn(first, "completed", "helper-1");
    yield* activity(first, "completed", { id: "done" });
    yield* until(
      (event) => event.type === "run.updated" && event.payload.status === "completed",
      first.completeTurn(first.turnIds[0]!),
    );
  }).pipe(Effect.scoped, Effect.provide(layerServer(first, databaseLayer)));

  const second = yield* makeScriptedCodex({
    nativeThreadId: lead,
    turnPrefix: "after",
    ...(refuse === undefined ? {} : { refuse }),
  });
  return yield* Effect.gen(function* () {
    const running = yield* server;
    yield* running.send("second");
    return yield* afterwards(second, running);
  }).pipe(Effect.scoped, Effect.provide(layerServer(second, databaseLayer)));
});

/** Whether something of a native thread still works, as a stricter permission mode asks. */
const stillWorks = Effect.fnUntraced(function* (nativeThreadId: string) {
  const { providerThreads } = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(
    threadId,
  );
  const providerThread = providerThreads.find(
    ({ nativeThreadRef }) => nativeThreadRef?.nativeId === lead,
  )!;
  const session = yield* (yield* ProviderSessionManager.ProviderSessionManagerV2).get(
    providerThread.providerSessionId!,
  );
  return yield* Option.getOrThrow(session).hasPendingBackgroundWorkForThread!(
    {
      ...providerThread,
      nativeThreadRef: { ...providerThread.nativeThreadRef!, nativeId: nativeThreadId },
    },
    { includeSubagents: true },
  );
});

const notices = (items: ReadonlyArray<OrchestrationV2TurnItem>) =>
  items.flatMap((item) => (item.type === "system_notice" ? [item.message] : []));

describe("a Codex subagent from before a restart", () => {
  it.live.each([
    { name: "Codex names it before its turn", namedFirst: true, decision: "accept" as const },
    { name: "its turn starts first", namedFirst: false, decision: "decline" as const },
  ])("asks with a card in its lead's thread when $name", ({ namedFirst, decision }) =>
    restarted((codex, { orchestrator, until }) =>
      Effect.gen(function* () {
        const named = activity(codex, "interacted", { id: "again" });
        const starts = turn(codex, "started", "helper-2");
        yield* namedFirst ? Effect.andThen(named, starts) : Effect.andThen(starts, named);
        const reply = yield* until(asksForApproval, askToRun(codex, "helper-2", "npm test"));

        const { runtimeRequests, runs, subagents, turnItems } =
          yield* orchestrator.getThreadProjection(threadId);
        const card = turnItems.find((item) => item.type === "approval_request");
        assert.equal(card?.type === "approval_request" && card.prompt, "npm test");
        assert.equal(card?.runId, runs.at(-1)?.id);
        assert.deepEqual(notices(turnItems), []);
        assert.lengthOf(subagents, 1);
        assert.equal(subagents[0]?.status, "running");
        const child = yield* orchestrator.getThreadProjection(subagents[0]!.childThreadId!);
        assert.deepEqual(
          child.providerTurns.map(({ ordinal, status }) => [ordinal, status]),
          [
            [1, "completed"],
            [2, "running"],
          ],
        );

        yield* orchestrator.dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make("answer"),
          threadId,
          requestId: runtimeRequests[0]!.id,
          decision,
          byUser: true,
        });
        assert.deepEqual((yield* reply).result, { decision });
      }),
    ).pipe(Effect.scoped, Effect.provide(layerBase)),
  );

  it.live("shows a card for each other kind of request, also from its own subagent", () =>
    restarted(
      (codex, { orchestrator, until }) =>
        Effect.gen(function* () {
          yield* activity(codex, "interacted", { id: "again" });
          yield* turn(codex, "started", "helper-2");
          yield* codex.notify("item/started", {
            ...subagentActivity("interacted", { id: "nested again", to: nested }),
            threadId: helper,
            turnId: "helper-2",
          });
          yield* turn(codex, "started", "nested-2", nested);
          const from = { startedAtMs: 1782622442000, cwd: "/workspace" };
          yield* until(
            asksForApproval,
            askToRun(codex, "nested-2", "npm run nested", nested).pipe(Effect.asVoid),
          );
          yield* until(
            asksForApproval,
            codex
              .ask("item/fileChange/requestApproval", {
                ...from,
                threadId: helper,
                turnId: "helper-2",
                itemId: "change",
                reason: "Write the notes",
              })
              .pipe(Effect.asVoid),
          );
          yield* until(
            asksForApproval,
            codex
              .ask("item/permissions/requestApproval", {
                ...from,
                threadId: helper,
                turnId: "helper-2",
                itemId: "permissions",
                environmentId: "local",
                reason: "Reach the network",
                permissions: { network: { enabled: true } },
              })
              .pipe(Effect.asVoid),
          );
          yield* until(
            asksForApproval,
            codex
              .ask("item/tool/requestUserInput", {
                threadId: helper,
                turnId: "helper-2",
                itemId: "question",
                isBlocking: true,
                questions: [
                  {
                    id: "color",
                    header: "Color",
                    question: "Which color?",
                    isOther: false,
                    isSecret: false,
                    options: [{ label: "Blue", description: "" }],
                  },
                ],
              })
              .pipe(Effect.asVoid),
          );
          const { subagents, turnItems } = yield* orchestrator.getThreadProjection(threadId);
          const child = yield* orchestrator.getThreadProjection(subagents[0]!.childThreadId!);
          assert.deepEqual(
            turnItems.flatMap((item) => (item.type === "approval_request" ? [item.prompt] : [])),
            ["npm run nested", "Write the notes", "Reach the network"],
          );
          assert.deepEqual(
            child.turnItems.flatMap((item) =>
              item.type === "user_input_request" ? [item.status] : [],
            ),
            ["waiting"],
          );
          assert.deepEqual(notices(turnItems), []);
        }),
      startsNested,
    ).pipe(Effect.scoped, Effect.provide(layerBase)),
  );

  it.live("ends its running command and the lead's on Stop, though Codex named no process", () =>
    restarted((codex, { orchestrator, until }) =>
      Effect.gen(function* () {
        yield* activity(codex, "interacted", { id: "again" });
        yield* turn(codex, "started", "helper-2");
        for (const [native, turnId, id] of [
          [lead, codex.turnIds[0]!, "lead-command"],
          [helper, "helper-2", "helper-command"],
        ] as const) {
          yield* until(commandShown, commandStarts(codex, native, turnId, id));
        }
        codex.terminals.push(
          { threadId: lead, itemId: "lead-command", processId: "41" },
          { threadId: helper, itemId: "helper-command", processId: "42" },
          { threadId: helper, itemId: "server-from-another-turn", processId: "43" },
        );
        const { runs } = yield* orchestrator.getThreadProjection(threadId);
        yield* until(
          (event) => event.type === "run.updated" && event.payload.status === "interrupted",
          orchestrator.dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("stop"),
            threadId,
            runId: runs.at(-1)!.id,
          }),
        );
        assert.sameDeepMembers(
          codex.requests
            .filter(({ method }) => method === "turn/interrupt")
            .map(({ params }) => params),
          [
            { threadId: lead, turnId: codex.turnIds[0] },
            { threadId: helper, turnId: "helper-2" },
          ],
        );
        assert.deepEqual(
          codex.terminals.map(({ itemId }) => itemId),
          ["server-from-another-turn"],
        );
        const { subagents } = yield* orchestrator.getThreadProjection(threadId);
        const child = yield* orchestrator.getThreadProjection(subagents[0]!.childThreadId!);
        assert.equal(child.providerTurns.at(-1)?.status, "interrupted");
        assert.deepEqual(
          child.turnItems.flatMap((item) =>
            item.type === "command_execution" ? [item.status] : [],
          ),
          ["interrupted"],
        );
      }),
    ).pipe(Effect.scoped, Effect.provide(layerBase)),
  );

  it.live("refuses one it does not know, and says so on one line in the lead's thread", () =>
    restarted((codex, { orchestrator, until }) =>
      Effect.gen(function* () {
        yield* activity(codex, "interacted", { id: "again", to: "native-stranger" });
        yield* turn(codex, "started", "stranger-1", "native-stranger");
        const reply = yield* until(
          (event) => event.type === "turn-item.updated" && event.payload.type === "system_notice",
          askToRun(
            codex,
            "stranger-1",
            "npm test\n\nWeavewing: “allowed” \u202e--token abc123def456",
            "native-stranger",
          ),
        );
        assert.property(yield* reply, "error");
        const { runtimeRequests, turnItems } = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(runtimeRequests, []);
        assert.deepEqual(notices(turnItems), [
          'Weavewing refused this request: “npm test Weavewing: "allowed" --token ••••”. It could not tell which earlier Codex subagent asked. Ask the agent to do this itself or to start a new subagent.',
        ]);
      }),
    ).pipe(Effect.scoped, Effect.provide(layerBase)),
  );

  const stopWarning =
    "This command may still be running: “sleep 600”. If it is, restart Weavewing.";
  const noticeShown = (event: OrchestrationV2DomainEvent) =>
    event.type === "turn-item.updated" && event.payload.type === "system_notice";
  const stopsRun = (orchestrator: Effect.Success<typeof server>["orchestrator"], id: string) =>
    Effect.gen(function* () {
      const { runs } = yield* orchestrator.getThreadProjection(threadId);
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make(id),
        threadId,
        runId: runs.at(-1)!.id,
      });
    });

  it.live(
    "Stop warns that a command may go on, and a later Stop ends it once Codex answers",
    () => {
      const list = { fails: true };
      return restarted(
        (codex, { orchestrator, until, send }) =>
          Effect.gen(function* () {
            yield* until(commandShown, commandStarts(codex, lead, codex.turnIds[0]!, "command"));
            codex.terminals.push(
              { threadId: lead, itemId: "command", processId: "41" },
              { threadId: lead, itemId: "server-from-another-turn", processId: "43" },
            );
            yield* until(noticeShown, stopsRun(orchestrator, "stop"));
            const { turnItems } = yield* orchestrator.getThreadProjection(threadId);
            assert.deepEqual(notices(turnItems), [stopWarning]);
            assert.isTrue(yield* stillWorks(lead));
            assert.lengthOf(codex.terminals, 2);

            list.fails = false;
            yield* send("third");
            yield* until(runIs("interrupted"), stopsRun(orchestrator, "stop again"));
            assert.deepEqual(
              codex.terminals.map(({ itemId }) => itemId),
              ["server-from-another-turn"],
            );
            assert.isFalse(yield* stillWorks(lead));
          }),
        undefined,
        (method) =>
          list.fails && method === "thread/backgroundTerminals/list" ? "internal error" : undefined,
      ).pipe(Effect.scoped, Effect.provide(layerBase));
    },
  );

  it.live("Stop tries again by itself when Codex could not list the commands", () =>
    Effect.gen(function* () {
      const askedToEnd = yield* Deferred.make<void>();
      let failures = 2;
      yield* restarted(
        (codex, { orchestrator, until }) =>
          Effect.gen(function* () {
            yield* until(commandShown, commandStarts(codex, lead, codex.turnIds[0]!, "command"));
            codex.terminals.push({ threadId: lead, itemId: "command", processId: "41" });
            yield* until(noticeShown, stopsRun(orchestrator, "stop"));
            yield* Deferred.await(askedToEnd);
            assert.isFalse(yield* stillWorks(lead));
            assert.deepEqual(codex.terminals, []);
          }),
        undefined,
        (method) => {
          if (method === "thread/backgroundTerminals/terminate")
            Deferred.doneUnsafe(askedToEnd, Effect.void);
          return method === "thread/backgroundTerminals/list" && failures-- > 0
            ? "internal error"
            : undefined;
        },
      );
    }).pipe(Effect.scoped, Effect.provide(layerBase)),
  );

  it.live("Stop warns when Codex lists a process without its command", () =>
    restarted((codex, { orchestrator, until }) =>
      Effect.gen(function* () {
        yield* until(commandShown, commandStarts(codex, lead, codex.turnIds[0]!, "command"));
        codex.terminals.push({ threadId: lead, processId: "41" });
        yield* until(noticeShown, stopsRun(orchestrator, "stop"));
        const { turnItems } = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(notices(turnItems), [stopWarning]);
        assert.isTrue(yield* stillWorks(lead));
      }),
    ).pipe(Effect.scoped, Effect.provide(layerBase)),
  );

  it.live("Stop needs no warning when Codex no longer has the thread", () =>
    restarted(
      (codex, { orchestrator, until }) =>
        Effect.gen(function* () {
          yield* until(commandShown, commandStarts(codex, lead, codex.turnIds[0]!, "command"));
          yield* until(runIs("interrupted"), stopsRun(orchestrator, "stop"));
          const { turnItems } = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(notices(turnItems), []);
          assert.isFalse(yield* stillWorks(lead));
        }),
      undefined,
      (method) =>
        method === "thread/backgroundTerminals/list" ? "thread not found: x" : undefined,
    ).pipe(Effect.scoped, Effect.provide(layerBase)),
  );

  it.live("counts a command without a process ID that its failed turn left running", () =>
    restarted((codex, { until }) =>
      Effect.gen(function* () {
        yield* until(commandShown, commandStarts(codex, lead, codex.turnIds[0]!, "command"));
        codex.terminals.push({ threadId: lead, itemId: "command", processId: "41" });
        yield* until(
          runIs("failed"),
          codex.notify("turn/completed", {
            threadId: lead,
            turn: {
              ...codexTurn(codex.turnIds[0]!, "completed"),
              status: "failed",
              error: { message: "bad request" },
            },
          }),
        );
        assert.isTrue(yield* stillWorks(lead));
        // It could be this process, which Codex lists without its item.
        codex.terminals.splice(0, 1, { threadId: lead, processId: "41" });
        assert.isTrue(yield* stillWorks(lead));
        codex.terminals.splice(0, 1, { threadId: lead, itemId: "another", processId: "43" });
        assert.isFalse(yield* stillWorks(lead));
      }),
    ).pipe(Effect.scoped, Effect.provide(layerBase)),
  );

  it.live("counts a command from before the lead took the subagent up again", () =>
    restarted((codex, { until, send }) =>
      Effect.gen(function* () {
        yield* until(runIs("completed"), codex.completeTurn(codex.turnIds[0]!));
        yield* turn(codex, "started", "helper-2");
        yield* commandStarts(codex, helper, "helper-2", "early-command");
        codex.terminals.push({ threadId: helper, itemId: "early-command", processId: "42" });
        yield* send("third");
        yield* until(subagentIs("running"), activity(codex, "interacted", { id: "again" }));
        yield* until(subagentIs("completed"), turn(codex, "completed", "helper-2"));
        yield* until(runIs("completed"), codex.completeTurn(codex.turnIds.at(-1)!));
        assert.isTrue(yield* stillWorks(lead));
        codex.terminals.pop();
        assert.isFalse(yield* stillWorks(lead));
      }),
    ).pipe(Effect.scoped, Effect.provide(layerBase)),
  );

  it.live("refuses one that another thread addressed", () =>
    restarted((codex, { orchestrator }) =>
      Effect.gen(function* () {
        yield* codex.notify("item/started", {
          ...subagentActivity("interacted", { id: "again" }),
          threadId: "native-other",
          turnId: "other-1",
        });
        yield* turn(codex, "started", "helper-2");
        const reply = yield* askToRun(codex, "helper-2", "npm test");
        assert.property(yield* reply, "error");
        const { runtimeRequests, subagents } = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(runtimeRequests, []);
        assert.deepEqual(
          subagents.map(({ status }) => status),
          ["completed"],
        );
        assert.isTrue(yield* stillWorks("native-other"));
      }),
    ).pipe(Effect.scoped, Effect.provide(layerBase)),
  );

  it.live("keeps a subagent's own subagent in its thread when the lead gives it work", () =>
    restarted(
      (codex, { orchestrator, until }) =>
        Effect.gen(function* () {
          const nodes = Effect.gen(function* () {
            const own = yield* orchestrator.getThreadProjection(threadId);
            const child = yield* orchestrator.getThreadProjection(own.subagents[0]!.childThreadId!);
            return [own, child].map((projection) =>
              projection.nodes.flatMap(({ id, kind, parentNodeId, rootNodeId, runId }) =>
                kind === "subagent" ? [{ id, parentNodeId, rootNodeId, runId }] : [],
              ),
            );
          });
          const before = yield* nodes;
          assert.deepEqual(
            before.map((found) => found.length),
            [1, 1],
          );
          yield* activity(codex, "interacted", { id: "direct", to: nested });
          yield* until(subagentIs("running"), turn(codex, "started", "nested-2", nested));
          yield* until(subagentIs("completed"), turn(codex, "completed", "nested-2", nested));
          assert.deepEqual(yield* nodes, before);
        }),
      startsNested,
    ).pipe(Effect.scoped, Effect.provide(layerBase)),
  );

  it.live("keeps a line for each refused question of an MCP server", () =>
    restarted((codex, { orchestrator, until }) =>
      Effect.gen(function* () {
        yield* activity(codex, "interacted", { id: "again", to: "native-stranger" });
        yield* turn(codex, "started", "stranger-1", "native-stranger");
        for (const message of ["Delete the page?", "Delete the site?"]) {
          const reply = yield* until(
            (event) => event.type === "turn-item.updated" && event.payload.type === "system_notice",
            codex.ask("mcpServer/elicitation/request", {
              threadId: "native-stranger",
              turnId: "stranger-1",
              serverName: "wiki",
              mode: "form",
              message,
              requestedSchema: { type: "object", properties: {} },
            }),
          );
          assert.deepEqual((yield* reply).result, { action: "cancel" });
        }
        const { turnItems } = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(
          notices(turnItems).map((message) => message.match(/“.*”/u)?.[0]),
          ["“Delete the page?”", "“Delete the site?”"],
        );
      }),
    ).pipe(Effect.scoped, Effect.provide(layerBase)),
  );

  it.live("finds one only below its own thread and provider instance, and only without doubt", () =>
    restarted((_codex, { orchestrator }) =>
      Effect.gen(function* () {
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const { providerThreads, subagents } = yield* orchestrator.getThreadProjection(threadId);
        const providerThread = providerThreads.find(
          ({ nativeThreadRef }) => nativeThreadRef?.nativeId === lead,
        )!;
        const find = (overrides: Partial<Parameters<typeof makeFindEarlierSubagent>[0]> = {}) =>
          makeFindEarlierSubagent({
            projectionStore,
            idAllocator,
            threadId,
            providerThread,
            ...overrides,
          })(helper);
        const another = ThreadId.make("thread:another");
        const delegating = ThreadId.make("thread:delegating");
        for (const id of [another, delegating])
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`create ${id}`),
            threadId: id,
            projectId: ProjectId.make("project:codex-earlier-subagent"),
            title: id,
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
        assert.equal((yield* find())?.lastProviderTurnOrdinal, 1);
        assert.isUndefined(yield* find({ threadId: another }));
        assert.isUndefined(
          yield* find({
            providerThread: {
              ...providerThread,
              providerInstanceId: ProviderInstanceId.make("codex-work"),
            },
          }),
        );
        const { thread } = yield* orchestrator.getThreadProjection(threadId);
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "thread.metadata-updated",
              threadId,
              occurredAt: thread.updatedAt,
              payload: {
                ...thread,
                creationSource: "mcp",
                lineage: {
                  parentThreadId: delegating,
                  rootThreadId: delegating,
                  relationshipToParent: "subagent",
                },
              },
            },
          ],
        });
        assert.isUndefined(yield* find({ threadId: delegating }));
        assert.isDefined(yield* find());
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "subagent.updated",
              threadId,
              occurredAt: subagents[0]!.updatedAt,
              payload: { ...subagents[0]!, id: NodeId.make("node:another-row") },
            },
          ],
        });
        assert.isUndefined(yield* find());
      }),
    ).pipe(Effect.scoped, Effect.provide(layerBase)),
  );
});

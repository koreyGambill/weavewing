import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  GuestMessageId,
  GuestShareId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  XwingEnvironmentId,
  XwingUnavailableError,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import * as DevelopmentEnvironmentHolds from "../developmentEnvironments/DevelopmentEnvironmentHolds.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as XwingEnvironments from "../xwing/XwingEnvironments.ts";
import * as XwingOperations from "../xwing/XwingOperations.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };
const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("Runs here never reach a provider"),
};
const layer = ProviderReplayHarness.layerWithRegistry(
  { name: "delegated-task-environment-holds" },
  ProviderAdapterRegistry.layerFromAdapters([adapter]),
  { runEffectWorker: false },
);

const xwingEnvironmentId = XwingEnvironmentId.make("c0ffee0123456789");
const checkout = {
  xwingEnvironmentId,
  repositorySource: "/repo",
  checkoutPath: "/xwing/envs/7/repo",
  number: 7,
  name: "Isolated child",
};

/** A parent with an active run delegates one task, isolated in `checkout`. */
const delegate = (key: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentThreadId = ThreadId.make(`thread:holds-parent:${key}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${key}`),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:holds"),
      title: "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      origin: { kind: "user" as const },
      commandId: CommandId.make(`lead:${key}`),
      threadId: parentThreadId,
      messageId: MessageId.make(`message:lead:${key}`),
      text: "lead",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs.at(-1)!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make(`delegate:${key}`),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: "Build it in isolation",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      completionWake: "always",
      createdBy: "agent",
      creationSource: "mcp",
      workspaceStrategy: {
        type: "existing_worktree",
        worktreePath: checkout.checkoutPath,
        branch: "t3code/build-it",
      },
      developmentEnvironment: checkout,
    });
    const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
    return { parentThreadId, taskId: task.id, childThreadId: task.childThreadId! };
  });

const finishChildRun = (childThreadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const run = (yield* orchestrator.getThreadProjection(childThreadId)).runs[0]!;
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`event:finish:${childThreadId}`),
          type: "run.updated",
          threadId: childThreadId,
          runId: run.id,
          occurredAt: now,
          payload: { ...run, status: "completed", startedAt: now, completedAt: now },
        },
      ],
    });
    yield* orchestrator.recoverDelegatedTasks;
  });

it.effect("an isolated child works in the Xwing checkout its delegation names", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { childThreadId } = yield* delegate("bound");
    const child = yield* orchestrator.getThreadProjection(childThreadId);
    const { selectedAt, ...bound } = child.thread.developmentEnvironment!;
    assert.deepEqual(bound, checkout);
    assert.equal(child.thread.worktreePath, checkout.checkoutPath);
    assert.equal(child.thread.branch, "t3code/build-it");
    assert.isTrue(DateTime.isDateTime(selectedAt));
    assert.deepEqual(child.runs[0]?.workspacePreparation, {
      type: "existing_worktree",
      worktreePath: checkout.checkoutPath,
      branch: "t3code/build-it",
    });
  }).pipe(Effect.provide(layer)),
);

const A = XwingEnvironmentId.make("aaaa0000aaaa0000");
const B = XwingEnvironmentId.make("bbbb0000bbbb0000");
const C = XwingEnvironmentId.make("cccc0000cccc0000");
const checkoutIn = (id: XwingEnvironmentId) => ({
  xwingEnvironmentId: id,
  repositorySource: "/repo",
  checkoutPath: `/xwing/${id}/repo`,
  number: 1,
  name: id,
});

/**
 * A fake Xwing behind the real holds service: its catalog, the holds it keeps, and a queue of
 * every register and release it receives, so a test waits for the call a pass must make.
 */
const makeXwing = Effect.gen(function* () {
  const calls = yield* Queue.unbounded<string>();
  const state = {
    statuses: new Map<string, "active" | "archived">([
      [A, "active"],
      [B, "active"],
      [xwingEnvironmentId, "active"],
    ]),
    holds: [] as Array<{ readonly id: string; readonly owner: string; readonly key: string }>,
    failRegisters: 0,
    failCatalog: 0,
    afterListingAll: Effect.void as Effect.Effect<void>,
  };
  const listed = (hold: (typeof state.holds)[number]) => ({
    environmentId: XwingEnvironmentId.make(hold.id),
    owner: hold.owner,
    key: hold.key,
    label: "T3 Code",
    createdAt: "now",
    updatedAt: "now",
    environmentStatus: state.statuses.get(hold.id) ?? ("missing" as const),
  });
  const layer = DevelopmentEnvironmentHolds.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ServerEnvironmentIdentity)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("holds-server")),
        }),
        Layer.mock(XwingEnvironments.XwingEnvironments)({
          list: () =>
            Effect.suspend(() => {
              if (state.failCatalog > 0) {
                state.failCatalog -= 1;
                return Queue.offer(calls, "catalog failed").pipe(
                  Effect.andThen(
                    Effect.fail(new XwingUnavailableError({ command: "xwing", cause: "ENOENT" })),
                  ),
                ) as never;
              }
              return Effect.succeed(
                [...state.statuses].map(([id, status]) => ({ id, status })) as never,
              );
            }),
        }),
        Layer.mock(XwingOperations.XwingOperations)({
          listHolds: ({ id, owner }) =>
            Effect.sync(() =>
              state.holds
                .filter(
                  (hold) => (id ?? hold.id) === hold.id && (owner ?? hold.owner) === hold.owner,
                )
                .map(listed),
            ).pipe(Effect.tap(() => (id === undefined ? state.afterListingAll : Effect.void))),
          registerHold: (input) =>
            Effect.suspend(() => {
              if (state.failRegisters > 0) {
                state.failRegisters -= 1;
                return Queue.offer(calls, `failed ${input.key}`).pipe(
                  Effect.andThen(
                    Effect.fail(new XwingUnavailableError({ command: "xwing", cause: "ENOENT" })),
                  ),
                );
              }
              const hold = { id: input.id, owner: input.owner, key: input.key };
              const existing = state.holds.some(
                (held) => held.id === hold.id && held.owner === hold.owner && held.key === hold.key,
              );
              if (!existing) state.holds.push(hold);
              return Queue.offer(calls, `register ${input.key}`).pipe(
                Effect.as({
                  hold: listed(hold),
                  result: existing ? ("unchanged" as const) : ("created" as const),
                }),
              );
            }),
          releaseHold: (input) =>
            Effect.suspend(() => {
              state.holds = state.holds.filter(
                (held) =>
                  held.id !== input.id || held.owner !== input.owner || held.key !== input.key,
              );
              return Queue.offer(calls, `release ${input.key}`).pipe(Effect.as({} as never));
            }),
        }),
      ),
    ),
  );
  return { state, calls, layer };
});

/** This server's holds as `environment thread` pairs, and other owners' marked foreign. */
const heldBy = (
  state: Effect.Success<typeof makeXwing>["state"],
  owner: string,
  threads: Record<string, ThreadId>,
) =>
  state.holds
    .map((hold) => {
      const name =
        Object.entries(threads).find(
          ([, threadId]) => DevelopmentEnvironmentHolds.holdThread(hold.key, [threadId]) !== null,
        )?.[0] ?? hold.key;
      return `${hold.owner === owner ? "" : "foreign "}${hold.id} ${name}`;
    })
    .sort();

const boundThread = (key: string, id: XwingEnvironmentId, commandId?: CommandId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make(`thread:holds:${key}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: commandId ?? CommandId.make(`create:holds:${key}`),
      threadId,
      projectId: ProjectId.make("project:holds"),
      title: key,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: checkoutIn(id).checkoutPath,
      developmentEnvironment: checkoutIn(id),
      createdBy: "user",
      creationSource: "web",
    });
    return threadId;
  });

const settle = (threadId: ThreadId, key: string) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "thread.settle",
      commandId: CommandId.make(`settle:${key}`),
      threadId,
    }),
  );

const unsettle = (threadId: ThreadId, key: string) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "thread.unsettle",
      commandId: CommandId.make(`unsettle:${key}`),
      threadId,
      reason: "user",
    }),
  );

it.effect(
  "reconcile leaves exactly the holds each thread's current binding and settlement call for",
  () =>
    Effect.gen(function* () {
      const xwing = yield* makeXwing;
      xwing.state.statuses.set(C, "archived");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const holds = yield* DevelopmentEnvironmentHolds.DevelopmentEnvironmentHolds;
        const owner = yield* holds.owner;
        const active = yield* boundThread("active", A);
        const settled = yield* boundThread("settled", A);
        yield* settle(settled, "settled");
        const reopened = yield* boundThread("reopened", A);
        yield* settle(reopened, "reopened");
        yield* unsettle(reopened, "reopened");
        const moved = yield* boundThread("moved", A);
        yield* orchestrator.dispatch({
          type: "thread.workspace.select",
          commandId: CommandId.make("select:holds:moved"),
          threadId: moved,
          expected: { worktreePath: checkoutIn(A).checkoutPath, xwingEnvironmentId: A },
          worktreePath: checkoutIn(B).checkoutPath,
          branch: null,
          developmentEnvironment: checkoutIn(B),
        });
        const deleted = yield* boundThread("deleted", A);
        yield* orchestrator.dispatch({
          type: "thread.delete",
          commandId: CommandId.make("delete:holds:deleted"),
          threadId: deleted,
        });
        const guest = yield* boundThread("guest", A);
        yield* settle(guest, "guest");
        const shareId = GuestShareId.make("share:holds");
        yield* orchestrator.dispatch({
          type: "thread.guest-share.open",
          commandId: CommandId.make("guest:open"),
          threadId: guest,
          shareId,
          host: "guest.example",
          expiresAt: "2999-01-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.guest-share.redeem",
          commandId: CommandId.make("guest:redeem"),
          threadId: guest,
          shareId,
          guestName: "Guest",
        });
        yield* orchestrator.dispatch({
          type: "thread.guest-message.submit",
          commandId: CommandId.make("guest:submit"),
          threadId: guest,
          shareId,
          guestMessageId: GuestMessageId.make("guest:message"),
          text: "Please look again",
        });
        const archived = yield* boundThread("archived", C);
        // A launch without a client thread id holds under its command until the thread exists.
        const launchCommand = CommandId.make("create:holds:launch");
        const launched = yield* holds.retain(
          { xwingEnvironmentId: A, threadId: launchCommand, title: "launch" },
          boundThread("launch", A, launchCommand),
        );
        // Holds an earlier server left: a settled thread, a move, a deletion and an archive.
        xwing.state.holds.push(
          { id: A, owner, key: DevelopmentEnvironmentHolds.holdKey(settled) },
          { id: A, owner, key: DevelopmentEnvironmentHolds.holdKey(moved) },
          { id: A, owner, key: DevelopmentEnvironmentHolds.holdKey(deleted) },
          { id: C, owner, key: DevelopmentEnvironmentHolds.holdKey(archived) },
          { id: A, owner: "t3-server-other", key: DevelopmentEnvironmentHolds.holdKey(settled) },
        );
        const threads = { active, settled, reopened, moved, deleted, guest, archived, launched };

        yield* holds.reconcile;
        assert.deepEqual(heldBy(xwing.state, owner, threads), [
          `${A} active`,
          `${A} guest`,
          `${A} launched`,
          `${A} reopened`,
          `${B} moved`,
          `foreign ${A} settled`,
        ]);
      }).pipe(Effect.provide(xwing.layer));
    }).pipe(Effect.provide(layer)),
);

it.effect.each(["completes", "is cancelled"] as const)(
  "a delegated child holds its Xwing environment until its task %s",
  (ending) =>
    Effect.gen(function* () {
      const xwing = yield* makeXwing;
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const holds = yield* DevelopmentEnvironmentHolds.DevelopmentEnvironmentHolds;
        const owner = yield* holds.owner;
        const { parentThreadId, taskId, childThreadId } = yield* delegate(ending);
        yield* holds.reconcile;
        assert.deepEqual(heldBy(xwing.state, owner, { child: childThreadId }), [
          `${xwingEnvironmentId} child`,
        ]);
        if (ending === "completes") {
          yield* finishChildRun(childThreadId);
        } else {
          yield* orchestrator.cancelDelegatedTask({
            parentThreadId,
            taskId,
            command: {
              type: "thread.stop",
              commandId: CommandId.make(`cancel:${ending}`),
              threadId: childThreadId,
              stopDelegatedTasks: false,
            },
            stopDescendants: () => Effect.void,
          });
        }
        yield* holds.reconcile;
        assert.deepEqual(heldBy(xwing.state, owner, { child: childThreadId }), []);
      }).pipe(Effect.provide(xwing.layer));
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "follow reconciles at start, shortly after a change, on an interval and on request, and backs off while Xwing fails",
  () =>
    Effect.gen(function* () {
      const xwing = yield* makeXwing;
      xwing.state.statuses.set(C, "archived");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const holds = yield* DevelopmentEnvironmentHolds.DevelopmentEnvironmentHolds;
        const owner = yield* holds.owner;
        const settled = yield* boundThread("follow-settled", A);
        yield* settle(settled, "follow-settled");
        xwing.state.holds.push({ id: A, owner, key: DevelopmentEnvironmentHolds.holdKey(settled) });
        const follow = yield* holds.follow(orchestrator.streamDomainEvents).pipe(Effect.forkChild);
        const next = Queue.take(xwing.calls);

        // Upgrade: the first pass releases a settled thread's hold.
        assert.equal(yield* next, `release ${DevelopmentEnvironmentHolds.holdKey(settled)}`);

        // A new binding, then its settlement, each reach Xwing one debounce later. A binding to an
        // archived environment gets no hold.
        const parked = yield* boundThread("parked", C);
        const thread = yield* boundThread("follow", A);
        yield* TestClock.adjust(DevelopmentEnvironmentHolds.RECONCILE_DEBOUNCE);
        assert.equal(yield* next, `register ${DevelopmentEnvironmentHolds.holdKey(thread)}`);
        yield* settle(thread, "follow");
        yield* TestClock.adjust(DevelopmentEnvironmentHolds.RECONCILE_DEBOUNCE);
        assert.equal(yield* next, `release ${DevelopmentEnvironmentHolds.holdKey(thread)}`);

        // A failed registration heals on the next interval pass.
        xwing.state.failRegisters = 1;
        yield* unsettle(thread, "follow");
        yield* TestClock.adjust(DevelopmentEnvironmentHolds.RECONCILE_DEBOUNCE);
        assert.equal(yield* next, `failed ${DevelopmentEnvironmentHolds.holdKey(thread)}`);
        yield* TestClock.adjust(DevelopmentEnvironmentHolds.RECONCILE_INTERVAL);
        assert.equal(yield* next, `register ${DevelopmentEnvironmentHolds.holdKey(thread)}`);

        // A restore requests a pass, which brings back the hold its thread should have.
        xwing.state.statuses.set(C, "active");
        yield* holds.requestReconcile;
        yield* TestClock.adjust(DevelopmentEnvironmentHolds.RECONCILE_DEBOUNCE);
        assert.equal(yield* next, `register ${DevelopmentEnvironmentHolds.holdKey(parked)}`);
        assert.deepEqual(heldBy(xwing.state, owner, { thread, parked }), [
          `${A} thread`,
          `${C} parked`,
        ]);

        // While Xwing cannot be read, changes wait for the next retry instead of starting passes.
        xwing.state.failCatalog = 2;
        yield* settle(thread, "follow-outage");
        yield* TestClock.adjust(DevelopmentEnvironmentHolds.RECONCILE_DEBOUNCE);
        assert.equal(yield* next, "catalog failed");
        yield* settle(parked, "follow-outage-parked");
        yield* TestClock.adjust(DevelopmentEnvironmentHolds.RECONCILE_DEBOUNCE);
        assert.equal(yield* Queue.size(xwing.calls), 0);
        yield* TestClock.adjust(DevelopmentEnvironmentHolds.RECONCILE_DEBOUNCE);
        assert.equal(yield* next, "catalog failed");
        yield* TestClock.adjust(DevelopmentEnvironmentHolds.reconcileRetryDelay(2));
        assert.deepEqual(
          [yield* next, yield* next].sort(),
          [
            `release ${DevelopmentEnvironmentHolds.holdKey(parked)}`,
            `release ${DevelopmentEnvironmentHolds.holdKey(thread)}`,
          ].sort(),
        );
        yield* Fiber.interrupt(follow);
      }).pipe(Effect.provide(xwing.layer));
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "reconcile keeps a hold a binding committed after the pass saw the environment archived",
  () =>
    Effect.gen(function* () {
      const xwing = yield* makeXwing;
      xwing.state.statuses.set(C, "archived");
      yield* Effect.gen(function* () {
        const holds = yield* DevelopmentEnvironmentHolds.DevelopmentEnvironmentHolds;
        const owner = yield* holds.owner;
        const thread = yield* boundThread("recheck", C);
        xwing.state.holds.push({ id: C, owner, key: DevelopmentEnvironmentHolds.holdKey(thread) });
        // After the pass reads Xwing, the environment is restored and the thread binds again.
        xwing.state.afterListingAll = Effect.suspend(() => {
          xwing.state.afterListingAll = Effect.void;
          xwing.state.statuses.set(C, "active");
          return holds
            .retain({ xwingEnvironmentId: C, threadId: thread, title: "recheck" }, Effect.void)
            .pipe(Effect.orDie);
        });

        yield* holds.reconcile;
        assert.deepEqual(heldBy(xwing.state, owner, { thread }), [`${C} thread`]);
      }).pipe(Effect.provide(xwing.layer));
    }).pipe(Effect.provide(layer)),
);

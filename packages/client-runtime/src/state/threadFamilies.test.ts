import {
  EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2GetShellSnapshotError,
  ThreadId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadFamily,
  type OrchestrationV2ThreadShell,
} from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type * as RpcSession from "../rpc/session.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { createEnvironmentThreadShellAtoms } from "./threadShell.ts";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "./shell.ts";
import {
  createThreadFamilyAtoms,
  threadFamilyRead,
  threadFamilyRowsMissingFromShell,
} from "./threadFamilies.ts";

const row = (id: string, title = id) =>
  ({ ...v2ThreadShell, id: ThreadId.make(id), title }) satisfies OrchestrationV2ThreadShell;

describe("threadFamilyRowsMissingFromShell", () => {
  it("adds only the rows the shell left out, once, with shell rows winning", () => {
    const missing = threadFamilyRowsMissingFromShell({
      shellThreads: [row("parent"), row("live", "live from shell")],
      families: [
        { snapshotSequence: 4, threads: [row("live", "stale family copy"), row("idle")] },
        { snapshotSequence: 4, threads: [row("idle"), row("other")] },
      ],
      removedAt: new Map(),
    });
    expect(missing.map((thread) => thread.id)).toEqual(["idle", "other"]);
  });

  it("drops a family copy read before the shell removed that thread", () => {
    const missing = threadFamilyRowsMissingFromShell({
      shellThreads: [],
      families: [
        {
          snapshotSequence: 5,
          threads: [row("archived-after-read"), row("removed-before-read")],
        },
      ],
      removedAt: new Map([
        [ThreadId.make("archived-after-read"), 7],
        [ThreadId.make("removed-before-read"), 3],
      ]),
    });
    expect(missing.map((thread) => thread.id)).toEqual(["removed-before-read"]);
  });
});

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-family"),
  label: "Family environment",
  httpBaseUrl: "https://family.example.test",
  wsBaseUrl: "wss://family.example.test",
});

const SECOND_TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-family-second"),
  label: "Second family environment",
  httpBaseUrl: "https://second.example.test",
  wsBaseUrl: "wss://second.example.test",
});

const CONNECTED: SupervisorConnectionState = {
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  network: "online",
  phase: "connected",
  attempt: 1,
  generation: 1,
};
const OFFLINE: SupervisorConnectionState = { ...CONNECTED, network: "offline", phase: "offline" };
const RECONNECTED: SupervisorConnectionState = { ...CONNECTED, attempt: 2, generation: 2 };

const familyRuntime = (
  getThreadFamily: (
    environmentId: EnvironmentId,
    input: { readonly threadId: ThreadId },
  ) => Effect.Effect<OrchestrationV2ThreadFamily, OrchestrationV2GetShellSnapshotError>,
  connections?: Map<EnvironmentId, SubscriptionRef.SubscriptionRef<SupervisorConnectionState>>,
  replaceSession?: Map<EnvironmentId, Effect.Effect<void>>,
) =>
  Effect.gen(function* () {
    const supervisors = new Map<
      EnvironmentId,
      EnvironmentSupervisor.EnvironmentSupervisor["Service"]
    >();
    for (const target of [TARGET, SECOND_TARGET]) {
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.getThreadFamily]: (input: { readonly threadId: ThreadId }) =>
          getThreadFamily(target.environmentId, input),
      } as unknown as WsRpcProtocolClient;
      const session = {
        client,
        initialConfig: Effect.succeed({ shellThreadFamilies: true } as never),
        ready: Effect.void,
        probe: Effect.void,
        closed: Effect.never,
      } as unknown as RpcSession.RpcSession;
      const state = yield* SubscriptionRef.make<SupervisorConnectionState>(CONNECTED);
      connections?.set(target.environmentId, state);
      const sessionRef = yield* SubscriptionRef.make(Option.some(session));
      replaceSession?.set(
        target.environmentId,
        SubscriptionRef.set(sessionRef, Option.some({ ...session } as RpcSession.RpcSession)),
      );
      supervisors.set(
        target.environmentId,
        EnvironmentSupervisor.EnvironmentSupervisor.of({
          target,
          state,
          session: sessionRef,
          prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
          connect: Effect.void,
          disconnect: Effect.void,
          retryNow: Effect.void,
        } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]),
      );
    }
    const supervisorFor = (environmentId: EnvironmentId) => supervisors.get(environmentId)!;
    const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (
      environmentId,
      effect,
    ) =>
      Effect.provideService(
        effect,
        EnvironmentSupervisor.EnvironmentSupervisor,
        supervisorFor(environmentId),
      );
    const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
      environmentId,
      stream,
    ) =>
      Stream.provideService(
        stream,
        EnvironmentSupervisor.EnvironmentSupervisor,
        supervisorFor(environmentId),
      );
    return Atom.runtime(
      Layer.succeed(
        EnvironmentRegistry.EnvironmentRegistry,
        EnvironmentRegistry.EnvironmentRegistry.of({
          run,
          followStream,
        } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
      ),
    );
  });

interface FamilyRequest {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly reply: Deferred.Deferred<
    OrchestrationV2ThreadFamily,
    OrchestrationV2GetShellSnapshotError
  >;
}

const liveShell = (generation: number): AsyncResult.AsyncResult<EnvironmentShellState> =>
  AsyncResult.success({
    ...EMPTY_SHELL_STATE,
    status: "live",
    generation,
    snapshot: Option.some({
      schemaVersion: 1,
      snapshotSequence: 3,
      projects: [],
      threads: [row("lead")],
      archivedThreads: [],
    } as OrchestrationV2ShellSnapshot),
  });

/**
 * Runs the registry's scheduled tasks as microtasks, so a test's yields run them, or holds them
 * while `held` is set, so a test decides when they run.
 */
interface TaskGate {
  held: Array<() => void> | null;
}
const makeRegistry = (gate: TaskGate = { held: null }) =>
  AtomRegistry.make({
    scheduleTask: (task) => {
      let cancelled = false;
      const run = () => {
        if (!cancelled) task();
      };
      if (gate.held === null) queueMicrotask(run);
      else gate.held.push(run);
      return () => {
        cancelled = true;
      };
    },
  });

/** Family reads the test answers by hand; `outstanding` counts reads the server still holds. */
const familyHarness = Effect.gen(function* () {
  const requests = yield* Queue.unbounded<FamilyRequest>();
  const load = { outstanding: 0, peak: 0, requests: 0 };
  const connections = new Map<
    EnvironmentId,
    SubscriptionRef.SubscriptionRef<SupervisorConnectionState>
  >();
  const sessions = new Map<EnvironmentId, Effect.Effect<void>>();
  const runtime = yield* familyRuntime(
    (environmentId, { threadId }) =>
      Effect.gen(function* () {
        // A retry loop would grow this without bound; the test fails instead of spinning.
        load.requests += 1;
        if (load.requests > 50) return yield* Effect.die("unbounded family reads");
        const reply = yield* Deferred.make<
          OrchestrationV2ThreadFamily,
          OrchestrationV2GetShellSnapshotError
        >();
        load.outstanding += 1;
        load.peak = Math.max(load.peak, load.outstanding);
        yield* Queue.offer(requests, { environmentId, threadId, reply });
        return yield* Deferred.await(reply);
      }),
    connections,
    sessions,
  );
  const connect = (state: SupervisorConnectionState, environmentId = TARGET.environmentId) =>
    SubscriptionRef.set(connections.get(environmentId)!, state).pipe(
      Effect.andThen(Effect.yieldNow),
      Effect.andThen(Effect.yieldNow),
    );
  const shells = new Map(
    [TARGET, SECOND_TARGET].map((target) => [
      target.environmentId,
      Atom.make<AsyncResult.AsyncResult<EnvironmentShellState>>(liveShell(1)),
    ]),
  );
  const families = createThreadFamilyAtoms(runtime, (environmentId) => shells.get(environmentId)!);
  const gate: TaskGate = { held: null };
  const holdTasks = () => {
    gate.held = [];
  };
  const runHeldTasks = () => {
    const tasks = gate.held ?? [];
    gate.held = null;
    for (const task of tasks) task();
  };
  const newRegistry = Effect.acquireRelease(
    Effect.sync(() => makeRegistry(gate)),
    (registry) => Effect.sync(() => registry.dispose()),
  );
  const next = Effect.gen(function* () {
    yield* Effect.yieldNow;
    return yield* Queue.take(requests);
  });
  const waiting = Effect.gen(function* () {
    for (let i = 0; i < 5; i++) yield* Effect.yieldNow;
    return yield* Queue.size(requests);
  });
  const answer = (request: FamilyRequest, ids: ReadonlyArray<string>) => {
    load.outstanding -= 1;
    return Deferred.succeed(request.reply, {
      snapshotSequence: 3,
      threads: ids.map((id) => row(id)),
    }).pipe(Effect.andThen(Effect.yieldNow));
  };
  const fail = (request: FamilyRequest) => {
    load.outstanding -= 1;
    return Deferred.fail(
      request.reply,
      new OrchestrationV2GetShellSnapshotError({ message: "read failed" }),
    ).pipe(Effect.andThen(Effect.yieldNow));
  };
  const watch = (registry: AtomRegistry.AtomRegistry, environmentId = TARGET.environmentId) => {
    registry.mount(families.snapshotAtom(environmentId));
    return () =>
      registry.get(families.snapshotAtom(environmentId))?.threads.map(({ id }) => id as string);
  };
  return {
    families,
    shells,
    load,
    newRegistry,
    next,
    waiting,
    answer,
    fail,
    watch,
    connect,
    holdTasks,
    runHeldTasks,
    newSession: Effect.suspend(() => sessions.get(TARGET.environmentId)!).pipe(
      Effect.andThen(Effect.yieldNow),
    ),
  };
});

const ids = (...values: string[]) => values.map((value) => ThreadId.make(value));

describe("createThreadFamilyAtoms", () => {
  it("merges mounted rows behind shell rows until released", () => {
    const runtime = Atom.runtime(
      Layer.succeed(
        EnvironmentRegistry.EnvironmentRegistry,
        {} as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"],
      ),
    );
    const shellState = Atom.make<AsyncResult.AsyncResult<EnvironmentShellState>>(
      AsyncResult.success<EnvironmentShellState>({
        ...EMPTY_SHELL_STATE,
        status: "live",
        generation: 1,
        snapshot: Option.some({
          schemaVersion: 1,
          snapshotSequence: 9,
          projects: [],
          threads: [row("kept")],
          archivedThreads: [],
          olderSettled: { before: "2026-10-01T00:00:00.000Z", asOfSequence: 4, counts: [] },
        } as OrchestrationV2ShellSnapshot),
        removedAt: new Map([[ThreadId.make("removed"), 9]]),
      }),
    );
    const families = createThreadFamilyAtoms(runtime, () => shellState);
    const registry = AtomRegistry.make();
    const merged = () => registry.get(families.snapshotAtom(TARGET.environmentId))?.threads;
    registry.mount(families.snapshotAtom(TARGET.environmentId));
    // A settled shelf page read at sequence 5: the shell's copy wins, a later removal drops a row.
    const page = Atom.make<ReadonlyArray<OrchestrationV2ThreadFamily>>([
      { snapshotSequence: 5, threads: [row("kept", "page copy"), row("old"), row("removed")] },
      // Read before the latest authoritative snapshot (sequence 4), whose removals it cleared.
      { snapshotSequence: 3, threads: [row("stale-search-row")] },
    ]);
    const release = families.mountRows(registry, TARGET.environmentId, "older-settled:page", page);
    expect(merged()?.map(({ id, title }) => [id, title])).toEqual([
      ["kept", "kept"],
      ["old", "old"],
    ]);
    release();
    expect(merged()?.map(({ id }) => id)).toEqual(["kept"]);
    registry.dispose();
  });

  it.effect("reads a family per shell generation and retries a failed read", () =>
    Effect.gen(function* () {
      const replies =
        yield* Queue.unbounded<
          Effect.Effect<OrchestrationV2ThreadFamily, OrchestrationV2GetShellSnapshotError>
        >();
      const runtime = yield* familyRuntime(() => Effect.flatten(Queue.take(replies)));
      const parent = row("parent");
      const child = row("idle-child");
      const shellSnapshot = {
        schemaVersion: 1,
        snapshotSequence: 3,
        projects: [],
        threads: [parent],
        archivedThreads: [],
      } as OrchestrationV2ShellSnapshot;
      const shellAt = (generation: number): EnvironmentShellState => ({
        ...EMPTY_SHELL_STATE,
        status: "live",
        snapshot: Option.some(shellSnapshot),
        generation,
      });
      const shellState = Atom.make<AsyncResult.AsyncResult<EnvironmentShellState>>(
        AsyncResult.success(shellAt(0)),
      );
      const families = createThreadFamilyAtoms(runtime, () => shellState);
      const registry = yield* Effect.acquireRelease(
        Effect.sync(() => makeRegistry()),
        (registry) => Effect.sync(() => registry.dispose()),
      );
      const family = families.familyAtom(TARGET.environmentId, parent.id);
      const mergedIds = () =>
        registry.get(families.snapshotAtom(TARGET.environmentId))?.threads.map(({ id }) => id);
      // Waits for the read to finish either way; the assertions read its outcome.
      const settle = AtomRegistry.getResult(registry, family, { suspendOnWaiting: true }).pipe(
        Effect.ignore,
        Effect.tap(() => Effect.yieldNow),
      );
      registry.mount(families.snapshotAtom(TARGET.environmentId));
      families.mount(registry, TARGET.environmentId, parent.id);

      // A cached shell from before this session's first snapshot reads nothing.
      expect(threadFamilyRead(registry.get(family))).toBe("pending");
      expect(yield* Queue.size(replies)).toBe(0);

      registry.set(shellState, AsyncResult.success(shellAt(1)));
      yield* Queue.offer(replies, Effect.succeed({ snapshotSequence: 3, threads: [child] }));
      yield* settle;
      expect(threadFamilyRead(registry.get(family))).toBe("settled");
      expect(mergedIds()).toEqual(["parent", "idle-child"]);

      // A new authoritative snapshot never reuses the old read, even while the next one waits
      // or fails.
      registry.set(shellState, AsyncResult.success(shellAt(2)));
      expect(threadFamilyRead(registry.get(family))).toBe("pending");
      expect(mergedIds()).toEqual(["parent"]);
      yield* Queue.offer(
        replies,
        Effect.fail(new OrchestrationV2GetShellSnapshotError({ message: "read failed" })),
      );
      yield* settle;
      expect(threadFamilyRead(registry.get(family))).toBe("failed");
      expect(mergedIds()).toEqual(["parent"]);

      const releaseRetry = families.mountMany(registry, TARGET.environmentId, [
        parent.id,
        parent.id,
      ]);
      yield* Effect.yieldNow;
      expect(threadFamilyRead(registry.get(family))).toBe("pending");
      yield* Queue.offer(replies, Effect.succeed({ snapshotSequence: 5, threads: [child] }));
      yield* settle;
      expect(threadFamilyRead(registry.get(family))).toBe("settled");
      expect(mergedIds()).toEqual(["parent", "idle-child"]);

      releaseRetry();
      const environmentId = TARGET.environmentId;
      const threads = createEnvironmentThreadShellAtoms({
        catalogValueAtom: Atom.make({
          isReady: true,
          entries: new Map([
            [environmentId, { target: TARGET, profile: Option.none(), enabled: true }],
          ]),
        }),
        snapshotAtom: families.snapshotAtom,
        hiddenThreadTagsAtom: () => Atom.make(null),
      });
      const linked = [ThreadId.make("linked-a"), ThreadId.make("linked-b")];
      const unmountReads = linked.map((threadId) =>
        registry.mount(families.familyAtom(environmentId, threadId)),
      );
      for (const threadId of linked) {
        yield* Queue.offer(
          replies,
          Effect.succeed({ snapshotSequence: 5, threads: [row(threadId)] }),
        );
        yield* AtomRegistry.getResult(registry, families.familyAtom(environmentId, threadId), {
          suspendOnWaiting: true,
        });
      }
      yield* Effect.yieldNow;
      const lists: Array<ReadonlyArray<ThreadId>> = [];
      const unsubscribe = registry.subscribe(threads.quietThreadShellsAtom, (rows) => {
        lists.push(rows.map(({ id }) => id).toSorted());
      });
      const release = families.mountMany(registry, environmentId, [...linked, linked[0]!]);
      release();
      release();
      unsubscribe();
      expect(lists).toEqual([
        [parent.id, child.id, ...linked].toSorted(),
        [parent.id, child.id].toSorted(),
      ]);
      const shared = families.mount(registry, environmentId, linked[0]!);
      const batch = families.mountMany(registry, environmentId, [...linked, linked[0]!]);
      batch();
      expect(mergedIds()).toContain(linked[0]);
      expect(mergedIds()).not.toContain(linked[1]);
      shared();
      expect(mergedIds()).toEqual([parent.id, child.id]);
      for (const unmount of unmountReads) unmount();
    }),
  );

  it.effect("overlapping background mounts share one read of a shared family", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const registry = yield* harness.newRegistry;
      const merged = harness.watch(registry);
      const environmentId = TARGET.environmentId;
      harness.families.mountMany(registry, environmentId, ids("a-3", "a-1"));
      harness.families.mountMany(registry, environmentId, ids("a-2", "a-4"));

      const first = yield* harness.next;
      expect(yield* harness.waiting).toBe(0);
      yield* harness.answer(first, ["a-1", "a-2", "a-3", "a-4"]);
      expect(yield* harness.waiting).toBe(0);
      expect(merged()).toEqual(["lead", "a-1", "a-2", "a-3", "a-4"]);
    }),
  );

  it.effect.each([false, true])(
    "keeps a shared family until its last view closes (offline: %s)",
    (offline) =>
      Effect.gen(function* () {
        const harness = yield* familyHarness;
        const registry = yield* harness.newRegistry;
        const merged = harness.watch(registry);
        const mount = (...names: string[]) =>
          harness.families.mountMany(registry, TARGET.environmentId, ids(...names));
        const closePage = mount("a", "b");
        const closeStrip = mount("b");
        const first = yield* harness.next;
        expect(first.threadId).toBe("a");
        yield* harness.answer(first, ["a", "b"]);
        if (offline) yield* harness.connect(OFFLINE);
        closePage();
        expect(merged()).toEqual(["lead", "a", "b"]);
        expect(yield* harness.waiting).toBe(0);
        closeStrip();
        expect(merged()).toEqual(["lead"]);
        yield* harness.newSession;
        expect(yield* harness.waiting).toBe(0);
      }),
  );

  it.effect("background reads stay at two, counting reads a later answer made redundant", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const registry = yield* harness.newRegistry;
      const merged = harness.watch(registry);
      harness.families.mountMany(
        registry,
        TARGET.environmentId,
        ids("deleted", "b-1", "b-2", "b-3", "c-1", "c-2"),
      );

      // Until one family arrives, reads go one at a time.
      const deleted = yield* harness.next;
      expect(deleted.threadId).toBe("deleted");
      expect(yield* harness.waiting).toBe(0);
      yield* harness.answer(deleted, []);

      const [b1, b2] = [yield* harness.next, yield* harness.next];
      expect([b1.threadId, b2.threadId]).toEqual(["b-1", "b-2"]);
      expect(yield* harness.waiting).toBe(0);
      // b-2's read is now redundant but still holds a server reader, so only one more starts.
      yield* harness.answer(b1, ["b-1", "b-2", "b-3"]);
      const c1 = yield* harness.next;
      expect(c1.threadId).toBe("c-1");
      expect(yield* harness.waiting).toBe(0);
      yield* harness.answer(b2, ["b-1", "b-2", "b-3"]);
      const c2 = yield* harness.next;
      expect(c2.threadId).toBe("c-2");
      yield* harness.answer(c1, ["c-1", "c-2"]);
      yield* harness.answer(c2, ["c-1", "c-2"]);
      expect(yield* harness.waiting).toBe(0);
      expect(harness.load.peak).toBe(2);
      expect(merged()).toEqual(["lead", "b-1", "b-2", "b-3", "c-1", "c-2"]);
    }),
  );

  it.effect("a foreground mount reads at once while background reads wait", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const registry = yield* harness.newRegistry;
      const merged = harness.watch(registry);
      const environmentId = TARGET.environmentId;
      harness.families.mountMany(registry, environmentId, ids("p-1", "p-2", "p-3", "p-4"));
      const p1 = yield* harness.next;
      expect(p1.threadId).toBe("p-1");

      const releaseOpen = harness.families.mount(registry, environmentId, ThreadId.make("open"));
      const open = yield* harness.next;
      expect(open.threadId).toBe("open");
      yield* harness.answer(open, ["open"]);
      // An open thread's family says nothing about the background threads, so they still wait.
      expect(yield* harness.waiting).toBe(0);
      yield* harness.answer(p1, ["p-1"]);
      const later = [yield* harness.next, yield* harness.next];
      expect(later.map(({ threadId }) => threadId)).toEqual(["p-2", "p-3"]);
      expect(yield* harness.waiting).toBe(0);

      // A thread opened while background reads fill their share is still read at once.
      const releaseSecond = harness.families.mount(
        registry,
        environmentId,
        ThreadId.make("second-open"),
      );
      const second = yield* harness.next;
      expect(second.threadId).toBe("second-open");
      yield* harness.answer(second, ["second-open"]);
      for (const request of later) yield* harness.answer(request, [request.threadId]);
      yield* harness.answer(yield* harness.next, ["p-4"]);
      expect(merged()?.toSorted()).toEqual(
        ["lead", "open", "p-1", "p-2", "p-3", "p-4", "second-open"].toSorted(),
      );
      releaseOpen();
      releaseSecond();
      expect(merged()).not.toContain("open");
      expect(merged()).toContain("p-4");
    }),
  );

  it.effect("mounting again retries a failed read, even behind a pending one", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const registry = yield* harness.newRegistry;
      const merged = harness.watch(registry);
      const environmentId = TARGET.environmentId;
      const releaseFailed = harness.families.mountMany(registry, environmentId, ids("z-failed"));
      yield* harness.fail(yield* harness.next);
      expect(yield* harness.waiting).toBe(0);
      releaseFailed();

      harness.families.mountMany(registry, environmentId, ids("a-leader", "z-failed"));
      const leader = yield* harness.next;
      expect(leader.threadId).toBe("a-leader");
      expect(yield* harness.waiting).toBe(0);
      yield* harness.answer(leader, ["a-leader"]);
      const retry = yield* harness.next;
      expect(retry.threadId).toBe("z-failed");
      yield* harness.answer(retry, ["z-failed"]);
      expect(merged()?.toSorted()).toEqual(["a-leader", "lead", "z-failed"]);
    }),
  );

  it.effect("a new snapshot never shows the previous generation's rows and reads again", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const registry = yield* harness.newRegistry;
      const merged = harness.watch(registry);
      const environmentId = TARGET.environmentId;
      harness.families.mountMany(registry, environmentId, ids("g-1", "g-2", "g-3"));
      yield* harness.answer(yield* harness.next, ["g-1", "g-2", "g-3"]);
      expect(merged()).toEqual(["lead", "g-1", "g-2", "g-3"]);

      const seen: Array<ReadonlyArray<string> | undefined> = [];
      const unsubscribe = registry.subscribe(
        harness.families.snapshotAtom(environmentId),
        (value) => seen.push(value?.threads.map(({ id }) => id)),
      );
      registry.set(harness.shells.get(environmentId)!, liveShell(2));
      expect(seen.every((threads) => threads?.length === 1)).toBe(true);
      expect(merged()).toEqual(["lead"]);

      // A reconnect leaves the old session's read unanswered; the new generation still reads.
      const fresh = yield* harness.next;
      expect(fresh.threadId).toBe("g-1");
      registry.set(harness.shells.get(environmentId)!, liveShell(3));
      const again = yield* harness.next;
      expect(again.threadId).toBe("g-1");
      expect(yield* harness.waiting).toBe(0);
      yield* harness.answer(again, ["g-1", "g-2", "g-3"]);
      expect(merged()).toEqual(["lead", "g-1", "g-2", "g-3"]);
      unsubscribe();
    }),
  );

  it.effect("environments and registries read their families independently", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const first = yield* harness.newRegistry;
      const second = yield* harness.newRegistry;
      const mergedFirst = harness.watch(first);
      const mergedOther = harness.watch(first, SECOND_TARGET.environmentId);
      const mergedSecond = harness.watch(second);
      harness.families.mountMany(first, TARGET.environmentId, ids("shared"));
      harness.families.mountMany(first, SECOND_TARGET.environmentId, ids("shared"));
      harness.families.mountMany(second, TARGET.environmentId, ids("shared"));

      const reads = [yield* harness.next, yield* harness.next, yield* harness.next];
      expect(yield* harness.waiting).toBe(0);
      expect(reads.map(({ environmentId }) => environmentId).toSorted()).toEqual(
        [TARGET.environmentId, TARGET.environmentId, SECOND_TARGET.environmentId].toSorted(),
      );
      const other = reads.find(
        ({ environmentId }) => environmentId === SECOND_TARGET.environmentId,
      )!;
      yield* harness.answer(other, ["shared", "other-only"]);
      expect(mergedOther()).toEqual(["lead", "shared", "other-only"]);
      expect(mergedFirst()).toEqual(["lead"]);
      expect(mergedSecond()).toEqual(["lead"]);
      for (const read of reads) if (read !== other) yield* harness.answer(read, ["shared"]);
      expect(mergedFirst()).toEqual(["lead", "shared"]);
      expect(mergedSecond()).toEqual(["lead", "shared"]);
    }),
  );

  it.effect("a disconnect fails queued reads once each, without retrying them in a loop", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const registry = yield* harness.newRegistry;
      const merged = harness.watch(registry);
      const environmentId = TARGET.environmentId;
      harness.families.mountMany(registry, environmentId, ids("d-1", "d-2", "d-3"));
      const first = yield* harness.next;
      expect(first.threadId).toBe("d-1");

      // Reads started offline would fail inside the build that starts them; none start.
      yield* harness.connect(OFFLINE);
      harness.families.mountMany(registry, environmentId, ids("d-4"));
      harness.families.mount(registry, environmentId, ThreadId.make("d-open"));
      yield* harness.waiting;
      expect(harness.load.requests).toBe(1);
      expect(merged()).toEqual(["lead"]);

      // The read the server still held fails after the disconnect; nothing else starts.
      yield* harness.fail(first);
      yield* harness.waiting;
      expect(harness.load.requests).toBe(1);

      // A new connection reruns the reads already watched (the open thread and d-1) and starts one
      // more background read, not every mounted thread.
      yield* harness.connect(RECONNECTED);
      const resumed = [yield* harness.next, yield* harness.next, yield* harness.next];
      expect(resumed.map(({ threadId }) => threadId).toSorted()).toEqual(["d-1", "d-2", "d-open"]);
      expect(yield* harness.waiting).toBe(0);

      // A new snapshot reads every mounted thread again, the open one at once.
      registry.set(harness.shells.get(environmentId)!, liveShell(2));
      const reads = [yield* harness.next, yield* harness.next];
      expect(reads.map(({ threadId }) => threadId).toSorted()).toEqual(["d-1", "d-open"]);
      expect(yield* harness.waiting).toBe(0);
      for (const read of reads) {
        yield* harness.answer(
          read,
          read.threadId === "d-open" ? ["d-open"] : ["d-1", "d-2", "d-3", "d-4"],
        );
      }
      expect(yield* harness.waiting).toBe(0);
      expect(harness.load.requests).toBe(6);
      expect(merged()?.toSorted()).toEqual(["d-1", "d-2", "d-3", "d-4", "d-open", "lead"]);
    }),
  );

  it.effect("a thread that keeps failing while mounted is retried once per mount", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const registry = yield* harness.newRegistry;
      harness.watch(registry);
      const environmentId = TARGET.environmentId;
      harness.families.mountMany(registry, environmentId, ids("y-held", "b-1"));
      yield* harness.fail(yield* harness.next);
      const b1 = yield* harness.next;
      expect(b1.threadId).toBe("b-1");

      // Mounting again retries at once, beside b-1, and a failed retry is not retried again.
      harness.families.mountMany(registry, environmentId, ids("y-held"));
      const retry = yield* harness.next;
      expect(retry.threadId).toBe("y-held");
      yield* harness.answer(b1, ["b-1"]);
      yield* harness.fail(retry);
      expect(yield* harness.waiting).toBe(0);
      expect(harness.load.requests).toBe(3);

      // A refresh with an answer already shown counts as a read in flight.
      harness.families.refresh(registry, environmentId, ThreadId.make("b-1"));
      const releaseOther = harness.families.mountMany(registry, environmentId, ids("c-1", "c-2"));
      const [refreshed, c1] = [yield* harness.next, yield* harness.next];
      expect([refreshed.threadId, c1.threadId]).toEqual(["b-1", "c-1"]);
      expect(yield* harness.waiting).toBe(0);
      yield* harness.answer(refreshed, ["b-1"]);
      yield* harness.answer(c1, ["c-1"]);
      yield* harness.answer(yield* harness.next, ["c-2"]);
      releaseOther();
    }),
  );

  it.effect("a retry starts with its mount and leaves no work after release or disposal", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const environmentId = TARGET.environmentId;
      const retryHeld = (registry: AtomRegistry.AtomRegistry, threadId: string) =>
        Effect.gen(function* () {
          const first = harness.families.mountMany(registry, environmentId, ids(threadId));
          yield* harness.fail(yield* harness.next);
          harness.holdTasks();
          const again = harness.families.mountMany(registry, environmentId, ids(threadId));
          const retry = yield* harness.next;
          expect(retry.threadId).toBe(threadId);
          return { first, again, retry };
        });

      const released = yield* harness.newRegistry;
      harness.watch(released);
      const mounts = yield* retryHeld(released, "r-released");
      mounts.first();
      mounts.again();
      harness.runHeldTasks();
      yield* harness.fail(mounts.retry);
      expect(yield* harness.waiting).toBe(0);

      const superseded = yield* harness.newRegistry;
      const merged = harness.watch(superseded);
      const stale = yield* retryHeld(superseded, "r-superseded");
      superseded.set(harness.shells.get(environmentId)!, liveShell(2));
      harness.runHeldTasks();
      const fresh = yield* harness.next;
      expect(fresh.threadId).toBe("r-superseded");
      expect(yield* harness.waiting).toBe(0);
      yield* harness.answer(stale.retry, ["r-superseded", "stale-only"]);
      yield* harness.answer(fresh, ["r-superseded"]);
      expect(merged()).toEqual(["lead", "r-superseded"]);

      const disposed = makeRegistry();
      harness.watch(disposed);
      const held = yield* retryHeld(disposed, "r-disposed");
      disposed.dispose();
      expect(() => harness.runHeldTasks()).not.toThrow();
      yield* harness.fail(held.retry);
      expect(yield* harness.waiting).toBe(0);
    }),
  );

  it.effect("a failed thread mounted again after release is read again", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const registry = yield* harness.newRegistry;
      const merged = harness.watch(registry);
      const environmentId = TARGET.environmentId;
      const release = harness.families.mount(registry, environmentId, ThreadId.make("reopened"));
      yield* harness.fail(yield* harness.next);
      release();
      harness.families.mount(registry, environmentId, ThreadId.make("reopened"));
      const retry = yield* harness.next;
      expect(retry.threadId).toBe("reopened");
      yield* harness.answer(retry, ["reopened"]);
      expect(merged()).toEqual(["lead", "reopened"]);
    }),
  );

  it.effect("reconnecting reruns the reads already watched and starts at most two more", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const registry = yield* harness.newRegistry;
      harness.watch(registry);
      const environmentId = TARGET.environmentId;
      harness.families.mountMany(registry, environmentId, ids("s-1", "f-1", "f-2", "f-3", "f-4"));
      yield* harness.answer(yield* harness.next, ["s-1"]);
      const inFlight = [yield* harness.next, yield* harness.next];
      expect(inFlight.map(({ threadId }) => threadId)).toEqual(["f-1", "f-2"]);
      yield* harness.connect(OFFLINE);
      for (const request of inFlight) yield* harness.fail(request);

      yield* harness.connect(RECONNECTED);
      const reruns = yield* harness.waiting;
      const resumed = [];
      for (let i = 0; i < reruns; i++) resumed.push((yield* harness.next).threadId);
      // The connection reruns every read the cover watches; the cover adds at most two of its own.
      expect(resumed.filter((id) => ["f-1", "f-2", "s-1"].includes(id)).toSorted()).toEqual([
        "f-1",
        "f-2",
        "s-1",
      ]);
      expect(resumed.length).toBeLessThanOrEqual(3 + 2);
    }),
  );

  it.effect("a thread a family reader failed is read once when opened", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const registry = yield* harness.newRegistry;
      harness.watch(registry);
      const environmentId = TARGET.environmentId;
      const unmountReader = registry.mount(
        harness.families.familyAtom(environmentId, ThreadId.make("held")),
      );
      yield* harness.fail(yield* harness.next);
      unmountReader();
      harness.families.mount(registry, environmentId, ThreadId.make("held"));
      yield* harness.next;
      expect(yield* harness.waiting).toBe(0);
    }),
  );

  it.effect("a thread that succeeded on a retry keeps its rows when reopened", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const registry = yield* harness.newRegistry;
      const merged = harness.watch(registry);
      const environmentId = TARGET.environmentId;
      const open = () => harness.families.mount(registry, environmentId, ThreadId.make("flaky"));
      let release = open();
      yield* harness.fail(yield* harness.next);
      release();
      release = open();
      yield* harness.fail(yield* harness.next);
      release();
      release = open();
      yield* harness.answer(yield* harness.next, ["flaky", "flaky-child"]);
      release();
      open();
      yield* harness.waiting;
      expect(merged()).toContain("flaky-child");
    }),
  );

  it.effect("going offline keeps rows already read", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const registry = yield* harness.newRegistry;
      const merged = harness.watch(registry);
      harness.families.mountMany(registry, TARGET.environmentId, ids("kept"));
      yield* harness.answer(yield* harness.next, ["kept", "kept-child"]);
      yield* harness.connect(OFFLINE);
      expect(merged()).toContain("kept-child");
    }),
  );

  it.effect("refreshing a failed thread another family covers reads it again", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const registry = yield* harness.newRegistry;
      harness.watch(registry);
      const environmentId = TARGET.environmentId;
      const target = ThreadId.make("t-covered");
      const unmountReader = registry.mount(harness.families.familyAtom(environmentId, target));
      harness.families.mount(registry, environmentId, target);
      yield* harness.fail(yield* harness.next);
      harness.families.mount(registry, environmentId, ThreadId.make("s-sibling"));
      yield* harness.answer(yield* harness.next, ["s-sibling", "t-covered"]);
      harness.families.refresh(registry, environmentId, target);
      yield* harness.answer(yield* harness.next, ["s-sibling", "t-covered"]);
      expect(
        threadFamilyRead(registry.get(harness.families.familyAtom(environmentId, target))),
      ).toBe("settled");
      unmountReader();
    }),
  );

  it.effect("a new session at the same connection generation retries a failure", () =>
    Effect.gen(function* () {
      const harness = yield* familyHarness;
      const registry = yield* harness.newRegistry;
      harness.watch(registry);
      harness.families.mount(registry, TARGET.environmentId, ThreadId.make("re-paired"));
      yield* harness.fail(yield* harness.next);
      yield* harness.newSession;
      const retry = yield* harness.next;
      expect(retry.threadId).toBe("re-paired");
    }),
  );
});

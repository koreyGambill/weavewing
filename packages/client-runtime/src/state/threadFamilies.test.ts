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

const familyRuntime = (
  getThreadFamily: (input: {
    readonly threadId: ThreadId;
  }) => Effect.Effect<OrchestrationV2ThreadFamily, OrchestrationV2GetShellSnapshotError>,
) =>
  Effect.gen(function* () {
    const client = {
      [ORCHESTRATION_V2_WS_METHODS.getThreadFamily]: getThreadFamily,
    } as unknown as WsRpcProtocolClient;
    const session = {
      client,
      initialConfig: Effect.succeed({ shellThreadFamilies: true } as never),
      ready: Effect.void,
      probe: Effect.void,
      closed: Effect.never,
    } as unknown as RpcSession.RpcSession;
    const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
      target: TARGET,
      state: yield* SubscriptionRef.make<SupervisorConnectionState>({
        ...AVAILABLE_CONNECTION_STATE,
        desired: true,
        network: "online",
        phase: "connected",
        attempt: 1,
        generation: 1,
      }),
      session: yield* SubscriptionRef.make(Option.some(session)),
      prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
    const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (
      _environmentId,
      effect,
    ) => Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
    const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
      _environmentId,
      stream,
    ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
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
      const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (registry) =>
        Effect.sync(() => registry.dispose()),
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

  it.effect("reads a linked thread only when no current family read already holds it", () =>
    Effect.gen(function* () {
      const requests = yield* Queue.unbounded<{
        readonly threadId: ThreadId;
        readonly reply: Deferred.Deferred<
          OrchestrationV2ThreadFamily,
          OrchestrationV2GetShellSnapshotError
        >;
      }>();
      const runtime = yield* familyRuntime(({ threadId }) =>
        Effect.gen(function* () {
          const reply = yield* Deferred.make<
            OrchestrationV2ThreadFamily,
            OrchestrationV2GetShellSnapshotError
          >();
          yield* Queue.offer(requests, { threadId, reply });
          return yield* Deferred.await(reply);
        }),
      );
      const shellAt = (generation: number): EnvironmentShellState => ({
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
      const shellState = Atom.make<AsyncResult.AsyncResult<EnvironmentShellState>>(
        AsyncResult.success(shellAt(1)),
      );
      const families = createThreadFamilyAtoms(runtime, () => shellState);
      const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (registry) =>
        Effect.sync(() => registry.dispose()),
      );
      const environmentId = TARGET.environmentId;
      const mergedIds = () =>
        registry.get(families.snapshotAtom(environmentId))?.threads.map(({ id }) => id);
      const asked = () => Queue.size(requests).pipe(Effect.tap(() => Effect.yieldNow));
      const take = Effect.gen(function* () {
        yield* Effect.yieldNow;
        return yield* Queue.take(requests);
      });
      registry.mount(families.snapshotAtom(environmentId));

      const shared = ["a-1", "a-2", "a-3", "a-4", "a-5"].map((id) => ThreadId.make(id));
      const other = ThreadId.make("b-1");
      const gone = ThreadId.make("c-1");
      const linked = [...shared, other, gone];
      const release = families.mountMany(registry, environmentId, linked.toReversed());

      const first = yield* take;
      expect(first.threadId).toBe("a-1");
      expect(yield* asked()).toBe(0);
      yield* Deferred.succeed(first.reply, {
        snapshotSequence: 3,
        threads: [row("a-root"), ...shared.map((id) => row(id))],
      });
      // Threads the first family left out are read together, not one after another.
      const second = yield* take;
      const third = yield* take;
      expect([second.threadId, third.threadId]).toEqual([other, gone]);
      expect(yield* asked()).toBe(0);
      yield* Deferred.succeed(second.reply, { snapshotSequence: 3, threads: [row("b-1")] });
      yield* Deferred.fail(
        third.reply,
        new OrchestrationV2GetShellSnapshotError({ message: "read failed" }),
      );
      yield* Effect.yieldNow;
      expect(mergedIds()).toEqual(["lead", "a-root", ...shared, "b-1"]);

      // Mounting the same threads again retries only the failed read.
      const retryRelease = families.mountMany(registry, environmentId, linked);
      const retry = yield* take;
      expect(retry.threadId).toBe(gone);
      expect(yield* asked()).toBe(0);
      yield* Deferred.succeed(retry.reply, { snapshotSequence: 3, threads: [] });
      retryRelease();

      // A new authoritative snapshot drops every earlier read and starts over from one read.
      registry.set(shellState, AsyncResult.success(shellAt(2)));
      expect(mergedIds()).toEqual(["lead"]);
      const fresh = yield* take;
      expect(fresh.threadId).toBe("a-1");
      expect(yield* asked()).toBe(0);
      yield* Deferred.succeed(fresh.reply, { snapshotSequence: 4, threads: [row("a-1")] });
      const rest = [yield* take, yield* take, yield* take, yield* take];
      expect(rest.map(({ threadId }) => threadId)).toEqual(["a-2", "a-3", "a-4", "a-5"]);
      expect(yield* asked()).toBe(0);

      release();
      expect(mergedIds()).toEqual(["lead"]);
    }),
  );
});

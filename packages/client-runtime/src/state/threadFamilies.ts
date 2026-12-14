import {
  ORCHESTRATION_V2_WS_METHODS,
  type EnvironmentId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadFamily,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type * as EnvironmentRegistry from "../connection/registry.ts";
import { EnvironmentRpcUnavailableError, request } from "../rpc/client.ts";
import { arrayElementsEqual } from "./entities.ts";
import {
  createEnvironmentQueryAtomFamily,
  environmentConnectionAtom,
  selectEnvironmentQueryData,
} from "./runtime.ts";
import type { EnvironmentShellState } from "./shell.ts";

const EMPTY_FAMILY: OrchestrationV2ThreadFamily = { snapshotSequence: 0, threads: [] };
const EMPTY_READS: ReadonlyArray<OrchestrationV2ThreadFamily> = [];

interface MountedRows {
  readonly rows: Atom.Atom<ReadonlyArray<OrchestrationV2ThreadFamily>>;
  readonly count: number;
}
const EMPTY_MOUNTS: ReadonlyMap<string, MountedRows> = new Map();
// Below the server's four database readers, so an open thread's read never waits behind them.
const BACKGROUND_READS = 2;

interface BackgroundCover {
  readonly generation: number;
  /** Background threads whose read this generation started. */
  readonly started: ReadonlySet<ThreadId>;
  readonly families: ReadonlyArray<OrchestrationV2ThreadFamily>;
  /** Mounted background threads whose read failed, for a later mount to retry. */
  readonly failed: ReadonlyArray<ThreadId>;
}
const EMPTY_COVER: BackgroundCover = {
  generation: 0,
  started: new Set(),
  families: [],
  failed: [],
};
// Generation 0 is the cached shell from before this session's first authoritative snapshot. A read
// for it would be thrown away once that snapshot lands, so it waits instead.
const AWAITING_AUTHORITATIVE_SHELL = AsyncResult.initial<never, never>(true);

/** Whether a family read can decide anything yet. Only a settled read can prove a thread is gone. */
export type ThreadFamilyRead = "pending" | "failed" | "settled";

export function threadFamilyRead(
  result: AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>,
): ThreadFamilyRead {
  // A failure whose retry is in flight is pending, so callers do not restart that retry.
  if (result.waiting) return "pending";
  if (AsyncResult.isFailure(result)) return "failed";
  return AsyncResult.isSuccess(result) ? "settled" : "pending";
}

/**
 * Family rows the shell does not have. A shell row is at least as new as any family copy, since
 * shell deltas carry every change; a family copy read before the shell removed that thread is
 * stale.
 */
export function threadFamilyRowsMissingFromShell(input: {
  readonly shellThreads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly families: ReadonlyArray<OrchestrationV2ThreadFamily>;
  readonly removedAt: ReadonlyMap<ThreadId, number>;
}): ReadonlyArray<OrchestrationV2ThreadShell> {
  const present = new Set<ThreadId>(input.shellThreads.map((thread) => thread.id));
  const missing: OrchestrationV2ThreadShell[] = [];
  for (const family of input.families) {
    for (const thread of family.threads) {
      if (present.has(thread.id)) continue;
      if ((input.removedAt.get(thread.id) ?? -1) > family.snapshotSequence) continue;
      present.add(thread.id);
      missing.push(thread);
    }
  }
  return missing;
}

/**
 * Shells with `omitIdleSubagents` or `omitOlderSettled` leave rows to on-demand reads: a family is
 * every active thread sharing a `lineage.rootThreadId`, read once per shell generation; shelf pages
 * and search rows mount through `mountRows`. All merge behind shell rows, which win (deltas carry
 * every change), and are never persisted.
 */
export function createThreadFamilyAtoms<R, ER, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
  shellStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentShellState, E>>,
) {
  const shellStateValue = (state: AsyncResult.AsyncResult<EnvironmentShellState, E>) =>
    AsyncResult.getOrElse(state, () => null);
  const generationAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => shellStateValue(get(shellStateAtom(environmentId)))?.generation ?? 0).pipe(
      Atom.withLabel(`environment-shell-generation:${environmentId}`),
    ),
  );

  // The generation is part of the key, so a read from before the latest authoritative snapshot is
  // never used again, even while a new read is pending or failed.
  const familyQueryAtom = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:orchestration:thread-family",
    staleTimeMs: Number.POSITIVE_INFINITY,
    idleTtlMs: 60_000,
    execute: Effect.fn("ThreadFamilies.read")(function* (input: {
      readonly threadId: ThreadId;
      readonly generation: number;
    }) {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      const session = yield* SubscriptionRef.get(supervisor.session);
      if (Option.isNone(session)) {
        return yield* new EnvironmentRpcUnavailableError({
          environmentId: supervisor.target.environmentId,
          message: "The environment has no session.",
        });
      }
      // A config failure fails the read: an empty family would read as "the thread is gone".
      const config = yield* session.value.initialConfig;
      // Servers without families send every child in the shell, so absent means gone.
      if (config.shellThreadFamilies !== true) return EMPTY_FAMILY;
      return yield* request(ORCHESTRATION_V2_WS_METHODS.getThreadFamily, {
        threadId: input.threadId,
      });
    }),
  });
  const queryFor = (environmentId: EnvironmentId, threadId: ThreadId, generation: number) =>
    familyQueryAtom({ environmentId, input: { threadId, generation } });

  const familyAtom = Atom.family((key: string) => {
    const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
    return Atom.make((get) => {
      const generation = get(generationAtom(environmentId));
      return generation === 0
        ? AWAITING_AUTHORITATIVE_SHELL
        : get(queryFor(environmentId, threadId, generation));
    }).pipe(Atom.withLabel(`environment-thread-family:${key}`));
  });
  const familyKey = (environmentId: EnvironmentId, threadId: ThreadId) =>
    JSON.stringify([environmentId, threadId]);

  /** Reads the current generation's family again, so a failed read does not last the session. */
  const refresh = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => {
    const generation = registry.get(generationAtom(environmentId));
    if (generation !== 0) registry.refresh(queryFor(environmentId, threadId, generation));
  };

  const mountsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(EMPTY_MOUNTS).pipe(
      Atom.keepAlive,
      Atom.withLabel(`environment-thread-family-mounts:${environmentId}`),
    ),
  );

  const familyRowsAtom = Atom.family((key: string) =>
    Atom.make((get): ReadonlyArray<OrchestrationV2ThreadFamily> => {
      const family = selectEnvironmentQueryData(get(familyAtom(key)));
      return family === null ? EMPTY_READS : [family];
    }).pipe(Atom.withLabel(`environment-thread-family-rows:${key}`)),
  );

  const mountEntries = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    entries: ReadonlyArray<readonly [string, MountedRows["rows"]]>,
  ): (() => void) => {
    if (entries.length === 0) return () => {};
    const atom = mountsAtom(environmentId);
    const publish = (mounts: ReadonlyMap<string, MountedRows>) => {
      // The quiet shell list reads the snapshot through several atoms that must settle together.
      if (entries.length > 1) Atom.batch(() => registry.set(atom, mounts));
      else registry.set(atom, mounts);
    };
    const mounts = new Map(registry.get(atom));
    for (const [key, rows] of entries) {
      const entry = mounts.get(key);
      mounts.set(key, { rows: entry?.rows ?? rows, count: (entry?.count ?? 0) + 1 });
    }
    publish(mounts);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = new Map(registry.get(atom));
      for (const [key] of entries) {
        const entry = next.get(key);
        if (entry !== undefined && entry.count > 1) {
          next.set(key, { ...entry, count: entry.count - 1 });
        } else {
          next.delete(key);
        }
      }
      publish(next);
    };
  };

  /** Merges rows behind the shell until released. Mounts with the same key share one entry. */
  const mountRows = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    key: string,
    rows: MountedRows["rows"],
  ) => mountEntries(registry, environmentId, [[key, rows]]);

  /** Keeps a thread's family in the merged rows, read at once, until the returned release runs. */
  const mount = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ): (() => void) => {
    const key = familyKey(environmentId, threadId);
    const release = mountRows(registry, environmentId, `family:${key}`, familyRowsAtom(key));
    // Mounting again after a failure retries instead of keeping the failure until reconnect.
    if (threadFamilyRead(registry.get(familyAtom(key))) === "failed") {
      refresh(registry, environmentId, threadId);
    }
    return release;
  };

  const backgroundAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make<ReadonlyMap<ThreadId, number>>(new Map()).pipe(
      Atom.keepAlive,
      Atom.withLabel(`environment-thread-family-background:${environmentId}`),
    ),
  );

  // Background threads of every view in an environment share one plan: reads start one at a time
  // until a family arrives, then two at a time, only while connected, skipping threads a family
  // already holds. A read counts until it answers, even once released, since it holds a server
  // reader. The cover only starts reads; mounting again retries a failure.
  const coverAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): BackgroundCover => {
      const generation = get(generationAtom(environmentId));
      const mounted = get(backgroundAtom(environmentId));
      if (generation === 0) return { ...EMPTY_COVER, generation };
      const previous = Option.getOrNull(get.self<BackgroundCover>());
      const started = new Set(previous?.generation === generation ? previous.started : []);
      const families: OrchestrationV2ThreadFamily[] = [];
      const covered = new Set<ThreadId>();
      const failed: ThreadId[] = [];
      let reading = 0;
      const take = (threadId: ThreadId) => {
        const query = queryFor(environmentId, threadId, generation);
        const direct = mounted.has(threadId);
        const result = direct ? get(query) : get.once(query);
        const read = threadFamilyRead(result);
        // A failed refresh keeps the last family it read, so going offline keeps its rows.
        const family = selectEnvironmentQueryData(result);
        if (read === "pending") reading += 1;
        if (!direct) {
          // Another view may still need this answer even after the original view closes.
          if (!family?.threads.some((thread) => mounted.has(thread.id))) {
            if (read === "pending") get(query);
            else started.delete(threadId);
            return;
          }
          get(query);
        }
        if (family !== null) {
          families.push(family);
          for (const thread of family.threads) covered.add(thread.id);
        }
        if (read === "failed") failed.push(threadId);
      };
      for (const threadId of started) take(threadId);
      // A read started without a session fails at once, so new reads wait for the connection.
      const connection = AsyncResult.getOrElse(
        get(environmentConnectionAtom(runtime, environmentId)),
        () => null,
      );
      if (connection?.[0].phase === "connected" && Option.isSome(connection[1])) {
        for (const threadId of mounted.keys()) {
          if (reading >= (families.length === 0 ? 1 : BACKGROUND_READS)) break;
          if (started.has(threadId) || covered.has(threadId)) continue;
          started.add(threadId);
          take(threadId);
        }
      }
      return {
        generation,
        started,
        failed,
        families:
          previous !== null && arrayElementsEqual(previous.families, families)
            ? previous.families
            : families,
      };
    }).pipe(Atom.withLabel(`environment-thread-family-cover:${environmentId}`)),
  );

  /** Keeps these threads' families in the merged rows, read in the background, until released. */
  const mountMany = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    threadIds: ReadonlyArray<ThreadId>,
  ): (() => void) => {
    const unique = [...new Set(threadIds)];
    if (unique.length === 0) return () => {};
    const atom = backgroundAtom(environmentId);
    const update = (step: number) => {
      const next = new Map(registry.get(atom));
      for (const threadId of unique) {
        const count = (next.get(threadId) ?? 0) + step;
        if (count > 0) next.set(threadId, count);
        else next.delete(threadId);
      }
      // The quiet shell list reads the snapshot through several atoms that must settle together.
      Atom.batch(() => registry.set(atom, next));
    };
    update(1);
    // Mounting again after a failure retries instead of keeping the failure until reconnect.
    const failed = new Set(registry.get(coverAtom(environmentId)).failed);
    for (const threadId of unique) {
      if (failed.has(threadId)) refresh(registry, environmentId, threadId);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      update(-1);
    };
  };

  const snapshotAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: {
      readonly snapshot: OrchestrationV2ShellSnapshot;
      readonly removedAt: ReadonlyMap<ThreadId, number>;
      readonly families: ReadonlyArray<OrchestrationV2ThreadFamily>;
      readonly merged: OrchestrationV2ShellSnapshot;
    } | null = null;
    return Atom.make((get): OrchestrationV2ShellSnapshot | null => {
      const state = shellStateValue(get(shellStateAtom(environmentId)));
      const snapshot = state === null ? null : Option.getOrNull(state.snapshot);
      const mounts = get(mountsAtom(environmentId));
      const cover = get(coverAtom(environmentId));
      // While a new generation propagates, the cover can still hold the previous one's reads.
      const background = cover.generation === state?.generation ? cover.families : EMPTY_READS;
      if (snapshot === null || state === null || (mounts.size === 0 && background.length === 0)) {
        return snapshot;
      }
      // A read from before the latest authoritative snapshot can hold threads removed before it,
      // and that snapshot cleared those removals; such reads (a cached search) wait for new ones.
      const cut = snapshot.olderSettled?.asOfSequence ?? 0;
      const families = [
        ...background,
        ...[...mounts.values()].flatMap(({ rows }) => get(rows)),
      ].filter((read) => read.snapshotSequence >= cut);
      // Most shell updates move only the cursor. With the same rows, removals and families, keep
      // the merged rows so thread lists skip their rebuild.
      const unchanged =
        previous !== null &&
        previous.snapshot.threads === snapshot.threads &&
        previous.removedAt === state.removedAt &&
        arrayElementsEqual(previous.families, families);
      if (unchanged && previous !== null && previous.snapshot === snapshot) return previous.merged;
      let merged: OrchestrationV2ShellSnapshot;
      if (unchanged && previous !== null) {
        merged =
          previous.merged === previous.snapshot
            ? snapshot
            : { ...snapshot, threads: previous.merged.threads };
      } else {
        const extras = threadFamilyRowsMissingFromShell({
          shellThreads: snapshot.threads,
          removedAt: state.removedAt,
          families,
        });
        merged =
          extras.length === 0
            ? snapshot
            : { ...snapshot, threads: [...snapshot.threads, ...extras] };
      }
      previous = { snapshot, removedAt: state.removedAt, families, merged };
      return merged;
    }).pipe(Atom.withLabel(`environment-snapshot-with-families:${environmentId}`));
  });

  return {
    /** The shell snapshot plus the rows of every mounted family. */
    snapshotAtom,
    /** The current generation's family read, for decisions that need a settled answer. */
    familyAtom: (environmentId: EnvironmentId, threadId: ThreadId) =>
      familyAtom(familyKey(environmentId, threadId)),
    mount,
    mountRows,
    mountMany,
    refresh,
  };
}

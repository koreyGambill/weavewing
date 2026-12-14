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
// Below the server's four database readers, so an open thread's read never waits behind them.
// Open threads' reads are not limited and do not count here.
const BACKGROUND_READS = 2;

interface MountedRows {
  readonly rows: Atom.Atom<ReadonlyArray<OrchestrationV2ThreadFamily>>;
  readonly count: number;
}
const EMPTY_MOUNTS: ReadonlyMap<string, MountedRows> = new Map();

interface FamilyMount {
  /** Mounts of an open thread, read at once. */
  readonly open: number;
  readonly background: number;
  /** The mount sequence of the latest mount, so a failed read retries when mounted again. */
  readonly mountedAt: number;
}
const EMPTY_FAMILY_MOUNTS: {
  readonly sequence: number;
  readonly threads: ReadonlyMap<ThreadId, FamilyMount>;
} = { sequence: 0, threads: new Map() };

/** One thread's read in the current generation. A retry reads a new attempt's query. */
interface FamilyRead {
  readonly attempt: number;
  /** The mount sequence and connection the attempt started for; a newer one retries a failure. */
  readonly mountedAt: number;
  readonly connection: number;
  readonly failed: boolean;
}
interface FamilyCover {
  readonly generation: number;
  readonly reads: ReadonlyMap<ThreadId, FamilyRead>;
  readonly families: ReadonlyArray<OrchestrationV2ThreadFamily>;
}
const EMPTY_COVER: FamilyCover = { generation: 0, reads: new Map(), families: [] };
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
  // Attempt 0 keeps the plain key, so a cover read and a `familyAtom` reader share it.
  const queryFor = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    generation: number,
    attempt: number,
  ) =>
    familyQueryAtom({
      environmentId,
      input: attempt === 0 ? { threadId, generation } : { threadId, generation, attempt },
    });

  const mountsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(EMPTY_MOUNTS).pipe(
      Atom.keepAlive,
      Atom.withLabel(`environment-thread-family-mounts:${environmentId}`),
    ),
  );

  const familyMountsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(EMPTY_FAMILY_MOUNTS).pipe(
      Atom.keepAlive,
      Atom.withLabel(`environment-thread-family-threads:${environmentId}`),
    ),
  );

  // One plan per environment. Open threads read at once; background threads one at a time until a
  // family arrives, then two, skipping threads a current family holds. A read counts until it
  // answers, since it holds a server reader. A failed attempt is dropped, so a reconnect cannot
  // rerun it, and retried as a new attempt on a later mount or connection.
  const coverAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): FamilyCover => {
      const generation = get(generationAtom(environmentId));
      const { threads } = get(familyMountsAtom(environmentId));
      if (generation === 0) return { ...EMPTY_COVER, generation };
      const previous = Option.getOrNull(get.self<FamilyCover>());
      // A new generation usually means a new session; the old session's reads never answer.
      const reads = new Map(previous?.generation === generation ? previous.reads : []);
      const families: OrchestrationV2ThreadFamily[] = [];
      const covered = new Set<ThreadId>();
      let reading = 0;
      // Only a background thread's family hints at the others, so only it lets two reads run.
      let backgroundFamilies = 0;
      const take = (threadId: ThreadId, entry: FamilyRead) => {
        const result = get(queryFor(environmentId, threadId, generation, entry.attempt));
        const read = threadFamilyRead(result);
        const open = (threads.get(threadId)?.open ?? 0) > 0;
        reads.set(threadId, { ...entry, failed: read === "failed" });
        if (read === "failed") return;
        if (read === "pending" && !open) reading += 1;
        const family = selectEnvironmentQueryData(result);
        if (!threads.has(threadId)) {
          if (read === "settled") reads.delete(threadId);
        } else if (family !== null) {
          families.push(family);
          for (const thread of family.threads) covered.add(thread.id);
          if (!open) backgroundFamilies += 1;
        }
      };
      for (const [threadId, entry] of reads) if (!entry.failed) take(threadId, entry);
      // A read started without a session fails at once, so new reads wait for the connection.
      const connection = AsyncResult.getOrElse(
        get(environmentConnectionAtom(runtime, environmentId)),
        () => null,
      );
      if (connection?.[0].phase === "connected" && Option.isSome(connection[1])) {
        const connectionGeneration = connection[0].generation;
        const due = (threadId: ThreadId, mount: FamilyMount) => {
          if (covered.has(threadId)) return false;
          const entry = reads.get(threadId);
          return (
            entry === undefined ||
            (entry.failed &&
              (entry.mountedAt < mount.mountedAt || entry.connection !== connectionGeneration))
          );
        };
        const start = (threadId: ThreadId, mount: FamilyMount) => {
          const attempt = (reads.get(threadId)?.attempt ?? -1) + 1;
          const entry = { attempt, mountedAt: mount.mountedAt, connection: connectionGeneration };
          // A first attempt another reader already failed counts as that attempt.
          const cached = threadFamilyRead(
            get(queryFor(environmentId, threadId, generation, attempt)),
          );
          take(threadId, {
            ...entry,
            attempt: cached === "failed" ? attempt + 1 : attempt,
            failed: false,
          });
        };
        for (const [threadId, mount] of threads) {
          if (mount.open > 0 && due(threadId, mount)) start(threadId, mount);
        }
        for (const [threadId, mount] of threads) {
          if (reading >= (backgroundFamilies === 0 ? 1 : BACKGROUND_READS)) break;
          if (mount.open === 0 && due(threadId, mount)) start(threadId, mount);
        }
      }
      return {
        generation,
        reads,
        families:
          previous !== null && arrayElementsEqual(previous.families, families)
            ? previous.families
            : families,
      };
    }).pipe(Atom.withLabel(`environment-thread-family-cover:${environmentId}`)),
  );

  const currentRead = (cover: FamilyCover, generation: number, threadId: ThreadId) =>
    cover.generation === generation ? cover.reads.get(threadId) : undefined;

  const familyAtom = Atom.family((key: string) => {
    const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
    return Atom.make((get) => {
      const generation = get(generationAtom(environmentId));
      if (generation === 0) return AWAITING_AUTHORITATIVE_SHELL;
      const attempt = currentRead(get(coverAtom(environmentId)), generation, threadId)?.attempt;
      return get(queryFor(environmentId, threadId, generation, attempt ?? 0));
    }).pipe(Atom.withLabel(`environment-thread-family:${key}`));
  });
  const familyKey = (environmentId: EnvironmentId, threadId: ThreadId) =>
    JSON.stringify([environmentId, threadId]);

  const updateMounts = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    threadIds: ReadonlyArray<ThreadId>,
    change: (mount: FamilyMount | undefined, sequence: number) => FamilyMount | null,
  ) => {
    const atom = familyMountsAtom(environmentId);
    const current = registry.get(atom);
    const threads = new Map(current.threads);
    const sequence = current.sequence + 1;
    for (const threadId of threadIds) {
      const next = change(threads.get(threadId), sequence);
      if (next === null) threads.delete(threadId);
      else threads.set(threadId, next);
    }
    // The quiet shell list reads the snapshot through several atoms that must settle together.
    Atom.batch(() => registry.set(atom, { sequence, threads }));
  };

  /** Reads the current generation's family again, so a failed read does not last the session. */
  const refresh = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => {
    const generation = registry.get(generationAtom(environmentId));
    if (generation === 0) return;
    const read = currentRead(registry.get(coverAtom(environmentId)), generation, threadId);
    // A mounted thread's failure is the cover's to retry, as when the thread is mounted again.
    if (read?.failed && registry.get(familyMountsAtom(environmentId)).threads.has(threadId)) {
      updateMounts(registry, environmentId, [threadId], (mount, mountedAt) =>
        mount === undefined ? null : { ...mount, mountedAt },
      );
    } else {
      registry.refresh(queryFor(environmentId, threadId, generation, read?.attempt ?? 0));
    }
  };

  const mountFamilies = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    threadIds: ReadonlyArray<ThreadId>,
    open: boolean,
  ): (() => void) => {
    const unique = [...new Set(threadIds)];
    if (unique.length === 0) return () => {};
    const step = open ? { open: 1, background: 0 } : { open: 0, background: 1 };
    updateMounts(registry, environmentId, unique, (mount, mountedAt) => ({
      open: (mount?.open ?? 0) + step.open,
      background: (mount?.background ?? 0) + step.background,
      mountedAt,
    }));
    let released = false;
    return () => {
      if (released) return;
      released = true;
      updateMounts(registry, environmentId, unique, (mount) => {
        if (mount === undefined) return null;
        const next = {
          ...mount,
          open: mount.open - step.open,
          background: mount.background - step.background,
        };
        return next.open + next.background === 0 ? null : next;
      });
    };
  };

  /** Merges rows behind the shell until released. Mounts with the same key share one entry. */
  const mountRows = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    key: string,
    rows: MountedRows["rows"],
  ): (() => void) => {
    const atom = mountsAtom(environmentId);
    // The quiet shell list reads the snapshot through several atoms that must settle together.
    const publish = (mounts: ReadonlyMap<string, MountedRows>) =>
      Atom.batch(() => registry.set(atom, mounts));
    const mounts = new Map(registry.get(atom));
    const entry = mounts.get(key);
    mounts.set(key, { rows: entry?.rows ?? rows, count: (entry?.count ?? 0) + 1 });
    publish(mounts);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = new Map(registry.get(atom));
      const current = next.get(key);
      if (current !== undefined && current.count > 1) {
        next.set(key, { ...current, count: current.count - 1 });
      } else {
        next.delete(key);
      }
      publish(next);
    };
  };

  /** Keeps these threads' families in the merged rows, read in the background, until released. */
  const mountMany = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    threadIds: ReadonlyArray<ThreadId>,
  ) => mountFamilies(registry, environmentId, threadIds, false);

  /** Keeps an open thread's family in the merged rows, read at once, until released. */
  const mount = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => mountFamilies(registry, environmentId, [threadId], true);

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
      const reads = cover.generation === state?.generation ? cover.families : EMPTY_READS;
      if (snapshot === null || state === null || (mounts.size === 0 && reads.length === 0)) {
        return snapshot;
      }
      // A read from before the latest authoritative snapshot can hold threads removed before it,
      // and that snapshot cleared those removals; such reads (a cached search) wait for new ones.
      const cut = snapshot.olderSettled?.asOfSequence ?? 0;
      const families = [...reads, ...[...mounts.values()].flatMap(({ rows }) => get(rows))].filter(
        (read) => read.snapshotSequence >= cut,
      );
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

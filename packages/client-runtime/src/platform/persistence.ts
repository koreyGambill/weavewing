import {
  EnvironmentId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ClientThreadDetailSnapshot,
  type ServerConfig,
  type ThreadId,
  type VcsListRefsResult,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { ConnectionRegistration } from "../connection/catalog.ts";
import type { DeferredShellSnapshot } from "../state/shellPullRequests.ts";
import type { ConnectionTarget, PersistedConnectionTarget } from "../connection/model.ts";
import type { ShellCacheOrigin } from "./orchestrationCache.ts";

export type { ShellCacheOrigin };

export interface CachedShellSnapshot extends DeferredShellSnapshot {
  readonly origin?: ShellCacheOrigin;
  /** When this device saved the rows, which the origin's own time does not tell. */
  readonly savedAt?: number;
}

export class ConnectionPersistenceError extends Schema.TaggedError<ConnectionPersistenceError>()(
  "ConnectionPersistenceError",
  {
    operation: Schema.Literals([
      "list-targets",
      "list-disabled-targets",
      "register-connection",
      "set-connection-routes",
      "remove-connection",
      "set-connection-enabled",
      "load-shell",
      "save-shell",
      "load-thread",
      "save-thread",
      "remove-thread",
      "load-server-config",
      "save-server-config",
      "load-vcs-refs",
      "save-vcs-refs",
      "remove-vcs-refs",
      "clear-vcs-refs",
      "clear-environment",
      "clear-project-icons",
    ]),
    message: Schema.String,
  },
) {}

export class ConnectionTargetStore extends Context.Service<
  ConnectionTargetStore,
  {
    readonly list: Effect.Effect<ReadonlyArray<ConnectionTarget>, ConnectionPersistenceError>;
    readonly listDisabled: Effect.Effect<ReadonlyArray<EnvironmentId>, ConnectionPersistenceError>;
    /**
     * False once a list that could not be read was replaced by an empty one, so a server missing
     * from `list` may still be saved.
     */
    readonly isComplete: Effect.Effect<boolean>;
  }
>()("@weave/client-runtime/platform/persistence/ConnectionTargetStore") {}

export class ConnectionRegistrationStore extends Context.Service<
  ConnectionRegistrationStore,
  {
    /**
     * Records of routes missing from `routes` are dropped.
     */
    readonly register: (
      registration: ConnectionRegistration,
      routes: ReadonlyArray<PersistedConnectionTarget>,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    /**
     * `routes` must not be empty.
     */
    readonly setRoutes: (
      environmentId: EnvironmentId,
      routes: ReadonlyArray<PersistedConnectionTarget>,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    readonly remove: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    readonly setEnabled: (
      environmentId: EnvironmentId,
      enabled: boolean,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
  }
>()("@weave/client-runtime/platform/persistence/ConnectionRegistrationStore") {}

export class EnvironmentCacheStore extends Context.Service<
  EnvironmentCacheStore,
  {
    readonly loadShell: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Option.Option<CachedShellSnapshot>, ConnectionPersistenceError>;
    /** `origin` only when the rows descend from a server snapshot. */
    readonly saveShell: (
      environmentId: EnvironmentId,
      snapshot: OrchestrationV2ShellSnapshot,
      origin?: ShellCacheOrigin,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    readonly loadThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Effect.Effect<
      Option.Option<OrchestrationV2ClientThreadDetailSnapshot>,
      ConnectionPersistenceError
    >;
    readonly saveThread: (
      environmentId: EnvironmentId,
      snapshot: OrchestrationV2ClientThreadDetailSnapshot,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    /** The threads this device has a copy of. */
    readonly listThreads: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<ReadonlyArray<ThreadId>, ConnectionPersistenceError>;
    readonly removeThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    readonly loadServerConfig: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Option.Option<ServerConfig>, ConnectionPersistenceError>;
    readonly saveServerConfig: (
      environmentId: EnvironmentId,
      config: ServerConfig,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    /**
     * Query-specific lists are not cached because they are incomplete and unsafe
     * to present as a full picker.
     */
    readonly loadVcsRefs: (
      environmentId: EnvironmentId,
      cwd: string,
    ) => Effect.Effect<Option.Option<VcsListRefsResult>, ConnectionPersistenceError>;
    readonly saveVcsRefs: (
      environmentId: EnvironmentId,
      cwd: string,
      refs: VcsListRefsResult,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    readonly removeVcsRefs: (
      environmentId: EnvironmentId,
      cwd: string,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    /**
     * Git ref mutations are repository-wide, and linked worktrees may have
     * cached the same refs under different working-directory keys.
     */
    readonly clearVcsRefs: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    readonly clear: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
  }
>()("@weave/client-runtime/platform/persistence/EnvironmentCacheStore") {}

const BEGUN_SAVE_TIMEOUT = "2 seconds";

export interface SaveGate {
  /** Runs a save of an environment's data, or skips it while that environment is refused. */
  readonly save: <E, R>(
    environmentId: EnvironmentId,
    write: Effect.Effect<void, E, R>,
  ) => Effect.Effect<void, E, R>;
  /**
   * Refuses saves from now on and runs `clear` after the saves that have begun. One that hangs is
   * not waited for: `clear` runs without it, and again if it still ends while saves are refused.
   */
  readonly forget: <E>(
    environmentId: EnvironmentId,
    clear: Effect.Effect<void, E>,
  ) => Effect.Effect<void, E>;
  readonly allow: (environmentId: EnvironmentId) => Effect.Effect<void>;
  readonly isRefused: (environmentId: EnvironmentId) => boolean;
}

export function makeSaveGate(): SaveGate {
  const refused = new Set<EnvironmentId>();
  // Saves run side by side, so one that never ends holds up no other.
  const begun = new Map<EnvironmentId, Set<Deferred.Deferred<void>>>();
  return {
    save: (environmentId, write) =>
      Effect.suspend(() => {
        if (refused.has(environmentId)) return Effect.void;
        const running = begun.get(environmentId) ?? new Set();
        begun.set(environmentId, running);
        const ended = Deferred.makeUnsafe<void>();
        running.add(ended);
        // The storage finishes a write whose caller was interrupted, so the write runs on its own.
        return Effect.uninterruptibleMask((restore) =>
          restore(write).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                running.delete(ended);
                Deferred.doneUnsafe(ended, Exit.void);
              }),
            ),
            Effect.forkDetach({ startImmediately: true }),
            Effect.flatMap((fiber) => restore(Fiber.join(fiber))),
          ),
        );
      }),
    forget: Effect.fn("EnvironmentSaveGate.forget")(function* (environmentId, clear) {
      refused.add(environmentId);
      const running = Effect.forEach([...(begun.get(environmentId) ?? [])], Deferred.await, {
        concurrency: "unbounded",
        discard: true,
      });
      const ended = yield* running.pipe(Effect.timeoutOption(BEGUN_SAVE_TIMEOUT));
      yield* clear;
      if (Option.isSome(ended)) return;
      yield* running.pipe(
        Effect.andThen(
          Effect.suspend(() => (refused.has(environmentId) ? Effect.ignore(clear) : Effect.void)),
        ),
        Effect.forkDetach,
      );
    }),
    allow: (environmentId) => Effect.sync(() => void refused.delete(environmentId)),
    isRefused: (environmentId) => refused.has(environmentId),
  };
}

/**
 * Every save of an environment's threads, lists and settings on this device passes through it.
 * Open threads and the thread list save themselves as they close, so a copy that was only deleted
 * would come back.
 */
export class EnvironmentSaveGate extends Context.Reference<SaveGate>(
  "@weave/client-runtime/platform/persistence/EnvironmentSaveGate",
  { defaultValue: makeSaveGate },
) {}

/** What stays when only a server's saved data is deleted, and the server itself stays saved. */
export interface KeptEnvironmentData {
  /** Drafts and queued messages the server never received. */
  readonly unsent: boolean;
  /** Sign-ins and files of the desktop app's built-in browser. */
  readonly browserSignIns: boolean;
}

/** Something of a server that could not be deleted, in the words the user reads. */
export type UndeletedEnvironmentData =
  | "saved threads"
  | "project icons"
  | "saved settings"
  | "attachment files"
  | "unsent drafts"
  | "queued messages"
  | "review comments"
  | "sign-ins in the built-in browser"
  | "what you opened there";

export class EnvironmentOwnedDataCleanup extends Context.Reference<{
  /** Without `kept` the server is being removed, and everything goes. Returns what is left. */
  readonly clear: (
    environmentId: EnvironmentId,
    kept?: KeptEnvironmentData,
  ) => Effect.Effect<ReadonlyArray<UndeletedEnvironmentData>>;
}>("@weave/client-runtime/platform/persistence/EnvironmentOwnedDataCleanup", {
  defaultValue: () => ({
    clear: () => Effect.succeed([]),
  }),
}) {}

/** What the cache holds of a server. */
export interface SavedEnvironmentCopySummary {
  /** Threads in the saved list, archived ones too, and threads whose messages are saved. */
  readonly threads: number;
  /** Whether anything at all is saved, such as settings without a thread. */
  readonly any: boolean;
}

export function summarizeSavedCopy(input: {
  readonly shell: Option.Option<OrchestrationV2ShellSnapshot>;
  readonly threadIds: ReadonlyArray<string>;
  readonly any: boolean;
}): SavedEnvironmentCopySummary {
  const listed = Option.match(input.shell, {
    onNone: () => [],
    onSome: ({ threads, archivedThreads }) => [...threads, ...archivedThreads].map(({ id }) => id),
  });
  return { threads: new Set<string>([...listed, ...input.threadIds]).size, any: input.any };
}

export class SavedEnvironmentCopy extends Context.Reference<{
  readonly read: (
    environmentId: EnvironmentId,
  ) => Effect.Effect<SavedEnvironmentCopySummary, ConnectionPersistenceError>;
}>("@weave/client-runtime/platform/persistence/SavedEnvironmentCopy", {
  defaultValue: () => ({ read: () => Effect.succeed({ threads: 0, any: false }) }),
}) {}

export const PendingEnvironmentRemoval = Schema.Struct({
  environmentId: EnvironmentId,
  delisted: Schema.Boolean,
});
export type PendingEnvironmentRemoval = typeof PendingEnvironmentRemoval.Type;

/** Changes the notes; shared by the clients, which only differ in where they keep them. */
export const pendingRemovalChanges = {
  add: (notes: ReadonlyArray<PendingEnvironmentRemoval>, environmentId: EnvironmentId) =>
    notes.some((note) => note.environmentId === environmentId)
      ? notes
      : [...notes, { environmentId, delisted: false }],
  markDelisted: (notes: ReadonlyArray<PendingEnvironmentRemoval>, environmentId: EnvironmentId) =>
    notes.map((note) =>
      note.environmentId === environmentId ? { ...note, delisted: true } : note,
    ),
  done: (notes: ReadonlyArray<PendingEnvironmentRemoval>, environmentId: EnvironmentId) =>
    notes.some((note) => note.environmentId === environmentId)
      ? notes.filter((note) => note.environmentId !== environmentId)
      : notes,
};

/**
 * Servers the user removed whose data may not all be deleted yet, for example because the app was
 * closed in between. The registry finishes them at the next start.
 */
export class PendingEnvironmentRemovals extends Context.Reference<{
  readonly list: Effect.Effect<ReadonlyArray<PendingEnvironmentRemoval>>;
  /** Notes a removal before it begins. */
  readonly add: (environmentId: EnvironmentId) => Effect.Effect<void>;
  /** Marks that the server has left the saved list. Only then may a later start delete its data. */
  readonly markDelisted: (environmentId: EnvironmentId) => Effect.Effect<void>;
  readonly done: (environmentId: EnvironmentId) => Effect.Effect<void>;
}>("@weave/client-runtime/platform/persistence/PendingEnvironmentRemovals", {
  defaultValue: () => ({
    list: Effect.succeed([]),
    add: () => Effect.void,
    markDelisted: () => Effect.void,
    done: () => Effect.void,
  }),
}) {}

import {
  type EnvironmentId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadDetailSnapshot,
  type ServerConfig,
  type ThreadId,
  type VcsListRefsResult,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import type { ConnectionRegistration } from "../connection/catalog.ts";
import type { DeferredShellSnapshot } from "../state/shellPullRequests.ts";
import type { ConnectionTarget, PersistedConnectionTarget } from "../connection/model.ts";
import type { ShellCacheOrigin } from "./orchestrationCache.ts";

export type { ShellCacheOrigin };

export interface CachedShellSnapshot extends DeferredShellSnapshot {
  readonly origin?: ShellCacheOrigin;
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
    ]),
    message: Schema.String,
  },
) {}

export class ConnectionTargetStore extends Context.Service<
  ConnectionTargetStore,
  {
    readonly list: Effect.Effect<ReadonlyArray<ConnectionTarget>, ConnectionPersistenceError>;
    readonly listDisabled: Effect.Effect<ReadonlyArray<EnvironmentId>, ConnectionPersistenceError>;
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
      Option.Option<OrchestrationV2ThreadDetailSnapshot>,
      ConnectionPersistenceError
    >;
    readonly saveThread: (
      environmentId: EnvironmentId,
      snapshot: OrchestrationV2ThreadDetailSnapshot,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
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
   * Refuses saves from now on and runs `clear` after a save that has begun. One that hangs is not
   * waited for: `clear` runs without it, and again if it still ends while saves are refused.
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
  const locks = new Map<EnvironmentId, Semaphore.Semaphore>();
  const lockFor = (environmentId: EnvironmentId) => {
    const existing = locks.get(environmentId);
    if (existing !== undefined) return existing;
    const lock = Semaphore.makeUnsafe(1);
    locks.set(environmentId, lock);
    return lock;
  };
  return {
    save: (environmentId, write) =>
      Effect.suspend(() =>
        lockFor(environmentId).withPermit(
          Effect.suspend(() => (refused.has(environmentId) ? Effect.void : write)),
        ),
      ),
    forget: Effect.fn("EnvironmentSaveGate.forget")(function* (environmentId, clear) {
      refused.add(environmentId);
      const saved = yield* lockFor(environmentId)
        .withPermit(Effect.void)
        .pipe(Effect.timeoutOption(BEGUN_SAVE_TIMEOUT));
      yield* clear;
      if (Option.isSome(saved)) return;
      yield* lockFor(environmentId)
        .withPermit(
          Effect.suspend(() => (refused.has(environmentId) ? Effect.ignore(clear) : Effect.void)),
        )
        .pipe(Effect.forkDetach);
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

export class EnvironmentOwnedDataCleanup extends Context.Reference<{
  /** Without `kept` the server is being removed, and everything goes. */
  readonly clear: (environmentId: EnvironmentId, kept?: KeptEnvironmentData) => Effect.Effect<void>;
}>("@weave/client-runtime/platform/persistence/EnvironmentOwnedDataCleanup", {
  defaultValue: () => ({
    clear: () => Effect.void,
  }),
}) {}

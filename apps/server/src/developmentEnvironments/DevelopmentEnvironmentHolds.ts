import {
  DevelopmentEnvironmentCheckoutUnavailableError,
  isOrchestrationV2WorkActive,
  type OrchestrationV2DomainEvent,
  XwingEnvironmentId,
  type XwingListedHold,
} from "@weave/contracts";
import * as KeyedLock from "@weave/shared/KeyedLock";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- hold keys are pure digests cleanup recomputes.
import * as NodeCrypto from "node:crypto";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { makeFirstEnds } from "../orchestration-v2/firstEnds.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as XwingEnvironments from "../xwing/XwingEnvironments.ts";
import * as XwingOperations from "../xwing/XwingOperations.ts";
import { actingFor, theServer } from "../profiles/callerHome.ts";

const digest = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

/** The Xwing hold owner for every binding this Weave server makes. Other servers are foreign. */
export const holdOwner = (environmentId: string) =>
  `weave-server-${digest(environmentId).slice(0, 32)}`;

const threadKeyPrefix = (threadId: string) => `thread-${digest(threadId).slice(0, 32)}-binding-`;

/**
 * The one key a thread holds an environment under. Thread ids are hashed because delegated ids
 * exceed Xwing's key syntax; the suffix matches the keys earlier reconciles registered.
 */
export const holdKey = (threadId: string) =>
  `${threadKeyPrefix(threadId)}${digest("reconciled").slice(0, 16)}`;

/** The thread among `threadIds` that a hold key of this server names, if any. */
export const holdThread = <Id extends string>(
  key: string,
  threadIds: ReadonlyArray<Id>,
): Id | null => threadIds.find((threadId) => key.startsWith(threadKeyPrefix(threadId))) ?? null;

const holdLabel = (title: string) =>
  `Weavewing: ${title.replace(/\p{Cc}+/gu, " ").trim()}`.slice(0, 200);

/** How long reconcile waits after a change, so a burst of changes runs one pass. */
export const RECONCILE_DEBOUNCE = Duration.seconds(2);
/** How often reconcile runs without a change, so a failed Xwing call heals. */
export const RECONCILE_INTERVAL = Duration.minutes(5);
/** How long `follow` waits before retrying after the given number of passes Xwing failed. */
export const reconcileRetryDelay = (failures: number) =>
  Duration.millis(
    Math.min(
      Duration.toMillis(RECONCILE_INTERVAL),
      Duration.toMillis(RECONCILE_DEBOUNCE) * 2 ** failures,
    ),
  );

// Changes that can start or end a thread's claim on an environment.
const changesHolds = (
  event: OrchestrationV2DomainEvent,
  isFirstEnd: ReturnType<typeof makeFirstEnds>,
) => {
  switch (event.type) {
    case "thread.created":
    case "thread.deleted":
    case "thread.settled":
    case "thread.unsettled":
    case "thread.pinned":
    case "thread.metadata-updated":
    case "thread.guest-share-updated":
      return true;
    case "subagent.updated":
      return isFirstEnd(event.payload.id, !isOrchestrationV2WorkActive(event.payload.status));
    default:
      return false;
  }
};

export interface DevelopmentEnvironmentHoldBinding {
  readonly xwingEnvironmentId: string;
  readonly threadId: string;
  readonly title: string;
}

/**
 * Owns this server's Xwing holds and serializes binding and cleanup per environment.
 * `reconcile` makes Xwing's holds match the threads that should hold an environment; `retain`
 * holds a new binding at once, before the next reconcile runs.
 */
export class DevelopmentEnvironmentHolds extends Context.Service<
  DevelopmentEnvironmentHolds,
  {
    readonly owner: Effect.Effect<string>;
    /**
     * Registers the binding's hold, then runs `commit`. If `commit` fails, releases the hold only
     * when this call created it, so a thread already holding the environment keeps its hold.
     * `keepOnFailure` is for commits whose failure does not prove nothing was bound.
     */
    readonly retain: <A, E, R>(
      binding: DevelopmentEnvironmentHoldBinding,
      commit: Effect.Effect<A, E, R>,
      options?: { readonly keepOnFailure?: boolean },
    ) => Effect.Effect<A, E | DevelopmentEnvironmentCheckoutUnavailableError, R>;
    readonly exclusive: <A, E, R>(
      xwingEnvironmentId: string,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    /**
     * One pass that registers each hold a thread should have on an active environment and
     * releases every other hold this server owns, each environment under its lock. Failures are
     * logged; the next pass retries them.
     */
    readonly reconcile: Effect.Effect<void>;
    /** Asks `follow` for a pass soon; requests that arrive together share one pass. */
    readonly requestReconcile: Effect.Effect<void>;
    /**
     * Runs reconcile until interrupted: once at once, again shortly after an event or request
     * that can change holds, and every `RECONCILE_INTERVAL` otherwise. One pass runs at a time.
     * While Xwing cannot be read, passes retry after `reconcileRetryDelay` instead.
     */
    readonly follow: <E>(
      events: Stream.Stream<OrchestrationV2DomainEvent, E>,
    ) => Effect.Effect<never>;
  }
>()("weave/developmentEnvironments/DevelopmentEnvironmentHolds") {}

const decodeXwingEnvironmentId = Schema.decodeUnknownOption(XwingEnvironmentId);

const sameKeys = (a: ReadonlySet<string>, b: ReadonlyArray<string>) =>
  a.size === b.length && b.every((key) => a.has(key));

const groupBy = <A, B>(
  items: ReadonlyArray<A>,
  key: (item: A) => string,
  value: (item: A) => B,
) => {
  const groups = new Map<string, Array<B>>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group === undefined) groups.set(key(item), [value(item)]);
    else group.push(value(item));
  }
  return groups;
};

const make = Effect.gen(function* () {
  const operations = yield* XwingOperations.XwingOperations;
  const catalog = yield* XwingEnvironments.XwingEnvironments;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const identity = yield* ServerEnvironmentIdentity;
  const locks = yield* KeyedLock.make<string>();
  const requests = yield* Queue.sliding<void>(1);
  const owner = Effect.map(identity.getEnvironmentId, holdOwner);

  // Callers hold the environment's lock.
  const register = Effect.fnUntraced(function* (binding: DevelopmentEnvironmentHoldBinding) {
    const unavailable = new DevelopmentEnvironmentCheckoutUnavailableError({
      xwingEnvironmentId: binding.xwingEnvironmentId,
      reason: "hold-unavailable",
    });
    const id = decodeXwingEnvironmentId(binding.xwingEnvironmentId);
    if (Option.isNone(id)) return yield* unavailable;
    const environmentId = yield* identity.getEnvironmentId;
    const hold = {
      id: id.value,
      owner: holdOwner(environmentId),
      key: holdKey(binding.threadId),
    };
    const registered = yield* operations
      .registerHold({
        ...hold,
        label: holdLabel(binding.title),
        detail: `Weave server ${environmentId}; thread ${binding.threadId}`,
      })
      .pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Xwing did not register a development environment hold", cause),
        ),
        Effect.mapError(() => unavailable),
      );
    return { hold, registered };
  });

  const retain: DevelopmentEnvironmentHolds["Service"]["retain"] = (binding, commit, options) =>
    locks.withLock(
      binding.xwingEnvironmentId,
      Effect.gen(function* () {
        const { hold, registered } = yield* register(binding);
        const exit = yield* Effect.exit(commit);
        if (Exit.isFailure(exit) && registered.result === "created" && !options?.keepOnFailure) {
          yield* operations.releaseHold(hold).pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("Xwing did not release an uncommitted binding's hold", cause),
            ),
            Effect.ignore,
          );
        }
        return yield* exit;
      }),
    );

  // Callers hold the environment's lock. A restore and a binding may have committed since the pass
  // read Xwing, so the environment's status, holds and threads are read again here.
  const reconcileEnvironment = Effect.fnUntraced(function* (
    id: XwingEnvironmentId,
    catalogActive: boolean,
    listed: ReadonlyArray<XwingListedHold>,
  ) {
    const ownHolds = yield* owner;
    const fresh = yield* Effect.result(operations.listHolds({ id, owner: ownHolds }));
    // Xwing cannot list the holds of an environment it no longer has; those holds only go.
    if (Result.isFailure(fresh) && catalogActive) return yield* fresh.failure;
    let held = Result.isSuccess(fresh) ? fresh.success : listed;
    const active =
      held.length > 0 ? held.every((hold) => hold.environmentStatus === "active") : catalogActive;
    const bindings = active
      ? yield* projections
          .listDevelopmentEnvironmentHoldBindings({ xwingEnvironmentId: id })
          .pipe(actingFor(theServer("every thread's environment is kept from cleanup")))
      : [];
    let wanted = new Set(bindings.map((binding) => holdKey(binding.threadId)));
    // Registering before releasing keeps a thread whose launch key gives way to its own key held.
    for (const binding of bindings) {
      if (held.some((hold) => hold.key === holdKey(binding.threadId))) continue;
      const { registered } = yield* register(binding);
      if (registered.hold.environmentStatus !== "active") {
        // Archived after the holds were read; holding the archive would keep it forever.
        wanted = new Set();
        held = yield* operations.listHolds({ id, owner: ownHolds });
        break;
      }
    }
    for (const hold of held) {
      if (wanted.has(hold.key)) continue;
      yield* operations.releaseHold({ id, owner: ownHolds, key: hold.key });
    }
  });

  // False when Xwing could not be read, so `follow` backs off. A failure in one environment is
  // logged and retried by the next pass without delaying changes elsewhere.
  const reconcilePass = Effect.gen(function* () {
    const ownHolds = yield* owner;
    const desired = yield* projections.listDevelopmentEnvironmentHoldBindings();
    const statuses = new Map<string, string>(
      (yield* catalog.list()).map((environment) => [environment.id, environment.status]),
    );
    const actual = yield* operations.listHolds({ owner: ownHolds });
    const wantedBy = groupBy(
      desired,
      (binding) => binding.xwingEnvironmentId,
      (binding) => holdKey(binding.threadId),
    );
    const listedBy = groupBy(
      actual,
      (hold) => hold.environmentId,
      (hold) => hold,
    );
    for (const raw of new Set([...wantedBy.keys(), ...listedBy.keys()])) {
      const id = decodeXwingEnvironmentId(raw);
      if (Option.isNone(id)) continue;
      const active = statuses.get(raw) === "active";
      const listed = listedBy.get(raw) ?? [];
      const wanted = new Set(active ? (wantedBy.get(raw) ?? []) : []);
      if (
        sameKeys(
          wanted,
          listed.map((hold) => hold.key),
        )
      )
        continue;
      const exit = yield* Effect.exit(
        locks.withLock(raw, reconcileEnvironment(id.value, active, listed)),
      );
      if (Exit.isFailure(exit)) {
        yield* Effect.logWarning("A development environment's holds were not reconciled", {
          xwingEnvironmentId: raw,
          cause: exit.cause,
        });
      }
    }
    return true;
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Development environment holds were not reconciled", cause).pipe(
        Effect.as(false),
      ),
    ),
    Effect.withSpan("DevelopmentEnvironmentHolds.reconcile"),
  );

  const reconcile = Effect.asVoid(reconcilePass);

  const requestReconcile = Queue.offer(requests, undefined).pipe(Effect.asVoid);

  const follow: DevelopmentEnvironmentHolds["Service"]["follow"] = Effect.fn(
    "DevelopmentEnvironmentHolds.follow",
  )(function* (events) {
    const isFirstEnd = makeFirstEnds();
    yield* Stream.runForEach(events, (event) =>
      changesHolds(event, isFirstEnd) ? requestReconcile : Effect.void,
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Development environment hold events stopped", { cause }),
      ),
      Effect.forkChild,
    );
    let failures = 0;
    return yield* Effect.forever(
      Effect.gen(function* () {
        failures = (yield* reconcilePass) ? 0 : failures + 1;
        // While Xwing fails, a change does not start another pass before the retry.
        yield* failures > 0
          ? Effect.sleep(reconcileRetryDelay(failures))
          : Queue.take(requests).pipe(
              Effect.andThen(Effect.sleep(RECONCILE_DEBOUNCE)),
              Effect.timeoutOrElse({ duration: RECONCILE_INTERVAL, orElse: () => Effect.void }),
            );
        yield* Queue.clear(requests);
      }),
    );
  });

  return DevelopmentEnvironmentHolds.of({
    owner,
    retain,
    exclusive: locks.withLock,
    reconcile,
    requestReconcile,
    follow,
  });
});

export const layer = Layer.effect(DevelopmentEnvironmentHolds, make);

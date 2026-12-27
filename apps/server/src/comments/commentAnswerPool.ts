import type { ThreadId } from "@weave/contracts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

/** Every session was busy for the whole wait. */
export class CommentAnswerPoolBusyError extends Schema.TaggedError<CommentAnswerPoolBusyError>()(
  "CommentAnswerPoolBusyError",
  {},
) {
  override get message(): string {
    return "Every comment answer session stayed busy.";
  }
}

/**
 * Lets each owner thread through at most once per `interval`, because a warm-up that finds no
 * session starts a paid one.
 */
export const makeWarmGate = (interval: Duration.Input) => {
  const millis = Duration.toMillis(interval);
  const lastAt = new Map<ThreadId, number>();
  return Effect.fn("CommentAnswerPool.warmGate")(function* (ownerThreadId: ThreadId) {
    const now = yield* Clock.currentTimeMillis;
    const last = lastAt.get(ownerThreadId);
    if (last !== undefined && now - last < millis) return false;
    lastAt.set(ownerThreadId, now);
    return true;
  });
};

/** A place in the pool. A reserved slot holds no session while its session starts. */
export interface PoolSlot<S> {
  readonly ownerThreadId: ThreadId;
  session: S | null;
  busy: boolean;
  lastUsedAt: number;
  /** A warm-up still runs in it, for whatever its owner asks next. */
  warming?: boolean;
  /** The owner that gets this place once its session has retired. */
  nextOwner?: ThreadId;
}

/**
 * Keeps at most `size` answer sessions, one owner thread each. A slot is reserved under the
 * pool's lock before its session starts, so concurrent acquires never start more sessions than
 * the pool holds; a session that fails to start gives its slot back.
 */
export const makeCommentAnswerPool = Effect.fn("CommentAnswerPool.make")(function* <S, E>(input: {
  readonly size: Effect.Effect<number>;
  readonly create: (ownerThreadId: ThreadId) => Effect.Effect<S, E>;
  readonly retire: (session: S) => Effect.Effect<void>;
  readonly waitTimeout: Duration.Input;
}) {
  const slots = yield* Ref.make<ReadonlyArray<PoolSlot<S>>>([]);
  const lock = yield* Semaphore.make(1);
  // Completed whenever a slot frees up, then replaced, so a full pool can wait for one.
  const freed = yield* Ref.make(yield* Deferred.make<void>());
  const signalFreed = Effect.gen(function* () {
    const previous = yield* Ref.getAndSet(freed, yield* Deferred.make<void>());
    yield* Deferred.succeed(previous, undefined);
  });
  const remove = (slot: PoolSlot<S>) =>
    Ref.update(slots, (all) => all.filter((candidate) => candidate !== slot));

  // Ends a slot's session, then gives the slot up and wakes anything waiting for room.
  const retireSlot = (slot: PoolSlot<S>) =>
    (slot.session === null ? Effect.void : input.retire(slot.session)).pipe(
      Effect.ensuring(lock.withPermits(1)(remove(slot)).pipe(Effect.andThen(signalFreed))),
    );

  const startSession = (slot: PoolSlot<S>) =>
    input.create(slot.ownerThreadId).pipe(
      Effect.map((session) => {
        slot.session = session;
        return slot;
      }),
      Effect.onError(() => remove(slot).pipe(Effect.andThen(signalFreed))),
    );

  type Plan =
    | { readonly kind: "use"; readonly slot: PoolSlot<S> }
    | { readonly kind: "start"; readonly slot: PoolSlot<S> }
    | { readonly kind: "evict"; readonly slot: PoolSlot<S> }
    | { readonly kind: "skip" }
    | { readonly kind: "wait" };

  /**
   * Takes an idle session of the owner, or reserves a slot and starts one; at the pool's size,
   * the least recently used idle session of another owner makes room, one at a time per owner. With
   * `unlessPresent`, an owner that already has any slot gets null instead, which keeps concurrent warm-ups to one.
   */
  const acquire = Effect.fn("CommentAnswerPool.acquire")(function* (
    ownerThreadId: ThreadId,
    options: { readonly unlessPresent?: boolean } = {},
  ) {
    const newSlot = (now: number): PoolSlot<S> => ({
      ownerThreadId,
      session: null,
      busy: true,
      lastUsedAt: now,
      warming: options.unlessPresent === true,
    });
    const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(input.waitTimeout);
    for (;;) {
      const waitFor = yield* Ref.get(freed);
      const size = yield* input.size;
      const now = yield* Clock.currentTimeMillis;
      const plan = yield* lock.withPermits(1)(
        Effect.gen(function* (): Effect.fn.Return<Plan> {
          const all = yield* Ref.get(slots);
          const own = all.filter((slot) => slot.ownerThreadId === ownerThreadId);
          const promised = all.some((slot) => slot.nextOwner === ownerThreadId);
          if (options.unlessPresent === true && (own.length > 0 || promised))
            return { kind: "skip" };
          const idle = own.find((slot) => slot.session !== null && !slot.busy);
          if (idle !== undefined) {
            idle.busy = true;
            return { kind: "use", slot: idle };
          }
          // A session on its way to this owner serves this request too, unless it takes too long.
          const coming = own.some((slot) => slot.session === null || slot.warming === true);
          if (now < deadline && (promised || (all.length >= size && coming)))
            return { kind: "wait" };
          if (all.length >= size) {
            const evict = all
              .filter((slot) => slot.session !== null && !slot.busy)
              .toSorted((left, right) => left.lastUsedAt - right.lastUsedAt)[0];
            if (evict === undefined) return { kind: "wait" };
            // It stays listed, so it still counts and its owner still has it, until it retires.
            evict.busy = true;
            evict.nextOwner = ownerThreadId;
            return { kind: "evict", slot: evict };
          }
          const slot = newSlot(now);
          yield* Ref.set(slots, [...all, slot]);
          return { kind: "start", slot };
        }),
      );
      switch (plan.kind) {
        case "skip":
          return null;
        case "use":
          return plan.slot;
        case "evict": {
          // The place passes on directly, so nobody else takes it and no second session has to go.
          const slot = newSlot(now);
          return yield* (
            plan.slot.session === null ? Effect.void : input.retire(plan.slot.session)
          ).pipe(
            Effect.andThen(
              lock.withPermits(1)(
                Ref.update(slots, (all) =>
                  all.map((candidate) => (candidate === plan.slot ? slot : candidate)),
                ),
              ),
            ),
            Effect.andThen(startSession(slot)),
            Effect.onError(() => remove(plan.slot).pipe(Effect.andThen(signalFreed))),
          );
        }
        case "start":
          return yield* startSession(plan.slot);
        case "wait": {
          const left = deadline - (yield* Clock.currentTimeMillis);
          if (left <= 0) return yield* new CommentAnswerPoolBusyError();
          yield* Deferred.await(waitFor).pipe(Effect.timeoutOption(Duration.millis(left)));
        }
      }
    }
  });

  /**
   * Frees a slot; with `retire`, ends its session and gives the slot up. A retiring slot stays
   * busy and counted until `retire` returns, so it is never handed out again and no new session
   * takes its place before then. In the service `retire` returns once the session's thread is
   * deleted; the provider process behind it stops shortly after.
   */
  const release = Effect.fn("CommentAnswerPool.release")(function* (
    slot: PoolSlot<S>,
    options: { readonly retire: boolean },
  ) {
    const size = yield* input.size;
    const now = yield* Clock.currentTimeMillis;
    const retire = yield* lock.withPermits(1)(
      Effect.gen(function* () {
        slot.lastUsedAt = now;
        slot.warming = false;
        // A pool whose size setting shrank gives up sessions as they come free.
        if (options.retire || (yield* Ref.get(slots)).length > size) return true;
        slot.busy = false;
        return false;
      }),
    );
    if (retire) yield* retireSlot(slot);
    else yield* signalFreed;
  });

  return { acquire, release, slots: Ref.get(slots) };
});

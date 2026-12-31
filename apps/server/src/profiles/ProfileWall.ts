import type { ProfileId, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";

import { callerHome } from "./callerHome.ts";

interface Homed {
  readonly id: ThreadId;
  readonly homeProfileId?: ProfileId;
}

/**
 * Keeps an agent to the threads of its own profile. Who calls is read from the invocation every
 * agent tool runs in, so no tool can forget to ask, and both homes are read when they are needed,
 * so a move counts from the next read on. The user's own work passes.
 */
export const makeProfileWall = <E>(
  getThread: (threadId: ThreadId) => Effect.Effect<Homed | null, E>,
  hasProfiles: Effect.Effect<boolean, E>,
) => ({
  /** Whether the current work may reach this thread. An unknown one passes, to be missed as usual. */
  admits: Effect.fnUntraced(function* (threadId: ThreadId) {
    const caller = yield* callerHome(getThread, hasProfiles, threadId);
    if (caller === undefined || caller.threadId === threadId) return true;
    const thread = yield* getThread(threadId);
    return thread === null || thread.homeProfileId === caller.homeProfileId;
  }),
  /** The threads among these that the current work may know of. */
  within: Effect.fnUntraced(function* <T extends Homed>(threads: ReadonlyArray<T>) {
    const caller = yield* callerHome(getThread, hasProfiles);
    return caller === undefined
      ? threads
      : threads.filter(({ homeProfileId }) => homeProfileId === caller.homeProfileId);
  }),
});

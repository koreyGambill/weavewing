import { type EnvironmentId, ORCHESTRATION_V2_WS_METHODS, type ThreadId } from "@weave/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import type * as Persistence from "../platform/persistence.ts";
import { request } from "../rpc/client.ts";

const IDS_PER_REQUEST = 200;

/**
 * Drops this device's copies of threads that the server no longer has, so that deleting a thread
 * also reaches a device that was off at the time. The list can't tell: it says "removed" for an
 * archived thread too, and leaves out older settled ones. A copy dropped by mistake is loaded again.
 */
export const dropDeletedCopies = Effect.fn("deletedThreadCopies.dropDeletedCopies")(
  function* (input: {
    readonly environmentId: EnvironmentId;
    readonly cache: Persistence.EnvironmentCacheStore["Service"];
    /** Only these, or every thread this device has a copy of. */
    readonly among: ReadonlySet<ThreadId> | "all";
  }) {
    const { environmentId, cache, among } = input;
    const copies = (yield* cache.listThreads(environmentId)).filter(
      (id) => among === "all" || among.has(id),
    );
    for (let start = 0; start < copies.length; start += IDS_PER_REQUEST) {
      const threadIds = copies.slice(start, start + IDS_PER_REQUEST);
      const existing = yield* request(ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata, {
        threadIds,
      });
      yield* Effect.forEach(
        threadIds.filter((id) => !Object.hasOwn(existing, id)),
        (id) => cache.removeThread(environmentId, id),
        { discard: true },
      );
    }
    return true;
  },
  (effect, { environmentId }) =>
    effect.pipe(
      // Also an older server that doesn't know the request: no copy is dropped then.
      Effect.sandbox,
      Effect.catch((cause) =>
        Effect.logWarning("Could not check this device's copies for deleted threads.").pipe(
          Effect.annotateLogs({
            environmentId,
            ...safeErrorLogAttributes(Cause.squash(cause)),
          }),
          Effect.as(false),
        ),
      ),
    ),
);

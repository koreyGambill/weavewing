import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  makeThreadCountMirror,
  type ThreadCountMirror,
} from "../orchestration-v2/ThreadCountMirror.ts";
import * as ThreadRecord from "./ThreadRecord.ts";

/** Mirrors each thread's count of record proposals onto the thread. */
export class ThreadRecordDrafts extends Context.Service<ThreadRecordDrafts, ThreadCountMirror>()(
  "weave/threadRecord/ThreadRecordDrafts",
) {}

const make = Effect.gen(function* () {
  const record = yield* ThreadRecord.ThreadRecord;
  return ThreadRecordDrafts.of(
    yield* makeThreadCountMirror({
      name: "ThreadRecordDrafts",
      what: "record proposals",
      command: "thread.record-drafts.sync",
      count: (threadId) =>
        record.read({ threadId, view: "pending-count" }).pipe(
          Effect.map(({ pendingCount = 0 }): number | null => pendingCount),
          Effect.catchTags({
            ThreadRecordError: (error) =>
              error.code === "not_found" ? Effect.succeed(null) : Effect.fail(error),
          }),
        ),
      threads: record.draftThreads,
      changes: record.changes,
    }),
  );
});

export const layer = Layer.effect(ThreadRecordDrafts, make);

import {
  isProviderNativeSubagentThread,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type ThreadId,
} from "@weave/contracts";
import type * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import type { ProviderAdapterV2EarlierSubagent } from "@weave/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";

import { actingFor, theServer } from "../profiles/callerHome.ts";
import type * as ProjectionStore from "./ProjectionStore.ts";

/**
 * Looks up a native subagent that an earlier provider session started below `threadId`. A provider
 * process serves several threads, so one that belongs elsewhere is not found. A thread made with
 * `delegate_task` keeps its own subagents to itself.
 */
export const makeFindEarlierSubagent = (input: {
  readonly projectionStore: ProjectionStore.ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly threadId: ThreadId;
  readonly providerThread: Pick<OrchestrationV2ProviderThread, "driver" | "providerInstanceId">;
}) => {
  const { projectionStore, providerThread: lead } = input;
  const find = Effect.fn("findEarlierSubagent")(function* (nativeThreadId: string) {
    const childThreadId = input.idAllocator.derive.subagentThread({
      driver: lead.driver,
      nativeThreadId,
    });
    const childThread = yield* projectionStore.getThread(childThreadId);
    const startedIn = childThread.lineage.parentThreadId;
    if (startedIn === null || childThread.deletedAt !== null) return undefined;
    const seen = new Set<ThreadId>([childThreadId]);
    let above: ThreadId | null = startedIn;
    while (above !== input.threadId) {
      if (above === null || seen.has(above)) return undefined;
      seen.add(above);
      const thread: OrchestrationV2AppThread = yield* projectionStore.getThread(above);
      above = isProviderNativeSubagentThread(thread) ? thread.lineage.parentThreadId : null;
    }
    const { subagents } = yield* projectionStore.getThreadRecords(startedIn, ["subagents"], {
      subagentChildThreadIds: [childThreadId],
    });
    const [subagent, another] = subagents;
    if (
      subagent === undefined ||
      another !== undefined ||
      subagent.origin !== "provider_native" ||
      subagent.driver !== lead.driver ||
      subagent.providerInstanceId !== lead.providerInstanceId ||
      subagent.providerThreadId === null
    )
      return undefined;
    const { turnItems } = yield* projectionStore.getThreadRecords(startedIn, ["turnItems"], {
      turnItemNodeIds: [subagent.id],
      turnItemTypes: ["subagent"],
    });
    const { providerThreads, providerTurns } = yield* projectionStore.getThreadRecords(
      childThreadId,
      ["providerThreads", "providerTurns"],
      {
        providerThreadIds: [subagent.providerThreadId],
        providerTurnThreadIds: [subagent.providerThreadId],
        latestProviderTurnOnly: true,
      },
    );
    const providerThread = providerThreads.find(({ id }) => id === subagent.providerThreadId);
    if (
      turnItems.length !== 1 ||
      providerThread?.providerInstanceId !== lead.providerInstanceId ||
      providerThread.nativeThreadRef?.nativeId !== nativeThreadId
    )
      return undefined;
    return {
      subagent,
      childThread,
      providerThread,
      turnItemOrdinal: turnItems[0]!.ordinal,
      lastProviderTurnOrdinal: providerTurns[0]?.ordinal ?? 0,
    } satisfies ProviderAdapterV2EarlierSubagent;
  });
  return (nativeThreadId: string) =>
    find(nativeThreadId).pipe(
      actingFor(theServer("finds a subagent below the thread whose turn it starts")),
      Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.undefined }),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not look up an earlier subagent.", { cause }).pipe(
          Effect.as(undefined),
        ),
      ),
    );
};

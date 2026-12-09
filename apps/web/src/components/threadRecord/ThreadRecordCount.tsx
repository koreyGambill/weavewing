import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@weave/contracts";
import { DeferEnvironmentQueries, useEnvironmentQuerySelector } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { ViewCount, type ViewCountProps } from "../../views/ViewCount";
import { pendingRecordAtom } from "./threadRecordState";
import { AsyncResult } from "effect/reactivity";
import type { ThreadRecordPage } from "@weave/contracts";

function readCount(result: AsyncResult.AsyncResult<ThreadRecordPage, unknown>) {
  return AsyncResult.getOrElse(result, () => null)?.pendingCount ?? 0;
}

function PendingDrafts({
  threadRef,
  mark,
}: {
  threadRef: ScopedThreadRef;
  mark: ViewCountProps["mark"];
}) {
  const count = useEnvironmentQuerySelector(
    pendingRecordAtom(threadRef.environmentId, threadRef.threadId),
    readCount,
  );
  return count === 0 ? null : <ViewCount mark={mark}>{count}</ViewCount>;
}

/** Shows proposals for the rail's thread even while the record itself is closed. */
export function ThreadRecordCount({ target, mark }: ViewCountProps) {
  const { threadRef } = target;
  const canRead = useEnvironmentScope(threadRef?.environmentId ?? null, AuthOrchestrationReadScope);
  if (!threadRef || !canRead) return null;
  return (
    <DeferEnvironmentQueries value={false}>
      <PendingDrafts threadRef={threadRef} mark={mark} />
    </DeferEnvironmentQueries>
  );
}

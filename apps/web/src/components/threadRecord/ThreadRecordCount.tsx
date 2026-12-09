import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useEnvironmentScope } from "../../state/session";
import { ViewCount, type ViewCountProps } from "../../views/ViewCount";
import { cachedPendingRecordCount } from "./threadRecordState";

function PendingDrafts({
  threadRef,
  mark,
}: {
  threadRef: ScopedThreadRef;
  mark: ViewCountProps["mark"];
}) {
  const count = useAtomValue(cachedPendingRecordCount(threadRef.environmentId, threadRef.threadId));
  return count === 0 ? null : <ViewCount mark={mark}>{count}</ViewCount>;
}

/** Shows proposals for the rail's thread even while the record itself is closed. */
export function ThreadRecordCount({ target, mark }: ViewCountProps) {
  const { threadRef } = target;
  const canRead = useEnvironmentScope(threadRef?.environmentId ?? null, AuthOrchestrationReadScope);
  if (!threadRef || !canRead) return null;
  return <PendingDrafts threadRef={threadRef} mark={mark} />;
}

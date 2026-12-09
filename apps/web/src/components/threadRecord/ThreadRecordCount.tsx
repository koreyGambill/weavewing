import { useThreadShell } from "../../state/entities";
import { ViewCount, type ViewCountProps } from "../../views/ViewCount";

/** Agent proposals waiting in the rail thread's record, even while the record itself is closed. */
export function ThreadRecordCount({ target, mark }: ViewCountProps) {
  const count = useThreadShell(target.threadRef)?.recordDraftCount ?? 0;
  return count === 0 ? null : <ViewCount mark={mark}>{count}</ViewCount>;
}

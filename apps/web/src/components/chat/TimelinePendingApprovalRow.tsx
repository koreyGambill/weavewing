import type { ThreadApprovalStatus } from "@t3tools/client-runtime/state/thread-requests";
import { memo, use } from "react";
import { type PendingApproval } from "../../session-logic";
import { ApprovalCard } from "./ApprovalCard";
import { TimelineRowCtx } from "./timelineRowContext";

/** A waiting approval, or the discussed one while the agent explains it, as its card. */
export const TimelinePendingApprovalRow = memo(function TimelinePendingApprovalRow({
  approval,
  status,
}: {
  approval: PendingApproval;
  status: ThreadApprovalStatus;
}) {
  const { respondingRequestIds, canOperateThread, onRespondToApproval } = use(TimelineRowCtx);
  return (
    <div className="py-1" data-v2-item-type="approval_request">
      <ApprovalCard
        approval={approval}
        status={status}
        disabled={!canOperateThread}
        isResponding={respondingRequestIds.includes(approval.requestId)}
        onRespond={
          onRespondToApproval
            ? (...answer) => onRespondToApproval(approval.requestId, ...answer)
            : undefined
        }
      />
    </div>
  );
});

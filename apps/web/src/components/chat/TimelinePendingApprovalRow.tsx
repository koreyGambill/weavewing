import type { ThreadApprovalStatus } from "@weave/client-runtime/state/thread-requests";
import { memo, use } from "react";
import { type PendingApproval } from "../../session-logic";
import { pendingApprovalElementId } from "../questions/questionReveal";
import { ApprovalCard } from "./ApprovalCard";
import { useDockedToolClearanceRef } from "../dockedToolClearance";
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
  const dockedToolClearanceRef = useDockedToolClearanceRef();
  return (
    <div
      ref={dockedToolClearanceRef}
      id={pendingApprovalElementId(approval.requestId)}
      tabIndex={-1}
      className="docked-tool-clearance py-1 outline-none"
      data-v2-item-type="approval_request"
      data-attention-card={status === "waiting" ? `approval:${approval.requestId}` : undefined}
    >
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

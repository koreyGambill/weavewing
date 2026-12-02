import {
  isRuntimeModeAbove,
  type OrchestrationV2AppThread,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type RuntimeMode,
} from "@t3tools/contracts";

import { isActiveRun } from "./CommandPolicy.ts";

const KINDS_APPROVED_BY_MODE: Record<
  RuntimeMode,
  ReadonlySet<OrchestrationV2RuntimeRequest["kind"]>
> = {
  "approval-required": new Set(),
  "auto-accept-edits": new Set(["file-read", "file-change"]),
  auto: new Set(["file-read", "file-change"]),
  "full-access": new Set(["command", "file-read", "file-change", "permission"]),
};

/**
 * The pending approvals the thread's runtime mode now covers on runs that started under a
 * narrower one. The provider fixed that run's access when it started, so the server answers for
 * the raised mode. Plan mode keeps asking, and questions and elicitations always reach the user.
 */
export function requestsApprovedByRaisedRuntimeMode(input: {
  readonly thread: Pick<OrchestrationV2AppThread, "runtimeMode" | "interactionMode">;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly nodes: ReadonlyArray<Pick<OrchestrationV2ExecutionNode, "id" | "runId">>;
  readonly runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest>;
}): ReadonlyArray<OrchestrationV2RuntimeRequest> {
  if (input.thread.interactionMode === "plan") return [];
  const approvedKinds = KINDS_APPROVED_BY_MODE[input.thread.runtimeMode];
  return input.runtimeRequests.filter((request) => {
    if (
      request.status !== "pending" ||
      request.responseCapability.type !== "live" ||
      !approvedKinds.has(request.kind)
    ) {
      return false;
    }
    const runId = input.nodes.find((node) => node.id === request.nodeId)?.runId;
    const run = input.runs.find((candidate) => candidate.id === runId);
    return (
      run !== undefined &&
      isActiveRun(run) &&
      isRuntimeModeAbove(input.thread.runtimeMode, run.runtimeMode)
    );
  });
}

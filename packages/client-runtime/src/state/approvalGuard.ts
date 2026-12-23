import { modelSelectionsEqual } from "@weave/shared/model";
import { approvalAction, steerClosesApprovals } from "@weave/shared/waitingApprovals";

import type { ComposerDispatchMode } from "./composerDispatch.ts";
import type { ThreadStructure } from "./models.ts";
import {
  type ApprovalResponder,
  declinePendingApprovals,
  derivePendingThreadRequests,
  sendWaitsForProviderSwitch,
  type ThreadPendingApproval,
} from "./threadRequests.ts";
import { resolveActiveThreadRun, resolveThreadProviderSession } from "./threadWorkflows.ts";

const answerable = (approvals: ReadonlyArray<ThreadPendingApproval>) =>
  approvals.filter((approval) => approval.responseCapability === "live");

/**
 * The waiting approvals a composer send declines, so the composer asks first. A queued message, or
 * one for another provider, waits for the turn to end and declines none. Changing the access level
 * restarts the turn however the message is sent. A message that answers an approval as feedback
 * declines only that one.
 */
export function approvalsDeclinedBySend(input: {
  readonly approvals: ReadonlyArray<ThreadPendingApproval>;
  readonly activeRun: { readonly providerInstanceId: string } | null | undefined;
  readonly selection: { readonly instanceId: string } | null | undefined;
  readonly dispatchMode: ComposerDispatchMode;
  readonly changesAccessLevel: boolean;
}): ReadonlyArray<ThreadPendingApproval> {
  if (
    !input.changesAccessLevel &&
    (input.dispatchMode === "queue" || sendWaitsForProviderSwitch(input))
  ) {
    return [];
  }
  const approvals = answerable(input.approvals);
  return approvals[0]?.supportsFeedback ? approvals.slice(0, 1) : approvals;
}

/** The waiting approvals that steering a queued message into the running turn closes. */
function approvalsClosedBySteeringQueuedRun(
  projection: ThreadStructure,
  run: ThreadStructure["runs"][number],
): ReadonlyArray<ThreadPendingApproval> {
  const approvals = answerable(derivePendingThreadRequests(projection).approvals);
  const activeRun = resolveActiveThreadRun(projection);
  if (approvals.length === 0 || activeRun === null) return [];
  const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
  return !modelSelectionsEqual(activeRun.modelSelection, run.modelSelection) ||
    steerClosesApprovals(resolveThreadProviderSession(projection)?.capabilities.turns, {
      hasAttachments: (message?.attachments.length ?? 0) > 0,
    })
    ? approvals
    : [];
}

/** `answer` keeps the draft and the approval; `queue` sends the message once the turn ends. */
export type DeclineAnswer = "answer" | "queue" | "decline";

export const DECLINE_ANSWER_LABELS = {
  answer: "Answer tool call",
  queue: "Queue message",
  decline: "Send and decline",
} as const satisfies Record<DeclineAnswer, string>;

export interface DeclineQuestion {
  readonly title: string;
  readonly message: string;
  readonly calls: ReadonlyArray<{
    readonly id: string;
    readonly action: string;
    readonly detail: string | undefined;
  }>;
  readonly canQueue: boolean;
}

/** What a composer asks before a message declines these approvals. */
export function declineQuestion(
  approvals: ReadonlyArray<ThreadPendingApproval>,
  options: { readonly canQueue: boolean },
): DeclineQuestion {
  const first = approvals[0];
  const single = approvals.length === 1 && first !== undefined;
  return {
    title: single
      ? "Decline this tool call and send?"
      : `Decline ${approvals.length} tool calls and send?`,
    message: `${
      single
        ? `The agent is waiting for you to let it ${approvalAction(first)}.`
        : "The agent is waiting for your answer to each of these."
    }${options.canQueue ? " Queue the message instead to keep that waiting and send when this turn ends." : ""}`,
    calls: approvals.map((approval) => {
      const action = approvalAction(approval);
      return {
        id: approval.requestId,
        action: `${action[0]!.toUpperCase()}${action.slice(1)}`,
        detail: approval.detail,
      };
    }),
    canQueue: options.canQueue,
  };
}

/** Asks before a queued message steers over waiting approvals. False leaves it queued. */
export async function clearApprovalsForQueuedSteer(input: {
  readonly projection: ThreadStructure;
  readonly run: ThreadStructure["runs"][number];
  readonly ask: (question: DeclineQuestion) => Promise<DeclineAnswer>;
  readonly respond: ApprovalResponder;
}): Promise<boolean> {
  const approvals = approvalsClosedBySteeringQueuedRun(input.projection, input.run);
  if (approvals.length === 0) return true;
  if ((await input.ask(declineQuestion(approvals, { canQueue: false }))) !== "decline")
    return false;
  return declinePendingApprovals(approvals, input.respond);
}

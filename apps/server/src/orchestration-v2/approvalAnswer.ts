import type { OrchestrationV2Command, OrchestrationV2TurnItem } from "@weave/contracts";
import { STANDARD_APPROVAL_OPTIONS } from "@weave/shared/waitingApprovals";

type Answer = Pick<
  Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>,
  "byUser" | "decision"
>;

/**
 * Why an approval refuses this answer, or undefined to take it. Only the user's own client answers,
 * and it can only allow what the card offered. Refusing the action never widens anything, so a
 * client may always decline or cancel.
 */
export function approvalAnswerRefusal(
  { byUser, decision }: Answer,
  item: OrchestrationV2TurnItem | undefined,
): string | undefined {
  if (byUser !== true) return "Only the user can answer an approval, in their own app.";
  if (decision === undefined) return "An approval needs a decision.";
  if (decision === "decline" || decision === "cancel" || decision === "discuss") return undefined;
  const options =
    (item?.type === "approval_request" ? item.options : undefined) ?? STANDARD_APPROVAL_OPTIONS;
  return options.some((option) => option.decision === decision)
    ? undefined
    : "This approval did not offer that choice.";
}

/** Why this question refuses the answer: it may allow something, so only the user answers it. */
export const ONLY_USER_ANSWERS =
  "Only the user can answer this question, in their own app. Tell them it is waiting.";

import type {
  OrchestrationV2Command,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@weave/contracts";
import { STANDARD_APPROVAL_OPTIONS } from "@weave/shared/waitingApprovals";

type Answer = Pick<
  Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>,
  "byUser" | "decision" | "repeat"
>;

const NOT_OFFERED = "This approval did not offer that choice.";

/**
 * Why an approval refuses this answer, or undefined to take it. Only the user's own client answers,
 * and it can only allow what the card offered. Refusing the action never widens anything, so a
 * client may always decline or cancel.
 */
export function approvalAnswerRefusal(
  { byUser, decision, repeat }: Answer,
  item: OrchestrationV2TurnItem | undefined,
): string | undefined {
  if (byUser !== true) return "Only the user can answer an approval, in their own app.";
  if (decision === undefined) return "An approval needs a decision.";
  const approval = item?.type === "approval_request" ? item : undefined;
  if (repeat === true && (decision !== "accept" || approval?.repeat === undefined))
    return NOT_OFFERED;
  if (decision === "decline" || decision === "cancel" || decision === "discuss") return undefined;
  const options = approval?.options ?? STANDARD_APPROVAL_OPTIONS;
  return options.some((option) => option.decision === decision) ? undefined : NOT_OFFERED;
}

export const ONLY_USER_ANSWERS =
  "Only the user can answer this question, in their own app. Tell them it is waiting.";

/**
 * Why a question refuses this answer, or undefined to take it. An answer never allows anything
 * further, so what an approval remembers can neither come from a question nor answer one.
 */
export function questionAnswerRefusal(
  { byUser, decision, repeat }: Answer,
  { onlyUser }: Pick<OrchestrationV2RuntimeRequest, "onlyUser">,
): string | undefined {
  if (onlyUser === true && byUser !== true) return ONLY_USER_ANSWERS;
  return repeat === true || decision === "acceptForSession" || decision === "acceptAlways"
    ? "A question takes its answer once."
    : undefined;
}

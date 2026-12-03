import { CONTEXT_CARRY_CHOICES } from "@t3tools/client-runtime/handoff";
import type { OrchestrationV2ContextCarry } from "@t3tools/contracts";

export const RECENT_CARRY_CHOICE = CONTEXT_CARRY_CHOICES.find(
  (choice) => choice.mode === "recent",
)!;

export function fixedContextCarryChoices(summaryAvailable: boolean) {
  return CONTEXT_CARRY_CHOICES.filter(
    (choice) => choice.mode !== "recent" && (choice.mode !== "summary" || summaryAvailable),
  );
}

export function effectiveContextCarry(
  carry: OrchestrationV2ContextCarry | undefined,
  summaryAvailable: boolean,
): OrchestrationV2ContextCarry {
  if (carry === undefined || (carry.mode === "summary" && !summaryAvailable)) {
    return { mode: "whole" };
  }
  return carry;
}

export function contextCarryValue(carry: OrchestrationV2ContextCarry): string {
  return carry.mode === "recent" ? `recent:${carry.tokens}` : carry.mode;
}

export function contextCarryFromValue(
  value: unknown,
  summaryAvailable: boolean,
): OrchestrationV2ContextCarry {
  const recent = typeof value === "string" ? /^recent:(\d+)$/.exec(value) : null;
  if (recent) return { mode: "recent", tokens: Number(recent[1]) };
  if (value === "messages") return { mode: "messages" };
  if (value === "summary" && summaryAvailable) return { mode: "summary" };
  return { mode: "whole" };
}

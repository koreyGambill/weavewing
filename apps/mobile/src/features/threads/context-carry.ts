import type { MenuAction } from "@react-native-menu/menu";
import {
  CONTEXT_CARRY_CHOICES,
  describeHandoffCarry,
  RECENT_CARRY_TOKEN_PRESETS,
} from "@t3tools/client-runtime/handoff";
import type {
  ModelSelection,
  OrchestrationV2ContextCarry,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { formatContextWindowTokens } from "@t3tools/shared/usageFormat";

/** A committed handoff row's carry line, or null for an item without a carry. */
export function handoffCarryLine(
  item: Pick<Extract<OrchestrationV2TurnItem, { type: "handoff" }>, "status" | "carry">,
): { readonly text: string; readonly fellBack: boolean } | null {
  const parts = describeHandoffCarry(item);
  return parts === null
    ? null
    : { text: parts.join(" · "), fellBack: item.carry?.fellBack === true };
}

/** Draft settings beside a model pick: a carry answers one destination, so another drops it. */
export function contextCarryResetForPick(
  current: ModelSelection | null,
  selection: ModelSelection,
): { readonly contextCarry?: undefined } {
  return current?.instanceId === selection.instanceId ? {} : { contextCarry: undefined };
}

const RECENT_ACTION_PREFIX = "recent:";

export function contextCarryMenuActions(
  carry: OrchestrationV2ContextCarry | undefined,
  options?: { readonly summaryAvailable?: boolean },
): MenuAction[] {
  const summaryAvailable = options?.summaryAvailable === true;
  const mode =
    carry === undefined || (carry.mode === "summary" && !summaryAvailable) ? "whole" : carry.mode;
  const state = (on: boolean) => (on ? ("on" as const) : ("off" as const));
  return CONTEXT_CARRY_CHOICES.filter(
    (choice) => choice.mode !== "summary" || summaryAvailable,
  ).map((choice) => ({
    id: choice.mode,
    title: choice.label,
    subtitle: choice.detail,
    state: state(mode === choice.mode),
    ...(choice.mode === "recent"
      ? {
          subactions: RECENT_CARRY_TOKEN_PRESETS.map((tokens) => ({
            id: `${RECENT_ACTION_PREFIX}${tokens}`,
            title: `${formatContextWindowTokens(tokens)} tokens`,
            state: state(carry?.mode === "recent" && carry.tokens === tokens),
          })),
        }
      : {}),
  }));
}

/** The carry a menu action picks, stored as undefined for whole; null for an unknown action. */
export function contextCarryFromMenuAction(
  id: string,
  options?: { readonly summaryAvailable?: boolean },
): { readonly carry: OrchestrationV2ContextCarry | undefined } | null {
  if (id === "whole") return { carry: undefined };
  if (id === "messages") return { carry: { mode: id } };
  if (id === "summary" && options?.summaryAvailable === true) return { carry: { mode: "summary" } };
  const tokens = RECENT_CARRY_TOKEN_PRESETS.find(
    (preset) => id === `${RECENT_ACTION_PREFIX}${preset}`,
  );
  return tokens === undefined ? null : { carry: { mode: "recent", tokens } };
}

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
): { readonly text: string; readonly failed: boolean } | null {
  const parts = describeHandoffCarry(item);
  return parts === null
    ? null
    : { text: parts.join(" · "), failed: item.carry?.failure !== undefined };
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
): MenuAction[] {
  const mode = carry?.mode ?? "whole";
  const state = (on: boolean) => (on ? ("on" as const) : ("off" as const));
  return CONTEXT_CARRY_CHOICES.map((choice) => ({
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
): { readonly carry: OrchestrationV2ContextCarry | undefined } | null {
  if (id === "whole") return { carry: undefined };
  if (id === "messages") return { carry: { mode: id } };
  const tokens = RECENT_CARRY_TOKEN_PRESETS.find(
    (preset) => id === `${RECENT_ACTION_PREFIX}${preset}`,
  );
  return tokens === undefined ? null : { carry: { mode: "recent", tokens } };
}

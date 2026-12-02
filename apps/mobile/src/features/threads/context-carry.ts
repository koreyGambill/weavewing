import type { MenuAction } from "@react-native-menu/menu";
import {
  describeHandoffCarry,
  RECENT_CARRY_TOKEN_PRESETS,
  resolveHandoffEndpoints,
  resolvePendingHandoff,
  type HandoffEndpoints,
} from "@t3tools/client-runtime/handoff";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type {
  ExecutionEnvironmentCapabilities,
  ModelSelection,
  OrchestrationV2ContextCarry,
  OrchestrationV2TurnItem,
  ServerProvider,
} from "@t3tools/contracts";
import { formatContextWindowTokens } from "@t3tools/shared/usageFormat";

type CarryServerConfig =
  | {
      readonly environment: {
        readonly capabilities: Pick<ExecutionEnvironmentCapabilities, "contextCarry">;
      };
    }
  | null
  | undefined;

type CarryProjection = Pick<ThreadStructure, "runs" | "visibleTurnItems"> | null | undefined;

export function contextCarryAvailable(config: CarryServerConfig): boolean {
  return config?.environment.capabilities.contextCarry === true;
}

/** Whether the server can write a summary for a handoff. No server announces it yet. */
export function summaryCarryAvailable(_config: CarryServerConfig): boolean {
  return false;
}

/**
 * The pending handoff divider's endpoints, or null when it should not show. It shows for a pick
 * the next send hands off, and again after the newest handoff's carry failed while the pick still
 * targets that handoff's provider, so the user can choose another carry and send again.
 */
export function resolveCarryHandoff(
  projection: CarryProjection,
  selection: ModelSelection | null | undefined,
  providers: ReadonlyArray<ServerProvider>,
): HandoffEndpoints | null {
  const pending = resolvePendingHandoff(projection, selection, providers);
  if (pending !== null || projection == null || selection == null) return pending;
  const newest = projection.visibleTurnItems.findLast(({ item }) => item.type === "handoff")?.item;
  if (
    newest?.type !== "handoff" ||
    newest.carry?.failure === undefined ||
    newest.toProviderInstanceId !== selection.instanceId
  ) {
    return null;
  }
  return { from: resolveHandoffEndpoints(newest, projection.runs).from, to: selection };
}

/** A committed handoff row's carry line, or null for an item without a carry. */
export function handoffCarryLine(
  item: Pick<Extract<OrchestrationV2TurnItem, { type: "handoff" }>, "status" | "carry">,
): { readonly text: string; readonly failed: boolean } | null {
  const parts = describeHandoffCarry(item);
  return parts === null
    ? null
    : { text: parts.join(" · "), failed: item.carry?.failure !== undefined };
}

/** Draft settings beside a model pick: a pick that needs no handoff drops the chosen carry. */
export function contextCarryResetForPick(
  projection: CarryProjection,
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
): { readonly contextCarry?: undefined } {
  return resolveCarryHandoff(projection, selection, providers) === null
    ? { contextCarry: undefined }
    : {};
}

/** The carry a send asks for; whole and an unavailable summary are left to the server's default. */
export function contextCarryForSend(
  carry: OrchestrationV2ContextCarry | undefined,
  config: CarryServerConfig,
): OrchestrationV2ContextCarry | undefined {
  if (carry === undefined || carry.mode === "whole" || !contextCarryAvailable(config)) {
    return undefined;
  }
  return carry.mode === "summary" && !summaryCarryAvailable(config) ? undefined : carry;
}

export function contextCarryLabel(carry: OrchestrationV2ContextCarry | undefined): string {
  switch (carry?.mode) {
    case undefined:
    case "whole":
      return "Whole conversation";
    case "messages":
      return "Messages first";
    case "summary":
      return "Summary";
    case "recent":
      return `Last ${formatContextWindowTokens(carry.tokens)} tokens`;
  }
}

const RECENT_ACTION_PREFIX = "recent:";

export function contextCarryMenuActions(
  carry: OrchestrationV2ContextCarry | undefined,
  config: CarryServerConfig,
): MenuAction[] {
  const mode = carry?.mode ?? "whole";
  const state = (on: boolean) => (on ? ("on" as const) : ("off" as const));
  return [
    {
      id: "whole",
      title: "Whole conversation",
      subtitle: "Everything, including tool output. Stops if it does not fit.",
      state: state(mode === "whole"),
    },
    {
      id: "messages",
      title: "Messages first",
      subtitle: "Every message, then tool output while it fits.",
      state: state(mode === "messages"),
    },
    ...(summaryCarryAvailable(config)
      ? [
          {
            id: "summary",
            title: "Summary",
            subtitle: "An agent-written summary.",
            state: state(mode === "summary"),
          },
        ]
      : []),
    {
      id: "recent",
      title: "Recent",
      subtitle: `${RECENT_CARRY_TOKEN_PRESETS.map(formatContextWindowTokens).join(" · ")} tokens`,
      state: state(mode === "recent"),
      subactions: RECENT_CARRY_TOKEN_PRESETS.map((tokens) => ({
        id: `${RECENT_ACTION_PREFIX}${tokens}`,
        title: `${formatContextWindowTokens(tokens)} tokens`,
        state: state(carry?.mode === "recent" && carry.tokens === tokens),
      })),
    },
  ];
}

/** The carry a menu action picks, stored as undefined for whole; null for an unknown action. */
export function contextCarryFromMenuAction(
  id: string,
): { readonly carry: OrchestrationV2ContextCarry | undefined } | null {
  if (id === "whole") return { carry: undefined };
  if (id === "messages" || id === "summary") return { carry: { mode: id } };
  const tokens = RECENT_CARRY_TOKEN_PRESETS.find(
    (preset) => id === `${RECENT_ACTION_PREFIX}${preset}`,
  );
  return tokens === undefined ? null : { carry: { mode: "recent", tokens } };
}

import { RECENT_CARRY_TOKEN_PRESETS } from "@t3tools/client-runtime/handoff";
import type {
  ExecutionEnvironmentCapabilities,
  OrchestrationV2ContextCarry,
} from "@t3tools/contracts";
import { formatContextWindowTokens } from "@t3tools/shared/usageFormat";
import { ChevronDownIcon } from "lucide-react";

import { Button } from "../ui/button";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/**
 * Whether the server can hand off an agent-written summary. The server has not announced how it
 * reports this yet, so Summary stays hidden until it does.
 */
export function contextCarrySummaryAvailable(
  _capabilities: ExecutionEnvironmentCapabilities | undefined,
): boolean {
  return false;
}

const WHOLE: OrchestrationV2ContextCarry = { mode: "whole" };

const FIXED_MODES = [
  {
    carry: WHOLE,
    label: "Whole conversation",
    detail: "Everything, including tool output. Stops if it does not fit.",
  },
  {
    carry: { mode: "messages" },
    label: "Messages first",
    detail: "Every message, then tool output while it fits.",
  },
  { carry: { mode: "summary" }, label: "Summary", detail: "An agent-written summary." },
] as const satisfies ReadonlyArray<{
  carry: OrchestrationV2ContextCarry;
  label: string;
  detail: string;
}>;

function carryValue(carry: OrchestrationV2ContextCarry): string {
  return carry.mode === "recent" ? `recent:${carry.tokens}` : carry.mode;
}

function carryFromValue(value: unknown): OrchestrationV2ContextCarry {
  const recent = typeof value === "string" ? /^recent:(\d+)$/.exec(value) : null;
  if (recent) return { mode: "recent", tokens: Number(recent[1]) };
  return FIXED_MODES.find((mode) => mode.carry.mode === value)?.carry ?? WHOLE;
}

function recentLabel(tokens: number): string {
  return `Last ${formatContextWindowTokens(tokens)} tokens`;
}

function carryLabel(carry: OrchestrationV2ContextCarry): string {
  if (carry.mode === "recent") return recentLabel(carry.tokens);
  return FIXED_MODES.find((mode) => mode.carry.mode === carry.mode)?.label ?? "Whole conversation";
}

function CarryOption(props: { readonly label: string; readonly detail: string }) {
  return (
    <span className="flex items-start gap-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <span>{props.label}</span>
        <span className="text-muted-foreground text-xs">{props.detail}</span>
      </span>
      <MenuRadioItemIndicator className="mt-0.5" />
    </span>
  );
}

/** Chooses what a pending provider switch hands the new provider on the next send. */
export function ContextCarryMenu(props: {
  readonly carry: OrchestrationV2ContextCarry | undefined;
  readonly summaryAvailable: boolean;
  readonly onCarryChange: (carry: OrchestrationV2ContextCarry) => void;
}) {
  const carry = props.carry ?? WHOLE;
  const label = carryLabel(carry);
  const value = carryValue(carry);
  const onValueChange = (next: unknown) => props.onCarryChange(carryFromValue(next));
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  variant="outline"
                  size="micro"
                  aria-label={`Context to hand off: ${label}`}
                  className="min-w-32 justify-between"
                />
              }
            />
          }
        >
          <span className="truncate">{label}</span>
          <ChevronDownIcon aria-hidden="true" />
        </TooltipTrigger>
        <TooltipPopup side="top">Choose what the new provider receives</TooltipPopup>
      </Tooltip>
      <MenuPopup side="top" align="end" className="w-80">
        <MenuRadioGroup value={value} onValueChange={onValueChange}>
          {FIXED_MODES.filter(
            (mode) => mode.carry.mode !== "summary" || props.summaryAvailable,
          ).map((mode) => (
            <MenuRadioItem key={mode.carry.mode} value={mode.carry.mode} closeOnClick>
              <CarryOption label={mode.label} detail={mode.detail} />
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSub>
          <MenuSubTrigger>
            <span className="flex min-w-0 flex-1 flex-col">
              <span>
                {carry.mode === "recent"
                  ? `Recent · ${formatContextWindowTokens(carry.tokens)}`
                  : "Recent"}
              </span>
              <span className="text-muted-foreground text-xs">
                {RECENT_CARRY_TOKEN_PRESETS.map(formatContextWindowTokens).join(" · ")} tokens
              </span>
            </span>
          </MenuSubTrigger>
          <MenuSubPopup>
            <MenuRadioGroup value={value} onValueChange={onValueChange}>
              {RECENT_CARRY_TOKEN_PRESETS.map((tokens) => (
                <MenuRadioItem key={tokens} value={`recent:${tokens}`} closeOnClick>
                  <span className="flex items-center justify-between gap-4">
                    {recentLabel(tokens)}
                    <MenuRadioItemIndicator />
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuSubPopup>
        </MenuSub>
      </MenuPopup>
    </Menu>
  );
}

import {
  CONTEXT_CARRY_CHOICES,
  contextCarryLabel,
  RECENT_CARRY_TOKEN_PRESETS,
} from "@t3tools/client-runtime/handoff";
import type { OrchestrationV2ContextCarry } from "@t3tools/contracts";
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

const [WHOLE_CHOICE, MESSAGES_CHOICE, RECENT_CHOICE] = CONTEXT_CARRY_CHOICES;
const FIXED_CHOICES = [WHOLE_CHOICE, MESSAGES_CHOICE];

function carryValue(carry: OrchestrationV2ContextCarry): string {
  return carry.mode === "recent" ? `recent:${carry.tokens}` : carry.mode;
}

function carryFromValue(value: unknown): OrchestrationV2ContextCarry {
  const recent = typeof value === "string" ? /^recent:(\d+)$/.exec(value) : null;
  if (recent) return { mode: "recent", tokens: Number(recent[1]) };
  return value === "messages" ? { mode: "messages" } : { mode: "whole" };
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
  readonly onCarryChange: (carry: OrchestrationV2ContextCarry) => void;
}) {
  const carry = props.carry ?? { mode: "whole" };
  const label = contextCarryLabel(carry);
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
                  size="micro-touch"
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
          {FIXED_CHOICES.map((choice) => (
            <MenuRadioItem key={choice.mode} value={choice.mode} closeOnClick>
              <CarryOption label={choice.label} detail={choice.detail} />
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSub>
          <MenuSubTrigger>
            <span className="flex min-w-0 flex-1 flex-col">
              <span>
                {carry.mode === "recent"
                  ? `${RECENT_CHOICE.label} · ${formatContextWindowTokens(carry.tokens)}`
                  : RECENT_CHOICE.label}
              </span>
              <span className="text-muted-foreground text-xs">{RECENT_CHOICE.detail}</span>
            </span>
          </MenuSubTrigger>
          <MenuSubPopup>
            <MenuRadioGroup value={value} onValueChange={onValueChange}>
              {RECENT_CARRY_TOKEN_PRESETS.map((tokens) => (
                <MenuRadioItem key={tokens} value={`recent:${tokens}`} closeOnClick>
                  <span className="flex items-center justify-between gap-4">
                    {contextCarryLabel({ mode: "recent", tokens })}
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

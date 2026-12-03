import { contextCarryLabel, RECENT_CARRY_TOKEN_PRESETS } from "@t3tools/client-runtime/handoff";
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
import {
  contextCarryFromValue,
  contextCarryValue,
  effectiveContextCarry,
  fixedContextCarryChoices,
  RECENT_CARRY_CHOICE,
} from "./ContextCarryMenu.logic";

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

/** Chooses what a pending handoff or machine move carries to the destination. */
export function ContextCarryMenu(props: {
  readonly carry: OrchestrationV2ContextCarry | undefined;
  readonly summaryAvailable?: boolean;
  readonly disabled?: boolean;
  readonly side?: "top" | "bottom";
  readonly align?: "start" | "end";
  readonly tooltip?: string;
  readonly wholeDetail?: string;
  readonly onCarryChange: (carry: OrchestrationV2ContextCarry) => void;
}) {
  const summaryAvailable = props.summaryAvailable === true;
  const carry = effectiveContextCarry(props.carry, summaryAvailable);
  const label = contextCarryLabel(carry);
  const value = contextCarryValue(carry);
  const onValueChange = (next: unknown) =>
    props.onCarryChange(contextCarryFromValue(next, summaryAvailable));
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              disabled={props.disabled === true}
              render={
                <Button
                  variant="outline"
                  size="micro-touch"
                  disabled={props.disabled === true}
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
        <TooltipPopup side="top">
          {props.tooltip ?? "Choose what the new provider receives"}
        </TooltipPopup>
      </Tooltip>
      <MenuPopup side={props.side ?? "top"} align={props.align ?? "end"} className="w-80">
        <MenuRadioGroup value={value} onValueChange={onValueChange}>
          {fixedContextCarryChoices(summaryAvailable).map((choice) => (
            <MenuRadioItem key={choice.mode} value={choice.mode} closeOnClick>
              <CarryOption
                label={choice.label}
                detail={
                  choice.mode === "whole" && props.wholeDetail !== undefined
                    ? props.wholeDetail
                    : choice.detail
                }
              />
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSub>
          <MenuSubTrigger>
            <span className="flex min-w-0 flex-1 flex-col">
              <span>
                {carry.mode === "recent"
                  ? `${RECENT_CARRY_CHOICE.label} · ${formatContextWindowTokens(carry.tokens)}`
                  : RECENT_CARRY_CHOICE.label}
              </span>
              <span className="text-muted-foreground text-xs">{RECENT_CARRY_CHOICE.detail}</span>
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

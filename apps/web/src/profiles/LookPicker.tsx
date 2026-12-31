import { PROFILE_COLORS, PROFILE_SYMBOLS, type ProfileLook } from "@weave/contracts";
import { CheckIcon } from "lucide-react";

import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { cn } from "../lib/utils";
import {
  PROFILE_COLOR_NAMES,
  PROFILE_SYMBOL_NAMES,
  profileColors,
  ProfileIcon,
} from "./profileLook";

type Look = Omit<ProfileLook, "name">;

/** A profile's symbol as a button, which opens the symbols and colors. A choice counts at once. */
export function LookPicker(props: {
  /** Whose look it is, for the button's name. */
  readonly of: string;
  readonly look: { readonly symbol: string; readonly color: string };
  readonly disabled?: boolean;
  readonly onChange: (change: Partial<Look>) => void;
}) {
  const { look } = props;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            disabled={props.disabled}
            aria-label={`Symbol and color of ${props.of}`}
            className={cn(
              "inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground disabled:cursor-default",
              profileColors(look).fill,
            )}
          />
        }
      >
        <ProfileIcon symbol={look.symbol} className="size-4.5" />
      </PopoverTrigger>
      <PopoverPopup align="start">
        <div className="grid gap-3">
          <Choices label="Symbol" className="grid grid-cols-4 gap-1.5">
            {PROFILE_SYMBOLS.map((symbol) => (
              <Choice
                key={symbol}
                name={PROFILE_SYMBOL_NAMES[symbol]}
                isChosen={symbol === look.symbol}
                className={cn(
                  "h-9 w-12 rounded-lg",
                  symbol === look.symbol ? profileColors(look).fill : "bg-muted text-foreground",
                )}
                onChoose={() => props.onChange({ symbol })}
              >
                <ProfileIcon symbol={symbol} className="size-4.5" />
              </Choice>
            ))}
          </Choices>
          <Choices label="Color" className="flex justify-between gap-1.5">
            {PROFILE_COLORS.map((color) => (
              <Choice
                key={color}
                name={PROFILE_COLOR_NAMES[color]}
                isChosen={color === look.color}
                className={cn("size-7 rounded-full", profileColors({ color }).fill)}
                onChoose={() => props.onChange({ color })}
              >
                {color === look.color ? <CheckIcon aria-hidden className="size-4" /> : null}
              </Choice>
            ))}
          </Choices>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function Choices(props: {
  readonly label: string;
  readonly className: string;
  readonly children: React.ReactNode;
}) {
  return (
    <div role="group" aria-label={props.label}>
      <p className="mb-1.5 text-xs font-medium text-muted-foreground">{props.label}</p>
      <div className={props.className}>{props.children}</div>
    </div>
  );
}

function Choice(props: {
  readonly name: string;
  readonly isChosen: boolean;
  readonly className: string;
  readonly onChoose: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={props.name}
            aria-pressed={props.isChosen}
            onClick={props.onChoose}
            className={cn(
              "inline-flex cursor-pointer items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground",
              props.className,
            )}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup side="top">{props.name}</TooltipPopup>
    </Tooltip>
  );
}

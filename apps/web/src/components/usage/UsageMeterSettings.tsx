import { ACCENT_COLORS } from "@weave/client-runtime/accent-colors";
import { PlusIcon, XIcon } from "lucide-react";
import { useRef } from "react";

import { Button } from "../ui/button";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  addLimitStep,
  isPaceStyle,
  limitStepColor,
  limitSteps,
  MAX_LIMIT_STEPS,
  SIDEBAR_METER_STYLES,
  sidebarMeterStyle,
  sortLimitSteps,
  type LimitColorStep,
  type SidebarMeterStyle,
  updateLimitStep,
} from "./sidebarUsageLimits.logic";
import { useLimitMeasure, useSidebarUsagePins } from "./sidebarUsagePins";

const STYLE_LABEL: Record<SidebarMeterStyle, string> = {
  numbers: "Numbers",
  bars: "Bars",
  cubes: "Cubes",
  rings: "Circles",
  "pace-numbers": "Pace numbers",
  "pace-bar": "Pace bar",
  "pace-rings": "Pace circles",
};

function Swatch({ color }: { readonly color: string }) {
  const value = limitStepColor({ usedPercent: 0, color });
  return (
    <span
      aria-hidden
      className="size-3 shrink-0 rounded-full"
      style={value ? { backgroundColor: value } : undefined}
    />
  );
}

/**
 * How every sidebar meter is drawn, and the colour steps all meters and limit rows share. Steps are
 * stored as shares used and edited in whichever measure the limits show.
 */
export function UsageMeterSettings() {
  const [pins, setPins] = useSidebarUsagePins();
  const measure = useLimitMeasure();
  const style = sidebarMeterStyle(pins);
  const steps = limitSteps(pins);
  const shown = (usedPercent: number) => (measure === "left" ? 100 - usedPercent : usedPercent);
  // An open colour picker takes focus into a portal outside the list, and its row must not move
  // while it is open.
  const pickerOpen = useRef(false);
  const setSteps = (next: ReadonlyArray<LimitColorStep>) =>
    setPins((current) => ({ ...current, steps: next }));
  const lowest = steps.reduce<number | null>(
    (low, step) => (low === null || step.usedPercent < low ? step.usedPercent : low),
    null,
  );
  return (
    <div className="flex flex-col gap-1.5 pt-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">Meter style</span>
        <Select
          items={SIDEBAR_METER_STYLES.map((value) => ({ value, label: STYLE_LABEL[value] }))}
          value={style}
          onValueChange={(value) => {
            const picked = SIDEBAR_METER_STYLES.find((option) => option === value);
            if (picked) setPins((current) => ({ ...current, style: picked }));
          }}
        >
          <SelectTrigger size="xs" aria-label="Meter style" className="w-28">
            <SelectValue>{STYLE_LABEL[style]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {SIDEBAR_METER_STYLES.map((value) => (
              <SelectItem key={value} value={value}>
                {STYLE_LABEL[value]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      {isPaceStyle(style) ? (
        <p className="text-muted-foreground">
          {measure === "left"
            ? "Each meter sets the limit left against the window left. ↑ means more limit than time is left, so there is room to speed up; ↓ means the limit will run out first, so slow down."
            : "Each meter sets the limit used against the window elapsed. ↑ means less limit than time is used, so there is room to speed up; ↓ means the limit will run out first, so slow down."}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">Colour steps</span>
        <Button
          size="xs"
          variant="ghost"
          disabled={steps.length >= MAX_LIMIT_STEPS}
          onClick={() => setSteps(addLimitStep(steps))}
        >
          <PlusIcon />
          Add step
        </Button>
      </div>
      {/* Sorting waits until focus leaves the list, so a row never moves under the cursor. */}
      <ul
        aria-label="Colour steps"
        className="flex flex-col gap-1"
        onBlur={(event) => {
          if (pickerOpen.current || event.currentTarget.contains(event.relatedTarget)) return;
          setPins((current) => ({ ...current, steps: sortLimitSteps(limitSteps(current)) }));
        }}
      >
        {steps.map((step, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- rows are positional; editing a percent must not remount its field
          <li key={index} data-limit-step-row="" className="flex items-center gap-1.5">
            <span className="text-muted-foreground">
              {measure === "left" ? "At or under" : "From"}
            </span>
            <NumberField
              value={shown(step.usedPercent)}
              min={0}
              max={100}
              step={1}
              size="sm"
              className="w-14 shrink-0"
              onValueChange={(next) => {
                if (next !== null) {
                  setSteps(updateLimitStep(steps, index, { usedPercent: shown(next) }));
                }
              }}
            >
              <NumberFieldGroup>
                <NumberFieldInput
                  aria-label={`Step ${index + 1} percent ${measure}`}
                  size={3}
                  className="text-right"
                />
              </NumberFieldGroup>
            </NumberField>
            <span className="text-muted-foreground">{measure === "left" ? "% left" : "%"}</span>
            <Select
              items={ACCENT_COLORS.map((accent) => ({ value: accent.name, label: accent.name }))}
              value={step.color}
              onValueChange={(value) => {
                if (value) setSteps(updateLimitStep(steps, index, { color: value }));
              }}
              onOpenChange={(open) => {
                pickerOpen.current = open;
              }}
            >
              <SelectTrigger
                size="xs"
                aria-label={`Step ${index + 1} colour`}
                className="min-w-24 flex-1"
              >
                <SelectValue>
                  <span className="flex items-center gap-1.5">
                    <Swatch color={step.color} />
                    {step.color}
                  </span>
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {ACCENT_COLORS.map((accent) => (
                  <SelectItem key={accent.name} value={accent.name}>
                    <span className="flex items-center gap-1.5">
                      <Swatch color={accent.name} />
                      {accent.name}
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={`Remove step ${index + 1}`}
                    onClick={() => setSteps(steps.filter((_, at) => at !== index))}
                  />
                }
              >
                <XIcon />
              </TooltipTrigger>
              <TooltipPopup>{`Remove step ${index + 1}`}</TooltipPopup>
            </Tooltip>
          </li>
        ))}
      </ul>
      <span className="text-muted-foreground">
        {lowest === null
          ? "Every meter is green."
          : measure === "left"
            ? `Green above ${100 - lowest}% left.`
            : `Green below ${lowest}%.`}
      </span>
    </div>
  );
}

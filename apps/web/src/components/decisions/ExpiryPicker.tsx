import type { DecisionExpiry } from "@weave/contracts";
import {
  DECISION_EXPIRY_CHOICES,
  DECISION_EXPIRY_LABEL,
  decisionExpiryFromChoice,
} from "@weave/client-runtime/decisions";
import { useState } from "react";

import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  describeExactEnd,
  describeThroughDay,
  expiryThroughDay,
  lastLocalDay,
  localDay,
} from "./expiryChoice";

type Choice = "keep" | (typeof DECISION_EXPIRY_CHOICES)[number] | "day";

/**
 * How long something applies: kept as it was, until replaced (or with no end, for an
 * instruction), one of the presets, or through a calendar day the user picks. Reports null while
 * the picked day is missing or already over, so the caller can hold its save. With `requiresEnd`
 * it offers no open-ended choice and starts on For a week, which the caller's first expiry matches.
 */
export function ExpiryPicker({
  original,
  openLabel = DECISION_EXPIRY_LABEL.replaced,
  requiresEnd = false,
  disabled,
  onChange,
}: {
  /** The expiry it has now, offered first and kept until the user picks another. */
  readonly original: DecisionExpiry | undefined;
  /** The choice with no end date. */
  readonly openLabel?: string;
  readonly requiresEnd?: boolean;
  readonly disabled?: boolean;
  readonly onChange: (expiry: DecisionExpiry | null) => void;
}) {
  const keepsDate = original?.kind === "date";
  const [choice, setChoice] = useState<Choice>(
    keepsDate ? "keep" : requiresEnd ? "week" : "replaced",
  );
  const [today] = useState(() => localDay(new Date()));
  const [dayExpiry, setDayExpiry] = useState<DecisionExpiry | null>(null);
  const [day, setDay] = useState(() =>
    keepsDate ? lastLocalDay(original.at) : localDay(new Date()),
  );
  const items: ReadonlyArray<{ readonly value: Choice; readonly label: string }> = [
    ...(keepsDate ? [{ value: "keep" as const, label: "Keep its end date" }] : []),
    ...(requiresEnd ? [] : [{ value: "replaced" as const, label: openLabel }]),
    ...DECISION_EXPIRY_CHOICES.filter((value) => value !== "replaced").map((value) => ({
      value,
      label: DECISION_EXPIRY_LABEL[value],
    })),
    { value: "day", label: "Through a date…" },
  ];

  function choose(next: Choice, nextDay = day) {
    const throughDay = expiryThroughDay(nextDay, Date.now());
    setChoice(next);
    setDay(nextDay);
    setDayExpiry(throughDay);
    onChange(
      next === "keep"
        ? original!
        : next === "day"
          ? throughDay
          : decisionExpiryFromChoice(next, Date.now()),
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Select
        value={choice}
        disabled={disabled}
        onValueChange={(value) => {
          if (value !== null) choose(value);
        }}
        items={items}
      >
        <SelectTrigger size="xs" className="max-w-full" aria-label="Until">
          <SelectValue />
        </SelectTrigger>
        <SelectPopup>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {choice === "keep" && original?.kind === "date" ? (
        <p className="text-muted-foreground wrap-anywhere">{describeExactEnd(original.at)}</p>
      ) : null}
      {choice === "day" ? (
        <>
          <Input
            type="date"
            size="compact"
            nativeInput
            aria-label="Last day"
            className="max-w-48"
            disabled={disabled}
            value={day}
            min={today}
            onChange={(event) => choose("day", event.currentTarget.value)}
          />
          <p
            role={dayExpiry === null ? "alert" : undefined}
            className={
              dayExpiry === null
                ? "text-destructive-foreground wrap-anywhere"
                : "text-muted-foreground wrap-anywhere"
            }
          >
            {dayExpiry === null ? "Pick today or a later day." : describeThroughDay(day)}
          </p>
        </>
      ) : null}
    </div>
  );
}

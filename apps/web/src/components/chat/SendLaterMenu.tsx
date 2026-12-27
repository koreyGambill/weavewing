import { minuteTickMs } from "@weave/client-runtime/clock";
import type { TimestampFormat } from "@weave/contracts/settings";
import { useId, useState, type KeyboardEvent, type RefObject } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { formatShortTimestamp, formatUpcomingTimestamp } from "~/timestampFormat";
import { customSnoozeAt } from "../questions/questionSnooze.logic";
import { Input } from "../ui/input";
import { Menu, MenuGroup, MenuItem, MenuPopup, MenuSeparator } from "../ui/menu";
import { isSendLaterTime, parseSendLaterTime } from "./sendLaterTime.logic";

const PRESETS = [
  { value: "15m", label: "15 minutes" },
  { value: "30m", label: "30 minutes" },
  { value: "1h", label: "1 hour" },
  { value: "2h", label: "2 hours" },
  { value: "4h", label: "4 hours" },
  { value: "tomorrow", label: "Tomorrow at 9:00" },
];

/**
 * Picks when the composer's message sends. Shift-click on Send, its shortcut and the command
 * palette all open it at the composer, so it has no trigger of its own.
 */
export function SendLaterMenu(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly anchor: RefObject<HTMLElement | null>;
  readonly timestampFormat: TimestampFormat;
  readonly onPick: (runAt: string) => void;
}) {
  return (
    <Menu open={props.open} onOpenChange={props.onOpenChange}>
      <MenuPopup
        anchor={props.anchor}
        side="top"
        align="end"
        className="w-64"
        aria-label="Send later"
        // Without a trigger the keyboard would go to the first chat's message box.
        finalFocus={() =>
          props.anchor.current?.querySelector<HTMLElement>(
            '[data-testid="composer-editor"][contenteditable="true"]',
          )
        }
      >
        {props.open ? (
          <SendLaterOptions
            timestampFormat={props.timestampFormat}
            onPick={(at) => {
              props.onOpenChange(false);
              props.onPick(at);
            }}
          />
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

function SendLaterOptions({
  timestampFormat,
  onPick,
}: {
  readonly timestampFormat: TimestampFormat;
  readonly onPick: (at: string) => void;
}) {
  const nowMs = minuteTickMs(useNowMinute());
  const [time, setTime] = useState("");
  const [customOpen, setCustomOpen] = useState(false);
  const [customAt, setCustomAt] = useState("");
  const [invalidCustomTime, setInvalidCustomTime] = useState(false);
  const timeId = useId();
  const previewId = useId();
  const customErrorId = useId();
  const at = parseSendLaterTime(time, new Date(nowMs));
  const invalidTime = time.trim() !== "" && at === null;
  const upcoming = at === null ? "" : formatUpcomingTimestamp(at, timestampFormat, nowMs);
  const label =
    at !== null && upcoming === formatShortTimestamp(at, timestampFormat)
      ? `today at ${upcoming}`
      : upcoming;

  const pickTime = (value: string) => {
    const parsed = parseSendLaterTime(value, new Date());
    if (parsed !== null) onPick(parsed);
  };
  const applyCustom = () => {
    const parsed = customSnoozeAt(customAt, new Date());
    if (parsed === null || !isSendLaterTime(parsed)) setInvalidCustomTime(true);
    else onPick(parsed);
  };
  const fieldKeys = (event: KeyboardEvent<HTMLInputElement>, apply: () => void) => {
    // Keep typing in the field, while letting Escape dismiss the menu.
    if (event.key === "Escape") return;
    event.stopPropagation();
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      apply();
    }
  };
  return (
    <>
      <div className="grid gap-1 px-2 pt-1 pb-2">
        <label htmlFor={timeId} className="text-xs font-medium">
          Send in or at…
        </label>
        <Input
          autoFocus
          nativeInput
          id={timeId}
          size="sm"
          placeholder="45m, 2h, 1h30m, 3d, 3:30pm"
          enterKeyHint="go"
          value={time}
          aria-describedby={previewId}
          aria-invalid={invalidTime || undefined}
          onChange={(event) => setTime(event.target.value)}
          onKeyDown={(event) => {
            fieldKeys(event, () => pickTime(time));
            if (event.key === "ArrowDown") {
              event.preventDefault();
              event.currentTarget
                .closest('[role="menu"]')
                ?.querySelector<HTMLElement>('[role="menuitem"]')
                ?.focus();
            }
          }}
        />
        <p
          id={previewId}
          aria-live="polite"
          className={
            invalidTime
              ? "min-h-4 text-xs text-destructive"
              : "min-h-4 text-xs text-muted-foreground"
          }
        >
          {at === null ? (invalidTime ? "Enter a future time." : "") : `Sends ${label}`}
        </p>
      </div>
      <MenuSeparator />
      <MenuGroup aria-label="Presets">
        {PRESETS.map(({ value, label }) => (
          <MenuItem key={value} onClick={() => pickTime(value)}>
            {label}
          </MenuItem>
        ))}
      </MenuGroup>
      <MenuSeparator />
      <MenuItem
        aria-expanded={customOpen}
        closeOnClick={false}
        onClick={() => setCustomOpen(!customOpen)}
      >
        Pick date and time
      </MenuItem>
      {customOpen ? (
        <>
          <div className="px-2 py-1">
            <Input
              autoFocus
              nativeInput
              size="sm"
              type="datetime-local"
              aria-label="Send at"
              aria-describedby={invalidCustomTime ? customErrorId : undefined}
              aria-invalid={invalidCustomTime || undefined}
              value={customAt}
              onChange={(event) => {
                setCustomAt(event.target.value);
                setInvalidCustomTime(false);
              }}
              onKeyDown={(event) => fieldKeys(event, applyCustom)}
            />
          </div>
          {invalidCustomTime ? (
            <p id={customErrorId} role="alert" className="px-2 py-1 text-xs text-destructive">
              Choose a time in the future.
            </p>
          ) : null}
          <MenuItem disabled={customAt === ""} closeOnClick={false} onClick={applyCustom}>
            Send at this time
          </MenuItem>
        </>
      ) : null}
    </>
  );
}

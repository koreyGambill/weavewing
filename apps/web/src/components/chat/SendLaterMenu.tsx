import type { KeyboardEvent, RefObject } from "react";
import { useState } from "react";

import {
  customSnoozeAt,
  snoozePresetAt,
  type SnoozeTimePreset,
} from "../questions/questionSnooze.logic";
import { Input } from "../ui/input";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator } from "../ui/menu";

const PRESETS: ReadonlyArray<{ readonly preset: SnoozeTimePreset; readonly label: string }> = [
  { preset: "30m", label: "In 30 minutes" },
  { preset: "1h", label: "In 1 hour" },
  { preset: "tomorrow", label: "Tomorrow at 9:00" },
];

/**
 * Picks when the composer's message sends. Shift-click on Send, its shortcut and the command
 * palette all open it at the composer, so it has no trigger of its own.
 */
export function SendLaterMenu(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly anchor: RefObject<HTMLElement | null>;
  readonly onPick: (runAt: string) => void;
}) {
  const [customAt, setCustomAt] = useState("");
  const pick = (runAt: string) => {
    props.onOpenChange(false);
    props.onPick(runAt);
  };
  const applyCustom = () => {
    const at = customSnoozeAt(customAt, new Date());
    if (at !== null) pick(at);
  };
  // The menu's typeahead would take the typed digits; Enter schedules at the typed time.
  const fieldKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") return;
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      applyCustom();
    }
  };
  return (
    <Menu open={props.open} onOpenChange={props.onOpenChange}>
      <MenuPopup anchor={props.anchor} side="top" align="end" className="w-64">
        <MenuGroup>
          <MenuGroupLabel>Send later</MenuGroupLabel>
          {PRESETS.map(({ preset, label }) => (
            <MenuItem key={preset} onClick={() => pick(snoozePresetAt(preset, new Date()))}>
              {label}
            </MenuItem>
          ))}
        </MenuGroup>
        <MenuSeparator />
        <div className="px-2 py-1">
          <Input
            nativeInput
            size="sm"
            type="datetime-local"
            aria-label="Send at"
            value={customAt}
            onChange={(event) => setCustomAt(event.target.value)}
            onKeyDown={fieldKeys}
          />
        </div>
        <MenuItem disabled={customAt === ""} onClick={applyCustom}>
          Send at this time
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

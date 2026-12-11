import {
  THREAD_QUESTION_SNOOZE_MAX_TURNS,
  THREAD_QUESTION_SNOOZE_NOTE_MAX_LENGTH,
  type ThreadQuestionSnoozeWake,
} from "@weave/contracts";
import type { KeyboardEvent } from "react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import {
  customSnoozeAt,
  snoozePresetAt,
  snoozeRequest,
  snoozeTurns,
  type SnoozeTimePreset,
} from "./questionSnooze.logic";

const TIME_PRESETS: ReadonlyArray<{ readonly preset: SnoozeTimePreset; readonly label: string }> = [
  { preset: "1h", label: "1 hour" },
  { preset: "4h", label: "4 hours" },
  { preset: "tomorrow", label: "Tomorrow morning" },
];

/** Keeps a field's keys from the menu, whose typeahead would take the letters; Enter applies. */
const fieldKeys = (event: KeyboardEvent<HTMLInputElement>, onEnter?: () => void) => {
  if (event.key === "Escape") return;
  event.stopPropagation();
  if (event.key === "Enter" && onEnter !== undefined) {
    event.preventDefault();
    onEnter();
  }
};

/**
 * The card's Snooze button: each entry snoozes the question at once with its wake condition and
 * the optional note for the agent below them.
 */
export function QuestionSnoozeMenu({
  disabled,
  onSnooze,
}: {
  readonly disabled: boolean;
  readonly onSnooze: (snooze: ReturnType<typeof snoozeRequest>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState("5");
  const [customAt, setCustomAt] = useState("");
  const [note, setNote] = useState("");
  const apply = (wake: ThreadQuestionSnoozeWake) => {
    setOpen(false);
    onSnooze(snoozeRequest(wake, note));
  };
  const turnCount = snoozeTurns(turns);
  const applyTurns = () => {
    if (turnCount !== null) apply({ until: "turns", turns: turnCount });
  };
  const applyCustom = () => {
    const at = customSnoozeAt(customAt, new Date());
    if (at !== null) apply({ until: "time", at });
  };
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger
        disabled={disabled}
        render={<Button size="xs" variant="contrast-outline" disabled={disabled} />}
      >
        Snooze
      </MenuTrigger>
      <MenuPopup align="start" className="w-72">
        <MenuItem onClick={() => apply({ until: "reopened" })}>Until I reopen it</MenuItem>
        <div className="flex items-center gap-1">
          <MenuItem className="flex-1" disabled={turnCount === null} onClick={applyTurns}>
            For {turnCount ?? "N"} {turnCount === 1 ? "turn" : "turns"}
          </MenuItem>
          <Input
            nativeInput
            size="sm"
            type="number"
            min={1}
            max={THREAD_QUESTION_SNOOZE_MAX_TURNS}
            className="w-16 shrink-0"
            aria-label="Turns to snooze for"
            value={turns}
            onChange={(event) => setTurns(event.target.value)}
            onKeyDown={(event) => fieldKeys(event, applyTurns)}
          />
        </div>
        <MenuSub>
          <MenuSubTrigger>For a time</MenuSubTrigger>
          <MenuSubPopup className="w-64">
            {TIME_PRESETS.map(({ preset, label }) => (
              <MenuItem
                key={preset}
                onClick={() => apply({ until: "time", at: snoozePresetAt(preset, new Date()) })}
              >
                {label}
              </MenuItem>
            ))}
            <MenuSeparator />
            <div className="flex flex-col gap-1 px-2 py-1">
              <Input
                nativeInput
                size="sm"
                type="datetime-local"
                aria-label="Snooze until"
                value={customAt}
                onChange={(event) => setCustomAt(event.target.value)}
                onKeyDown={(event) => fieldKeys(event, applyCustom)}
              />
            </div>
            <MenuItem disabled={customAt === ""} onClick={applyCustom}>
              Until this time
            </MenuItem>
          </MenuSubPopup>
        </MenuSub>
        <MenuItem onClick={() => apply({ until: "needed" })}>Until the agent needs it</MenuItem>
        <MenuSeparator />
        <div className="px-2 py-1">
          <Input
            size="sm"
            aria-label="Tell the agent when to bring it back"
            placeholder="Tell the agent when to bring it back"
            maxLength={THREAD_QUESTION_SNOOZE_NOTE_MAX_LENGTH}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => fieldKeys(event)}
          />
        </div>
      </MenuPopup>
    </Menu>
  );
}

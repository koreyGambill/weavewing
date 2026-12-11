import { THREAD_QUESTION_SNOOZE_MAX_TURNS, type ThreadQuestionSnoozeWake } from "@weave/contracts";

/** The hour "Tomorrow morning" wakes at, in the user's own time zone. */
const MORNING_HOUR = 9;

export type SnoozeTimePreset = "30m" | "1h" | "4h" | "tomorrow";

const PRESET_DELAY_MS: Record<Exclude<SnoozeTimePreset, "tomorrow">, number> = {
  "30m": 30 * 60_000,
  "1h": 3_600_000,
  "4h": 4 * 3_600_000,
};

/** When a preset wakes, or a message scheduled with it sends, as the ISO time the server stores. */
export function snoozePresetAt(preset: SnoozeTimePreset, now: Date): string {
  if (preset === "tomorrow") {
    const morning = new Date(now);
    morning.setDate(morning.getDate() + 1);
    morning.setHours(MORNING_HOUR, 0, 0, 0);
    return morning.toISOString();
  }
  return new Date(now.getTime() + PRESET_DELAY_MS[preset]).toISOString();
}

/** A `datetime-local` value as a wake, or null unless it is a valid time after `now`. */
export function customSnoozeAt(value: string, now: Date): string | null {
  const at = new Date(value);
  return Number.isNaN(at.getTime()) || at.getTime() <= now.getTime() ? null : at.toISOString();
}

/** The turn count typed into the menu, or null unless it is a whole number the server takes. */
export function snoozeTurns(value: string): number | null {
  const turns = Number(value);
  return Number.isInteger(turns) && turns >= 1 && turns <= THREAD_QUESTION_SNOOZE_MAX_TURNS
    ? turns
    : null;
}

/** What the card sends to snooze a question; a blank note is left out. */
export function snoozeRequest(
  wake: ThreadQuestionSnoozeWake,
  note: string,
): { readonly wake: ThreadQuestionSnoozeWake; readonly note?: string } {
  const trimmed = note.trim();
  return trimmed === "" ? { wake } : { wake, note: trimmed };
}

import * as Dialog from "../../components/ui/Dialog";
import { resolveThreadListV2SnoozeMenuSelection } from "./threadListV2";

/** Snoozes as soon as a time is chosen; the notice that follows offers Undo. */
export function snoozeFromMenu({
  onSnooze,
  ...choice
}: Parameters<typeof resolveThreadListV2SnoozeMenuSelection>[0] & {
  readonly onSnooze: (snoozedUntil: string) => void;
}) {
  const selection = resolveThreadListV2SnoozeMenuSelection(choice);
  if (selection._tag === "selected") onSnooze(selection.preset.snoozedUntil);
  else if (selection._tag === "expired")
    Dialog.alert("Could not snooze thread", "That snooze time has passed. Choose another time.");
}

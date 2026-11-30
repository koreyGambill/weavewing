import { useAtomValue } from "@effect/atom-react";
import type { KeyboardEvent } from "react";

import { resolveShortcutCommand, shortcutLabelForCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom } from "../../state/server";

// The card resolves its own key events, so focus inside it is what `questionCardFocus` means.
const CARD_CONTEXT = { questionCardFocus: true };

/**
 * The `question.answer` shortcut for a question card: its label for the Answer button's hint,
 * null when unbound, and whether a key event inside the card presses it.
 */
export function useQuestionAnswerShortcut() {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  return {
    label: shortcutLabelForCommand(keybindings, "question.answer", { context: CARD_CONTEXT }),
    matches: (event: KeyboardEvent) =>
      resolveShortcutCommand(event.nativeEvent, keybindings, { context: CARD_CONTEXT }) ===
      "question.answer",
  };
}

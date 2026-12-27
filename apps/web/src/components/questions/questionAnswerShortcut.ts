import { useAtomValue } from "@effect/atom-react";
import { useEffect, useEffectEvent, type RefObject } from "react";

import { isImeComposing, shortcutLabelForCommand } from "../../keybindings";
import { registerCommands } from "../../shortcuts/dispatcher";
import { primaryServerKeybindingsAtom } from "../../state/server";

const CARD_CONTEXT = { questionCardFocus: true };

/**
 * Runs `answer` on the `question.answer` shortcut while focus is inside `card` and `enabled`,
 * through the app's shortcut dispatcher, so leader sequences reach it too. Returns the shortcut's
 * label for the Answer button's hint, or null when unbound.
 */
export function useQuestionAnswerShortcut(
  card: RefObject<HTMLElement | null>,
  enabled: boolean,
  answer: () => void,
): string | null {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const onAnswer = useEffectEvent(answer);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the dispatcher is outside React; an open card registers its shortcut while mounted
  useEffect(() => {
    if (!enabled) return;
    return registerCommands(
      {
        "question.answer": (event) => {
          event.preventDefault();
          // The answer moves the keyboard on, so a held key would add and send whatever comes next.
          if (!event.repeat) onAnswer();
        },
      },
      {
        when: (event) =>
          !isImeComposing(event) &&
          event.target instanceof Node &&
          card.current?.contains(event.target) === true,
        context: () => CARD_CONTEXT,
      },
    );
  }, [card, enabled]);
  return shortcutLabelForCommand(keybindings, "question.answer", { context: CARD_CONTEXT });
}

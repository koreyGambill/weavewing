import { useAtomValue } from "@effect/atom-react";
import { useEffect, useEffectEvent, type RefObject } from "react";

import { isImeComposing, shortcutLabelForCommand } from "../../keybindings";
import { registerCommands } from "../../shortcuts/dispatcher";
import { primaryServerKeybindingsAtom } from "../../state/server";

const CARD_CONTEXT = { questionCardFocus: true };

const SECOND_PRESS_MS = 500;

/**
 * Drops a quick second press of the shortcut. The first moves the keyboard into the message box,
 * where the same keys would send everything that stands there. Returns how to stop early.
 */
function dropSecondPress(first: KeyboardEvent): () => void {
  const drop = (event: KeyboardEvent) => {
    if (
      event.key !== first.key ||
      event.ctrlKey !== first.ctrlKey ||
      event.metaKey !== first.metaKey
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  // The window's capture phase comes before the message box and the pending focus move.
  window.addEventListener("keydown", drop, true);
  const stop = () => window.removeEventListener("keydown", drop, true);
  setTimeout(stop, SECOND_PRESS_MS);
  return stop;
}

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
    let stopDropping = () => {};
    const stopCommand = registerCommands(
      {
        "question.answer": (event) => {
          event.preventDefault();
          // The answer moves the keyboard on, so a held key would add and send whatever comes next.
          if (event.repeat) return;
          stopDropping = dropSecondPress(event);
          onAnswer();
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
    return () => {
      stopDropping();
      stopCommand();
    };
  }, [card, enabled]);
  return shortcutLabelForCommand(keybindings, "question.answer", { context: CARD_CONTEXT });
}

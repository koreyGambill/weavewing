import { type MouseEvent, useRef } from "react";

/** Whether the click ended a text selection that touches `element`. */
function endsTextSelection(element: Element): boolean {
  const selection = window.getSelection();
  return (
    selection !== null &&
    !selection.isCollapsed &&
    selection.toString() !== "" &&
    selection.rangeCount > 0 &&
    selection.getRangeAt(0).intersectsNode(element)
  );
}

/**
 * Lets the user select an option's text without picking the option. Pass each click on an option's
 * text: true means it belonged to a selection and must pick nothing. The first click of a double
 * click arrives before its word is selected and picks as usual, so the second puts back the choice
 * from before both.
 */
export function useOptionTextClick(
  chosenOptionIds: ReadonlyArray<string>,
  onChoose: ((chosenOptionIds: ReadonlyArray<string>) => void) | undefined,
) {
  const before = useRef(chosenOptionIds);
  return (event: MouseEvent<HTMLElement>): boolean => {
    if (event.detail <= 1) before.current = chosenOptionIds;
    if (!endsTextSelection(event.currentTarget)) return false;
    event.preventDefault();
    if (before.current.join() !== chosenOptionIds.join()) onChoose?.(before.current);
    return true;
  };
}

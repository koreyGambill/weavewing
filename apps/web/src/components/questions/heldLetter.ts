/** So long after a key that did nothing, a letter still makes the two a word. */
export const WORD_MS = 500;

/** No word goes on with a capital, a number, or J or K again. */
export const continuesWord = (letter: string) =>
  letter !== letter.toUpperCase() && letter !== "j" && letter !== "k";

let held: {
  readonly key: string;
  readonly timeStamp: number;
  /** The panel it was pressed in. The key can have moved the focus to another control there. */
  readonly panel: Element | null;
} | null = null;

/** Keeps a panel key that may have begun a word for the message box. */
export function holdLetterForMessage(event: KeyboardEvent | null) {
  held = event && {
    key: event.key,
    timeStamp: event.timeStamp,
    panel: event.target instanceof Element ? event.target.closest("[data-takes-typing]") : null,
  };
}

/** What the message box is to take for a pressed letter: also the one held just before it. */
export const messageTextFor = (event: KeyboardEvent) =>
  held !== null &&
  event.target instanceof Node &&
  held.panel?.contains(event.target) === true &&
  event.timeStamp - held.timeStamp <= WORD_MS &&
  continuesWord(event.key)
    ? held.key + event.key
    : event.key;

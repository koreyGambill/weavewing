/** So long after a key that did nothing, a letter still makes the two a word. */
export const WORD_MS = 500;

/** No word goes on with a capital, a number, or J or K again. */
export const continuesWord = (letter: string) =>
  letter !== letter.toUpperCase() && letter !== "j" && letter !== "k";

let held: Pick<KeyboardEvent, "key" | "target" | "timeStamp"> | null = null;

/** Keeps a panel key that did nothing, in case it began a word for the message box. */
export function holdLetterForMessage(event: KeyboardEvent | null) {
  held = event && { key: event.key, target: event.target, timeStamp: event.timeStamp };
}

/** What the message box is to take for a pressed letter: also the one held just before it. */
export const messageTextFor = (event: KeyboardEvent) =>
  held !== null &&
  held.target === event.target &&
  event.timeStamp - held.timeStamp <= WORD_MS &&
  continuesWord(event.key)
    ? held.key + event.key
    : event.key;

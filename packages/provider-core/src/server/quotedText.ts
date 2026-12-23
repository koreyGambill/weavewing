/**
 * Text as one quoted JSON value on one line, so nothing in it can close the quote, start a line or
 * pass for a heading, a tag or another sender. Ordinary one-line text only gains the quotes.
 */
export const quotedText = (text: string): string =>
  JSON.stringify(text).replace(
    /[<\u007f-\u009f\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

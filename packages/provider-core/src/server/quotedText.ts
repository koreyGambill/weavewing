import { escapeXmlAttribute } from "@weave/shared/xml";

// JSON.stringify leaves these alone; `<` could open a tag and the rest can act as line breaks.
const UNSAFE_IN_JSON = /[<\u007f-\u009f\u2028\u2029]/g;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/**
 * A value as JSON on one line, so nothing in it can close the quote, start a line or pass for a
 * heading or a tag.
 */
export const quotedJson = (value: string | object): string =>
  JSON.stringify(value).replace(
    UNSAFE_IN_JSON,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

/** Text someone else wrote, as `quotedJson`. Ordinary one-line text only gains the quotes. */
export const quotedText = (text: string): string => quotedJson(text);

const LINE_BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/g;

/** Text as a Markdown block quote, for people as well as agents. None of its lines starts bare. */
export const blockQuote = (text: string): string => `> ${text.replace(LINE_BREAK, "\n> ")}`;

/** Text on one line, for a label that a line break could forge. */
export const oneLine = (text: string): string => text.replace(LINE_BREAK, " ");

const SHOWN_FILE_NAME_CHARS = 120;

/**
 * An attached file's name for a prompt, cut at its first control character and at a length few
 * ordinary names reach. A model can obey the text after a line break even inside quotes, and the
 * saved path already says which file it is.
 */
export const quotedFileName = (name: string): string => {
  const [line = ""] = name.split(CONTROL_CHARACTERS);
  const shown = Array.from(line).slice(0, SHOWN_FILE_NAME_CHARS).join("");
  return quotedText(shown === name ? name : `${shown}…`);
};

/** The same protection for a value inside a tag's double-quoted attribute. */
export const quotedAttribute = (value: string): string =>
  escapeXmlAttribute(value.replace(CONTROL_CHARACTERS, " "));

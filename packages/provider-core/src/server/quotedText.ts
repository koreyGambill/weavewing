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

// What a name needs to imitate the end of its own label and the start of a message. Ordinary
// names, also with parentheses, times or apostrophes, hold none of it.
const IMITATES_A_MESSAGE = /[[\]<>"]|-{3}|:\s/;

/**
 * An attached file's name as an agent may see it. `index` is its place among the message's files.
 * A name that could pass for a message becomes a neutral one with the same ending: some models
 * obey such a name even inside quotes. Any other is cut at its first control character and at a
 * length few ordinary names reach. The saved path already says which file it is.
 */
export const shownFileName = (name: string, index: number): string => {
  if (IMITATES_A_MESSAGE.test(name)) {
    return `attachment-${index + 1}${/\.[a-z0-9]{1,10}$/i.exec(name)?.[0] ?? ""}`;
  }
  const [line = ""] = name.split(CONTROL_CHARACTERS);
  const shown = Array.from(line).slice(0, SHOWN_FILE_NAME_CHARS).join("");
  return shown === name ? name : `${shown}…`;
};

export const quotedFileName = (name: string, index: number): string =>
  quotedText(shownFileName(name, index));

/** Follows a replaced name, so the agent can say why it differs from the one the user sees. */
export const replacedNameNote = (name: string): string =>
  IMITATES_A_MESSAGE.test(name) ? " (Weavewing's name for it: its own has unusual signs)" : "";

/** The same protection for a value inside a tag's double-quoted attribute. */
export const quotedAttribute = (value: string): string =>
  escapeXmlAttribute(value.replace(CONTROL_CHARACTERS, " "));

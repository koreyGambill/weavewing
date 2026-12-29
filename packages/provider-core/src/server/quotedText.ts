import {
  agentFileName,
  CONTROL_CHARACTERS,
  fileNameImitatesMessage,
} from "@weave/shared/agentFileName";
import { escapeXmlAttribute } from "@weave/shared/xml";

// JSON.stringify leaves these alone; `<` could open a tag and the rest can act as line breaks.
const UNSAFE_IN_JSON = /[<\u007f-\u009f\u2028\u2029]/g;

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

/** The longest `quotedText` makes one character. */
const QUOTED_CHARACTER_MAX = 6;

/** As much of the end of a text as `render` turns into at most `max` characters, or "". */
export function fittingEnd(text: string, max: number, render: (part: string) => string): string {
  let start = Math.max(0, text.length - max);
  while (start < text.length) {
    if (/^[\udc00-\udfff]/.test(text.slice(start, start + 1)) && start > 0) start++;
    const over = render(text.slice(start)).length - max;
    if (over <= 0) break;
    start += Math.ceil(over / QUOTED_CHARACTER_MAX);
  }
  return text.slice(start);
}

/** Text on one line, for a label that a line break could forge. */
export const oneLine = (text: string): string => text.replace(LINE_BREAK, " ");

/** An attached file's name for a prompt, in quotes. `index` is its place among the message's files. */
export const quotedFileName = (name: string, index: number): string =>
  quotedText(agentFileName(name, index));

/** Ends the line of a file whose name was replaced, so the agent can say why it differs. */
export const replacedNameNote = (name: string): string =>
  fileNameImitatesMessage(name) ? " (Weavewing's name for it: its own has unusual signs)" : "";

/** The same protection for a value inside a tag's double-quoted attribute. */
export const quotedAttribute = (value: string): string =>
  escapeXmlAttribute(value.replace(CONTROL_CHARACTERS, " "));

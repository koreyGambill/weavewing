import { escapeXmlAttribute } from "@weave/shared/xml";

/**
 * The character that opens a `$skill` or `/skill` mention, which Weave's adapters and the provider
 * CLIs both act on wherever it appears in a prompt. Amounts such as `$20` are not mentions.
 */
const MENTION_START =
  /\p{Sc}(?=[a-zA-Z0-9:_-]*[a-zA-Z])|(?<=\s)\/(?=[a-zA-Z0-9][a-zA-Z0-9:_-]*\s)/gu;
// JSON.stringify leaves these alone; `<` could open a tag and the rest can act as line breaks.
const UNSAFE_IN_JSON = /[<\u007f-\u009f\u2028\u2029]/g;
const UNSAFE_IN_ATTRIBUTE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

const unicodeEscape = (text: string) =>
  text
    .split("")
    .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
    .join("");

/**
 * A value as JSON on one line, so nothing in it can close the quote, start a line, pass for a
 * heading or a tag, or start a skill.
 */
export const quotedJson = (value: string | object): string =>
  JSON.stringify(value)
    .replace(UNSAFE_IN_JSON, unicodeEscape)
    .replace(MENTION_START, unicodeEscape);

/** Text someone else wrote, as `quotedJson`. Ordinary one-line text only gains the quotes. */
export const quotedText = (text: string): string => quotedJson(text);

/** The same protection for a value inside a tag's double-quoted attribute. */
export const quotedAttribute = (value: string): string =>
  escapeXmlAttribute(value.replace(UNSAFE_IN_ATTRIBUTE, " ")).replace(
    MENTION_START,
    (start) => `&#${start.codePointAt(0)};`,
  );

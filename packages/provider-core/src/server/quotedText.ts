import { escapeXmlAttribute } from "@weave/shared/xml";

// JSON.stringify leaves these alone; `<` could open a tag and the rest can act as line breaks.
const UNSAFE_IN_JSON = /[<\u007f-\u009f\u2028\u2029]/g;
const UNSAFE_IN_ATTRIBUTE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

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

/** The same protection for a value inside a tag's double-quoted attribute. */
export const quotedAttribute = (value: string): string =>
  escapeXmlAttribute(value.replace(UNSAFE_IN_ATTRIBUTE, " "));

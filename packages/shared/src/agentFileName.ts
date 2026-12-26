export const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

const SHOWN_FILE_NAME_CHARS = 120;

// Zero-width joiners spell words in Persian and Indic scripts and join emoji; beside ASCII they
// only hide something.
const SPELLING_JOINERS = /([^\u0000-\u007f])[\u200c\u200d](?=[^\u0000-\u007f])/g;
const INVISIBLE_OR_DIRECTION =
  /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u2800\u3164\ufeff\uffa0\ufff9-\ufffb]|\udb40[\udc00-\udc7f]/;
const COLONS = /[\u02d0\u2236\ua789]/g;
const DASHES = String.raw`[-\u058a\u05be\u1806\u2010-\u2015\u2043\u2212\u2500\u2501\u2e3a]`;
// Marks other languages use in ordinary names, such as « », 「 」, 【 】 and Hebrew ״, are left out.
const IMITATES_A_MESSAGE = new RegExp(
  [
    String.raw`[[\]<>"\u02ba\u201c-\u201f]|\u2032{2}|\u2035{2}`,
    String.raw`${DASHES}{3}|\u2e3b`,
    String.raw`:\s`,
    String.raw`\b(?:user|human|assistant|system|developer|agent|message)\s*:`,
    String.raw`\b(?:user|human|assistant|system) message\s*(?:\.[a-z0-9]{1,10})?\s*$`,
  ].join("|"),
  "i",
);

/**
 * Whether a file's name holds what it takes to imitate the end of its own label and the start of a
 * message, also in look-alike or invisible characters. Some models obey such a name even in quotes.
 */
export function fileNameImitatesMessage(name: string): boolean {
  const spelled = name.replace(SPELLING_JOINERS, "$1");
  return (
    INVISIBLE_OR_DIRECTION.test(spelled) ||
    IMITATES_A_MESSAGE.test(spelled.normalize("NFKC").replace(COLONS, ":"))
  );
}

/** A name that says nothing but the file's place in its message and its ending. */
export const neutralFileName = (name: string, index: number): string =>
  `attachment-${index + 1}${/\.[a-z0-9]{1,10}$/i.exec(name)?.[0] ?? ""}`;

/**
 * An attached file's name as an agent may see it; people always see the original. `index` is its
 * place among the message's files. A name that imitates a message becomes a neutral one. Any other
 * is cut at its first control character and at a length few ordinary names reach.
 */
export function agentFileName(name: string, index: number): string {
  if (fileNameImitatesMessage(name)) return neutralFileName(name, index);
  const [line = ""] = name.split(CONTROL_CHARACTERS);
  const shown = Array.from(line).slice(0, SHOWN_FILE_NAME_CHARS).join("");
  return shown === name ? name : `${shown}…`;
}

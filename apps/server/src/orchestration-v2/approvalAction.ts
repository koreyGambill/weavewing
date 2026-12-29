const HIDDEN = "••••";
const ACTION_CHARS = 80;
const REASON_CHARS = 200;
/** Longer text is cut before the patterns run, so none of them can take long. */
const READ_CHARS = 4_000;
/** A reason that shares this many characters with the command repeats part of it. */
const SHARED_CHARS = 12;

const NAME =
  "(?:token|secret|passw(?:or)?d|passphrase|pwd|pass|api[_-]?key|private[_-]?key|credentials?|auth(?!or(?!iz))|cookie|session[_-]?(?:id|key)|signature|[_-]key)";
const NAMED = `[\\w.-]{0,64}${NAME}[\\w.-]{0,64}`;
/** The name of a secret value with the `=` or `:` before it, also in JSON and in an address. */
const MARK = new RegExp(
  `(?<![\\w.-])(${NAMED}|(?<=^|[?&"'])(?:key|sig))((?:\\\\*["'])?\\s*[:=]\\s*)`,
  "gi",
);
const NAMED_FLAG = new RegExp(`^--?${NAMED}$`, "i");
const NAMED_ALONE = new RegExp(`^${NAMED}$`, "i");
const HEADER = /authorization|cookie/i;

// One shell word, with its quoted, escaped and plain parts together, or the end of a command.
const PIECES =
  /((?:\\[\s\S]?|\$'(?:[^'\\]|\\[\s\S])*(?:'|$)|'[^']*(?:'|$)|"(?:[^"\\]|\\[\s\S])*(?:"|$)|[<>]&|&(?=>)|[^\s;&|'"\\])+)|([\n;&|]+)|[^\S\n]+/g;
const CLOSED_PARTS = /\\[\s\S]|\$'(?:[^'\\]|\\[\s\S])*'|'[^']*'|"(?:[^"\\]|\\[\s\S])*"/g;

// A key's body to its end, or as far as it still looks like one.
const KEY_BLOCK =
  /(-----BEGIN [A-Z ]{0,40}KEY-----)(?:[A-Za-z0-9+/=\s\\]*?-----END [A-Z ]{0,40}KEY-----|(?:(?:\s|\\n)*[A-Za-z0-9+/=]{16,})*)/g;

/** Values that need no name beside them. The first group stays. */
const SHAPES: ReadonlyArray<RegExp> = [
  // https://name:password@host, where the password may hold / and @.
  /(:\/\/)[^\s/:@"']*:[^\s"']*(?=@)/g,
  /(:\/\/)[^\s/?#"']+(?=@)/g,
  /(hooks\.slack\.com\/(?:services|workflows|triggers)\/)[^\s"']+/g,
  /(\bbearer\s+)[^\s"']+/gi,
  /()\b(?:[sr]k[-_]|whsec_|gh[opsur]_|github_pat_|glpat-|xox[a-z]-|npm_|hf_|lin_api_|SG\.|AKIA|ASIA|AIza)[\w.-]{6,}[^\s;&|,]*/g,
  /()\beyJ[\w-]{8,}(?:\.[\w-]*){0,2}[^\s;&|,]*/g,
  // An AWS secret key, which can look like a path.
  /()(?<![\w+/=-])(?=[A-Za-z0-9+/]{0,39}[a-z])(?=[A-Za-z0-9+/]{0,39}[A-Z])(?=[A-Za-z0-9+/]{0,39}\d)[A-Za-z0-9+/]{40}(?![\w+/=-])/g,
  // Any other long run of letters and digits together.
  /()(?<![\w+-])(?=[\w+-]{0,500}\d)(?=[\w+-]{0,500}[A-Za-z])[\w+-]{32,}={0,2}/g,
];

const unquoted = (word: string) => word.replace(/\\\n/g, "").replace(/\\([\s\S])|["']/g, "$1");

function isQuotedAt(word: string, index: number) {
  let quote = "";
  for (let at = 0; at < index; at++) {
    const character = word[at]!;
    if (character === "\\" && quote !== "'") at++;
    else if (quote === "" ? character === '"' || character === "'" : character === quote)
      quote = quote === "" ? character : "";
  }
  return quote !== "";
}

/** How much of `rest`, which follows a secret's name in its word, is the value. */
function valueLength(rest: string, name: string, nameIsQuoted: boolean, isInQuotes: boolean) {
  const delimiter = /^\\*["']/.exec(rest)?.[0];
  if (delimiter !== undefined && (nameIsQuoted || isInQuotes)) {
    let end = rest.indexOf(delimiter, delimiter.length);
    while (end > 0 && rest[end - 1] === "\\") end = rest.indexOf(delimiter, end + 1);
    if (end < 0) return rest.length;
    end += delimiter.length;
    return end + /^[^\s,;&|}\\"']*/.exec(rest.slice(end))![0].length;
  }
  if (nameIsQuoted) return /^[^\s,}]*/.exec(rest)![0].length;
  // Outside quotes the value is the rest of the word. Inside, other commands or fields can follow.
  if (!isInQuotes) return rest.length;
  return (HEADER.test(name) ? /^[^\n]*/ : /^[^&;|\n]*/).exec(rest)![0].length;
}

/** One word with its secret values hidden, and the name whose value is the next word, if any. */
function hideInWord(word: string) {
  let shown = "";
  let from = 0;
  let awaits: string | null = null;
  for (const mark of word.matchAll(MARK)) {
    if (mark.index < from) continue;
    const [all, name, separator] = mark as unknown as [string, string, string];
    const at = mark.index + all.length;
    if (at === word.length) {
      awaits = name;
      break;
    }
    const isInQuotes = isQuotedAt(word, mark.index);
    shown += word.slice(from, at) + HIDDEN;
    from = at + valueLength(word.slice(at), name, /["']/.test(separator), isInQuotes);
  }
  shown += word.slice(from);
  return {
    shown: SHAPES.reduce((text, shape) => text.replace(shape, `$1${HIDDEN}`), shown),
    awaits,
  };
}

const runs = (words: ReadonlyArray<string>, programs: RegExp) =>
  words.some((word) => programs.test(word.slice(word.lastIndexOf("/") + 1)));

/** Whether `word` is a secret only because of the program and the flag before it. */
function isFlagValue(words: ReadonlyArray<string>, word: string) {
  const flag = words.at(-1) ?? "";
  if (/^(?:-u|--user|--proxy-user)$/.test(flag)) return word.includes(":");
  if (flag === "-b") return runs(words, /^curl$/);
  return flag === "-p" && (words.includes("login") || runs(words, /^sshpass$/));
}

/**
 * `text` with values that look like secrets replaced by dots, each as one whole shell word. Hiding
 * ends with the command it stands in, so the next one stays in sight; `more` says that one follows
 * a hidden value. It knows common forms only: a password piped from `echo` stays.
 */
function hideSecrets(text: string): { readonly shown: string; readonly more: boolean } {
  const pieces = [...text.replace(KEY_BLOCK, `$1${HIDDEN}`).matchAll(PIECES)];
  let shown = "";
  let more = false;
  let words: string[] = [];
  let hides: "word" | "command" | null = null;
  for (let index = 0; index < pieces.length; index++) {
    const [raw, word, end] = pieces[index]!;
    if (end !== undefined) {
      const next = pieces[index + 1]?.[1];
      if (shown.includes(HIDDEN)) more ||= pieces.slice(index + 1).some((piece) => piece[1]);
      // One word right behind `&` is more likely the rest of a value than a command.
      const isRest =
        raw === "&" &&
        next !== undefined &&
        shown.endsWith(HIDDEN) &&
        (pieces[index + 2] === undefined || pieces[index + 2]![2] !== undefined);
      if (isRest) index++;
      else shown += raw;
      words = [];
      hides = null;
      continue;
    }
    if (word === undefined) {
      shown += raw;
      continue;
    }
    const plain = unquoted(word);
    const before = words.at(-1) ?? "";
    let awaits: string | null = null;
    let part: string;
    const script = /^(["'])([\s\S]*)\1$/.exec(word);
    if (hides === "command" || (hides === "word" && !plain.startsWith("--"))) part = HIDDEN;
    else if (isFlagValue(words, plain)) part = HIDDEN;
    else if (/^-p./.test(plain) && runs(words, /^(?:mysql|mysqldump|mariadb|sshpass)$/))
      part = `-p${HIDDEN}`;
    else if (script && /^-\w*c$/.test(before) && runs(words, /^(?:ba|z|da|k|fi)?sh$/)) {
      const [, quote, body] = script as unknown as [string, string, string];
      const inner = hideSecrets(quote === '"' ? body.replace(/\\(["\\$`])/g, "$1") : body);
      part = `${quote}${inner.shown}${quote}`;
      more ||= inner.more;
    } else ({ shown: part, awaits } = hideInWord(word));
    // An open quote takes the commands after it along.
    if (part.includes(HIDDEN) && /["']/.test(word.replace(CLOSED_PARTS, "")))
      more ||= /[\n;&|]/.test(word);
    shown += part;
    if (hides !== "command") {
      const isNamed =
        NAMED_FLAG.test(plain) ||
        /^bearer$/i.test(plain) ||
        (/^[:=]$/.test(plain) && NAMED_ALONE.test(before));
      hides =
        awaits !== null && HEADER.test(awaits) ? "command" : awaits || isNamed ? "word" : null;
    }
    words.push(plain);
  }
  return { shown: shown.replace(/••••(?:[^\S\n]+••••)+/g, HIDDEN), more };
}

// Characters that hide or reorder text would make a row show something else.
const readable = (text: string) =>
  text
    .slice(0, READ_CHARS)
    .replace(/\p{Cf}+/gu, "")
    .replace(/\r\n?/g, "\n");
const oneLine = (text: string) => text.replace(/[\s\p{Cc}]+/gu, " ").trim();

const shorten = (text: string, limit: number) => {
  const characters = Array.from(text);
  return characters.length <= limit ? text : `${characters.slice(0, limit).join("").trimEnd()}…`;
};

/**
 * The start of what an approval asked for, as a list may show it. `more` says that a hidden value is
 * followed by another command, which the start may not show.
 */
export function approvalAction(prompt: string | null) {
  // Hidden before it is shortened, so a cut never leaves the start of a secret.
  const { shown, more } = hideSecrets(readable(prompt ?? ""));
  const action = shorten(oneLine(shown), ACTION_CHARS);
  return action === "" ? undefined : { action, more };
}

/** The reason without the command, or any longer part of it. */
export function approvalReason(reason: string | null, prompt: string | null) {
  const command = oneLine(readable(prompt ?? ""));
  let rest = oneLine(readable(reason ?? ""));
  if (command !== "") rest = rest.replaceAll(command, "the command");
  let text = "";
  while (rest !== "") {
    let length = SHARED_CHARS;
    if (rest.length < length || !command.includes(rest.slice(0, length))) {
      text += rest[0]!;
      rest = rest.slice(1);
      continue;
    }
    while (length < rest.length && command.includes(rest.slice(0, length + 1))) length++;
    text += "part of the command";
    rest = rest.slice(length);
  }
  const shown = shorten(oneLine(hideSecrets(text).shown), REASON_CHARS);
  return shown === "" ? undefined : shown;
}

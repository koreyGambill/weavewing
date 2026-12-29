const HIDDEN = "••••";
const ACTION_CHARS = 80;
const REASON_CHARS = 200;
/** Longer text is cut before the patterns run, so none of them can take long. */
const READ_CHARS = 4_000;
/** A reason that shares this many characters with the command repeats part of it. */
const SHARED_CHARS = 12;

const NAME =
  "(?:token|secret|passw(?:or)?d|passphrase|pwd|pass|(?:api|access|account|private)[_-]?key|[_-]key|credentials?|auth(?!or(?!iz))|cookie|session[_-]?(?:id|key)|signature)";

/** Each matches up to where a secret begins. */
const SECRET_STARTS: ReadonlyArray<RegExp> = [
  // API_TOKEN=x, "password": "x", Authorization: x, ?key=x
  new RegExp(`(?:${NAME}[\\w.-]*|(?<=^|[?&"'])(?:key|sig))(?:\\\\*["'])?\\s*[:=]\\s*(?=\\S)`, "i"),
  // --password x
  new RegExp(`(?<![\\w-])--?[\\w-]*?${NAME}[\\w-]*["']?\\s+(?!--)(?=\\S)`, "i"),
  // curl -u name:x, curl -b x, sshpass -p x, docker login -p x, mysql -px
  /(?<![\w-])(?:-u|--user|--proxy-user)[\s=]*["']?(?=[^\s"']*:)/,
  /\bcurl\b.{0,300}?\s-b\s*(?=\S)/,
  /\b(?:sshpass|login)\b.{0,300}?\s-p\s*(?=\S)/,
  /\b(?:mysql|mysqldump|mariadb)\b.{0,300}?\s-p(?=\S)/,
  // https://name:x@host
  /:\/\/(?=[^\s/@"']*:[^\s"']*@|[^\s/?#"']+@)/,
  /hooks\.slack\.com\/(?:services|workflows|triggers)\/(?=\S)/,
  /\bbearer\s+(?=\S)/i,
  /-----BEGIN [A-Z ]{0,40}KEY-----/,
  // Tokens that name themselves.
  /\b(?=(?:[sr]k[-_]|whsec_|gh[opsur]_|github_pat_|glpat-|xox[a-z]-|npm_|hf_|lin_api_|SG\.|AKIA|ASIA|AIza|eyJ)[\w.-]{6,})/,
  // An AWS secret key, which can look like a path, or any other long run of letters and digits.
  /(?<![\w+/=-])(?=[A-Za-z0-9+/]{0,39}[a-z])(?=[A-Za-z0-9+/]{0,39}[A-Z])(?=[A-Za-z0-9+/]{0,39}\d)(?=[A-Za-z0-9+/]{40}(?![\w+/=-]))/,
  /(?<![\w+-])(?=[\w+-]{0,500}\d)(?=[\w+-]{0,500}[A-Za-z])(?=[\w+-]{32})/,
];

/**
 * `text` up to where the first thing that looks like a secret begins, so nobody has to know where
 * it ends. `more` says that something may follow it, such as another command. It knows common forms
 * only: a password piped from `echo` stays.
 */
function cutAtSecret(text: string): { readonly shown: string; readonly more: boolean } {
  const starts = SECRET_STARTS.flatMap((start) => {
    const match = start.exec(text);
    return match === null ? [] : [match.index + match[0].length];
  });
  if (starts.length === 0) return { shown: text, more: false };
  const at = Math.min(...starts);
  return { shown: text.slice(0, at) + HIDDEN, more: /[\s;&|<>`(@]/.test(text.slice(at)) };
}

// Newlines and characters that hide or reorder text would make a row show something else.
const oneLine = (text: string | null) =>
  (text ?? "")
    .slice(0, READ_CHARS)
    .replace(/\p{Cf}+/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();

const shorten = (text: string, limit: number) => {
  const characters = Array.from(text);
  return characters.length <= limit ? text : `${characters.slice(0, limit).join("").trimEnd()}…`;
};

/** The start of what an approval asked for, as a list may show it, and whether more follows a secret. */
export function approvalAction(prompt: string | null) {
  const { shown, more } = cutAtSecret(oneLine(prompt));
  const action = shorten(shown, ACTION_CHARS);
  // Text shortened before the secret already says so with its own mark.
  return action === "" ? undefined : { action, more: more && action === shown };
}

/** The reason without the command or any longer part of it, and cut at a secret as well. */
export function approvalReason(reason: string | null, prompt: string | null) {
  const command = oneLine(prompt);
  let rest = oneLine(reason);
  let text = "";
  while (rest !== "") {
    let length = SHARED_CHARS;
    if (rest.length < length || !command.includes(rest.slice(0, length))) {
      text += rest[0]!;
      rest = rest.slice(1);
      continue;
    }
    while (length < rest.length && command.includes(rest.slice(0, length + 1))) length++;
    text += length === command.length ? "the command" : "part of the command";
    rest = rest.slice(length);
  }
  const { shown, more } = cutAtSecret(text);
  const line = shorten(shown, REASON_CHARS);
  return line === "" ? undefined : more && line === shown ? `${line} and more` : line;
}

const HIDDEN = "••••";
const ACTION_CHARS = 80;
const REASON_CHARS = 200;
/** Longer text is cut before the patterns run, so none of them can take long. */
const READ_CHARS = 4_000;

const SECRET_NAME =
  "(?:token|secret|passw(?:or)?d|passphrase|pwd|pass|api[_-]?key|access[_-]?key|private[_-]?key|credentials?|authorization|auth|cookie|session[_-]?(?:id|key)|signature)";
const VALUE = `(?:"(?:[^"\\\\]|\\\\.)*"?|'[^']*'?|[^\\s"',;&|]+)`;

/** Each pattern keeps what names the value in its first group and hides the rest. */
const SECRET_VALUES: ReadonlyArray<RegExp> = [
  // A key's body, to its end or the end of the text.
  /(-----BEGIN [A-Z ]{0,40}KEY-----)[\s\S]*?(?:-----END [A-Z ]{0,40}KEY-----|$)/g,
  // https://name:password@host
  /(:\/\/)[^\s/@]{1,500}(?=@)/g,
  /(\b(?:authorization|cookie|set-cookie)["']?\s*[:=]\s*)[^"'\n]+/gi,
  /(\b(?:bearer|basic)\s+)[^\s"',;]+/gi,
  // API_TOKEN=x, "password": "x", token: x
  new RegExp(`([\\w.-]{0,64}${SECRET_NAME}[\\w.-]{0,64}["']?\\s{0,8}[:=]\\s{0,8})${VALUE}`, "gi"),
  // --password x
  new RegExp(`(--?[\\w-]{0,64}${SECRET_NAME}[\\w-]{0,64}\\s+)${VALUE}`, "gi"),
  // curl -u name:password, sshpass -p x, mysql -px
  /(\s(?:-u|--user|--proxy-user)[\s=]*)["']?[^\s"':]+:[^\s"']+/g,
  new RegExp(`(\\bsshpass\\s+-p\\s*)${VALUE}`, "g"),
  /(\b(?:mysql|mysqldump|mariadb)\b[^|;&\n]{0,200}?\s-p)[^\s]+/g,
  // Tokens that name themselves.
  /()\b(?:sk-|gh[opsur]_|github_pat_|glpat-|xox[a-z]-|npm_|hf_|lin_api_|SG\.|AKIA|ASIA|AIza)[\w.-]{6,}/g,
  /()\beyJ[\w-]{8,}(?:\.[\w-]*){0,2}/g,
  // Any other long run of letters and digits together.
  /()(?<![\w+-])(?=[\w+-]{0,500}\d)(?=[\w+-]{0,500}[A-Za-z])[\w+-]{32,}={0,2}/g,
];

/**
 * `text` with values that look like secrets replaced by dots. It knows common forms only: a secret
 * written plainly, such as a password piped from `echo`, stays.
 */
const hideSecrets = (text: string) =>
  SECRET_VALUES.reduce((shown, pattern) => shown.replace(pattern, `$1${HIDDEN}`), text);

// Newlines and characters that hide or reorder text would make a row show something else.
const oneLine = (text: string) =>
  text
    .replace(/\p{Cf}+/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();

const shorten = (text: string, limit: number) => {
  const characters = Array.from(text);
  return characters.length <= limit ? text : `${characters.slice(0, limit).join("").trimEnd()}…`;
};

const line = (text: string | null, limit: number) => {
  // Hidden before it is shortened, so a cut never leaves the start of a secret.
  const shown = hideSecrets(oneLine((text ?? "").slice(0, READ_CHARS)));
  return shown === "" ? undefined : shorten(shown, limit);
};

/** The start of what an approval asked for, as a list may show it. */
export const approvalAction = (prompt: string | null) => line(prompt, ACTION_CHARS);

/** The provider's reason, without the command when it repeats it. */
export const approvalReason = (reason: string | null, prompt: string | null) =>
  line(
    reason === null || prompt === null || prompt.trim() === ""
      ? reason
      : reason.replaceAll(prompt.trim(), "the command"),
    REASON_CHARS,
  );

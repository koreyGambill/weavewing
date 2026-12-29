export const DEFAULT_TIME_LIMIT_MINUTES = 10;
const MAX_TIME_LIMIT_MINUTES = 24 * 60;
const HEADER_LINES = 20;

export interface ScriptHeader {
  readonly name: string;
  readonly about?: string;
  readonly outputFile?: string;
  readonly timeLimitMinutes: number;
}

const FIELD = /^\W*(?:rem\s+)?(weavewing|about|output|time limit)\s*:/i;
const COMMENT_ENDS = ["*/", "-->", "#>"];

/** The rest of a header line, without a pattern, because a strange file must not slow the server. */
function fieldValue(rest: string): string {
  const text = rest.trim();
  const end = COMMENT_ENDS.find((mark) => text.endsWith(mark));
  return end === undefined ? text : text.slice(0, -end.length).trim();
}

/**
 * Reads `Weavewing: <name>` and below it `About:`, `Output: <file>` and `Time limit: <minutes>`
 * from the comments at the top of a script, in any comment style. Null without the first.
 */
export function parseScriptHeader(text: string): ScriptHeader | null {
  const found = new Map<string, string>();
  for (const line of text.split(/\r?\n/, HEADER_LINES)) {
    const [start, field] = FIELD.exec(line) ?? [];
    const key = field?.toLowerCase();
    const value = fieldValue(line.slice(start?.length ?? 0));
    if (key === undefined || !value || found.has(key)) continue;
    if (key === "weavewing" || found.has("weavewing")) found.set(key, value);
  }
  const name = found.get("weavewing");
  if (name === undefined) return null;
  const about = found.get("about");
  const outputFile = found.get("output");
  const minutes = Number.parseInt(found.get("time limit") ?? "", 10);
  return {
    name: name.slice(0, 120).trim(),
    ...(about === undefined ? {} : { about: about.slice(0, 500).trim() }),
    ...(outputFile === undefined ? {} : { outputFile }),
    timeLimitMinutes:
      minutes > 0 ? Math.min(minutes, MAX_TIME_LIMIT_MINUTES) : DEFAULT_TIME_LIMIT_MINUTES,
  };
}

export type ScriptLaunch =
  | { readonly command: string; readonly args: ReadonlyArray<string> }
  | { readonly unavailable: string };

const WINDOWS_LAUNCHES: Record<string, readonly [command: string, ...args: ReadonlyArray<string>]> =
  {
    ".ps1": ["powershell.exe", "-NoProfile", "-NonInteractive", "-File"],
    ".js": ["node"],
    ".mjs": ["node"],
    ".py": ["py"],
  };

/** How to start a file, or null for one that is not a script on this platform. */
export function scriptLaunch(
  path: string,
  text: string,
  platform: NodeJS.Platform,
  gitBash: string | undefined,
): ScriptLaunch | null {
  if (platform !== "win32") {
    // Started through the interpreter it names, so a file without the executable mark runs too.
    const [first = ""] = text.split("\n", 1);
    const line = first.startsWith("#!") ? first.slice(2).trim() : "";
    if (line === "") return null;
    const space = line.search(/\s/);
    const argument = space === -1 ? "" : line.slice(space).trim();
    return {
      command: space === -1 ? line : line.slice(0, space),
      args: [...(argument ? [argument] : []), path],
    };
  }
  const extension = /\.[^.\\/]+$/.exec(path)?.[0].toLowerCase() ?? "";
  if (extension === ".cmd" || extension === ".bat") return { command: path, args: [] };
  if (extension === ".sh") {
    return gitBash === undefined
      ? { unavailable: "This script needs Git Bash, which was not found on that computer." }
      : { command: gitBash, args: [path] };
  }
  const launch = WINDOWS_LAUNCHES[extension];
  if (launch === undefined) return null;
  const [command, ...args] = launch;
  return { command, args: [...args, path] };
}

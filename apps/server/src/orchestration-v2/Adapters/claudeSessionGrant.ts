import type { PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";

const MAX_SHOWN = 300;

/**
 * Rule text can come from the command an agent wrote, so it is shown as one plain, bounded line
 * that cannot close its own quotes or hide behind characters that draw nothing.
 */
const shown = (text: string) => {
  const line = text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\s]+/gu, " ")
    .replace(/[“”„‟]/gu, '"')
    .trim();
  if (line === "") return "(invisible characters)";
  const characters = Array.from(line);
  return characters.length > MAX_SHOWN ? `${characters.slice(0, MAX_SHOWN - 1).join("")}…` : line;
};
const quoted = (text: string) => `“${shown(text)}”`;

const FILE_TOOLS: Readonly<Record<string, { readonly every: string; readonly some: string }>> = {
  Edit: { every: "every file edit", some: "editing files that match" },
  Write: { every: "every file write", some: "writing files that match" },
  Read: { every: "reading every file", some: "reading files that match" },
};

type Rule = { readonly toolName: string; readonly ruleContent?: string };

const isShell = ({ toolName }: Rule) => toolName === "Bash" || toolName === "PowerShell";
const coversEverything = ({ ruleContent }: Rule) =>
  /^\s*$|^[\s:]*\*[\s:*]*$/u.test(ruleContent ?? "");

/** Orders rules so that the widest is read first: every command, a whole tool, a pattern, one command. */
function ruleWidth(rule: Rule): number {
  if (coversEverything(rule)) return isShell(rule) ? 0 : 1;
  return isShell(rule) && !rule.ruleContent?.includes("*") ? 3 : 2;
}

/** What one of Claude's allow rules covers, to follow "Allows". */
function ruleScope(rule: Rule): string {
  const { toolName } = rule;
  const content = rule.ruleContent?.trim() ?? "";
  const everything = coversEverything(rule);
  if (isShell(rule)) {
    if (everything) return `every ${toolName === "Bash" ? "shell" : "PowerShell"} command`;
    const prefix = /^(.*?)(?::\*| \*)$/su.exec(content)?.[1];
    if (prefix !== undefined && !prefix.includes("*"))
      return `commands that start with ${quoted(prefix)}`;
    return content.includes("*")
      ? `commands that match ${quoted(content)}`
      : `the command ${quoted(content)}`;
  }
  const files = Object.hasOwn(FILE_TOOLS, toolName) ? FILE_TOOLS[toolName] : undefined;
  if (files) return everything ? files.every : `${files.some} ${quoted(content)}`;
  if (toolName === "WebFetch" && content.startsWith("domain:"))
    return `fetching pages from ${quoted(content.slice("domain:".length))}`;
  const [, server, tool] = /^mcp__(.+?)(?:__(.+))?$/su.exec(toolName) ?? [];
  const name =
    server === undefined
      ? `the ${quoted(toolName)} tool`
      : tool === undefined || tool === "*"
        ? `any tool of ${quoted(server)}`
        : `${quoted(tool)} from ${quoted(server)}`;
  return everything ? `every use of ${name}` : `uses of ${name} that match ${quoted(content)}`;
}

const MODES: Readonly<Record<string, string>> = {
  acceptEdits:
    "Claude then edits files and runs file commands such as rm and mv in its folders without asking.",
  auto: "An automatic review then decides instead of asking you.",
  bypassPermissions: "Claude then does everything without asking.",
  default: "Claude then asks as in its standard mode.",
  dontAsk: "Claude then refuses what it would have asked you about.",
  plan: "Claude then only plans and changes nothing.",
};

/**
 * Says what the permission updates sent back to Claude allow. It reads the very updates that are
 * sent, and names any it cannot describe, so the card never promises less than is granted. A mode
 * switch comes first: it reaches further than any rule, and a long list would push it out of sight.
 */
export function describeClaudeSessionGrant(updates: ReadonlyArray<PermissionUpdate>): string {
  const rules: Rule[] = [];
  const modes: string[] = [];
  const folders: string[] = [];
  let unknown = false;
  for (const update of updates) {
    if (update.type === "addRules" && update.behavior === "allow") {
      rules.push(...update.rules);
    } else if (update.type === "setMode") {
      modes.push(
        Object.hasOwn(MODES, update.mode)
          ? MODES[update.mode]!
          : `Switches Claude's permission mode to ${quoted(update.mode)}.`,
      );
    } else if (update.type === "addDirectories") {
      if (update.directories.length === 0) continue;
      folders.push(
        `Gives Claude access to ${update.directories.length === 1 ? "the folder" : "the folders"} ${update.directories.map(quoted).join(", ")}.`,
      );
    } else unknown = true;
  }
  const widestFirst = rules.toSorted((left, right) => ruleWidth(left) - ruleWidth(right));
  const scopes = [...new Set(widestFirst.map(ruleScope))];
  const sentences = [
    ...modes,
    ...(scopes.length > 0 ? [`Allows ${scopes.join("; ")}.`] : []),
    ...folders,
    ...(unknown ? ["Makes other permission changes Claude suggests."] : []),
  ];
  return sentences.join(" ") || "Allows what Claude suggests here, which it does not name.";
}

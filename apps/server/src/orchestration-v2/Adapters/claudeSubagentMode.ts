import type { HookCallback, PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { isInsideFolder } from "@weave/provider-core/server/standingApprovals";

const FILES_AND_COMMANDS = /^(Bash|Edit|Monitor|MultiEdit|NotebookEdit|PowerShell|Write)$/;
/** Commands that write nothing and run nothing else, whatever their options. */
const READING_COMMAND = /^(cat|grep|head|ls|pwd|stat|tail|wc)( |$)/;
/** No quotes, variables, globs, redirects or operators, so the words are what the shell sees. */
const PLAIN_WORDS = /^[\w@%+=:,./ -]+$/;

/** Whether a call only reads inside the thread's folder, as far as its text shows. */
function onlyReads(
  tool: string,
  call: Readonly<Record<string, unknown>>,
  cwd: string,
  folder: string,
) {
  const inside = (path: unknown) =>
    typeof path === "string" &&
    !path.split(/[\\/]/).includes("..") &&
    isInsideFolder(folder, /^([A-Za-z]:|[\\/])/.test(path) ? path : `${cwd}/${path}`);
  if (tool === "Read") return inside(call["file_path"]);
  if (tool === "Grep") return inside(call["path"] ?? ".");
  if (tool === "Glob") return inside(call["path"] ?? ".") && inside(call["pattern"]);
  const command = tool === "Bash" && typeof call["command"] === "string" ? call["command"] : "";
  return (
    inside(".") &&
    (command === "git status" ||
      // An option can hold a path too, as in `--file=/etc/hosts`.
      (READING_COMMAND.test(command) &&
        PLAIN_WORDS.test(command) &&
        command.split(/[ =]/).every(inside)))
  );
}

/**
 * Makes a subagent ask at least as much as its thread. A project's agent file can give it a looser
 * permission mode, which Claude Code then uses instead of the thread's and tells only its hooks.
 */
export function claudeSubagentModeHook(
  thread: PermissionMode,
  folder: string | null,
): HookCallback | undefined {
  if (thread === "auto" || thread === "bypassPermissions") return undefined;
  return async (hook) => {
    if (hook.hook_event_name !== "PreToolUse" || hook.agent_id === undefined) return {};
    const { permission_mode: mode, tool_name: tool, cwd } = hook;
    const looser =
      mode === "auto" ||
      mode === "bypassPermissions" ||
      // This mode lets only changes to files through.
      (mode === "acceptEdits" && mode !== thread && FILES_AND_COMMANDS.test(tool));
    const call = hook.tool_input as Readonly<Record<string, unknown>>;
    // Weavewing's own tools are allowed in the thread as well.
    if (!looser || tool.startsWith("mcp__weave__")) return {};
    if (folder !== null && onlyReads(tool, call, cwd, folder)) return {};
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        // Nobody answers in a thread that never asks.
        permissionDecision: thread === "dontAsk" ? "deny" : "ask",
        permissionDecisionReason: "This subagent's own settings ask less than its thread does.",
      },
    };
  };
}

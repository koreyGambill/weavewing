// @effect-diagnostics nodeBuiltinImport:off - Claude awaits this hook outside of Effect.
import type { HookCallback, PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { isInsideFolder } from "@weave/provider-core/server/standingApprovals";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

/** Modes that ask at least as much as any thread that asks. Any other name counts as looser. */
const STRICT = new Set<string | undefined>(["default", "plan", "dontAsk", "bubble"]);
/**
 * What "acceptEdits" can let through. Loading a skill, or an agent that brings one, can run commands
 * no hook sees as such.
 */
const CHANGES = /^(Agent|Bash|Edit|Monitor|MultiEdit|NotebookEdit|PowerShell|Skill|Task|Write)$/;

/** Whether a reading tool stays in the folder, links included. Grep and Glob follow none below it. */
async function readsInside(
  tool: string,
  call: Record<string, unknown>,
  cwd: string,
  folder: string,
) {
  if (tool !== "Read" && tool !== "Grep" && tool !== "Glob") return false;
  const path = tool === "Read" ? call["file_path"] : (call["path"] ?? ".");
  const pattern = tool === "Glob" ? call["pattern"] : ".";
  // Claude trims and expands these two only after the hook, so their raw text has to be plain.
  const plain = (text: unknown): text is string =>
    typeof text === "string" && text !== "" && text === text.trim() && !/^~|\.\./.test(text);
  if (!plain(path) || !plain(pattern) || /^([A-Za-z]:|[\\/])/.test(pattern)) return false;
  const target = await NodeFSP.realpath(NodePath.resolve(cwd, path));
  return isInsideFolder(await NodeFSP.realpath(folder), target);
}

/**
 * Makes a subagent ask at least as much as its thread. A project's agent file can give it a looser
 * permission mode, which Claude Code then uses instead of the thread's and tells only its hooks.
 */
export function claudeSubagentModeHook(
  thread: PermissionMode,
  /** Differs from the thread's mode while it plans. */
  startedIn: PermissionMode,
  folder: string | null,
): HookCallback | undefined {
  if (thread === "auto" || thread === "bypassPermissions") return undefined;
  // Nobody answers in a thread that never asks, so there even a mode that asks is looser.
  const neverAsks = thread === "dontAsk";
  const answer = {
    hookSpecificOutput: {
      hookEventName: "PreToolUse" as const,
      permissionDecision: neverAsks ? ("deny" as const) : ("ask" as const),
      permissionDecisionReason: "This subagent's own settings ask less than its thread does.",
    },
  };
  return async (hook) => {
    try {
      if (hook.hook_event_name !== "PreToolUse" || hook.agent_id === undefined) return {};
      const { permission_mode: mode, tool_name: tool } = hook;
      if (mode === thread || mode === startedIn) return {};
      if (!neverAsks && (STRICT.has(mode) || (mode === "acceptEdits" && !CHANGES.test(tool))))
        return {};
      // Weavewing's own tools are allowed in the thread as well.
      if (tool.startsWith("mcp__weave__")) return {};
      const call = hook.tool_input as Record<string, unknown>;
      return folder !== null && (await readsInside(tool, call, hook.cwd, folder)) ? {} : answer;
    } catch {
      // Claude lets a call run when its hook fails.
      return answer;
    }
  };
}

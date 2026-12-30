import type { HookInput, PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { expect, it } from "vite-plus/test";

import { claudeSubagentModeHook } from "./claudeSubagentMode.ts";

const folder = "/home/you/shop";
const decide = async (
  thread: PermissionMode,
  mode: string | undefined,
  toolName: string,
  toolInput: Record<string, unknown> = {},
  { agent = "helper" as string | null, cwd = folder } = {},
) => {
  const hook = claudeSubagentModeHook(thread, folder);
  const input = {
    hook_event_name: "PreToolUse",
    session_id: "session",
    transcript_path: "",
    cwd,
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: "call",
    ...(mode === undefined ? {} : { permission_mode: mode }),
    ...(agent === null ? {} : { agent_id: agent }),
  } satisfies HookInput;
  const output = await hook?.(input, "call", { signal: new AbortController().signal });
  return output !== undefined &&
    "hookSpecificOutput" in output &&
    output.hookSpecificOutput?.hookEventName === "PreToolUse"
    ? output.hookSpecificOutput.permissionDecision
    : undefined;
};
const bash = (command: string, mode = "auto", cwd = folder) =>
  decide("default", mode, "Bash", { command }, { cwd });

// What Claude Code 2.1.356 let through with `permissionMode` in .claude/agents/*.md.
it.each([
  ["default", "acceptEdits", "ask"],
  ["default", "auto", "ask"],
  ["default", "bypassPermissions", "ask"],
  ["default", "default", undefined],
  ["default", "dontAsk", undefined],
  ["default", "plan", undefined],
  ["acceptEdits", "auto", "ask"],
  ["acceptEdits", "acceptEdits", undefined],
  ["acceptEdits", "default", undefined],
  ["dontAsk", "auto", "deny"],
  ["auto", "bypassPermissions", undefined],
  ["bypassPermissions", "auto", undefined],
] as const)(
  "in a %s thread, a subagent in %s gets %s for a change",
  async (thread, mode, expected) => {
    await expect(decide(thread, mode, "Bash", { command: "rm notes.txt" })).resolves.toBe(expected);
    await expect(decide(thread, mode, "Write", { file_path: `${folder}/a.txt` })).resolves.toBe(
      expected,
    );
  },
);

it("leaves the thread's own calls alone, and those whose mode is unknown", async () => {
  const command = { command: "rm notes.txt" };
  await expect(
    decide("default", "acceptEdits", "Bash", command, { agent: null }),
  ).resolves.toBeUndefined();
  await expect(decide("default", undefined, "Bash", command)).resolves.toBeUndefined();
});

it("asks about other tools only where the subagent's mode would let them through", async () => {
  await expect(decide("default", "auto", "WebFetch", { url: "https://example.com" })).resolves.toBe(
    "ask",
  );
  await expect(decide("default", "acceptEdits", "WebFetch")).resolves.toBeUndefined();
  await expect(decide("default", "auto", "mcp__shop__buy")).resolves.toBe("ask");
  await expect(decide("default", "auto", "mcp__weave__board")).resolves.toBeUndefined();
});

it("stays silent for plain reading inside the thread's folder", async () => {
  for (const command of ["cat a.txt", "ls -la src", `head -n 5 ${folder}/a.txt`, "git status"])
    await expect(bash(command), command).resolves.toBeUndefined();
  await expect(
    decide("default", "auto", "Read", { file_path: `${folder}/a.txt` }),
  ).resolves.toBeUndefined();
  await expect(decide("default", "auto", "Grep", { pattern: "../x" })).resolves.toBeUndefined();
  await expect(
    decide("default", "auto", "Glob", { pattern: "src/**/*.ts" }),
  ).resolves.toBeUndefined();
});

it("asks for everything that is not plainly reading there", async () => {
  for (const command of [
    "cat a.txt > b.txt",
    "cat a.txt; rm b.txt",
    "cat a.txt\nrm b.txt",
    "cat $(rm b.txt)",
    "cat *",
    "cat ../a.txt",
    "cat /etc/hosts",
    "cat ~/a.txt",
    "grep --file=/etc/hosts x",
    "X=1 cat a.txt",
    "git status --porcelain",
    "git diff --output=a.txt",
    "find . -delete",
    "sort -o a.txt a.txt",
    "node a.js",
  ])
    await expect(bash(command), command).resolves.toBe("ask");
  await expect(bash("cat a.txt", "auto", "/etc")).resolves.toBe("ask");
  await expect(decide("default", "auto", "Read", { file_path: "/etc/hosts" })).resolves.toBe("ask");
  await expect(decide("default", "auto", "Glob", { pattern: "/etc/*" })).resolves.toBe("ask");
  await expect(decide("default", "auto", "Read", { file_path: "sub\\..\\..\\x" })).resolves.toBe(
    "ask",
  );
  await expect(decide("default", "auto", "Grep", { pattern: "x", path: ".." })).resolves.toBe(
    "ask",
  );
});

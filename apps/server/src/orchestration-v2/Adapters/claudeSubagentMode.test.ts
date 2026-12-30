// @effect-diagnostics nodeBuiltinImport:off - the hook compares real paths, so it needs real links.
import type { HookInput, PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { claudeSubagentModeHook } from "./claudeSubagentMode.ts";

let base = "";
let folder = "";
beforeAll(async () => {
  base = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "weave-subagent-mode-"));
  folder = NodePath.join(base, "shop");
  await NodeFSP.mkdir(NodePath.join(folder, "src"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(base, "secret"));
  await NodeFSP.writeFile(NodePath.join(base, "secret", "key.txt"), "key");
  await NodeFSP.writeFile(NodePath.join(folder, "notes.txt"), "notes");
  await NodeFSP.symlink(NodePath.join(base, "secret"), NodePath.join(folder, "linked"));
  await NodeFSP.symlink(
    NodePath.join(base, "secret", "key.txt"),
    NodePath.join(folder, "linked.txt"),
  );
  await NodeFSP.symlink(folder, NodePath.join(base, "shop-link"));
});
afterAll(() => NodeFSP.rm(base, { recursive: true, force: true }));

const decide = async (
  thread: PermissionMode,
  mode: string | undefined,
  toolName: string,
  toolInput: unknown = {},
  options: { agent?: null; cwd?: string; startedIn?: PermissionMode; folder?: string } = {},
) => {
  const hook = claudeSubagentModeHook(
    thread,
    options.startedIn ?? thread,
    options.folder ?? folder,
  );
  const input = {
    hook_event_name: "PreToolUse",
    session_id: "session",
    transcript_path: "",
    cwd: options.cwd ?? folder,
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: "call",
    ...(mode === undefined ? {} : { permission_mode: mode }),
    ...(options.agent === null ? {} : { agent_id: "helper" }),
  } satisfies HookInput;
  const output = await hook?.(input, "call", { signal: new AbortController().signal });
  return output !== undefined &&
    "hookSpecificOutput" in output &&
    output.hookSpecificOutput?.hookEventName === "PreToolUse"
    ? output.hookSpecificOutput.permissionDecision
    : undefined;
};

// What Claude Code 2.1.356 let through with `permissionMode` in .claude/agents/*.md.
it.each([
  ["default", "acceptEdits", "ask"],
  ["default", "auto", "ask"],
  ["default", "bypassPermissions", "ask"],
  ["default", "inventedLater", "ask"],
  ["default", undefined, "ask"],
  ["default", "default", undefined],
  ["default", "dontAsk", undefined],
  ["default", "plan", undefined],
  ["default", "bubble", undefined],
  ["acceptEdits", "auto", "ask"],
  ["acceptEdits", "acceptEdits", undefined],
  ["acceptEdits", "default", undefined],
  ["dontAsk", "auto", "deny"],
  // Claude would ask Weavewing, which answers yes where nobody is asked.
  ["dontAsk", "default", "deny"],
  ["dontAsk", "dontAsk", undefined],
  ["auto", "bypassPermissions", undefined],
  ["bypassPermissions", "auto", undefined],
] as const)(
  "in a %s thread, a subagent in %s gets %s for a change",
  async (thread, mode, expected) => {
    expect(await decide(thread, mode, "Bash", { command: "rm notes.txt" })).toBe(expected);
    expect(await decide(thread, mode, "Write", { file_path: "notes.txt" })).toBe(expected);
  },
);

it("leaves the thread's own calls alone, and a subagent that plans with it", async () => {
  const command = { command: "rm notes.txt" };
  expect(await decide("default", "acceptEdits", "Bash", command, { agent: null })).toBeUndefined();
  expect(await decide("dontAsk", "plan", "Bash", command, { startedIn: "plan" })).toBeUndefined();
});

it("leaves a subagent alone that keeps the thread's own mode while the thread plans", async () => {
  const change = [{ file_path: "notes.txt" }, { startedIn: "plan" }] as const;
  expect(await decide("acceptEdits", "acceptEdits", "Write", ...change)).toBeUndefined();
  expect(await decide("acceptEdits", "auto", "Write", ...change)).toBe("ask");
});

it("asks about other tools only where the subagent's mode can let them through", async () => {
  expect(await decide("default", "auto", "WebFetch", { url: "https://example.com" })).toBe("ask");
  expect(await decide("default", "acceptEdits", "WebFetch")).toBeUndefined();
  expect(await decide("dontAsk", "acceptEdits", "WebFetch")).toBe("deny");
  expect(await decide("default", "auto", "mcp__shop__buy")).toBe("ask");
  expect(await decide("default", "auto", "mcp__weave__board")).toBeUndefined();
  // Its commands ran as the skill loaded, and no hook saw them as commands.
  expect(await decide("default", "acceptEdits", "Skill", { skill: "peek" })).toBe("ask");
  // An agent can bring such a skill along.
  for (const tool of ["Agent", "Task"])
    expect(await decide("default", "acceptEdits", tool), tool).toBe("ask");
});

it("stays silent only for reading tools inside the thread's folder", async () => {
  for (const [tool, input] of [
    ["Read", { file_path: `${folder}/notes.txt` }],
    ["Read", { file_path: "notes.txt" }],
    ["Grep", { pattern: "../x" }],
    ["Grep", { pattern: "x", path: "src" }],
    ["Glob", { pattern: "src/**/*.ts" }],
  ] as const) {
    expect(await decide("default", "auto", tool, input), tool).toBeUndefined();
    const throughLink = { folder: NodePath.join(base, "shop-link") };
    expect(await decide("default", "auto", tool, input, throughLink), tool).toBeUndefined();
  }
  for (const command of ["cat notes.txt", "ls", "git status"])
    expect(await decide("default", "auto", "Bash", { command }), command).toBe("ask");
});

it("asks where a reading tool leaves the folder, or may", async () => {
  for (const [tool, input] of [
    ["Read", { file_path: "/etc/hosts" }],
    ["Read", { file_path: "../secret/key.txt" }],
    ["Read", { file_path: "linked.txt" }],
    ["Read", { file_path: "linked/key.txt" }],
    ["Read", { file_path: "missing.txt" }],
    ["Read", {}],
    ["Grep", { pattern: "x", path: "linked" }],
    ["Grep", { pattern: "x", path: "~/.ssh" }],
    ["Grep", { pattern: "x", path: " /etc" }],
    ["Grep", { pattern: "x", path: "src " }],
    ["Glob", { pattern: "*", path: "~" }],
    ["Glob", { pattern: "/etc/*" }],
    ["Glob", { pattern: "~/*" }],
    ["Glob", { pattern: " /etc/*" }],
    ["Glob", { pattern: "../*" }],
  ] as const)
    expect(await decide("default", "auto", tool, input), JSON.stringify(input)).toBe("ask");
  expect(await decide("default", "auto", "Grep", { pattern: "x" }, { cwd: base })).toBe("ask");
});

it("answers instead of letting the call run when it fails", async () => {
  expect(await decide("default", "auto", "Read", null)).toBe("ask");
  expect(await decide("dontAsk", "auto", "Read", null)).toBe("deny");
});

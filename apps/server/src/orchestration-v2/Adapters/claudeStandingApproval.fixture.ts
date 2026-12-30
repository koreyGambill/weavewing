/** What Claude Code 2.1.356 sent for each Bash call: its PreToolUse hook, then its permission request. */
export const CLAUDE_FOLDER_RECORDING: ReadonlyArray<{
  readonly hook?: string;
  readonly tool?: string;
  readonly canUseTool?: string;
  readonly id: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly cwd?: string;
  readonly agent_id?: string;
  readonly agentID?: string;
  readonly reason?: string;
  readonly blockedPath?: string;
}> = [
  {
    hook: "PreToolUse",
    tool: "Bash",
    id: "call-1",
    input: {
      command: "mkdir -p sub",
      description: "Create sub directory",
    },
    cwd: "/home/you/shop",
  },
  {
    canUseTool: "Bash",
    id: "call-1",
    input: {
      command: "mkdir -p sub",
      description: "Create sub directory",
    },
    blockedPath: "/home/you/shop/sub",
  },
  {
    hook: "PreToolUse",
    tool: "Bash",
    id: "call-2",
    input: {
      command: "cd sub",
      description: "Change to sub directory",
    },
    cwd: "/home/you/shop",
  },
  {
    hook: "PreToolUse",
    tool: "Bash",
    id: "call-3",
    input: {
      command: "touch a.txt",
      description: "Create a.txt",
    },
    cwd: "/home/you/shop/sub",
  },
  {
    canUseTool: "Bash",
    id: "call-3",
    input: {
      command: "touch a.txt",
      description: "Create a.txt",
    },
    blockedPath: "/home/you/shop/sub/a.txt",
  },
  {
    hook: "PreToolUse",
    tool: "Bash",
    id: "call-4",
    input: {
      command: "cd sub2 2>/dev/null; touch b.txt",
      description: "Try cd to sub2, then touch b.txt",
    },
    cwd: "/home/you/shop/sub",
  },
  {
    canUseTool: "Bash",
    id: "call-4",
    input: {
      command: "cd sub2 2>/dev/null; touch b.txt",
      description: "Try cd to sub2, then touch b.txt",
    },
    reason:
      "This command changes folder, so what it may create, change or delete can't be checked before it runs",
  },
  {
    hook: "PreToolUse",
    tool: "Bash",
    id: "call-5",
    input: {
      command: "FOO=1 touch c.txt",
      description: "Set FOO=1 and create c.txt",
    },
    cwd: "/home/you/shop/sub",
  },
  {
    canUseTool: "Bash",
    id: "call-5",
    input: {
      command: "FOO=1 touch c.txt",
      description: "Set FOO=1 and create c.txt",
    },
    blockedPath: "/home/you/shop/sub/c.txt",
  },
  {
    hook: "PreToolUse",
    tool: "Bash",
    id: "call-6",
    input: {
      command: "(cd .. && touch d.txt)",
      description: "In subshell, cd up one level and create d.txt",
    },
    cwd: "/home/you/shop/sub",
  },
  {
    canUseTool: "Bash",
    id: "call-6",
    input: {
      command: "(cd .. && touch d.txt)",
      description: "In subshell, cd up one level and create d.txt",
    },
    reason: "A group of commands in parentheses or braces can't be checked before it runs",
  },
  {
    hook: "PreToolUse",
    tool: "Bash",
    id: "call-7",
    input: {
      command: "touch e.txt",
      description: "Create e.txt",
    },
    cwd: "/home/you/shop/sub",
  },
  {
    canUseTool: "Bash",
    id: "call-7",
    input: {
      command: "touch e.txt",
      description: "Create e.txt",
    },
    blockedPath: "/home/you/shop/sub/e.txt",
  },
  {
    hook: "PreToolUse",
    tool: "Bash",
    id: "call-8",
    input: {
      command: "touch from-helper.txt",
      description: "Create a file named from-helper.txt",
    },
    cwd: "/home/you/shop",
    agent_id: "a0d412a2fefdd61bd",
  },
  {
    canUseTool: "Bash",
    id: "call-8",
    input: {
      command: "touch from-helper.txt",
      description: "Create a file named from-helper.txt",
    },
    agentID: "a0d412a2fefdd61bd",
    blockedPath: "/home/you/shop/from-helper.txt",
  },
  {
    hook: "PreToolUse",
    tool: "Bash",
    id: "call-9",
    input: {
      command: "touch from-lead.txt",
      description: "Create file from-lead.txt",
    },
    cwd: "/home/you/shop",
  },
  {
    canUseTool: "Bash",
    id: "call-9",
    input: {
      command: "touch from-lead.txt",
      description: "Create file from-lead.txt",
    },
    blockedPath: "/home/you/shop/from-lead.txt",
  },
];

import { expect, it } from "vite-plus/test";

import { CLAUDE_FOLDER_RECORDING } from "./claudeStandingApproval.fixture.ts";
import { claudeStandingApproval } from "./claudeStandingApproval.ts";

const threadFolder = "/home/you/shop";
const version = "2.1.356";
const bash = (
  command: string,
  ask: Parameters<typeof claudeStandingApproval>[0]["ask"] = {},
  folder: string | undefined = threadFolder,
  extra: Record<string, unknown> = {},
) =>
  claudeStandingApproval({
    toolName: "Bash",
    toolInput: { command, description: "Runs it", ...extra },
    ask,
    threadFolder,
    folder,
    version,
  });
const labels = (result: ReturnType<typeof bash>) => [
  ...(result.repeat ? [result.repeat.label] : []),
  ...result.options.map(({ label }) => label),
];

it("knows the folder a recorded command runs in, also after a cd", () => {
  const folders = new Map(
    CLAUDE_FOLDER_RECORDING.flatMap(({ hook, id, cwd }) => (hook && cwd ? [[id, cwd]] : [])),
  );
  const asked = CLAUDE_FOLDER_RECORDING.filter(({ canUseTool }) => canUseTool === "Bash");
  const offers = asked.map(({ id, input, reason, blockedPath }) => {
    const { action } = claudeStandingApproval({
      toolName: "Bash",
      toolInput: input,
      ask: {
        ...(reason === undefined ? {} : { decisionReason: reason }),
        ...(blockedPath === undefined ? {} : { blockedPath }),
      },
      threadFolder,
      folder: folders.get(id),
      version,
    });
    const [folder] = action.exact === undefined ? [] : JSON.parse(action.exact);
    return [input.command, folder];
  });
  expect(offers).toEqual([
    ["mkdir -p sub", threadFolder],
    ["touch a.txt", `${threadFolder}/sub`],
    ["cd sub2 2>/dev/null; touch b.txt", undefined],
    ["FOO=1 touch c.txt", `${threadFolder}/sub`],
    ["(cd .. && touch d.txt)", undefined],
    ["touch e.txt", `${threadFolder}/sub`],
    ["touch from-helper.txt", threadFolder],
    ["touch from-lead.txt", threadFolder],
  ]);
});

it("names the helper that asks, in the hook and in the request alike", () => {
  const helper = CLAUDE_FOLDER_RECORDING.filter(({ input }) =>
    String(input.command).includes("from-helper"),
  );
  expect(helper.map(({ agent_id, agentID }) => agent_id ?? agentID)).toEqual([
    helper[0]?.agent_id,
    helper[0]?.agent_id,
  ]);
  expect(helper[0]?.agent_id).toBeDefined();
});

it("offers an ordinary command again and all commands, and says what they can cover", () => {
  const result = bash("npm test");
  expect(labels(result)).toEqual([
    "Always allow this command",
    "Approve once",
    "Decline",
    "Allow all commands",
    "Cancel",
  ]);
  expect(result.action.kind).toBe("command");
  const all = result.options.find(({ decision }) => decision === "acceptForSession");
  expect(all?.lasts).toContain("cover a command your own rules ask about");
  expect(result.repeat?.allows).toBe("Only `npm test` in this folder.");
  expect(bash("npm test\u202e").repeat?.allows).toBe("Only this exact text in this folder.");
});

it("offers all commands for PowerShell too", () => {
  const { action, options } = claudeStandingApproval({
    toolName: "PowerShell",
    toolInput: { command: "npm test" },
    ask: { decisionReason: "This command requires approval", decisionReasonType: "other" },
    threadFolder,
    folder: threadFolder,
    version,
  });
  expect(action.kind).toBe("command");
  expect(options.map(({ label }) => label)).toContain("Allow all commands");
});

it("keeps what Claude stops for a reason of its own out of all commands", () => {
  const kind = (decisionReason: string) =>
    bash("npm test", { decisionReason, decisionReasonType: "other" }).action.kind;
  expect(kind("This command requires approval")).toBe("command");
  for (const reason of [
    "A variable in this command can't be checked before it runs",
    "'eval' can run other commands, which can't be checked before it runs",
    "This command requires approval: it can't be checked before it runs",
  ])
    expect(kind(reason)).toBeUndefined();
});

it("tells commands apart by every flag but the agent's own description", () => {
  const plain = bash("npm test").action.exact;
  expect(bash("npm test", {}, threadFolder, { description: "Other words" }).action.exact).toBe(
    plain,
  );
  for (const extra of [
    { dangerouslyDisableSandbox: true },
    { run_in_background: true },
    { timeout: 1 },
  ])
    expect(bash("npm test", {}, threadFolder, extra).action.exact).not.toBe(plain);
});

it("offers no standing choice for a path outside the thread", () => {
  for (const blockedPath of ["/etc/hosts", "/home/you/shop2/a", "/home/you"])
    expect(bash("touch it", { blockedPath }).action).toEqual({});
  expect(bash("touch it", { blockedPath: "/home/you/shop/a" }).action.exact).toBeDefined();
});

it("offers nothing standing against the user's own ask rule, a wider rule or an ask needing care", () => {
  const rule = { source: "userSettings", rule: { toolName: "Bash" } } as never;
  for (const ask of [
    { matchedAskRule: rule },
    { suppressAlwaysAllowRule: true },
    { defaultToNo: true },
  ]) {
    const result = bash("npm test", ask);
    expect(result.action).toEqual({});
    expect(labels(result)).toEqual(["Approve once", "Decline", "Cancel"]);
  }
});

// What Claude Code 2.1.356 sent with `ask: ["Bash(git push:*)", "Edit(ruled/**)"]` in its settings.
it("allows nothing standing where one of the user's ask rules is, or may be, the reason", () => {
  for (const [toolName, toolInput, decisionReasonType] of [
    ["Bash", { command: "git push" }, "rule"],
    ["Bash", { command: "echo first && git push" }, "rule"],
    ["Bash", { command: "git push | cat" }, "subcommandResults"],
    ["Write", { file_path: `${threadFolder}/ruled/a.txt` }, "rule"],
    ["WebFetch", { url: "https://example.com" }, "rule"],
  ] as const) {
    const result = claudeStandingApproval({
      toolName,
      toolInput,
      ask: { decisionReasonType },
      threadFolder,
      folder: threadFolder,
      version,
    });
    expect(result.action).toEqual({});
    expect(labels(result)).toEqual(["Approve once", "Decline", "Cancel"]);
  }
});

it("offers something standing only for the types Claude sends with ordinary requests", () => {
  const offers = (decisionReasonType?: string) => [
    bash("npm test", { decisionReasonType }).action.exact !== undefined,
    claudeStandingApproval({
      toolName: "Edit",
      toolInput: {},
      ask: { decisionReasonType },
      threadFolder,
      folder: undefined,
      version,
    }).action.kind !== undefined,
  ];
  expect(offers()).toEqual([true, true]);
  expect(offers("other")).toEqual([true, true]);
  expect(offers("inventedLater")).toEqual([false, false]);
});

// Recorded with 2.1.80, 2.1.100 and 2.1.110: an ask rule's request comes without a type or reason.
it("offers nothing standing without a type from a Claude that may never send one", () => {
  const edit = (from: string | undefined, decisionReasonType?: string) =>
    claudeStandingApproval({
      toolName: "Edit",
      toolInput: {},
      ask: { decisionReasonType },
      threadFolder,
      folder: undefined,
      version: from,
    });
  for (const from of ["2.1.110", "2.1.149", "unreadable", undefined]) {
    expect(edit(from).action).toEqual({});
    expect(labels(edit(from))).toEqual(["Approve once", "Decline", "Cancel"]);
  }
  expect(edit("2.1.150").action.kind).toBe("file-change");
});

it("offers nothing standing for a stop that Claude sends as an ordinary type", () => {
  for (const ask of [
    { decisionReasonCode: "org_ask_ceiling" },
    { decisionReason: "A permission rule denies a command in this shell -c script" },
  ])
    for (const decisionReasonType of ["other", undefined]) {
      const result = bash("npm test", { decisionReasonType, ...ask });
      expect(result.action).toEqual({});
      expect(labels(result)).toEqual(["Approve once", "Decline", "Cancel"]);
    }
});

it("offers nothing standing for a command that the Monitor tool runs", () => {
  const result = claudeStandingApproval({
    toolName: "Monitor",
    toolInput: { command: "tail -f build.log > seen.txt", description: "Follows it" },
    ask: {},
    threadFolder,
    folder: undefined,
    version,
  });
  expect(result.action).toEqual({});
  expect(labels(result)).toEqual(["Approve once", "Decline", "Cancel"]);
});

it("leaves this command out where the folder is unknown, changes or lies elsewhere", () => {
  expect(bash("npm test", {}, "/tmp").repeat).toBeUndefined();
  expect(
    claudeStandingApproval({
      toolName: "Bash",
      toolInput: { command: "npm test" },
      ask: {},
      threadFolder,
      folder: undefined,
      version,
    }).repeat,
  ).toBeUndefined();
  for (const command of ["cd api && npm test", "pushd api; npm test", "(chdir x)"])
    expect(bash(command).repeat).toBeUndefined();
});

it("offers files and other tools only as a kind", () => {
  const tool = (toolName: string) =>
    claudeStandingApproval({
      toolName,
      toolInput: {},
      ask: {},
      threadFolder,
      folder: undefined,
      version,
    });
  expect(tool("Edit").action).toEqual({ kind: "file-change" });
  expect(tool("Write").action).toEqual({ kind: "file-change" });
  expect(tool("mcp__shop__buy").action).toEqual({ kind: "tool:mcp__shop__buy" });
  expect(tool("mcp__shop__buy").repeat).toBeUndefined();
});

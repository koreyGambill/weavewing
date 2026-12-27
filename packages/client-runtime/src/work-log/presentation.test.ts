import { describe, expect, it } from "vite-plus/test";

import {
  ProviderDriverKind,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";

import {
  compactionCommandOutcome,
  contextCompactionExplanation,
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  workEntryIconPresentation,
  toolGroupIconPresentation,
  toolItemForDisplay,
  type WorkLogPresentationEntry,
  workEntryIndicatesToolFailure,
  workEntryDisplayIndicatesToolFailure,
} from "./presentation.js";

function commandItem(
  fields: Partial<Extract<OrchestrationV2TurnItem, { type: "command_execution" }>> = {},
): Extract<OrchestrationV2TurnItem, { type: "command_execution" }> {
  return {
    id: TurnItemId.make("command"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-09-08T00:00:00.000Z"),
    type: "command_execution",
    input: 'rg "command not found"',
    ...fields,
  };
}

describe("workEntryIndicatesToolFailure", () => {
  const base = {
    id: "w1",
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Read",
  };

  it.each([
    [{ exitCode: 2 }, true],
    [{ output: "sh: missing-command: command not found" }, true],
    [{ output: `${"x".repeat(32_768)} command not found` }, false],
  ] as const)(
    "preserves command failure state after removing displayed output: %j",
    (fields, failed) => {
      const structuredPayload = commandItem(fields);
      const entry: WorkLogPresentationEntry = {
        ...base,
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "completed",
        structuredPayload,
      };
      expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(failed);
      expect(JSON.stringify(toolItemForDisplay(structuredPayload))).not.toContain('"output":');
    },
  );

  it.each([
    "logs/app.log:12: Error: ENOENT: no such file or directory",
    "fixtures/ci.txt:3: Process exited with exit code 2",
  ])("trusts a zero exit code over failure text in the output and command: %s", (output) => {
    const entry: WorkLogPresentationEntry = {
      ...base,
      tone: "tool",
      itemType: "command_execution",
      toolLifecycleStatus: "completed",
      command: 'rg -n "ENOENT|exit code" logs fixtures',
      structuredPayload: commandItem({ output, exitCode: 0, outputIndicatesFailure: true }),
    };
    expect(workEntryIndicatesToolFailure(entry)).toBe(false);
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);
  });

  it("ignores failure phrases in reasoning text", () => {
    const entry: WorkLogPresentationEntry = {
      ...base,
      label: "Thinking",
      tone: "thinking",
      itemType: "reasoning",
      toolLifecycleStatus: "completed",
      detail: "That exit code 2 is just from listing the deleted directory, which is expected.",
    };
    expect(workEntryIndicatesToolFailure(entry)).toBe(false);
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);
  });

  it("does not treat error text in a command as rendered failure", () => {
    const entry = {
      ...base,
      label: "Ran command",
      tone: "tool",
      toolLifecycleStatus: "completed",
      command: 'rg "file not found"',
      detail: "Found 3 matches",
    } satisfies WorkLogPresentationEntry;

    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);

    expect(workEntryIndicatesToolFailure(entry)).toBe(true);
    expect(workEntryDisplayIndicatesToolFailure({ ...entry, detail: "File not found" })).toBe(true);
  });
});

describe("resolveWorkEntryToolPresentation", () => {
  it("shows returned MCP errors as failures even in the live activity row", () => {
    const entry: WorkLogPresentationEntry = {
      id: "clone",
      createdAt: "2026-09-19T00:00:00.000Z",
      tone: "tool",
      label: "Weave.weave_project_clone",
      toolLifecycleStatus: "inProgress",
      itemType: "dynamic_tool",
      toolData: { output: { isError: true } },
    };
    expect(resolveWorkEntryToolPresentation(entry)?.displayName).toBe(
      "Failed to clone a repository",
    );
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(true);
    const childFailure = {
      ...entry,
      label: "Weave.task_status",
      toolLifecycleStatus: "completed" as const,
      toolData: { output: { taskId: "child", status: "failed", summary: "command not found" } },
    };
    expect(workEntryDisplayIndicatesToolFailure(childFailure)).toBe(false);
  });
  it.each([
    "mcp__weave__preview_click",
    "Weave.preview_click",
    // Names from before the Weave rename, which stored activity still carries.
    "mcp__t3-code__preview_click",
    "mcp__t3_code__preview_click",
    "T3-code.preview_click",
    "weave · preview_click completed",
    "weave/preview_click",
    "preview_click",
  ])("recognizes browser tool names across providers: %s", (label) => {
    expect(resolveWorkEntryToolPresentation({ label })).toEqual({
      displayName: "Clicking in the preview browser",
      icon: "browser",
    });
  });

  it("uses structured MCP identity when the provider supplies a custom title", () => {
    expect(
      resolveWorkEntryToolPresentation({
        label: "Tool call complete",
        toolTitle: "Inspect the current page",
        toolData: { server: "weave", tool: "preview_snapshot", result: { title: "Example" } },
      }),
    ).toEqual({ displayName: "Taking a snapshot of the preview page", icon: "browser" });
  });

  it("uses the summary's state only when the provider omitted a lifecycle status", () => {
    const entry = { label: "Weave.preview_click" };
    expect(resolveWorkEntryToolPresentation(entry, "inProgress")?.displayName).toBe(
      "Clicking in the preview browser",
    );
    expect(resolveWorkEntryToolPresentation(entry, "completed")?.displayName).toBe(
      "Clicked in the preview browser",
    );
    expect(
      resolveWorkEntryToolPresentation({ ...entry, toolLifecycleStatus: "completed" }, "inProgress")
        ?.displayName,
    ).toBe("Clicked in the preview browser");
    expect(
      resolveWorkEntryToolPresentation({ ...entry, toolLifecycleStatus: "failed" }, "completed")
        ?.displayName,
    ).toBe("Failed to click in the preview browser");
  });

  it.each([
    ["https://github.com/acme/web/pull/7", "PR #7"],
    ["https://gitlab.com/acme/web/-/merge_requests/7", "MR #7"],
  ])("names a linked change request with its host's term (%s)", (url, target) => {
    expect(
      resolveWorkEntryToolPresentation({
        label: "Weave.link_pull_request",
        toolLifecycleStatus: "completed",
        toolData: { arguments: { url } },
      })?.displayName,
    ).toMatch(new RegExp(` ${target}$`));
  });

  it("does not brand unknown tools or another server's matching tool name", () => {
    for (const label of [
      "mcp__github__preview_click",
      "weave.unknown_tool",
      "weave.toString",
      "Search files",
    ]) {
      expect(resolveWorkEntryToolPresentation({ label })).toBeNull();
    }
    expect(
      resolveWorkEntryToolPresentation({
        label: "preview_click",
        toolData: { server: "another-server", tool: "preview_click" },
      }),
    ).toBeNull();
  });
});

describe("work row icon presentation", () => {
  const base: WorkLogPresentationEntry = {
    id: "work",
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Work",
    tone: "tool",
  };

  it.each([
    [{ itemType: "command_execution", command: "ls" }, "terminal", "Ran command"],
    [{ requestKind: "file-read" }, "eye", "Read file"],
    [{ itemType: "file_search" }, "search", "Searched code"],
    [{ itemType: "web_search" }, "globe", "Searched web"],
    [{ itemType: "subagent" }, "bot", "Subagent"],
    [{ itemType: "fork", tone: "info" }, "zap", "Forked thread"],
    [{ itemType: "system_notice" }, "warning", "Warning"],
    [{ itemType: "run_interrupt_request" }, "stop", "Stop request"],
    [{ itemType: "run_interrupt_result" }, "stop", "Stopped"],
    [{ itemType: "error" }, "circle-alert", "Error"],
    [{ itemType: "approval_request", requestKind: "permission" }, "lock", "Approval request"],
    [{ itemType: "secret_request" }, "lock", "Secret request"],
    [{ itemType: "reasoning", tone: "thinking" }, "brain", "Thinking"],
    [{ itemType: "todo_list" }, "list-todo", "To-do list"],
    [{ itemType: "dynamic_tool", toolData: { toolName: "WebFetch" } }, "wrench", "Tool"],
    [{ itemType: "dynamic_tool", toolData: { toolName: "unknown_tool" } }, "wrench", "Tool"],
    [
      {
        itemType: "dynamic_tool",
        toolSource: {
          key: "linear",
          name: "Linear",
          kind: "integration",
          icon: { _tag: "themed-logo", logoUrl: "https://linear.app/logo.svg" },
        },
      },
      "wrench",
      "Linear",
    ],
    [{ toolSurface: "computer" }, "computer", "Computer use"],
    [{ tone: "thinking" }, "brain", "Thinking"],
    [{ tone: "error" }, "circle-alert", "Error"],
    [{ tone: "info" }, "hammer", "Updates"],
    [{}, "zap", "Tool"],
  ] satisfies ReadonlyArray<readonly [Partial<WorkLogPresentationEntry>, string, string]>)(
    "names the activity for %j",
    (entry, iconName, label) => {
      expect(workEntryIconPresentation({ ...base, ...entry })).toEqual({ iconName, label });
    },
  );

  it("distinguishes monitor notifications from file reads sharing the eye icon", () => {
    const structuredPayload: OrchestrationV2TurnItem = {
      ...commandItem(),
      type: "notification",
      source: { kind: "monitor" },
      outcome: "completed",
      summary: "Monitor finished",
    };
    expect(workEntryIconPresentation({ ...base, structuredPayload })).toEqual({
      iconName: "eye",
      label: "Monitor",
    });
    expect(workEntryIconPresentation({ ...base, requestKind: "file-read" })).toEqual({
      iconName: "eye",
      label: "Read file",
    });
  });

  it.each([{ kind: "subagent" }, { kind: "delegated_task", taskIds: [] }] as const)(
    "keeps subagent notifications paired with their icon (%j)",
    (source) => {
      const structuredPayload: OrchestrationV2TurnItem = {
        ...commandItem(),
        type: "notification",
        source,
        outcome: "completed",
        summary: "Finished investigating",
      };
      expect(workEntryIconPresentation({ ...base, structuredPayload })).toEqual({
        iconName: "bot",
        label: "Subagent",
      });
    },
  );

  it.each([
    ["read", "eye", "Read file"],
    ["command", "terminal", "Ran command"],
    ["agent-tool", "bot", "Subagent"],
    ["mixed", "hammer", "Tools"],
    ["update", "hammer", "Updates"],
    ["thread-create", "weave", "Created thread"],
  ] as const)("names grouped %s activity", (kind, iconName, label) => {
    expect(toolGroupIconPresentation(kind)).toEqual({ iconName, label });
  });
});

describe("contextCompactionExplanation", () => {
  const local = (year: number, month: number, day: number, hour: number, minute = 0) =>
    DateTime.makeZonedUnsafe(
      { year, month, day, hour, minute },
      { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
    );
  const finished = local(2026, 12, 22, 19, 5);
  const explain = (now: DateTime.DateTime) =>
    contextCompactionExplanation(DateTime.formatIso(finished), () => "7:05 PM", now);

  it("says what happened and when, with the day once it is no longer today", () => {
    expect(explain(local(2026, 12, 22, 23))).toEqual({
      full: "Earlier messages were summarized at 7:05\u00a0PM so the agent could keep going. You can still read them all.",
      short: "Summarized at 7:05\u00a0PM. You can still read everything.",
    });
    const day = (now: DateTime.DateTime) =>
      /summarized on (.*) at 7:05\u00a0PM/.exec(explain(now).full)?.[1];
    expect(day(local(2026, 12, 23, 0, 5))).toMatch(/22/);
    expect(day(local(2026, 12, 23, 0, 5))).not.toMatch(/2026/);
    expect(day(local(2027, 1, 2, 9))).toMatch(/2026/);
  });
});

it("tells how a compaction command ended from its run", () => {
  const completedAt = DateTime.makeUnsafe("2026-12-22T19:05:00Z");
  expect(compactionCommandOutcome({ status: "completed", completedAt })).toEqual({
    label: "Context compacted",
    finishedAt: "2026-12-22T19:05:00.000Z",
  });
  expect(compactionCommandOutcome({ status: "failed", completedAt })).toEqual({
    label: "Context compaction failed",
    failed: true,
  });
  expect(compactionCommandOutcome({ status: "interrupted", completedAt })?.label).toBe(
    "Context compaction stopped",
  );
  expect(compactionCommandOutcome({ status: "running", completedAt: null })).toBeNull();
  expect(compactionCommandOutcome(undefined)).toBeNull();
});

describe("summarizeToolGroup with approvals", () => {
  type Approval = Extract<OrchestrationV2TurnItem, { type: "approval_request" }>;
  type Status = OrchestrationV2TurnItem["status"];
  const entry = (
    structuredPayload: OrchestrationV2TurnItem,
    fields: Partial<WorkLogPresentationEntry> = {},
  ): WorkLogPresentationEntry => ({
    id: structuredPayload.id,
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Call",
    tone: "tool",
    itemType: structuredPayload.type,
    structuredPayload,
    ...fields,
  });
  const ref = (nativeId: string) => ({
    driver: ProviderDriverKind.make("codex"),
    nativeId,
    strength: "strong" as const,
  });
  /** A command as its provider reported it, and the approval it waited for. */
  const asked = (
    id: string,
    command: Status,
    approval: Pick<Approval, "status" | "declinedByUser">,
  ) => {
    const { input: _input, ...base } = commandItem();
    return [
      entry(commandItem({ status: command, nativeItemRef: ref(id) })),
      entry({
        ...base,
        ...approval,
        id: TurnItemId.make(`approval-${id}`),
        type: "approval_request",
        requestId: RuntimeRequestId.make(id),
        requestKind: "command",
        nativeItemRef: ref(id),
      }),
    ];
  };

  it.each([
    ["approved", "completed", { status: "completed" }, "Ran 1 command"],
    ["declined", "failed", { status: "cancelled", declinedByUser: true }, "Declined 1 command"],
    ["expired or cancelled", "cancelled", { status: "cancelled" }, "Cancelled 1 command"],
    ["waiting", "running", { status: "waiting" }, "1 command waits for your approval"],
  ] as const)(
    "says what became of a command whose approval is %s",
    (_name, command, approval, summary) => {
      expect(summarizeToolGroup(asked("a", command, approval)).summary).toBe(summary);
    },
  );

  it("counts only the commands that ran as run", () => {
    const entries = [
      ...asked("a", "completed", { status: "completed" }),
      ...asked("b", "failed", { status: "cancelled", declinedByUser: true }),
      ...asked("c", "failed", { status: "cancelled", declinedByUser: true }),
      entry(commandItem({ nativeItemRef: ref("d") })),
    ];
    expect(summarizeToolGroup(entries).summary).toBe("Ran 2 commands and declined 2 commands");
  });

  // Waiting wins, then declined; between the rest the latest approval decides.
  const states = {
    waiting: { status: "waiting" },
    declined: { status: "cancelled", declinedByUser: true },
    cancelled: { status: "cancelled" },
    approved: { status: "completed" },
  } as const;
  it.each([
    ["waiting", "approved", "1 command waits for your approval"],
    ["approved", "waiting", "1 command waits for your approval"],
    ["declined", "waiting", "1 command waits for your approval"],
    ["waiting", "declined", "1 command waits for your approval"],
    ["declined", "approved", "Declined 1 command"],
    ["approved", "declined", "Declined 1 command"],
    ["declined", "cancelled", "Declined 1 command"],
    ["cancelled", "approved", "Ran 1 command"],
    ["approved", "cancelled", "Cancelled 1 command"],
  ] as const)("sums up one command asked for twice, %s then %s", (first, second, summary) => {
    const [command, approval] = asked("a", "running", states[first]);
    const [, again] = asked("a", "running", states[second]);
    expect(summarizeToolGroup([command!, approval!, again!]).summary).toBe(summary);
    // Without the call itself the two approvals still stand for one command.
    if (summary !== "Ran 1 command")
      expect(summarizeToolGroup([approval!, again!]).summary).toBe(summary);
  });

  it("counts each prompt of one MCP server, which share an id", () => {
    const prompts = ["first", "second"].map((id) => {
      const [, approval] = asked("mcp-elicitation:acme", "failed", states.declined);
      const item = approval!.structuredPayload as Approval;
      return entry({ ...item, id: TurnItemId.make(id), requestKind: "mcp-elicitation" });
    });
    expect(summarizeToolGroup(prompts).summary).toBe("Declined 2 requests");
  });

  it("keeps a failed command apart from a declined approval that names no call", () => {
    const [, approval] = asked("request", "failed", states.declined);
    const failed = entry(commandItem({ status: "failed", nativeItemRef: ref("call") }));
    expect(summarizeToolGroup([failed, approval!]).summary).toBe(
      "Ran 1 command and declined 1 command",
    );
  });
});

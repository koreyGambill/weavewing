import { describe, expect, it } from "vite-plus/test";

import {
  WEAVE_MCP_TOOL_NAMES,
  resolveWeaveMcpMessageTool,
  resolveWeaveMcpSummaryAction,
  resolveWeaveMcpToolDefinition,
  resolveWeaveMcpToolId,
  resolveWeaveMcpToolPresentation,
} from "./weaveMcpToolPresentation.ts";

describe("resolveWeaveMcpToolPresentation", () => {
  it("recognizes every Weave tool across provider prefixes and completion suffixes", () => {
    for (const tool of WEAVE_MCP_TOOL_NAMES) {
      const presentation = resolveWeaveMcpToolPresentation(tool);
      for (const prefix of [
        "mcp__weave__",
        "Weave.",
        "weave.",
        "weave-direct.",
        "mcp__weave_direct__",
        "weave/",
        "weave:",
        "mcp_weave_",
        "Weavewing ",
        "weave · ",
        // Names from before the Weave rename, which stored activity still carries.
        "mcp__t3-code__",
        "mcp__t3_code__",
        "mcp__t3code__",
        "T3-code.",
        "t3code.",
        "t3-code-direct.",
        "mcp__t3_code_direct__",
        "t3_code/",
        "t3code:",
        "mcp_t3-code_",
        "T3 Code ",
        "t3-code · ",
      ]) {
        expect(resolveWeaveMcpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveWeaveMcpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });

  it("matches OpenCode 2's per-thread server names, whose thread ids hold underscores", () => {
    expect(
      resolveWeaveMcpToolPresentation("weave-thread_opencode2-adapter_delegate_task")?.displayName,
    ).toBe("Delegate a child task");
    expect(resolveWeaveMcpToolPresentation("weave-thread_opencode2-adapter_not_a_tool")).toBeNull();
  });

  it("strips Antigravity's leading Run/Running prefix only for known MCP/Weave prefixes", () => {
    expect(resolveWeaveMcpToolId("Run mcp_weave_question_ask")).toBe("question_ask");
    expect(resolveWeaveMcpToolId("Running mcp_weave_question_ask")).toBe("question_ask");
    expect(resolveWeaveMcpToolId("Run mcp_weave_delegate_task completed")).toBe("delegate_task");
    expect(resolveWeaveMcpToolId("Run mcp__weave__html_render")).toBe("html_render");
    expect(resolveWeaveMcpToolId("Run weave.question_ask")).toBe("question_ask");
    expect(resolveWeaveMcpMessageTool("Run mcp_weave_delegate_task")).toBe("delegate_task");
    expect(resolveWeaveMcpToolPresentation("Run mcp_weave_question_ask")?.displayName).toBe(
      "Ask questions",
    );
    // Arbitrary shell commands or non-Weave servers must not be misclassified.
    expect(resolveWeaveMcpToolId("Run tests")).toBeNull();
    expect(resolveWeaveMcpToolId("Run question_ask")).toBeNull();
    expect(resolveWeaveMcpToolId("Run delegate_task")).toBeNull();
    expect(resolveWeaveMcpToolId("Run mcp__another-server__question_ask")).toBeNull();
    expect(resolveWeaveMcpToolId("Run mcp_another-server_question_ask")).toBeNull();
  });
});

describe("resolveWeaveMcpToolDefinition", () => {
  it("labels an action tool call as the action it ran", () => {
    expect(
      resolveWeaveMcpToolDefinition("mcp__weave__preview_act", { action: "type" })?.labels,
    ).toEqual(resolveWeaveMcpToolDefinition("preview_type")?.labels);
    expect(
      resolveWeaveMcpToolDefinition("weave_thread_transfer", { action: "fork" })?.displayName,
    ).toBe(resolveWeaveMcpToolDefinition("weave_thread_fork")?.displayName);
    expect(resolveWeaveMcpToolDefinition("preview_act", { action: "unknown" })?.labels[2]).toBe(
      "Used",
    );
  });
});

describe("resolveWeaveMcpSummaryAction", () => {
  it("summarizes an action tool by the action each call ran", () => {
    expect(resolveWeaveMcpSummaryAction("mcp__weave__weave_queue", { action: "list" })).toBe(
      "queue-list",
    );
    expect(resolveWeaveMcpSummaryAction("weave_queue", { action: "edit" })).toBe("queue-edit");
    expect(resolveWeaveMcpSummaryAction("weave_thread_transfer", { action: "status" })).toBe(
      "thread-transfers",
    );
    expect(resolveWeaveMcpSummaryAction("weave_thread_configure", {})).toBe("thread-configuration");
    expect(resolveWeaveMcpSummaryAction("schedule_task", { scheduledTaskId: "task-1" })).toBe(
      "schedule-update",
    );
    expect(resolveWeaveMcpSummaryAction("delegate_task", { task: "x" })).toBe("delegate");
  });
});

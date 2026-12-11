import { describe, expect, it } from "vite-plus/test";

import { claudeContextBreakdown } from "./claudeContextBreakdown.ts";
import { claudeContextUsageFixture } from "./claudeContextBreakdown.testkit.ts";

const servers = [
  { name: "artifacts", source: "user" },
  { name: "claude.ai Metrics", source: "claudeai" },
];
const measuredAt = "2026-12-11T00:00:00.000Z";

describe("claudeContextBreakdown", () => {
  it("groups Claude's categories so they add up to its total", () => {
    const breakdown = claudeContextBreakdown({
      usage: claudeContextUsageFixture(),
      servers,
      measuredAt,
    });
    expect(breakdown.categories).toEqual({
      systemPrompt: 141,
      tools: 3409,
      mcp: 6183 + 1131,
      instructions: 4963,
      skills: 7438,
      agents: 69,
      conversation: 11938,
      other: 0,
    });
    expect(Object.values(breakdown.categories).reduce((sum, tokens) => sum + tokens, 0)).toBe(
      breakdown.totalTokens,
    );
    expect(breakdown.deferredTokens).toBe(18789 + 17068);
    expect(breakdown.windowTokens).toBe(950000);
    expect(breakdown.autoCompactThreshold).toBe(917000);
  });

  it("prices each MCP server by its loaded tools and marks claude.ai connectors", () => {
    const breakdown = claudeContextBreakdown({
      usage: claudeContextUsageFixture(),
      servers,
      measuredAt,
    });
    expect(breakdown.mcpServers).toEqual([
      {
        name: "artifacts",
        connector: false,
        tokens: 6183 + 1131,
        deferredTokens: 914,
        tools: 2,
        loadedTools: 1,
      },
      {
        name: "claude.ai Metrics",
        connector: true,
        tokens: 0,
        deferredTokens: 17875,
        tools: 1,
        loadedTools: 0,
      },
    ]);
  });

  it("leaves out the threshold and records autoCompactEnabled when Claude will not compact on its own", () => {
    const disabled = claudeContextBreakdown({
      usage: claudeContextUsageFixture({ isAutoCompactEnabled: false }),
      servers,
      measuredAt,
    });
    expect(disabled.autoCompactEnabled).toBe(false);
    expect(disabled.autoCompactThreshold).toBeUndefined();

    const enabledWithoutThreshold = claudeContextBreakdown({
      usage: claudeContextUsageFixture({ isAutoCompactEnabled: true, autoCompactThreshold: 0 }),
      servers,
      measuredAt,
    });
    expect(enabledWithoutThreshold.autoCompactEnabled).toBe(true);
    expect(enabledWithoutThreshold.autoCompactThreshold).toBeUndefined();
  });

  it("reports tool search and its measured reason only when Claude does", () => {
    expect(
      claudeContextBreakdown({ usage: claudeContextUsageFixture(), servers, measuredAt })
        .toolSearch,
    ).toBeUndefined();
    expect(
      claudeContextBreakdown({
        usage: claudeContextUsageFixture({
          toolSearch: { enabled: false, reason: "  auto_below_threshold  " },
        }),
        servers,
        measuredAt,
      }).toolSearch,
    ).toEqual({ enabled: false, reason: "auto_below_threshold" });
    expect(
      claudeContextBreakdown({
        usage: claudeContextUsageFixture({ toolSearch: { enabled: false, reason: "   " } }),
        servers,
        measuredAt,
      }).toolSearch,
    ).toEqual({ enabled: false });
  });
});

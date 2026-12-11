import { ProviderThreadId, RunId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  contextBreakdown,
  contextTurnHistory,
  formatContextTurnDelta,
  formatContextTurnSummary,
  latestProviderTurnContextBreakdown,
  measuredContextSegments,
  nextDefaultContextRefreshState,
  toolSearchOffNotice,
} from "./contextWindow.ts";

const usage = (fields: {
  readonly usedTokens: number;
  readonly maxTokens?: number | null;
  readonly autoCompactThreshold?: number | null;
  readonly inputTokens?: number | null;
  readonly cachedInputTokens?: number | null;
  readonly outputTokens?: number | null;
  readonly reasoningOutputTokens?: number | null;
}) => ({
  usedTokens: fields.usedTokens,
  maxTokens: fields.maxTokens ?? null,
  autoCompactThreshold: fields.autoCompactThreshold ?? null,
  inputTokens: fields.inputTokens ?? null,
  cachedInputTokens: fields.cachedInputTokens ?? null,
  outputTokens: fields.outputTokens ?? null,
  reasoningOutputTokens: fields.reasoningOutputTokens ?? null,
});

describe("contextBreakdown", () => {
  it("splits the window into used, free and the auto-compact reserve", () => {
    expect(
      contextBreakdown(
        usage({ usedTokens: 200_000, maxTokens: 1_000_000, autoCompactThreshold: 900_000 }),
      ),
    ).toMatchObject({
      usedPercent: 20,
      rows: [
        { label: "Used", tokens: 200_000, percent: 20 },
        { label: "Free", tokens: 700_000, percent: 70 },
        { label: "Auto-compact reserve", tokens: 100_000, percent: 10 },
      ],
      compactsAtPercent: 90,
    });
  });

  it("shrinks the reserve once usage runs into it, and never goes negative", () => {
    expect(
      contextBreakdown(
        usage({ usedTokens: 950_000, maxTokens: 1_000_000, autoCompactThreshold: 900_000 }),
      ).rows,
    ).toEqual([
      { label: "Used", tokens: 950_000, percent: 95 },
      { label: "Free", tokens: 0, percent: 0 },
      { label: "Auto-compact reserve", tokens: 50_000, percent: 5 },
    ]);
  });

  it("reports only used tokens when the window size is unknown", () => {
    expect(contextBreakdown(usage({ usedTokens: 1_234 }))).toMatchObject({
      usedPercent: null,
      rows: [{ label: "Used", tokens: 1_234, percent: null }],
      compactsAtPercent: null,
    });
  });

  it.each([
    [100_000, 900_000, "normal"],
    [820_000, 900_000, "warning"],
    [905_000, 900_000, "critical"],
    [850_000, null, "warning"],
    [950_000, null, "critical"],
  ] as const)("marks %i used of a %s threshold as %s", (usedTokens, autoCompactThreshold, tone) => {
    expect(
      contextBreakdown(usage({ usedTokens, maxTokens: 1_000_000, autoCompactThreshold })).tone,
    ).toBe(tone);
  });

  it("lists only the token kinds the provider reported", () => {
    expect(
      contextBreakdown(
        usage({
          usedTokens: 10,
          maxTokens: 100,
          inputTokens: 8,
          outputTokens: 2,
          cachedInputTokens: 0,
        }),
      ).kinds,
    ).toEqual([
      { label: "Input", tokens: 8 },
      { label: "Cached input", tokens: 0 },
      { label: "Output", tokens: 2 },
    ]);
  });
});

describe("contextTurnHistory", () => {
  it("sorts defensively, computes growth and compaction deltas, and returns newest first", () => {
    const rows = contextTurnHistory(
      [
        { ordinal: 3, usedTokens: 42_000, inputTokens: 42_000, cachedInputTokens: 10_500 },
        { ordinal: 1, usedTokens: 45_000, inputTokens: 45_000, cachedInputTokens: 0 },
        { ordinal: 2, usedTokens: 100_240, inputTokens: 100_240, cachedInputTokens: 96_120 },
        { ordinal: 4, usedTokens: 42_000, inputTokens: 42_000, cachedInputTokens: 42_000 },
      ],
      29_000,
    );
    expect(rows).toEqual([
      {
        ordinal: 4,
        usedTokens: 42_000,
        deltaTokens: 0,
        previousOrdinal: null,
        inputTokens: 42_000,
        cachedInputTokens: 42_000,
        cacheHitPercent: 100,
      },
      {
        ordinal: 3,
        usedTokens: 42_000,
        deltaTokens: -58_240,
        previousOrdinal: null,
        inputTokens: 42_000,
        cachedInputTokens: 10_500,
        cacheHitPercent: 25,
      },
      {
        ordinal: 2,
        usedTokens: 100_240,
        deltaTokens: 55_240,
        previousOrdinal: null,
        inputTokens: 100_240,
        cachedInputTokens: 96_120,
        cacheHitPercent: 96,
      },
      {
        ordinal: 1,
        usedTokens: 45_000,
        deltaTokens: 16_000,
        previousOrdinal: null,
        inputTokens: 45_000,
        cachedInputTokens: 0,
        cacheHitPercent: 0,
      },
    ]);
  });

  it("leaves turn 1 delta null without startingTokens and handles missing or out-of-range cache counts", () => {
    const rows = contextTurnHistory(
      [
        { ordinal: 1, usedTokens: 30_000, inputTokens: null, cachedInputTokens: null },
        { ordinal: 2, usedTokens: 50_000, inputTokens: 0, cachedInputTokens: 5_000 },
        { ordinal: 3, usedTokens: 60_000, inputTokens: 50_000, cachedInputTokens: 75_000 },
        { ordinal: 4, usedTokens: 65_000, inputTokens: 50_000, cachedInputTokens: -10 },
        { ordinal: 5, usedTokens: 70_000, inputTokens: 50_000 },
      ],
      null,
    );
    expect(rows.map((row) => [row.ordinal, row.deltaTokens, row.cacheHitPercent])).toEqual([
      [5, 5_000, null],
      [4, 5_000, 0],
      [3, 10_000, 100],
      [2, 20_000, null],
      [1, null, null],
    ]);
  });

  it("handles a 500-turn thread in newest-first order", () => {
    const turns = Array.from({ length: 500 }, (_, index) => ({
      ordinal: index + 1,
      usedTokens: 20_000 + index * 500,
      inputTokens: 20_000 + index * 500,
      cachedInputTokens: 18_000 + index * 450,
    }));
    const rows = contextTurnHistory(turns, 19_000);
    expect(rows).toHaveLength(500);
    expect(rows[0]).toMatchObject({ ordinal: 500, deltaTokens: 500 });
    expect(rows.at(-1)).toMatchObject({ ordinal: 1, deltaTokens: 1_000 });
  });

  it("formats turn deltas and full summaries cleanly", () => {
    expect(formatContextTurnDelta(null)).toBe("-");
    expect(formatContextTurnDelta(0)).toBe("0");
    expect(formatContextTurnDelta(24_100)).toBe("+24k");
    expect(formatContextTurnDelta(-42_000)).toBe("-42k");

    expect(
      formatContextTurnSummary({
        ordinal: 2,
        usedTokens: 100_240,
        deltaTokens: 24_100,
        previousOrdinal: null,
        inputTokens: 100_240,
        cachedInputTokens: 96_120,
        cacheHitPercent: 96,
      }),
    ).toBe("Turn 2: 100,240 context (+24,100), 96,120 of 100,240 input cached (96%)");

    expect(
      formatContextTurnSummary({
        ordinal: 1,
        usedTokens: 32_000,
        deltaTokens: null,
        previousOrdinal: null,
        inputTokens: null,
        cachedInputTokens: null,
        cacheHitPercent: null,
      }),
    ).toBe("Turn 1: 32,000 context");
  });

  it("tracks previousOrdinal when a delta spans skipped turns without usage", () => {
    const rows = contextTurnHistory(
      [
        { ordinal: 1, usedTokens: 36_000, inputTokens: 36_000, cachedInputTokens: 12_000 },
        { ordinal: 3, usedTokens: 48_000, inputTokens: 48_000, cachedInputTokens: 36_000 },
        { ordinal: 4, usedTokens: 50_000, inputTokens: 50_000, cachedInputTokens: 40_000 },
      ],
      29_000,
    );
    expect(rows.map((row) => [row.ordinal, row.deltaTokens, row.previousOrdinal])).toEqual([
      [4, 2_000, null],
      [3, 12_000, 1],
      [1, 7_000, null],
    ]);
    expect(formatContextTurnSummary(rows[1]!)).toBe(
      "Turn 3: 48,000 context (+12,000 since turn #1), 36,000 of 48,000 input cached (75%)",
    );
    expect(formatContextTurnSummary(rows[0]!)).toBe(
      "Turn 4: 50,000 context (+2,000), 40,000 of 50,000 input cached (80%)",
    );
  });
});

describe("nextDefaultContextRefreshState", () => {
  const pt1 = ProviderThreadId.make("pt-1");
  const pt2 = ProviderThreadId.make("pt-2");
  const run = (
    id: string,
    status: "queued" | "running" | "completed" | "interrupted" | "failed" | "cancelled",
    completedAt: string | null,
  ) => ({
    runId: RunId.make(id),
    status,
    requestedAt: null,
    startedAt: null,
    completedAt,
    assistantMessageId: null,
  });

  it("holds steady while a run starts and streams, and ticks on settlement or provider switch", () => {
    const settled1 = nextDefaultContextRefreshState({
      activeProviderThreadId: pt1,
      latestRun: run("run-1", "completed", "2026-12-03T00:01:00.000Z"),
      runtime: { activeRunId: null },
    });
    const queued2 = nextDefaultContextRefreshState(
      {
        activeProviderThreadId: pt1,
        latestRun: run("run-2", "queued", null),
        runtime: { activeRunId: null },
      },
      settled1,
    );
    expect(queued2.signal).toBe(settled1.signal);

    const running2 = nextDefaultContextRefreshState(
      {
        activeProviderThreadId: pt1,
        latestRun: run("run-2", "running", null),
        runtime: { activeRunId: RunId.make("run-2") },
      },
      queued2,
    );
    expect(running2.signal).toBe(settled1.signal);

    const settled2 = nextDefaultContextRefreshState(
      {
        activeProviderThreadId: pt1,
        latestRun: run("run-2", "completed", "2026-12-03T00:02:00.000Z"),
        runtime: { activeRunId: null },
      },
      running2,
    );
    expect(settled2.signal).not.toBe(settled1.signal);

    const switched = nextDefaultContextRefreshState(
      {
        activeProviderThreadId: pt2,
        latestRun: run("run-3", "running", null),
        runtime: { activeRunId: RunId.make("run-3") },
      },
      settled2,
    );
    expect(switched.signal).toBe("pt-2|");
    expect(switched.signal).not.toBe(settled2.signal);
  });

  it("ticks when an active run settles while a follow-up run is already queued or immediately starts", () => {
    const runningAWithQueuedB = nextDefaultContextRefreshState({
      activeProviderThreadId: pt1,
      latestRun: run("run-b", "queued", null),
      runtime: { activeRunId: RunId.make("run-a") },
    });
    // Staying active while B stays queued must not tick.
    const stillRunningA = nextDefaultContextRefreshState(
      {
        activeProviderThreadId: pt1,
        latestRun: run("run-b", "queued", null),
        runtime: { activeRunId: RunId.make("run-a") },
      },
      runningAWithQueuedB,
    );
    expect(stillRunningA.signal).toBe(runningAWithQueuedB.signal);

    // Run A settles while Run B remains queued (activeRunId becomes null).
    const settledAQueuedB = nextDefaultContextRefreshState(
      {
        activeProviderThreadId: pt1,
        latestRun: run("run-b", "queued", null),
        runtime: { activeRunId: null },
      },
      stillRunningA,
    );
    expect(settledAQueuedB.signal).toBe("pt-1|settled:run-a");
    expect(settledAQueuedB.signal).not.toBe(stillRunningA.signal);

    // Run B starts from idle activeRunId without triggering another refresh.
    const runningB = nextDefaultContextRefreshState(
      {
        activeProviderThreadId: pt1,
        latestRun: run("run-b", "running", null),
        runtime: { activeRunId: RunId.make("run-b") },
      },
      settledAQueuedB,
    );
    expect(runningB.signal).toBe(settledAQueuedB.signal);

    // Run B settles and Run C starts in the same transition (activeRunId run-b -> run-c).
    const settledBRunningC = nextDefaultContextRefreshState(
      {
        activeProviderThreadId: pt1,
        latestRun: run("run-c", "running", null),
        runtime: { activeRunId: RunId.make("run-c") },
      },
      runningB,
    );
    expect(settledBRunningC.signal).toBe("pt-1|settled:run-b");
    expect(settledBRunningC.signal).not.toBe(runningB.signal);
  });
});

describe("measured context", () => {
  const providerThreadId = ProviderThreadId.make("provider-thread-measured");
  const breakdown = (totalTokens: number) => ({
    measuredAt: "2026-12-11T00:00:00.000Z",
    totalTokens,
    categories: {
      systemPrompt: 141,
      tools: 3_409,
      mcp: 0,
      instructions: 4_963,
      skills: 7_438,
      agents: 69,
      conversation: totalTokens - 16_020,
      other: 0,
    },
    deferredTokens: 0,
    mcpServers: [],
  });
  const turn = (
    ordinal: number,
    status: "running" | "completed",
    totalTokens?: number,
    threadId = providerThreadId,
  ) => ({
    providerThreadId: threadId,
    ordinal,
    status,
    ...(totalTokens === undefined ? {} : { contextBreakdown: breakdown(totalTokens) }),
  });

  it("uses the newest settled measurement on the active provider thread", () => {
    const latest = latestProviderTurnContextBreakdown(
      [
        turn(1, "completed", 30_000),
        turn(2, "completed", 40_000),
        turn(3, "running", 50_000),
        turn(4, "completed", 60_000, ProviderThreadId.make("provider-thread-retired")),
        turn(5, "completed"),
      ],
      { id: providerThreadId },
    );
    expect(latest?.totalTokens).toBe(40_000);
  });

  it("has no measurement for a thread whose turns carry none", () => {
    expect(
      latestProviderTurnContextBreakdown([turn(1, "completed")], { id: providerThreadId }),
    ).toBeNull();
    expect(latestProviderTurnContextBreakdown([turn(1, "completed", 30_000)], null)).toBeNull();
  });

  it("orders the legend by category and drops empty ones", () => {
    expect(measuredContextSegments(breakdown(40_000)).map((segment) => segment.label)).toEqual([
      "Tools",
      "Instructions",
      "System prompt",
      "Skills",
      "Agents",
      "Conversation",
    ]);
  });

  it("reports Claude's measured tool-search-off reason or that the cause is not known", () => {
    expect(toolSearchOffNotice({ enabled: false, reason: "auto_below_threshold" })).toBe(
      "Claude reports tool search is off for this session because tool definitions are below the auto threshold, so every MCP tool's full definition loads at the start.",
    );
    expect(toolSearchOffNotice({ enabled: false, reason: "auto_held" })).toBe(
      "Claude reports tool search is off for this session because it is held off for this conversation, so every MCP tool's full definition loads at the start.",
    );
    expect(toolSearchOffNotice({ enabled: false, reason: "standard_mode" })).toBe(
      "Claude reports tool search is off for this session (cause not known), so every MCP tool's full definition loads at the start.",
    );
    expect(toolSearchOffNotice({ enabled: false })).toBe(
      "Claude reports tool search is off for this session (cause not known), so every MCP tool's full definition loads at the start.",
    );
    expect(
      toolSearchOffNotice({
        enabled: false,
        reason: "Tool search is off for this conversation: the endpoint refused it.",
      }),
    ).toBe(
      "Claude reports tool search is off for this session, so every MCP tool's full definition loads at the start. Claude reported: Tool search is off for this conversation: the endpoint refused it.",
    );
    expect(toolSearchOffNotice({ enabled: true })).toBeNull();
    expect(toolSearchOffNotice(undefined)).toBeNull();
  });
});

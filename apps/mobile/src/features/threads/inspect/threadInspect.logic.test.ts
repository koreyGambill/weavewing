import { RunId, TurnItemId, type ThreadLoadEvent, type ThreadUsagePoint } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  answerMatchesSelection,
  effectiveRunSelection,
  insightsRequest,
  LATEST_RUN,
  loadRow,
  runSelectionKey,
  usageForAnswer,
  usageRows,
  usageTotals,
} from "./threadInspect.logic";

const load = (overrides: Partial<ThreadLoadEvent> = {}): ThreadLoadEvent => ({
  itemId: TurnItemId.make("item-1"),
  runId: RunId.make("run-1"),
  at: "2026-01-05T09:00:00.000Z",
  kind: "file",
  label: "Read notes.md",
  paths: ["/work/sample/docs/notes.md"],
  toolName: "read",
  evidence: "reported",
  status: "completed",
  outputBytes: null,
  estimatedOutputTokens: null,
  ...overrides,
});

const point = (overrides: Partial<ThreadUsagePoint> = {}): ThreadUsagePoint => ({
  runId: RunId.make("run-1"),
  turnId: "turn-1",
  ordinal: 1,
  providerInstanceId: null,
  at: "2026-01-05T09:00:00.000Z",
  status: "complete",
  inputTokens: 1000,
  outputTokens: 200,
  cachedInputTokens: null,
  cacheCreationTokens: null,
  reasoningTokens: null,
  localCommand: false,
  hasSubagents: false,
  otherInputTokens: null,
  otherOutputTokens: null,
  ...overrides,
});

describe("run selection", () => {
  it("keeps run ids that look like Latest or All tagged as runs", () => {
    const keys = [
      runSelectionKey(LATEST_RUN),
      runSelectionKey({ kind: "all" }),
      ...["latest", "all", "run:all"].map((runId) =>
        runSelectionKey({ kind: "run", runId: RunId.make(runId) }),
      ),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("asks for each selection distinctly and reads Latest for Loads while All is chosen", () => {
    expect(insightsRequest(LATEST_RUN)).toEqual({});
    expect(insightsRequest({ kind: "all" })).toEqual({ allRuns: true });
    expect(insightsRequest({ kind: "run", runId: RunId.make("run-2") })).toEqual({
      runId: "run-2",
    });
    expect(effectiveRunSelection("loads", { kind: "all" })).toEqual(LATEST_RUN);
    expect(effectiveRunSelection("tokens", { kind: "all" })).toEqual({ kind: "all" });
  });

  it("rejects an answer for another run than the one asked for", () => {
    const run2 = { kind: "run" as const, runId: RunId.make("run-2") };
    expect(answerMatchesSelection({ selectedRunId: RunId.make("run-2") }, run2)).toBe(true);
    expect(answerMatchesSelection({ selectedRunId: RunId.make("run-3") }, run2)).toBe(false);
    expect(answerMatchesSelection({ selectedRunId: RunId.make("run-3") }, { kind: "all" })).toBe(
      false,
    );
    expect(answerMatchesSelection({ selectedRunId: null }, { kind: "all" })).toBe(true);
    expect(answerMatchesSelection({ selectedRunId: RunId.make("run-3") }, LATEST_RUN)).toBe(true);
  });
});

describe("loadRow", () => {
  it("names a file by its base name, keeps its directory and omits unknown output", () => {
    expect(loadRow(load())).toMatchObject({
      title: "notes.md",
      parent: "/work/sample/docs",
      label: "Read notes.md",
      evidence: "Reported",
      output: null,
      failed: false,
    });
    expect(loadRow(load({ paths: ["/README.md", "/sample/docs/README.md"] }))).toMatchObject({
      title: "README.md",
      parent: "/",
      others: "/sample/docs/README.md",
    });
  });

  it("names a skill by its folder and shows output only where known", () => {
    const row = loadRow(
      load({
        kind: "skill",
        evidence: "inferred",
        status: "failed",
        label: "/work/sample/skills/review/SKILL.md",
        paths: ["/work/sample/skills/review/SKILL.md", "/work/sample/skills/review/extra.md"],
        outputBytes: 2048,
        estimatedOutputTokens: null,
      }),
    );
    expect(row).toMatchObject({
      title: "review / SKILL.md",
      others: "/work/sample/skills/review/extra.md",
      label: null,
      evidence: "Inferred",
      failed: true,
      output: "2,048 bytes",
    });
    expect(loadRow(load({ outputBytes: 10, estimatedOutputTokens: 3 })).output).toBe(
      "10 bytes · ~3 tokens",
    );
  });

  it("falls back to the label when no path was reported", () => {
    expect(loadRow(load({ kind: "search", paths: [], label: "grep TODO" }))).toMatchObject({
      title: "grep TODO",
      parent: null,
      label: null,
    });
  });
});

describe("usage", () => {
  it("limits usage to the answered run, or every turn for All", () => {
    const usage = [point(), point({ runId: RunId.make("run-2"), turnId: "turn-2" })];
    expect(usageForAnswer({ selectedRunId: RunId.make("run-2"), usage })).toEqual([usage[1]]);
    expect(usageForAnswer({ selectedRunId: null, usage })).toEqual(usage);
  });

  it("totals reported turns, excludes local commands and keeps missing counts unknown", () => {
    expect(
      usageTotals([
        point(),
        point({ turnId: "t2", inputTokens: 500, outputTokens: null, status: "partial" }),
        point({ turnId: "weave", localCommand: true, inputTokens: 9999 }),
      ]),
    ).toEqual({ input: 1500, output: 200, measuredTurns: 2, complete: false });
    expect(
      usageTotals([point({ inputTokens: null, outputTokens: null, status: "unavailable" })]),
    ).toEqual({ input: null, output: null, measuredTurns: 0, complete: false });
    expect(usageTotals([point()]).complete).toBe(true);
  });

  it("describes each turn with only the counts it reported", () => {
    const [full, unavailable, local] = usageRows([
      point({
        inputTokens: 1000,
        outputTokens: 500,
        cachedInputTokens: 800,
        reasoningTokens: 100,
        status: "partial",
        hasSubagents: true,
      }),
      point({
        turnId: "t2",
        ordinal: 2,
        inputTokens: null,
        outputTokens: null,
        status: "unavailable",
      }),
      point({ turnId: "weave", ordinal: 3, localCommand: true, inputTokens: 5000 }),
    ]);
    expect(full).toMatchObject({
      summary: "1,000 in · 500 out",
      details: "Cache read 800 · Reasoning 100",
      notes: "Partial usage · Subagent activity reported",
      inputBar: { total: 1, subset: 0.8 },
      outputBar: { total: 0.5, subset: 0.1 },
    });
    expect(unavailable).toMatchObject({
      summary: "Usage unavailable",
      details: null,
      notes: null,
      inputBar: null,
      outputBar: null,
    });
    expect(local).toMatchObject({ summary: "Local command, excluded", inputBar: null });
  });

  it("scales a history beyond the engine's argument limit", () => {
    const history = Array.from({ length: 100_000 }, () =>
      point({ status: "unavailable", inputTokens: null, outputTokens: null }),
    );
    const rows = usageRows([...history, point()]);
    expect(rows.at(-1)?.inputBar?.total).toBe(1);
  });
});

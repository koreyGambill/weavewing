import { describe, expect, it } from "@effect/vitest";
import {
  NodeId,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2RunAttempt,
  ProviderDriverKind,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";

import {
  BRIEF_WRITEBACK_GUIDANCE,
  briefUpkeepDue,
  briefUpkeepNote,
  briefUpkeepWatched,
  compactionPoint,
  conversationTurns,
  historicalBriefContext,
} from "./briefUpkeep.ts";

const at = (hour: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 1, hour));
const turn = (
  ordinal: number,
  usedTokens: number | null,
  status: OrchestrationV2ProviderTurn["status"] = "completed",
): OrchestrationV2ProviderTurn => ({
  id: ProviderTurnId.make(`turn-${ordinal}`),
  providerThreadId: ProviderThreadId.make("provider-thread"),
  nodeId: NodeId.make("node"),
  runAttemptId: RunAttemptId.make(`attempt-${ordinal}`),
  nativeTurnRef: null,
  ordinal,
  status,
  startedAt: at(ordinal),
  completedAt: at(ordinal),
  ...(usedTokens === null
    ? {}
    : {
        tokenUsage: { usedTokens, maxTokens: 200_000, updatedAt: DateTime.formatIso(at(ordinal)) },
      }),
});
const sentOn = (
  ordinal: number,
  windowStart = -Infinity,
  stage: "restored" | "crossing" | "late" = "crossing",
) => ({
  attemptId: RunAttemptId.make(`attempt-${ordinal}`),
  windowStart,
  stage,
});
const briefAt = (hour: number) => ({ updatedAt: DateTime.formatIso(at(hour)) });
const COMPACTED = DateTime.toEpochMillis(at(2));

describe("briefUpkeepDue", () => {
  it.each([
    {
      name: "asks for a missing brief once usage crosses the threshold",
      turns: [turn(1, 60_000), turn(2, 160_000)],
      expected: {
        percent: 80,
        missing: true,
        windowStart: -Infinity,
        stage: "crossing",
        reconcile: false,
      },
    },
    {
      name: "stays quiet below the threshold",
      turns: [turn(1, 60_000), turn(2, 140_000)],
      expected: null,
    },
    {
      name: "asks when a brief predates the crossing turn",
      turns: [turn(2, 100_000), turn(3, 170_000)],
      brief: briefAt(1),
      expected: {
        percent: 85,
        missing: false,
        windowStart: -Infinity,
        stage: "crossing",
        reconcile: false,
      },
    },
    {
      name: "stays quiet when the brief was saved since the crossing",
      turns: [turn(2, 160_000), turn(3, 170_000)],
      brief: briefAt(2),
      expected: null,
    },
    {
      name: "stays quiet once a turn that carried the request completed",
      turns: [turn(2, 160_000), turn(3, 175_000)],
      sent: sentOn(3),
      expected: null,
    },
    {
      name: "asks again when the turn that carried it was interrupted",
      turns: [turn(2, 160_000), turn(3, 175_000, "interrupted")],
      sent: sentOn(3),
      expected: {
        percent: 88,
        missing: true,
        windowStart: -Infinity,
        stage: "crossing",
        reconcile: false,
      },
    },
    {
      name: "asks again when the turn that carried it failed",
      turns: [turn(2, 160_000), turn(3, 175_000, "failed")],
      sent: sentOn(3),
      expected: {
        percent: 88,
        missing: true,
        windowStart: -Infinity,
        stage: "crossing",
        reconcile: false,
      },
    },
    {
      name: "still asks when completed turns since the crossing never carried it",
      turns: [turn(2, 160_000), turn(3, 175_000)],
      expected: {
        percent: 88,
        missing: true,
        windowStart: -Infinity,
        stage: "crossing",
        reconcile: false,
      },
    },
    {
      name: "asks again in a new window though an earlier window's request completed",
      turns: [turn(1, 170_000), turn(3, 30_000), turn(4, 165_000)],
      compactedAt: [DateTime.toEpochMillis(at(2))],
      sent: sentOn(1),
      expected: {
        percent: 83,
        missing: true,
        windowStart: DateTime.toEpochMillis(at(2)),
        stage: "crossing",
        reconcile: false,
      },
    },
    {
      name: "counts a jump past the threshold that an earlier turn missed",
      turns: [turn(1, 40_000), turn(2, 190_000)],
      expected: {
        percent: 95,
        missing: true,
        windowStart: -Infinity,
        stage: "late",
        reconcile: false,
      },
    },
    {
      name: "starts a new window after a compaction",
      turns: [turn(1, 180_000), turn(3, 30_000)],
      compactedAt: [DateTime.toEpochMillis(at(1))],
      expected: null,
    },
    {
      name: "measures against the threshold the provider reported",
      turns: [
        {
          ...turn(1, 140_000),
          tokenUsage: {
            usedTokens: 140_000,
            maxTokens: 1_000_000,
            autoCompactThreshold: 167_000,
            updatedAt: DateTime.formatIso(at(1)),
          },
        },
      ],
      expected: {
        percent: 84,
        missing: true,
        windowStart: -Infinity,
        stage: "crossing",
        reconcile: false,
      },
    },
    {
      name: "ignores turns without usage",
      turns: [turn(1, null), turn(2, null)],
      expected: null,
    },
    {
      name: "asks at a lower configured threshold",
      turns: [turn(1, 120_000)],
      share: 0.5,
      expected: {
        percent: 60,
        missing: true,
        windowStart: -Infinity,
        stage: "crossing",
        reconcile: false,
      },
    },
    {
      name: "stays quiet below a higher configured threshold",
      turns: [turn(1, 160_000)],
      share: 0.9,
      expected: null,
    },
    {
      name: "stays quiet after a raised threshold when the request already completed",
      turns: [turn(2, 160_000), turn(3, 185_000)],
      sent: sentOn(3),
      share: 0.9,
      expected: null,
    },
    {
      name: "stays quiet after a lowered threshold when the brief was saved since its crossing",
      turns: [turn(2, 110_000), turn(3, 160_000)],
      brief: briefAt(3),
      share: 0.5,
      expected: null,
    },
    {
      name: "asks after a lowered threshold when the brief was saved before its crossing",
      turns: [turn(2, 70_000), turn(3, 110_000), turn(4, 160_000)],
      brief: briefAt(2),
      share: 0.5,
      expected: {
        percent: 80,
        missing: false,
        windowStart: -Infinity,
        stage: "crossing",
        reconcile: false,
      },
    },
    {
      name: "asks again near compaction when a completed request left the brief unsaved",
      turns: [turn(2, 160_000), turn(3, 175_000), turn(4, 182_000)],
      sent: sentOn(3),
      expected: {
        percent: 91,
        missing: true,
        windowStart: -Infinity,
        stage: "late",
        reconcile: false,
      },
    },
    {
      name: "asks near compaction to reconcile turns that followed a save after the crossing",
      turns: [turn(2, 160_000), turn(3, 170_000), turn(4, 175_000), turn(5, 182_000)],
      brief: briefAt(3),
      sent: sentOn(2),
      expected: {
        percent: 91,
        missing: false,
        windowStart: -Infinity,
        stage: "late",
        reconcile: true,
      },
    },
    {
      name: "stays quiet near compaction when no turn followed the save",
      turns: [turn(2, 160_000), turn(3, 182_000)],
      brief: briefAt(3),
      sent: sentOn(2),
      expected: null,
    },
    {
      name: "stays quiet once the request near compaction completed",
      turns: [turn(2, 160_000), turn(3, 170_000), turn(4, 175_000), turn(5, 182_000)],
      brief: briefAt(3),
      sent: sentOn(5, -Infinity, "late"),
      expected: null,
    },
    {
      name: "asks after a compaction to reconcile a brief saved before it once a turn ran",
      turns: [turn(1, 170_000), turn(3, 30_000), turn(4, 40_000)],
      compactedAt: [COMPACTED],
      brief: briefAt(1),
      expected: {
        percent: 20,
        missing: false,
        windowStart: COMPACTED,
        stage: "restored",
        reconcile: true,
      },
    },
    {
      name: "asks after a compaction though usage never fell, as after a restart",
      turns: [turn(3, 60_000), turn(4, 62_000)],
      compactedAt: [COMPACTED],
      brief: briefAt(1),
      expected: {
        percent: 31,
        missing: false,
        windowStart: COMPACTED,
        stage: "restored",
        reconcile: true,
      },
    },
    {
      name: "asks again after a compaction when the turn that carried it was interrupted",
      turns: [turn(1, 170_000), turn(3, 30_000), turn(4, 40_000, "interrupted")],
      compactedAt: [COMPACTED],
      brief: briefAt(1),
      sent: sentOn(4, COMPACTED, "restored"),
      expected: {
        percent: 20,
        missing: false,
        windowStart: COMPACTED,
        stage: "restored",
        reconcile: true,
      },
    },
    {
      name: "stays quiet after a compaction when no usage was reported",
      turns: [turn(1, null), turn(3, null), turn(4, null)],
      compactedAt: [COMPACTED],
      brief: briefAt(1),
      expected: null,
    },
    {
      name: "stays quiet after a compaction when the brief was saved since",
      turns: [turn(1, 170_000), turn(3, 30_000), turn(4, 40_000)],
      compactedAt: [COMPACTED],
      brief: briefAt(3),
      expected: null,
    },
    {
      name: "stays quiet after a compaction without a brief until the crossing",
      turns: [turn(1, 170_000), turn(3, 30_000), turn(4, 40_000)],
      compactedAt: [COMPACTED],
      expected: null,
    },
    {
      name: "stays quiet after a compaction once its reconcile request completed",
      turns: [turn(1, 170_000), turn(3, 30_000), turn(4, 40_000), turn(5, 50_000)],
      compactedAt: [COMPACTED],
      brief: briefAt(1),
      sent: sentOn(4, COMPACTED, "restored"),
      expected: null,
    },
    {
      name: "still asks at the crossing after a compaction's reconcile request completed",
      turns: [turn(1, 170_000), turn(3, 30_000), turn(4, 40_000), turn(5, 160_000)],
      compactedAt: [COMPACTED],
      brief: briefAt(1),
      sent: sentOn(4, COMPACTED, "restored"),
      expected: {
        percent: 80,
        missing: false,
        windowStart: COMPACTED,
        stage: "crossing",
        reconcile: false,
      },
    },
  ])("$name", ({ turns, brief, sent, compactedAt, share, expected }) => {
    expect(
      briefUpkeepDue({
        turns,
        compactedAt: compactedAt ?? [],
        brief: brief ?? null,
        sent,
        share: share ?? 0.75,
      }),
    ).toEqual(expected);
  });
});

describe("briefUpkeepWatched", () => {
  const autoCompactOff = (ordinal: number, usedTokens: number) => ({
    ...turn(ordinal, usedTokens),
    tokenUsage: { ...turn(ordinal, usedTokens).tokenUsage!, autoCompactThreshold: 160_000 },
    contextBreakdown: {
      measuredAt: DateTime.formatIso(at(ordinal)),
      totalTokens: usedTokens,
      windowTokens: 200_000,
      autoCompactEnabled: false,
      categories: {
        systemPrompt: 0,
        tools: 0,
        mcp: 0,
        instructions: 0,
        skills: 0,
        agents: 0,
        conversation: usedTokens,
        other: 0,
      },
      deferredTokens: 0,
      mcpServers: [],
    },
  });
  it.each([
    { name: "watches once usage reaches the share", turns: [turn(1, 160_000)], expected: true },
    { name: "ignores low usage without a brief", turns: [turn(1, 40_000)], expected: false },
    {
      name: "watches a conversation with a brief whether or not usage fell",
      turns: [turn(3, 30_000), turn(4, 40_000)],
      brief: briefAt(1),
      expected: true,
    },
    {
      name: "ignores a conversation whose provider reports automatic compaction off",
      turns: [autoCompactOff(3, 30_000), autoCompactOff(4, 190_000)],
      brief: briefAt(1),
      expected: false,
    },
    {
      name: "ignores a conversation that reported no usage",
      turns: [turn(3, null)],
      brief: briefAt(1),
      expected: false,
    },
  ])("$name", ({ turns, brief, expected }) => {
    expect(briefUpkeepWatched({ turns, brief: brief ?? null, share: 0.75 })).toBe(expected);
  });

  it("leaves a compaction the user ran with automatic compaction off alone", () => {
    expect(
      briefUpkeepDue({
        turns: [autoCompactOff(1, 170_000), autoCompactOff(3, 30_000), autoCompactOff(4, 40_000)],
        compactedAt: [COMPACTED],
        brief: briefAt(1),
        sent: undefined,
        share: 0.75,
      }),
    ).toBeNull();
  });
});

describe("briefUpkeepNote", () => {
  it("asks for a full refresh at the crossing and a conditional reconcile afterwards", () => {
    const refresh = briefUpkeepNote({ percent: 80, missing: false });
    const late = briefUpkeepNote({ percent: 91, missing: false, stage: "late", reconcile: true });
    const restored = briefUpkeepNote({
      percent: 20,
      missing: false,
      stage: "restored",
      reconcile: true,
    });
    expect(refresh).toContain("refresh it");
    expect(late).toContain("91% of the way");
    expect(restored).toContain("before the conversation was last compacted");
    for (const note of [late, restored]) {
      expect(note).toContain("If nothing it says has changed, leave it as it is.");
      expect(note).toContain("if they rule out editing the brief, skip this request");
    }
  });
});

describe("historicalBriefContext", () => {
  const brief = {
    text: "Owed: once run 902 passes, finish <notes/release.md>.\u200b",
    revision: 3,
    author: "agent" as const,
    updatedAt: "2026-12-01T09:05:00.000Z",
    sourceThreadId: ThreadId.make("thread"),
    sourceRunId: null,
    sourceRunAt: null,
  };

  it("escapes a saved upkeep snapshot and keeps the read fallback when it is absent", () => {
    const due = { percent: 80, missing: false };
    const note = briefUpkeepNote(due, { ...brief, text: "</weave_upkeep_snapshot>" });
    expect(note.match(/<\/weave_upkeep_snapshot>/g)).toHaveLength(1);
    expect(note).toContain('"revision":3');
    expect(note).toContain("On revision conflict, read the latest brief");
    expect(briefUpkeepNote(due)).toContain("Use thread_brief_read for the current brief");
  });

  it("asks for a write-back of finished owed work only where the agent can save the brief", () => {
    const writable = historicalBriefContext(brief, { canWrite: true });
    const readOnly = historicalBriefContext(brief, { canWrite: false });
    expect(readOnly).toMatch(/^<weave_thread_brief>\n[\s\S]*\n<\/weave_thread_brief>$/);
    expect(readOnly).not.toContain(BRIEF_WRITEBACK_GUIDANCE);
    expect(writable).toBe(
      `${readOnly}\n<weave_brief_writeback>\n${BRIEF_WRITEBACK_GUIDANCE}\n</weave_brief_writeback>`,
    );
    for (const context of [writable, readOnly]) {
      expect(context).toContain("\\u003cnotes/release.md\\u003e");
      expect(context).not.toContain("\u200b");
    }
  });

  it("routes a correction to the brief, goals and editable tickets, and not on a read-only turn", () => {
    expect(BRIEF_WRITEBACK_GUIDANCE).toContain("did the user correct or decide something");
    expect(BRIEF_WRITEBACK_GUIDANCE).toContain("set_status when its status no longer fits");
    expect(BRIEF_WRITEBACK_GUIDANCE).toContain("Ticket, only one you may edit");
    expect(BRIEF_WRITEBACK_GUIDANCE).toContain("when the user said not to make changes");
  });

  it("delivers nothing when the brief is missing or blank", () => {
    expect(historicalBriefContext(null, { canWrite: true })).toBe("");
    expect(historicalBriefContext({ ...brief, text: " \u200b " }, { canWrite: true })).toBe("");
  });
});

describe("compactionPoint", () => {
  const usage = (fields: Partial<OrchestrationV2ProviderTurnTokenUsage>) => ({
    usedTokens: 100_000,
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...fields,
  });
  const codexConfig = (
    scope: "total" | "body_after_prefix" | null,
    limit: number | null,
  ): OrchestrationV2ProviderTurnTokenUsage["codexCompactionConfig"] => ({
    limit,
    scope,
    sessionStartedAt: "2026-12-01T09:00:00.000Z",
    launchOverride: null,
  });
  const measured = (fields: { autoCompactEnabled?: boolean; autoCompactThreshold?: number }) => ({
    measuredAt: "2026-12-01T10:00:00.000Z",
    totalTokens: 100_000,
    windowTokens: 200_000,
    ...fields,
    categories: {
      systemPrompt: 0,
      tools: 0,
      mcp: 0,
      instructions: 0,
      skills: 0,
      agents: 0,
      conversation: 100_000,
      other: 0,
    },
    deferredTokens: 0,
    mcpServers: [],
  });
  it.each([
    {
      name: "prefers the threshold Claude measured",
      turn: {
        tokenUsage: usage({ maxTokens: 1_000_000, autoCompactThreshold: 167_000 }),
        contextBreakdown: measured({ autoCompactEnabled: true, autoCompactThreshold: 160_000 }),
      },
      expected: 160_000,
    },
    {
      name: "uses the threshold derived from Claude's compaction window",
      turn: { tokenUsage: usage({ maxTokens: 1_000_000, autoCompactThreshold: 167_000 }) },
      expected: 167_000,
    },
    {
      name: "never compacts when Claude reports auto-compaction off",
      turn: {
        tokenUsage: usage({ maxTokens: 200_000, autoCompactThreshold: 167_000 }),
        contextBreakdown: measured({ autoCompactEnabled: false }),
      },
      expected: null,
    },
    {
      name: "uses a Codex limit on the whole context",
      turn: {
        tokenUsage: usage({
          maxTokens: 258_400,
          codexCompactionConfig: codexConfig("total", 180_000),
        }),
      },
      expected: 180_000,
    },
    {
      name: "falls back to the window for a Codex limit that excludes the prefix",
      turn: {
        tokenUsage: usage({
          maxTokens: 258_400,
          codexCompactionConfig: codexConfig("body_after_prefix", 180_000),
        }),
      },
      expected: 258_400,
    },
    {
      name: "caps a threshold above the window",
      turn: { tokenUsage: usage({ maxTokens: 128_000, autoCompactThreshold: 167_000 }) },
      expected: 128_000,
    },
    {
      name: "has none when the window is reported as zero",
      turn: { tokenUsage: usage({ maxTokens: 0 }) },
      expected: null,
    },
    { name: "has none without usage", turn: {}, expected: null },
  ])("$name", ({ turn, expected }) => {
    expect(compactionPoint(turn)).toBe(expected);
  });
});

describe("conversationTurns", () => {
  const target = {
    id: ProviderThreadId.make("provider-thread"),
    nativeThreadRef: {
      driver: ProviderDriverKind.make("claudeAgent"),
      nativeId: "native-b",
      strength: "strong" as const,
    },
  };
  const attempt = (
    ordinal: number,
    fields: Partial<OrchestrationV2RunAttempt> = {},
  ): OrchestrationV2RunAttempt => ({
    id: RunAttemptId.make(`attempt-${ordinal}`),
    nativeThreadId: "native-b",
    runId: RunId.make(`run-${ordinal}`),
    attemptOrdinal: 1,
    rootNodeId: NodeId.make("node"),
    providerInstanceId: "claude" as never,
    providerThreadId: target.id,
    providerTurnId: null,
    reason: "initial",
    status: "completed",
    startedAt: at(ordinal),
    completedAt: at(ordinal),
    ...fields,
  });
  const runs = (rolledBack: ReadonlyArray<number>) =>
    [1, 2, 3, 4, 5].map((ordinal) => ({
      id: RunId.make(`run-${ordinal}`),
      status: rolledBack.includes(ordinal) ? "rolled_back" : "completed",
    })) as never;

  it("keeps only root turns of the current native conversation that were not rewound", () => {
    const turns = [
      turn(1, 170_000),
      turn(2, 20_000),
      turn(3, 180_000),
      { ...turn(4, 190_000), nodeId: NodeId.make("subagent") },
      turn(5, 40_000),
    ];
    const kept = conversationTurns(
      {
        providerTurns: turns,
        attempts: [
          attempt(1, { nativeThreadId: "native-a" }),
          attempt(2),
          attempt(3),
          attempt(4),
          attempt(5),
        ],
        runs: runs([3]),
      },
      target,
    );
    expect(kept.map(({ ordinal }) => ordinal)).toEqual([2, 5]);
  });

  it("has no turns for a conversation without a native identity", () => {
    expect(
      conversationTurns(
        { providerTurns: [turn(1, 170_000)], attempts: [attempt(1)], runs: runs([]) },
        { id: target.id, nativeThreadRef: null },
      ),
    ).toEqual([]);
  });
});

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
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";

import { briefUpkeepDue, compactionPoint, conversationTurns } from "./briefUpkeep.ts";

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
const sentOn = (ordinal: number, windowStart = -Infinity) => ({
  attemptId: RunAttemptId.make(`attempt-${ordinal}`),
  windowStart,
});
const briefAt = (hour: number) => ({ updatedAt: DateTime.formatIso(at(hour)) });

describe("briefUpkeepDue", () => {
  it.each([
    {
      name: "asks for a missing brief once usage crosses the threshold",
      turns: [turn(1, 60_000), turn(2, 160_000)],
      expected: { percent: 80, missing: true, windowStart: -Infinity },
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
      expected: { percent: 85, missing: false, windowStart: -Infinity },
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
      expected: { percent: 88, missing: true, windowStart: -Infinity },
    },
    {
      name: "asks again when the turn that carried it failed",
      turns: [turn(2, 160_000), turn(3, 175_000, "failed")],
      sent: sentOn(3),
      expected: { percent: 88, missing: true, windowStart: -Infinity },
    },
    {
      name: "still asks when completed turns since the crossing never carried it",
      turns: [turn(2, 160_000), turn(3, 175_000)],
      expected: { percent: 88, missing: true, windowStart: -Infinity },
    },
    {
      name: "asks again in a new window though an earlier window's request completed",
      turns: [turn(1, 170_000), turn(3, 30_000), turn(4, 165_000)],
      compactedAt: [DateTime.toEpochMillis(at(2))],
      sent: sentOn(1),
      expected: { percent: 83, missing: true, windowStart: DateTime.toEpochMillis(at(2)) },
    },
    {
      name: "counts a jump past the threshold that an earlier turn missed",
      turns: [turn(1, 40_000), turn(2, 190_000)],
      expected: { percent: 95, missing: true, windowStart: -Infinity },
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
      expected: { percent: 84, missing: true, windowStart: -Infinity },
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
      expected: { percent: 60, missing: true, windowStart: -Infinity },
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
      expected: { percent: 80, missing: false, windowStart: -Infinity },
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

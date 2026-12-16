import { describe, expect, it } from "@effect/vitest";
import {
  NodeId,
  type OrchestrationV2ProviderTurn,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";

import { briefUpkeepDue } from "./briefUpkeep.ts";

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
      name: "measures against the provider's compaction point",
      turns: [turn(1, 120_000)],
      compactAt: 150_000,
      expected: { percent: 80, missing: true, windowStart: -Infinity },
    },
    {
      name: "ignores turns without usage",
      turns: [turn(1, null), turn(2, null)],
      expected: null,
    },
  ])("$name", ({ turns, brief, sent, compactedAt, compactAt, expected }) => {
    expect(
      briefUpkeepDue({
        turns,
        compactedAt: compactedAt ?? [],
        compactAt,
        brief: brief ?? null,
        sent,
      }),
    ).toEqual(expected);
  });
});

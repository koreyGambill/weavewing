import { assert } from "@effect/vitest";
import type { ProviderReplayTranscript } from "@weave/contracts";

import type { OrchestratorV2ScenarioResult } from "../../OrchestratorScenario.ts";
import { projectionFor } from "../shared.ts";
import { assertSimpleOutput } from "./codex_output.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function lastPiResponseData(transcript: ProviderReplayTranscript, command: string): unknown {
  const frame = transcript.entries
    .flatMap((entry) => (entry.type === "emit_inbound" ? [entry.frame] : []))
    .findLast(
      (candidate) =>
        field(candidate, "type") === "response" && field(candidate, "command") === command,
    );
  assert.isDefined(frame, `transcript must record a ${command} response`);
  return field(frame, "data");
}

/** Settled Pi usage uses each recorded get_session_stats response in order, not the last streaming total. */
export function assertPiSettledTokenUsage(
  result: OrchestratorV2ScenarioResult,
  transcript: ProviderReplayTranscript,
) {
  const stats = transcript.entries.flatMap((entry) =>
    entry.type === "emit_inbound" &&
    field(entry.frame, "type") === "response" &&
    field(entry.frame, "command") === "get_session_stats"
      ? [field(entry.frame, "data")]
      : [],
  );
  // A turn keeps its first streamed input counts; Pi's settled stats are cumulative.
  const firstInputs: Array<{ readonly input: number; readonly cached: unknown }> = [];
  let awaitingFirstInput = false;
  for (const entry of transcript.entries) {
    if (entry.type === "expect_outbound" && field(entry.frame, "type") === "prompt") {
      awaitingFirstInput = true;
    } else if (awaitingFirstInput && entry.type === "emit_inbound") {
      const usage = field(entry.frame, "usage");
      const input = field(usage, "input");
      if (typeof input === "number" && input > 0) {
        firstInputs.push({ input, cached: field(usage, "cacheRead") });
        awaitingFirstInput = false;
      }
    }
  }
  const turns = projectionFor(result, transcript.scenario).providerTurns;
  assert.lengthOf(turns, stats.length);
  assert.lengthOf(firstInputs, stats.length);
  for (const [index, turn] of turns.entries()) {
    const contextUsage = field(stats[index], "contextUsage");
    const tokens = field(stats[index], "tokens");
    const { updatedAt: _updatedAt, ...tokenUsage } = turn.tokenUsage ?? { updatedAt: "" };
    assert.deepEqual(tokenUsage, {
      usedTokens: field(contextUsage, "tokens"),
      maxTokens: field(contextUsage, "contextWindow"),
      inputTokens: field(tokens, "input"),
      firstInputTokens: firstInputs[index]?.input,
      firstCachedInputTokens: firstInputs[index]?.cached,
      cachedInputTokens: field(tokens, "cacheRead"),
      outputTokens: field(tokens, "output"),
    });
  }
}

export function assertPiSimpleOutput(
  result: OrchestratorV2ScenarioResult,
  transcript: ProviderReplayTranscript,
) {
  assertSimpleOutput(result, transcript);
  const projection = projectionFor(result, transcript.scenario);

  const recordedThinking = transcript.entries.flatMap((entry) => {
    const update = field(
      entry.type === "emit_inbound" ? entry.frame : undefined,
      "assistantMessageEvent",
    );
    return field(update, "type") === "thinking_end" ? [field(update, "content")] : [];
  });
  assert.lengthOf(recordedThinking, 1, "the recording must stream one thinking block");
  assert.deepEqual(
    projection.turnItems.flatMap((item) => (item.type === "reasoning" ? [item.text] : [])),
    recordedThinking,
    "Pi thinking deltas must project as one reasoning item with the recorded text",
  );

  assertPiSettledTokenUsage(result, transcript);
  const [turn] = projection.providerTurns;

  // Pi streams cumulative usage, initially zeros until the provider reports.
  const streamedTotals = transcript.entries.flatMap((entry) =>
    entry.type === "emit_inbound" && field(entry.frame, "type") === "message_update"
      ? [field(field(entry.frame, "usage"), "totalTokens")]
      : [],
  );
  const liveUsage = result.domainEvents.flatMap((event) =>
    event.type === "provider-turn.updated" &&
    event.payload.status === "running" &&
    event.payload.tokenUsage !== undefined
      ? [event.payload.tokenUsage.usedTokens]
      : [],
  );
  assert.deepEqual(liveUsage, [...new Set(streamedTotals.filter((total) => total !== 0))]);

  const entries = field(lastPiResponseData(transcript, "get_entries"), "entries");
  const userEntryId = (Array.isArray(entries) ? entries : [])
    .filter(
      (entry) =>
        field(entry, "type") === "message" && field(field(entry, "message"), "role") === "user",
    )
    .map((entry) => field(entry, "id"))
    .at(0);
  assert.isString(userEntryId);
  assert.equal(turn?.nativeTurnRef?.nativeId, userEntryId);
  assert.equal(turn?.nativeTurnRef?.strength, "strong");
}

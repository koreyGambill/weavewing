import { RunId, ThreadId, type ThreadInsights, type ThreadUsagePoint } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { recordingRunUsage } from "./WorkmapEvidence.logic";

it("keeps exact run usage partial and excludes cache double counting and unrelated points", () => {
  const runId = RunId.make("recording-run");
  const otherRun = RunId.make("other-run");
  const threadId = ThreadId.make("recording-thread");
  const point: ThreadUsagePoint = {
    runId,
    turnId: "turn",
    ordinal: 1,
    at: "2026-01-01T00:00:00.000Z",
    status: "partial",
    inputTokens: 500,
    cachedInputTokens: 300,
    cacheCreationTokens: 0,
    outputTokens: null,
    reasoningTokens: null,
    otherInputTokens: null,
    otherOutputTokens: null,
    providerInstanceId: null,
    localCommand: false,
    hasSubagents: false,
  };
  const data: ThreadInsights = {
    threadId,
    selectedRunId: runId,
    runs: [{ id: runId, ordinal: 2, startedAt: null }],
    loads: [],
    footprints: [],
    usage: [
      point,
      { ...point, runId: otherRun, inputTokens: 9000, outputTokens: 9000 },
      { ...point, runId: null, inputTokens: 8000, outputTokens: 8000 },
      { ...point, localCommand: true, inputTokens: 7000, outputTokens: 7000 },
    ],
    estimateMethod: "",
  };
  expect(recordingRunUsage(data, threadId, runId)?.totals).toEqual({
    input: 500,
    output: null,
    complete: false,
    measuredTurns: 1,
  });
  expect(recordingRunUsage(data, threadId, otherRun)).toBeNull();
  expect(recordingRunUsage(data, ThreadId.make("other-thread"), runId)).toBeNull();
});

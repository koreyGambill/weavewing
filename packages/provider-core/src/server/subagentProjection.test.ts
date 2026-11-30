import {
  MessageId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  delegatedTaskProgress,
  subagentThreadTitle,
  withExecutedModelNote,
} from "./subagentProjection.ts";

describe("subagentThreadTitle", () => {
  it("clips a long prompt without splitting a surrogate pair", () => {
    const title = (prompt: string) =>
      subagentThreadTitle({ parentTitle: "Parent", prompt, ordinal: 1 });

    expect(title(`${"a".repeat(68)}😀 and more work.`)).toBe(`${"a".repeat(68)}...`);
    expect(title(`${"a".repeat(67)}😀 and more work.`)).toBe(`${"a".repeat(67)}😀...`);
  });
});

it.each([
  ["[react 1:ack]", "[react 1:ack]"],
  [
    "[react 1:ack]\nDone.",
    "Requested model requested; the provider reported running executed.\n\nDone.",
  ],
  ["Done.", "Requested model requested; the provider reported running executed.\n\nDone."],
  [
    "Ordinary result.",
    "Requested model requested; the provider reported running executed.\n\nOrdinary result.",
  ],
])("annotates result text when the executed model differs: %s", (result, expected) => {
  expect(withExecutedModelNote(result, "requested", "executed")).toBe(expected);
});

it("holds a completed delegated turn until its checkpoint settles", () => {
  const now = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
  const instanceId = ProviderInstanceId.make("codex");
  const run: OrchestrationV2Run = {
    id: RunId.make("delegate-run"),
    threadId: ThreadId.make("delegate-thread"),
    ordinal: 1,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "test" },
    providerThreadId: null,
    userMessageId: MessageId.make("delegate-input"),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: now,
    startedAt: now,
    completedAt: now,
    checkpointId: null,
    contextHandoffId: null,
  };
  const projection = { messages: [], providerThreads: [], subagents: [] };
  expect(
    delegatedTaskProgress({ ...projection, runs: [{ ...run, checkpointPending: true }] }),
  ).toMatchObject({ state: "working", resultRun: undefined });
  expect(delegatedTaskProgress({ ...projection, runs: [run] })).toMatchObject({
    state: "result_available",
    resultRun: run,
  });
});

import {
  MessageId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2Run,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  delegatedTaskProgress,
  subagentHoldsCompletion,
  subagentThreadTitle,
  deliveredResultText,
  withExecutedModelNote,
} from "./subagentProjection.ts";

describe("subagentThreadTitle", () => {
  it("ends a long prompt at a whole word, and never inside a surrogate pair", () => {
    const title = (prompt: string) =>
      subagentThreadTitle({ parentTitle: "Parent", prompt, ordinal: 1 });

    expect(
      title("Check whether concurrent archive readers get every entry, including the last file"),
    ).toBe("Check whether concurrent archive readers get every entry, including the…");
    expect(title(`${"a".repeat(70)}😀😀 and more work.`)).toBe(`${"a".repeat(70)}😀…`);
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

it.each([
  { delivery: { state: "pending" }, holds: true },
  { delivery: { state: "claimed" }, holds: true },
  { delivery: { state: "delivered" }, holds: false },
  // No wake will bring it, so a lead that is itself a helper would otherwise never finish.
  { delivery: { state: "pending", startFailed: true }, holds: false },
] as const)(
  "a helper's own report $delivery holds its turn open: $holds",
  ({ delivery, holds }) => {
    expect(
      subagentHoldsCompletion({
        status: "completed",
        completionDelivery: { ...delivery, observedByRunId: null },
      }),
    ).toBe(holds);
  },
);

it("names what a helper delivered through its tools, and how to open it", () => {
  const threadId = ThreadId.make("thread:helper");
  const artifact = { threadId, id: "doc-1", title: "Plan" };
  const items = [
    { id: "i1", toolName: "mcp__weave__artifact_write", output: artifact },
    {
      id: "i2",
      toolName: "mcp__weave__weave_thread_send_attachments",
      input: { attachments: [{ name: "before.png" }, { name: "after.png" }] },
      output: { threadId: "thread:lead", messageId: "message:files" },
    },
    { id: "i3", toolName: "image_gen.imagegen", output: { savedPath: "/work/logo.png" } },
    {
      id: "i4",
      toolName: "mcp__weave__artifact_write",
      output: { ...artifact, title: "Plan\nv2" },
    },
    { id: "i5", toolName: "mcp__weave__html_render", output: { isError: true, error: "No page" } },
    { id: "i6", toolName: "mcp__other__artifact_write", output: artifact },
    { id: "i7", toolName: "mcp__weave__weave_thread_read", output: artifact },
  ];
  expect(deliveredResultText(items, { threadId })?.split("\n")).toEqual([
    "The helper wrote no report, but delivered:",
    '- files "before.png, after.png". Open it: weave_thread_read with threadId thread:helper and itemId i2',
    '- picture, saved at "/work/logo.png". Open it: weave_thread_read with threadId thread:helper and itemId i3',
    '- document "Plan v2". Open it: artifact_read with threadId thread:helper and id doc-1',
  ]);
  expect(deliveredResultText(items.slice(4), { threadId })).toBeUndefined();
});

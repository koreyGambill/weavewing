import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  OrchestratorMcpDelegateTaskInput,
  OrchestratorMcpDelegateTaskResult,
  OrchestratorMcpThreadWaitResult,
  OrchestratorMcpThreadGroupUpdateInput,
  OrchestratorMcpThreadSendInput,
} from "./orchestratorMcp.ts";
import { ThreadTurnOrigin } from "./orchestrationV2.ts";

const decodeDelegateTaskInput = Schema.decodeUnknownSync(OrchestratorMcpDelegateTaskInput);
const decodeDelegateTaskResult = Schema.decodeUnknownSync(OrchestratorMcpDelegateTaskResult);
const decodeThreadGroupUpdate = Schema.decodeUnknownSync(OrchestratorMcpThreadGroupUpdateInput);
const decodeThreadWaitResult = Schema.decodeUnknownSync(OrchestratorMcpThreadWaitResult);
const decodeThreadSendInput = Schema.decodeUnknownSync(OrchestratorMcpThreadSendInput);
const { parent: _parent, ...olderOriginFields } = ThreadTurnOrigin.fields;
const decodeOlderOrigin = Schema.decodeUnknownSync(Schema.Struct(olderOriginFields));

describe("orchestrator MCP contracts", () => {
  it("requires versioned goal decision writes and strips supplied actor identity", () => {
    const groupId = "21000000-0000-4000-8000-000000000001";
    const decisionId = "22000000-0000-4000-8000-000000000001";
    const decision = {
      kind: "product",
      choice: "Keep CSV export",
      rationale: "Customers import it into spreadsheets.",
      decidedBy: "user",
    };
    const record = { action: "record_decision", groupId, decisionId, expectedVersion: 0, decision };
    expect(
      decodeThreadGroupUpdate({
        ...record,
        actor: { kind: "user" },
        decision: { ...decision, recordedBy: { kind: "user" } },
      }),
    ).toEqual(record);
    const cited = { ...record, decision: { ...decision, source: { messageId: "message" } } };
    expect(decodeThreadGroupUpdate(cited)).toEqual(cited);
    expect(() => decodeThreadGroupUpdate({ ...record, expectedVersion: undefined })).toThrow();
    const withdraw = { action: "withdraw_decision", groupId, decisionId, expectedVersion: 1 };
    expect(decodeThreadGroupUpdate(withdraw)).toEqual(withdraw);
    expect(() => decodeThreadGroupUpdate({ ...withdraw, expectedVersion: 0 })).toThrow();
  });

  it("requires a document link revision and strips authority over user loading choices", () => {
    const change = {
      action: "set_document_loading",
      groupId: "21000000-0000-4000-8000-000000000001",
      linkId: "23000000-0000-4000-8000-000000000001",
      expectedRevision: 2,
      choice: "summary",
    };
    expect(
      decodeThreadGroupUpdate({
        ...change,
        actor: { kind: "user" },
        userPinned: true,
        userChoice: "full",
      }),
    ).toEqual(change);
    expect(() => decodeThreadGroupUpdate({ ...change, expectedRevision: undefined })).toThrow();
    expect(() => decodeThreadGroupUpdate({ ...change, expectedRevision: 0 })).toThrow();
  });

  it("decodes cross-provider delegated task requests and durable results", () => {
    const request = decodeDelegateTaskInput({
      task: "Inspect the workspace and report the result.",
      target: {
        providerInstanceId: "claudeAgent",
        model: "claude-sonnet-4-6",
      },
      mode: "wait",
      timeoutMs: 5_000,
      clientRequestId: "delegate-1",
      runtimeMode: "inherit",
      interactionMode: "inherit",
    });
    const result = decodeDelegateTaskResult({
      taskId: "node-task-1",
      childThreadId: "thread-child-1",
      childRunId: "run-child-1",
      childNodeId: "node-task-1",
      status: "completed",
      workState: "result_available",
      hasPendingChildRuns: false,
      providerInstanceId: "claudeAgent",
      model: "claude-sonnet-4-6",
      summary: "Workspace inspected.",
      resultContextTransferId: "context-transfer-result-1",
      latestTerminalRunId: "run-child-1",
      latestTerminalStatus: "completed",
      latestTerminalSummary: "Workspace inspected.",
      latestTerminalResultContextTransferId: "context-transfer-result-1",
      hasPendingQuestion: false,
      pendingApproval: null,
      waitTimedOut: false,
    });

    expect(request.target?.providerInstanceId).toBe("claudeAgent");
    expect(result.status).toBe("completed");
    expect(result.summary).toBe("Workspace inspected.");
    expect(result.pendingApproval).toBeNull();
    const pendingApproval = {
      requestId: "request-approval-1",
      kind: "command",
      runId: "run-child-1",
    };
    expect(
      decodeDelegateTaskResult({
        ...result,
        pendingApproval: { ...pendingApproval, input: { command: "private command" } },
      }).pendingApproval,
    ).toEqual(pendingApproval);
    expect(() =>
      decodeDelegateTaskResult({
        ...result,
        pendingApproval: { ...pendingApproval, kind: "user_input" },
      }),
    ).toThrow();
  });

  it("accepts only bounded Unicode request IDs for group updates", () => {
    const request = { action: "clear_lead", groupId: "a4f8b337-2022-41d7-bfd5-5a365b209731" };
    expect(
      decodeThreadGroupUpdate({ ...request, clientRequestId: "a".repeat(254) + "😀" })
        .clientRequestId,
    ).toBe("a".repeat(254) + "😀");
    for (const clientRequestId of ["a".repeat(257), "\uD800"]) {
      expect(() => decodeThreadGroupUpdate({ ...request, clientRequestId })).toThrow();
    }
  });

  it("decodes a running-task next written by another version", () => {
    const next = "Completion wakes this thread, so end your turn. Do not wait on it or poll it.";
    expect(
      decodeThreadWaitResult({
        threadId: "thread-child-1",
        runId: "run-child-1",
        status: "running",
        timedOut: true,
        next,
      }).next,
    ).toBe(next);
  });
});

describe("thread send origin parent across versions", () => {
  const origin = {
    kind: "thread",
    event: "message",
    title: "Worker",
    threadId: "thread:worker",
    environmentId: "environment:laptop",
  };
  const parent = { threadId: "thread:lead", environmentId: "environment:laptop", title: "Lead" };

  it("decodes an origin from an older sender that names no parent", () => {
    const decoded = decodeThreadSendInput({
      threadId: "thread:receiver",
      message: "Done.",
      origin,
    });
    expect(decoded.origin).toEqual(origin);
  });

  it("an older receiver, whose origin has no parent, accepts and drops one", () => {
    const decoded = decodeOlderOrigin({ ...origin, parent });
    expect(decoded).toEqual(origin);
  });

  it("refuses a parent title longer than the bound", () => {
    expect(() =>
      decodeThreadSendInput({
        threadId: "thread:receiver",
        message: "Done.",
        origin: { ...origin, parent: { ...parent, title: "x".repeat(513) } },
      }),
    ).toThrow();
  });

  it("carries the parent to a current receiver", () => {
    const decoded = decodeThreadSendInput({
      threadId: "thread:receiver",
      message: "Done.",
      origin: { ...origin, parent },
    });
    expect(decoded.origin?.parent).toEqual(parent);
  });
});

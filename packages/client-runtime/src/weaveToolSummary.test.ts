import { EnvironmentId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";
import { compactDynamicToolOutput, compactWeaveMessageInput } from "@weave/shared/toolOutput";

import { messageThreadParent } from "./userMessage.ts";
import {
  outgoingWeaveMessage,
  outgoingWeaveMessageLabel,
  summarizeWeaveToolCalls,
  type WeaveToolSummaryCall,
} from "./weaveToolSummary.ts";

function completed(input: unknown, output?: unknown): WeaveToolSummaryCall {
  return { input, output, outcome: "completed" };
}

describe("summarizeWeaveToolCalls", () => {
  it.each([
    [
      "mcp__weave__weave_thread_send",
      { threadId: "target", message: "Hello" },
      { structuredContent: { threadId: "target" } },
    ],
    [
      "weave.weave_thread_send",
      JSON.stringify({ threadId: "target", message: "Hello" }),
      [{ type: "text", text: '{"threadId":"target"}' }],
    ],
    [
      "mcp__weave_direct__weave_thread_send",
      { threadId: "target", message: "Hello" },
      { content: [{ text: { text: '{"threadId":"target"}' } }] },
    ],
    [
      "weave/weave_thread_send",
      { toolName: "weave_thread_send", args: { threadId: "target", message: "Hello" } },
      '{"threadId":"target"}',
    ],
    [
      "weave-session_1_weave_thread_send",
      { threadId: "target", message: "Hello" },
      { threadId: "target" },
    ],
    [
      "mcp__weave__weave_thread_send_attachments",
      { threadId: "target", message: "Hello", attachments: [{ attachmentId: "upload" }] },
      { threadId: "target" },
    ],
  ])("extracts an outgoing message from %s", (name, input, output) => {
    for (const result of [output, compactDynamicToolOutput(output, name)]) {
      expect(outgoingWeaveMessage(name, completed(input, result))).toMatchObject({
        threadId: "target",
        body: "Hello",
        event: "sent",
        relationship: "to peer thread",
        noReply: false,
      });
    }
  });

  it("resolves launched and delegated threads, including remote children and failed child work", () => {
    expect(
      outgoingWeaveMessage(
        "mcp__weave__weave_thread_launch",
        completed({ message: "Start here", environmentId: "remote" }, { threadId: "new" }),
      ),
    ).toMatchObject({
      threadId: "new",
      environmentId: "remote",
      body: "Start here",
      noReply: true,
    });
    expect(
      outgoingWeaveMessage(
        "weave.delegate_task",
        completed({ task: "Review this" }, { childThreadId: "child", status: "failed" }),
      ),
    ).toMatchObject({
      threadId: "child",
      body: "Review this",
      relationship: "delegated task",
      event: "sent",
    });
    expect(
      outgoingWeaveMessage(
        "delegate_task",
        completed(
          { task: "Review remotely", target: { environmentId: "wrong" } },
          { childThreadId: null, remoteChild: { environmentId: "remote", threadId: "child" } },
        ),
      ),
    ).toMatchObject({ threadId: "child", environmentId: "remote" });
    for (const link of ["weave-thread://v2/linked/new", "<weave-thread://v2/linked/new>"]) {
      expect(
        outgoingWeaveMessage(
          "weave_thread_launch",
          completed({ message: "Launch" }, { link, threadId: "new" }),
        ),
      ).toMatchObject({ threadId: "new", environmentId: "linked" });
    }
    expect(
      outgoingWeaveMessage(
        "weave_thread_launch",
        completed({ title: "Idle" }, { threadId: "idle" }),
      ),
    ).toBeNull();
    expect(
      outgoingWeaveMessage("other.weave_thread_send", completed({ threadId: "x", message: "Hi" })),
    ).toBeNull();
  });

  it("preserves replies, queued delivery and no-reply sends without reading message JSON as metadata", () => {
    expect(
      outgoingWeaveMessage(
        "weave_thread_send",
        completed(
          { threadId: "target", message: '{"threadId":"fake"}', reply: false },
          { delivery: "queued" },
        ),
      ),
    ).toMatchObject({
      threadId: "target",
      body: '{"threadId":"fake"}',
      noReply: true,
      event: "queued",
    });
    expect(
      outgoingWeaveMessage(
        "weave_thread_send",
        completed({ threadId: "target", message: "Answer", origin: { event: "reply" } }),
      ),
    ).toMatchObject({ event: "reply" });
    expect(
      outgoingWeaveMessage(
        "weave_thread_send",
        completed({ threadId: "target", message: "FYI", origin: { reply: "not expected" } }),
      ),
    ).toMatchObject({ noReply: true });
    expect(
      outgoingWeaveMessage(
        "weave_thread_send",
        completed(
          { threadId: "target", message: "Question", origin: { reply: "not expected" } },
          { reply: true },
        ),
      ),
    ).toMatchObject({ noReply: false });
  });

  it.each([
    [{ isError: true, content: [{ type: "text", text: "Permission denied" }] }, "completed"],
    [
      [{ type: "text", text: '{"_tag":"OrchestratorMcpFailure","message":"Permission denied"}' }],
      "completed",
    ],
    [{ is_error: true, content: "Permission denied" }, "completed"],
    ["Permission denied", "failed"],
  ] as const)("keeps a failed or refused send distinct from delivery: %j", (output, outcome) => {
    const call = {
      input: { threadId: "target", message: "Hello" },
      output,
      outcome,
    };
    for (const result of [
      output,
      compactDynamicToolOutput(output, "weave_thread_send", outcome === "failed"),
    ]) {
      expect(outgoingWeaveMessage("weave_thread_send", { ...call, output: result })).toMatchObject({
        event: "failed",
        error: "Permission denied",
        body: "Hello",
      });
    }
  });

  it("keeps unfinished calls as tool rows and failed launches without a target as failed sends", () => {
    expect(
      outgoingWeaveMessage("weave_thread_send", {
        input: { threadId: "target", message: "Hello" },
        output: undefined,
        outcome: "unfinished",
      }),
    ).toBeNull();
    expect(
      outgoingWeaveMessage("weave_thread_launch", {
        input: { title: "Review", message: "Hello" },
        output: "Refused",
        outcome: "failed",
      }),
    ).toMatchObject({ threadId: null, event: "failed", error: "Refused" });
  });

  it.each([
    [
      "delegate_task",
      { task: "Review" },
      { childThreadId: "child" },
      { threadId: "child", relationship: "delegated task" },
    ],
    [
      "delegate_task",
      { task: "Review" },
      { remoteChild: { threadId: "child", environmentId: "remote" } },
      { threadId: "child", environmentId: "remote" },
    ],
    [
      "weave_thread_send",
      { message: "Hello", threadId: "target" },
      { delivery: "queued", reply: false },
      { event: "queued", noReply: true },
    ],
    [
      "weave_thread_launch",
      { message: "Hello" },
      { threadId: "target", link: "<weave-thread://v2/remote/target>" },
      { threadId: "target", environmentId: "remote" },
    ],
    [
      "weave_thread_send",
      { message: "Hello", threadId: "target" },
      { isError: true, content: [{ text: "Permission denied" }] },
      { event: "failed", error: "Permission denied" },
    ],
  ])("extracts %s metadata retained on the timeline wire", (name, input, output, expected) => {
    expect(
      outgoingWeaveMessage(name, completed(input, compactDynamicToolOutput(output, name))),
    ).toMatchObject(expected);
  });

  it.each(["weave_thread_send", "weave_thread_launch", "delegate_task"])(
    "retains a bounded message preview for oversized %s input",
    (name) => {
      const key = name === "delegate_task" ? "task" : "message";
      const input = {
        [key]: "A long message. ".repeat(2000),
        threadId: "target",
        environmentId: "remote",
        reply: false,
        origin: { event: "reply" },
      };
      for (const value of [input, JSON.stringify(input), { toolName: name, args: input }]) {
        const compact = compactWeaveMessageInput(name, value);
        const message = outgoingWeaveMessage(name, completed(compact));
        expect(message).toMatchObject({
          threadId: "target",
          environmentId: "remote",
          event: "reply",
          noReply: true,
        });
        expect(message?.body).toContain("A long message.");
        expect(message?.body).toContain("Open tool details for the full message.");
        expect(JSON.stringify(compact).length).toBeLessThan(2000);
      }
    },
  );

  it("reads provider result envelopes without treating JSON in the message as result data", () => {
    const result = { messageId: "message-1", threadId: "actual-thread" };
    const json = JSON.stringify(result);
    const outputs = [
      result,
      { structuredContent: result },
      [{ type: "text", text: json }],
      { content: [{ text: { text: json } }], isError: false },
      json,
    ];
    const calls = outputs.map((output) =>
      completed(
        {
          toolName: "weave_thread_send",
          args: { threadId: "input-thread", message: '{"threadId":"fake"}' },
        },
        output,
      ),
    );
    expect(summarizeWeaveToolCalls("thread-send", calls).label).toBe("Sent 1 message to 1 thread");
    expect(
      summarizeWeaveToolCalls("thread-send", [
        completed({ toolName: "weave_thread_send", args: { threadId: "input-thread" } }),
        completed({ threadId: "input-thread" }),
      ]).label,
    ).toBe("Sent 2 messages to 1 thread");
  });

  it("counts the questions an ask created from the raw or compact result", () => {
    const raw = [{ type: "text", text: '{"ids":["Q1","Q2"]}' }];
    for (const output of [raw, compactDynamicToolOutput(raw, "question_ask")]) {
      expect(summarizeWeaveToolCalls("thread-question-ask", [completed({}, output)]).label).toBe(
        "Asked 2 questions",
      );
    }
  });

  it("counts the pull requests batch link and unlink calls changed", () => {
    const urls = ["https://github.com/o/r/pull/1", "https://github.com/o/r/pull/1", "not-a-pr"];
    const links = completed({ urls }, { linkedCount: 1 });
    expect(summarizeWeaveToolCalls("link-pr", [links, completed({ number: 3 })]).label).toBe(
      "Linked 2 pull requests",
    );
    expect(summarizeWeaveToolCalls("link-pr", [completed({ urls }, {})]).label).toBe(
      "Linked pull requests",
    );
    const batch = completed({ states: ["merged"] }, { unlinkedCount: 2 });
    expect(summarizeWeaveToolCalls("unlink-pr", [batch, completed({ number: 3 })]).label).toBe(
      "Unlinked 3 pull requests",
    );
    const uncounted = completed({ states: ["merged"] }, { isError: false });
    expect(summarizeWeaveToolCalls("unlink-pr", [uncounted]).label).toBe("Unlinked pull requests");
  });

  it("excludes failed and unfinished sends even if the provider reports completed", () => {
    const calls: WeaveToolSummaryCall[] = [
      completed({ threadId: "success" }, { messageId: "ok", threadId: "success" }),
      completed(
        { threadId: "failed" },
        { isError: true, structuredContent: { threadId: "failed" } },
      ),
      completed({ threadId: "failed" }, [
        { type: "text", text: JSON.stringify({ _tag: "OrchestratorMcpFailure" }) },
      ]),
      { input: { threadId: "cancelled" }, output: undefined, outcome: "unfinished" },
    ];
    expect(summarizeWeaveToolCalls("thread-send", calls)).toEqual({
      label: "Sent 1 message to 1 thread",
      failedCount: 2,
    });
    expect(summarizeWeaveToolCalls("thread-send", [calls[1]!])).toEqual({
      label: "Tried to send 1 message to 1 thread",
      failedCount: 1,
    });
  });

  it("does not confuse a child's failure or wait timeout with failure of the orchestration call", () => {
    const failedChild = { taskId: "task-1", status: "failed", summary: "command not found" };
    expect(
      summarizeWeaveToolCalls("delegate", [completed({}, failedChild), completed({}, failedChild)]),
    ).toEqual({
      label: "Delegated 1 task",
      failedCount: 0,
    });
    expect(
      summarizeWeaveToolCalls(
        "task-status",
        Array.from({ length: 4 }, () => completed({ taskId: "task-1" }, failedChild)),
      ).label,
    ).toBe("Checked task status 4 times");
    expect(
      summarizeWeaveToolCalls("thread-wait", [
        completed({ threadId: "thread-1" }, { threadId: "thread-1", timedOut: true }),
      ]),
    ).toEqual({
      label: "Waited on 1 thread",
      failedCount: 0,
    });
  });
});

describe("outgoingWeaveMessageLabel", () => {
  it("distinguishes the sender's child from peers and another parent's delegated task", () => {
    const source = {
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("parent"),
    };
    const child = {
      delegatedFrom: null,
      lineage: {
        parentThreadId: source.threadId,
        rootThreadId: source.threadId,
        relationshipToParent: "subagent" as const,
      },
    };
    const peer = outgoingWeaveMessage(
      "weave_thread_send",
      completed(
        { threadId: "target", message: "Follow up" },
        { threadId: "target", taskId: "follow-up" },
      ),
    );
    const delegated = outgoingWeaveMessage(
      "delegate_task",
      completed({ task: "Review" }, { childThreadId: "child" }),
    );
    expect(peer).not.toBeNull();
    expect(delegated).not.toBeNull();
    if (peer === null || delegated === null) throw new Error("Expected outgoing messages");
    const target = { environmentId: source.environmentId, threadId: ThreadId.make("target") };
    const localParent = messageThreadParent(target, child);
    const remoteParent = messageThreadParent(
      { ...target, environmentId: EnvironmentId.make("remote") },
      child,
    );
    const externalParent = messageThreadParent(target, null, {
      threadId: ThreadId.make("other"),
      title: "Release lead",
    });
    expect(outgoingWeaveMessageLabel(peer, source, null)).toBe("Sent to thread");
    expect(outgoingWeaveMessageLabel(peer, source, localParent)).toBe("Sent to your subagent");
    expect(outgoingWeaveMessageLabel(peer, source, externalParent)).toBe(
      "Sent to subagent of Release lead",
    );
    expect(outgoingWeaveMessageLabel(peer, source, remoteParent)).toBe(
      "Sent to another thread's subagent",
    );
    const delegatedParent = messageThreadParent(
      { ...target, environmentId: EnvironmentId.make("remote") },
      { ...child, delegatedFrom: { ...source, title: "Parent" } },
    );
    expect(outgoingWeaveMessageLabel(peer, source, delegatedParent)).toBe("Sent to your subagent");
    expect(outgoingWeaveMessageLabel(delegated, source, null)).toBe("Sent to your subagent");
    expect(outgoingWeaveMessageLabel({ ...peer, event: "failed" }, source, localParent)).toBe(
      "Tried to send to your subagent",
    );
  });
});

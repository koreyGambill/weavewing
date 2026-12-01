import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import type { RewindToReplyProjection } from "@t3tools/shared/orchestrationV2RewindToReply";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../../state/atom-registry";
import { beginThreadSubmission, threadSubmissionAtom } from "../../state/thread-submission";
import {
  resolveRewindWithSummaryState,
  rewindSummaryPresentation,
  rewindWithSummaryReply,
  runRewindWithSummary,
} from "./rewind-with-summary";

const THREAD = ThreadId.make("thread-a");
const RUN_1 = RunId.make("run-1");
const RUN_2 = RunId.make("run-2");
const REPLY_1 = MessageId.make("reply-1");
const REPLY_2 = MessageId.make("reply-2");

function run(id: RunId, ordinal: number, status = "completed") {
  return {
    id,
    ordinal,
    status,
    startedAt: "2026-01-01T00:00:00.000Z",
    providerThreadId: "provider-thread-a",
    activeAttemptId: `attempt-${ordinal}`,
  };
}

function reply(runId: RunId, messageId: MessageId, ordinal: number) {
  return {
    type: "assistant_message",
    runId,
    messageId,
    phase: "final_answer",
    streaming: false,
    status: "completed",
    providerTurnId: `provider-turn-${ordinal}`,
  };
}

function providerTurn(ordinal: number) {
  return {
    id: `provider-turn-${ordinal}`,
    runAttemptId: `attempt-${ordinal}`,
    ordinal,
    status: "completed",
    providerThreadId: "provider-thread-a",
    nativeTurnRef: { nativeId: `native-turn-${ordinal}` },
  };
}

// Two settled turns on one native conversation: reply 1 can be a rewind point, reply 2 cannot.
function projection(
  overrides: { readonly runs?: ReadonlyArray<ReturnType<typeof run>> } = {},
): RewindToReplyProjection {
  return {
    thread: {
      id: THREAD,
      activeProviderThreadId: "provider-thread-a",
      modelSelection: { instanceId: "instance-a", model: "model-a" },
    },
    runs: overrides.runs ?? [run(RUN_1, 1), run(RUN_2, 2)],
    attempts: [
      { id: "attempt-1", providerTurnId: "provider-turn-1" },
      { id: "attempt-2", providerTurnId: "provider-turn-2" },
    ],
    providerThreads: [
      {
        id: "provider-thread-a",
        providerInstanceId: "instance-a",
        providerSessionId: "session-a",
        nativeThreadRef: { strength: "strong", nativeId: "native-thread-a" },
      },
    ],
    providerTurns: [providerTurn(1), providerTurn(2)],
    providerSessions: [],
    runtimeRequests: [],
    contextTransfers: [],
    subagents: [],
    turnItems: [reply(RUN_1, REPLY_1, 1), reply(RUN_2, REPLY_2, 2)],
  } as unknown as RewindToReplyProjection;
}

const ready = {
  supported: true,
  live: true,
  thread: {
    lineage: { rootThreadId: THREAD, parentThreadId: null, relationshipToParent: null },
  },
  canOperate: true,
  projection: projection(),
  runId: RUN_1,
  messageId: REPLY_1,
  hasPendingSend: false,
  inFlightMessageId: null,
};

function projectedReply(
  item: Partial<Omit<ReturnType<typeof reply>, "runId">> & { readonly runId: RunId | null },
  sourceThreadId = THREAD,
): OrchestrationV2ProjectedTurnItem {
  return {
    sourceThreadId,
    item: { ...reply(RUN_1, REPLY_1, 1), ...item },
  } as unknown as OrchestrationV2ProjectedTurnItem;
}

describe("rewindWithSummaryReply", () => {
  it("offers a settled final reply of the thread on screen", () => {
    expect(rewindWithSummaryReply(THREAD, projectedReply({ runId: RUN_1 }))).toEqual({
      runId: RUN_1,
      messageId: REPLY_1,
    });
  });

  it.each([
    ["commentary", { runId: RUN_1, phase: "commentary" }],
    ["a partial answer", { runId: RUN_1, phase: "partial_answer" }],
    ["a streaming reply", { runId: RUN_1, streaming: true }],
    ["an unfinished reply", { runId: RUN_1, status: "running" }],
    ["a reply without a run", { runId: null }],
  ])("skips %s", (_label, item) => {
    expect(rewindWithSummaryReply(THREAD, projectedReply(item))).toBeNull();
  });

  it("skips a reply shown from another thread", () => {
    expect(
      rewindWithSummaryReply(THREAD, projectedReply({ runId: RUN_1 }, ThreadId.make("thread-b"))),
    ).toBeNull();
  });
});

describe("resolveRewindWithSummaryState", () => {
  it("is ready for a reply that later turns follow", () => {
    expect(resolveRewindWithSummaryState(ready)).toEqual({ kind: "ready" });
  });

  it.each([
    ["the environment cannot rewind with a summary", { supported: false }],
    ["this connection cannot operate the thread", { canOperate: false }],
    ["the thread has not loaded", { projection: null }],
    ["the reply ends the conversation", { runId: RUN_2, messageId: REPLY_2 }],
  ])("hides the action when %s", (_label, overrides) => {
    expect(resolveRewindWithSummaryState({ ...ready, ...overrides })).toEqual({ kind: "hidden" });
  });

  it.each([
    ["a side chat", { lineage: { ...ready.thread.lineage, sideChat: true } }],
    [
      "a subagent",
      {
        lineage: {
          ...ready.thread.lineage,
          parentThreadId: ThreadId.make("parent-thread"),
          relationshipToParent: "subagent" as const,
        },
      },
    ],
    [
      "a remotely delegated thread",
      {
        lineage: ready.thread.lineage,
        delegatedFrom: {
          environmentId: EnvironmentId.make("another-environment"),
          threadId: ThreadId.make("remote-parent-thread"),
          title: "Remote parent",
        },
      },
    ],
  ])("hides the action on %s", (_label, thread) => {
    expect(resolveRewindWithSummaryState({ ...ready, thread })).toEqual({ kind: "hidden" });
  });

  it("blocks while the thread is disconnected or catching up", () => {
    expect(resolveRewindWithSummaryState({ ...ready, live: false })).toEqual({
      kind: "blocked",
      reason: "Wait for the thread to reconnect and finish syncing before rewinding.",
    });
  });

  it("blocks while a turn runs", () => {
    const busy = projection({
      runs: [run(RUN_1, 1), run(RUN_2, 2), run(RunId.make("run-3"), 3, "running")],
    });
    expect(resolveRewindWithSummaryState({ ...ready, projection: busy })).toEqual({
      kind: "blocked",
      reason: "Finish the current turn and queued work before rewinding.",
    });
  });

  it("blocks while this client holds unsent queued messages for the thread", () => {
    expect(resolveRewindWithSummaryState({ ...ready, hasPendingSend: true })).toEqual({
      kind: "blocked",
      reason: "Finish the current turn and queued work before rewinding.",
    });
  });

  it("shows the running reply and blocks the others while a summary rewind runs", () => {
    expect(resolveRewindWithSummaryState({ ...ready, inFlightMessageId: REPLY_1 })).toEqual({
      kind: "running",
    });
    expect(
      resolveRewindWithSummaryState({ ...ready, inFlightMessageId: MessageId.make("reply-0") }),
    ).toEqual({
      kind: "blocked",
      reason: "A rewind with a summary is already running in this thread.",
    });
  });
});

describe("runRewindWithSummary", () => {
  const success = AsyncResult.success(undefined) as AtomCommandResult<unknown, unknown>;

  it("cannot start after confirmation while a send is preparing for the same thread", async () => {
    const threadKey = "env-a:thread-preparing";
    const release = beginThreadSubmission(threadKey, { kind: "send" });
    if (!release) throw new Error("Expected the send to own the thread");
    const rewind = vi.fn(async () => success);
    const request = { threadKey, messageId: REPLY_1, ready: () => true, rewind };

    try {
      await runRewindWithSummary(request);
      expect(rewind).not.toHaveBeenCalled();
    } finally {
      release();
    }

    await runRewindWithSummary(request);
    expect(rewind).toHaveBeenCalledOnce();
  });

  it("sends one rewind per thread at a time and releases the thread after", async () => {
    const threadKey = "env-a:thread-concurrent";
    let finish!: (result: AtomCommandResult<unknown, unknown>) => void;
    const rewind = vi.fn(
      () => new Promise<AtomCommandResult<unknown, unknown>>((resolve) => (finish = resolve)),
    );
    const first = runRewindWithSummary({
      threadKey,
      messageId: REPLY_1,
      ready: () => true,
      rewind,
    });
    expect(appAtomRegistry.get(threadSubmissionAtom(threadKey))).toEqual({
      kind: "rewind",
      messageId: REPLY_1,
    });
    expect(beginThreadSubmission(threadKey, { kind: "send" })).toBeNull();

    await expect(
      runRewindWithSummary({ threadKey, messageId: REPLY_1, ready: () => true, rewind }),
    ).resolves.toBeNull();
    expect(rewind).toHaveBeenCalledTimes(1);

    finish(success);
    await expect(first).resolves.toBeNull();
    expect(appAtomRegistry.get(threadSubmissionAtom(threadKey))).toBeUndefined();
  });

  it("does not send when the reply stopped being ready during confirmation", async () => {
    const rewind = vi.fn(async () => success);
    await runRewindWithSummary({
      threadKey: "env-a:thread-stale",
      messageId: REPLY_1,
      ready: () => false,
      rewind,
    });
    expect(rewind).not.toHaveBeenCalled();
  });

  it("returns the server's refusal and releases the thread", async () => {
    const threadKey = "env-a:thread-refused";
    const error = await runRewindWithSummary({
      threadKey,
      messageId: REPLY_1,
      ready: () => true,
      rewind: async () => AsyncResult.failure(Cause.fail(new Error("The summary turn failed."))),
    });
    expect(error).toBe("The summary turn failed.");
    expect(appAtomRegistry.get(threadSubmissionAtom(threadKey))).toBeUndefined();
  });

  it("stays quiet when the request is interrupted", async () => {
    await expect(
      runRewindWithSummary({
        threadKey: "env-a:thread-interrupted",
        messageId: REPLY_1,
        ready: () => true,
        rewind: async () => AsyncResult.failure(Cause.interrupt()),
      }),
    ).resolves.toBeNull();
  });
});

describe("rewindSummaryPresentation", () => {
  it("labels the fold with the saved title and keeps the summary text", () => {
    expect(
      rewindSummaryPresentation({
        title: "Context rewind: summary of 2 turns",
        summary: "\nRenamed the parser module; tests still pass.\n",
      }),
    ).toEqual({
      label: "Context rewind: summary of 2 turns",
      markdown: "Renamed the parser module; tests still pass.",
    });
  });

  it("falls back to a generic label and reports an empty summary", () => {
    expect(rewindSummaryPresentation({ title: null, summary: "  " })).toEqual({
      label: "Context rewind summary",
      markdown: null,
    });
  });
});

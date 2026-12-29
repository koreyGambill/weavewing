import { describe, expect, it } from "vite-plus/test";
import type { OrchestrationV2ThreadProjection } from "@weave/contracts";

import {
  canForkProjectedAssistantItem,
  deriveBringBacks,
  deriveThreadQueueWorkflowState,
  editBlockedByQueue,
  takeBackBlockedReason,
  resolveLatestMergeBackRun,
  resolveLatestForkableAssistantItem,
  threadSupportsProviderHandoff,
} from "./threadWorkflows.ts";

const capabilities = (input?: {
  readonly queued?: boolean;
  readonly steer?: boolean;
  readonly restartSteer?: boolean;
  readonly nativeFork?: boolean;
  readonly portableFork?: boolean;
}) =>
  ({
    turns: {
      supportsQueuedMessages: input?.queued ?? false,
      supportsActiveSteering: input?.steer ?? false,
      supportsSteeringByInterruptRestart: input?.restartSteer ?? false,
    },
    threads: {
      canForkThread: input?.nativeFork ?? false,
      canForkFromTurn: input?.nativeFork ?? false,
    },
    identity: { nativeThreadIds: input?.nativeFork ? "strong" : "none" },
    context: { supportsFullThreadHandoff: input?.portableFork ?? false },
  }) as never;

describe("thread workflows", () => {
  it("allows a completed thread to switch providers after its session detaches", () => {
    const projection = {
      thread: {
        id: "thread",
        activeProviderThreadId: "provider-thread",
        modelSelection: { instanceId: "cursor", model: "grok-4.7" },
      },
      runs: [{ id: "run", status: "completed" }],
      providerSessions: [],
      providerThreads: [
        {
          id: "provider-thread",
          appThreadId: "thread",
          providerInstanceId: "cursor",
          providerSessionId: "detached-session",
          nativeThreadRef: { driver: "cursor", nativeId: "agent-123", strength: "strong" },
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;

    expect(threadSupportsProviderHandoff(projection)).toBe(true);
    expect(
      threadSupportsProviderHandoff({
        ...projection,
        runs: [{ ...projection.runs[0]!, status: "running" }],
      }),
    ).toBe(false);
    expect(
      threadSupportsProviderHandoff({
        ...projection,
        providerThreads: [{ ...projection.providerThreads[0]!, nativeThreadRef: null }],
      }),
    ).toBe(true);
    expect(threadSupportsProviderHandoff({ ...projection, providerThreads: [] })).toBe(false);
  });

  it("sorts queued messages and gates promotion from capabilities", () => {
    const state = deriveThreadQueueWorkflowState({
      thread: { id: "thread", activeProviderThreadId: "provider-thread" },
      contextTransfers: [],
      runs: [
        {
          id: "active",
          status: "running",
          providerThreadId: "provider-thread",
          providerInstanceId: "codex",
          activeAttemptId: "attempt-active",
          ordinal: 1,
        },
        {
          id: "later",
          status: "queued",
          userMessageId: "message-later",
          ordinal: 3,
          modelSelection: { instanceId: "codex", model: "gpt" },
        },
        {
          id: "first",
          status: "queued",
          userMessageId: "message-first",
          ordinal: 2,
          queuePosition: 1,
          modelSelection: { instanceId: "claude", model: "opus" },
        },
      ],
      messages: [
        {
          id: "message-first",
          text: "First",
          attachments: [
            {
              type: "image",
              id: "attachment-first",
              name: "first.png",
              mimeType: "image/png",
              sizeBytes: 64,
            },
          ],
        },
        { id: "message-later", text: "Later" },
      ],
      providerTurns: [
        {
          id: "provider-turn-active",
          runAttemptId: "attempt-active",
          status: "running",
        },
      ],
      providerThreads: [
        {
          id: "provider-thread",
          appThreadId: "thread",
          providerSessionId: "provider-session",
        },
      ],
      providerSessions: [
        {
          id: "provider-session",
          status: "running",
          capabilities: capabilities({ queued: true, restartSteer: true }),
        },
      ],
    } as never);

    expect(
      state.queuedRuns.map(({ run, text, switchesProvider }) => [run.id, text, switchesProvider]),
    ).toEqual([
      ["first", "First", true],
      ["later", "Later", false],
    ]);
    expect(state.queuedRuns.map(({ attachments }) => attachments.map(({ id }) => id))).toEqual([
      ["attachment-first"],
      [],
    ]);
    expect(state.activeRun?.id).toBe("active");
    expect(state.canPromoteToSteer).toBe(true);
    expect(state.canSendNow).toBe(false);
  });

  it.each(["completed", "interrupted", "cancelled", "failed"])(
    "allows sending a held message after a %s turn without a live session",
    (status) => {
      const state = deriveThreadQueueWorkflowState({
        thread: { id: "thread", activeProviderThreadId: null },
        contextTransfers: [],
        runs: [
          { id: "previous", status, ordinal: 1 },
          { id: "queued", status: "queued", userMessageId: "message", ordinal: 2, queueHeld: true },
        ],
        messages: [{ id: "message", text: "Send this" }],
        providerThreads: [],
        providerTurns: [],
        providerSessions: [],
      } as never);

      expect(state.canSendNow).toBe(true);
      expect(state.canPromoteToSteer).toBe(false);
      expect(state.isHeld).toBe(true);
    },
  );

  it.each(["preparing", "starting", "running", "waiting"])(
    "does not offer send now while a turn is %s",
    (status) => {
      const state = deriveThreadQueueWorkflowState({
        thread: { id: "thread", activeProviderThreadId: null },
        contextTransfers: [],
        runs: [{ id: "active", status, ordinal: 1 }],
        messages: [],
        providerThreads: [],
        providerTurns: [],
        providerSessions: [],
      } as never);

      expect(state.canSendNow).toBe(false);
    },
  );

  it("offers to skip a running compaction even when the provider cannot steer", () => {
    const state = deriveThreadQueueWorkflowState({
      thread: { id: "thread", activeProviderThreadId: null },
      contextTransfers: [],
      runs: [
        { id: "compact", status: "running", userMessageId: "message-compact", ordinal: 1 },
        { id: "queued", status: "queued", userMessageId: "message-queued", ordinal: 2 },
      ],
      messages: [
        { id: "message-compact", role: "user", text: "/compact", attachments: [] },
        { id: "message-queued", role: "user", text: "Next", attachments: [] },
      ],
      providerThreads: [],
      providerTurns: [],
      providerSessions: [],
    } as never);

    expect(state.canPromoteToSteer).toBe(true);
    expect(state.promoteSkipsCompaction).toBe(true);
  });

  it("keeps held messages visible and clears the hold when they leave the queue", () => {
    for (const status of ["queued", "cancelled", "starting"] as const) {
      const state = deriveThreadQueueWorkflowState({
        thread: { id: "thread", activeProviderThreadId: null },
        contextTransfers: [],
        runs: [{ id: "held", status, userMessageId: "message", ordinal: 1, queueHeld: true }],
        messages: [{ id: "message", text: "Saved message" }],
        providerThreads: [],
        providerTurns: [],
        providerSessions: [],
      } as never);
      expect(state.isHeld).toBe(status === "queued");
      expect(state.queuedRuns.map(({ text }) => text)).toEqual(
        status === "queued" ? ["Saved message"] : [],
      );
    }
  });

  it.each([
    ["Stop holds it", [undefined], true],
    ["a restart held it before it was sent", ["not-sent"], true],
    ["the agent may have received it", ["maybe-received"], false],
    ["another message waits beside a doubtful one", ["maybe-received", "not-sent"], true],
  ])("knows whether Resume has a held message to send when %s", (_name, holds, offered) => {
    const state = deriveThreadQueueWorkflowState({
      thread: { id: "thread", activeProviderThreadId: null },
      contextTransfers: [],
      runs: holds.map((heldByRestart, index) => ({
        id: `held-${index}`,
        status: "queued",
        userMessageId: `message-${index}`,
        ordinal: index + 1,
        queueHeld: true,
        heldByRestart,
      })),
      messages: [],
      providerThreads: [],
      providerTurns: [],
      providerSessions: [],
    } as never);
    expect(state.isHeld).toBe(offered);
    expect(state.queuedRuns).toHaveLength(holds.length);
  });

  it("joins the messages that wait together, in order, with every file and each sender", () => {
    const [queued] = deriveThreadQueueWorkflowState({
      thread: { id: "thread", activeProviderThreadId: null },
      contextTransfers: [],
      runs: [
        {
          id: "held",
          status: "queued",
          userMessageId: "first",
          inputMessageIds: ["first", "helper", "second"],
          ordinal: 1,
          queueHeld: true,
          heldByRestart: "maybe-received",
        },
      ],
      messages: [
        { id: "second", text: "Look at this", createdBy: "user", attachments: [{ id: "picture" }] },
        { id: "first", text: "Fix the export", createdBy: "user", attachments: [{ id: "log" }] },
        {
          id: "helper",
          text: "The import too",
          createdBy: "agent",
          origin: { kind: "thread", event: "message", title: "Import helper" },
          attachments: [],
        },
      ],
      providerThreads: [],
      providerTurns: [],
      providerSessions: [],
    } as never).queuedRuns;
    expect(queued?.text).toBe("Fix the export\n\nImport helper: The import too\n\nLook at this");
    expect(queued?.attachments.map(({ id }) => id)).toEqual(["log", "picture"]);
    expect(queued?.message?.id).toBe("first");
    expect(takeBackBlockedReason(queued!)).toContain("One of these messages isn't yours");
    const helper = queued!.messages.filter((message) => message.createdBy === "agent");
    expect(takeBackBlockedReason({ messages: helper, attachments: [] })).toContain(
      "This message isn't yours",
    );
    const run = { ...queued!.run, inputMessageIds: undefined };
    expect(editBlockedByQueue(queued!)).toContain("wait together");
    expect(editBlockedByQueue({ run, message: helper[0] })).toContain("isn't yours");
    expect(editBlockedByQueue({ run, message: queued!.message })).toBeNull();
  });

  it("hides automatic completion delivery from the visible queue", () => {
    const state = deriveThreadQueueWorkflowState({
      thread: { id: "thread", activeProviderThreadId: null },
      contextTransfers: [],
      runs: [
        {
          id: "provider-wake",
          status: "queued",
          userMessageId: "provider-wake",
          ordinal: 4,
          queuePosition: 3,
        },
        {
          id: "automatic",
          status: "queued",
          userMessageId: "message-automatic",
          ordinal: 2,
          queuePosition: 1,
        },
        {
          id: "visible",
          status: "queued",
          userMessageId: "message-visible",
          ordinal: 3,
          queuePosition: 2,
        },
      ],
      messages: [
        {
          id: "provider-wake",
          text: "Model-facing text",
          notification: {
            source: { kind: "monitor" },
            outcome: "updated",
            summary: "Monitor updated",
          },
        },
        {
          id: "message-automatic",
          text: "A delegated task reached a terminal state.",
          delegatedCompletion: {
            generation: 1,
            parentRunId: "run:parent",
            taskIds: ["task:child"],
          },
        },
        { id: "message-visible", text: "Visible queued message" },
      ],
      providerTurns: [],
      providerThreads: [],
      providerSessions: [],
    } as never);

    expect(state.queuedRuns.map(({ run, text }) => [run.id, text])).toEqual([
      ["visible", "Visible queued message"],
    ]);
  });

  it("removes only the promoted head from the visible queue", () => {
    const state = deriveThreadQueueWorkflowState({
      thread: { id: "thread", activeProviderThreadId: "provider-thread" },
      contextTransfers: [],
      runs: [
        {
          id: "promoted",
          status: "starting",
          userMessageId: "message-promoted",
          providerThreadId: "provider-thread",
          ordinal: 2,
          queuePosition: null,
        },
        {
          id: "still-queued",
          status: "queued",
          userMessageId: "message-still-queued",
          providerThreadId: "provider-thread",
          ordinal: 3,
          queuePosition: 2,
        },
      ],
      messages: [
        { id: "message-promoted", text: "Run now" },
        { id: "message-still-queued", text: "Wait longer" },
      ],
      providerTurns: [],
      providerThreads: [],
      providerSessions: [],
    } as never);

    expect(state.activeRun?.id).toBe("promoted");
    expect(state.queuedRuns.map(({ run, text }) => [run.id, text])).toEqual([
      ["still-queued", "Wait longer"],
    ]);
  });

  it.each(["preparing", "starting", "waiting"] as const)(
    "defers steering during setup and blocks it while waiting (%s)",
    (status) => {
      const state = deriveThreadQueueWorkflowState({
        thread: { id: "thread", activeProviderThreadId: "provider-thread" },
        contextTransfers: [],
        runs: [
          {
            id: "active",
            status,
            providerThreadId: "provider-thread",
            activeAttemptId: "attempt-active",
            ordinal: 1,
          },
          { id: "queued", status: "queued", userMessageId: "message", ordinal: 2 },
        ],
        messages: [{ id: "message", text: "Queued" }],
        providerTurns: [
          {
            id: "provider-turn-active",
            runAttemptId: "attempt-active",
            status: status === "waiting" ? "completed" : "starting",
          },
        ],
        providerThreads: [
          {
            id: "provider-thread",
            appThreadId: "thread",
            providerSessionId: "provider-session",
          },
        ],
        providerSessions: [
          {
            id: "provider-session",
            status: "running",
            capabilities: capabilities({ queued: true, steer: true }),
          },
        ],
      } as never);

      expect(state.canPromoteToSteer).toBe(status !== "waiting");
    },
  );

  it("allows native, portable, and capability-unknown exact-run forks", () => {
    const projectedItem = {
      item: { type: "assistant_message", runId: "run", status: "completed" },
    } as never;

    expect(
      canForkProjectedAssistantItem({
        projectedItem,
        capabilities: capabilities({ nativeFork: true }),
      }),
    ).toBe(true);
    expect(
      canForkProjectedAssistantItem({
        projectedItem,
        capabilities: capabilities({ portableFork: true }),
      }),
    ).toBe(true);
    expect(canForkProjectedAssistantItem({ projectedItem })).toBe(true);
    for (const runStatus of [
      "queued",
      "preparing",
      "starting",
      "running",
      "rolled_back",
    ] as const) {
      expect(canForkProjectedAssistantItem({ projectedItem, runStatus })).toBe(false);
    }
    for (const runStatus of [
      "waiting",
      "completed",
      "failed",
      "interrupted",
      "cancelled",
    ] as const) {
      expect(canForkProjectedAssistantItem({ projectedItem, runStatus })).toBe(true);
    }
    expect(
      canForkProjectedAssistantItem({
        projectedItem: {
          item: { type: "assistant_message", runId: "run", status: "running" },
        } as never,
      }),
    ).toBe(false);
  });

  it("forks the latest finished turn while a later run has completed response chunks", () => {
    const previous = {
      item: { type: "assistant_message", runId: "previous", status: "completed" },
    };
    const current = {
      item: { type: "assistant_message", runId: "current", status: "completed" },
    };
    const rolledBack = {
      item: { type: "assistant_message", runId: "reverted", status: "completed" },
    };
    const projection = {
      visibleTurnItems: [previous, current, rolledBack],
      runs: [
        { id: "previous", status: "completed" },
        { id: "current", status: "running" },
        { id: "reverted", status: "rolled_back" },
      ],
    };
    expect(resolveLatestForkableAssistantItem(projection as never)).toBe(previous);
    expect(
      resolveLatestForkableAssistantItem({
        ...projection,
        runs: projection.runs.map((run) =>
          run.id === "current" ? { ...run, status: "waiting" } : run,
        ),
      } as never),
    ).toBe(current);
    expect(
      resolveLatestForkableAssistantItem({ visibleTurnItems: [current], runs: [] } as never),
    ).toBe(current);
  });

  it("merges the newest provider-finished run while checkpoint capture is pending", () => {
    const projection = {
      runs: [
        { id: "newest-queued", status: "queued", ordinal: 3 },
        { id: "older-completed", status: "completed", ordinal: 1 },
        { id: "newest-finished", status: "waiting", ordinal: 2 },
      ],
    } as never;

    expect(resolveLatestMergeBackRun(projection)?.id).toBe("newest-finished");
  });

  it.each(["preparing", "starting", "running"] as const)(
    "does not merge older history while a newer run is %s",
    (status) => {
      const projection = {
        runs: [
          { id: "older-completed", status: "completed", ordinal: 1 },
          { id: "newer-active", status, ordinal: 2 },
        ],
      } as never;

      expect(resolveLatestMergeBackRun(projection)).toBeNull();
    },
  );

  it("reports each Bring back's delivery and whether the side chat has anything new", () => {
    const transfer = (
      id: string,
      throughRunId: string,
      targetRunId: string | null,
      status: string,
      error: string | null = null,
    ) => ({
      id,
      type: "merge_back",
      sourceThreadId: "side",
      targetThreadId: "parent",
      sourcePoint: { threadId: "side", runId: throughRunId },
      mergeBackScope: "additional",
      targetRunId,
      status,
      error,
      createdAt: "2026-11-07T10:00:00.000Z",
      consumedAt: status === "consumed" ? "2026-11-07T10:05:00.000Z" : null,
    });
    const parent = {
      runs: [
        { id: "p-delivered", status: "completed", userMessageId: "m-delivered" },
        { id: "p-rolled", status: "rolled_back", userMessageId: "m-rolled" },
        { id: "p-cancelled", status: "cancelled", userMessageId: "m-cancelled" },
        { id: "p-queued", status: "queued", userMessageId: "m-queued" },
      ],
      contextTransfers: [
        transfer("t-delivered", "s1", "p-delivered", "consumed"),
        transfer("t-rolled", "s3", "p-rolled", "consumed"),
        // A cancel path that did not mark the transfer still reads as not delivered.
        transfer("t-cancelled", "s3", "p-cancelled", "pending"),
        transfer(
          "t-failed",
          "s3",
          null,
          "failed",
          "Its queued turn was cancelled before delivery.",
        ),
        transfer("t-queued", "s2", "p-queued", "pending"),
        { ...transfer("t-other", "s9", "p-queued", "pending"), sourceThreadId: "other" },
      ],
    } as never;
    const side = {
      thread: { id: "side" },
      runs: [
        { id: "s1", ordinal: 1, status: "completed" },
        { id: "s2", ordinal: 2, status: "completed" },
        { id: "s3", ordinal: 3, status: "completed" },
      ],
    } as never;

    const state = deriveBringBacks(parent, side);

    expect(
      state.records.map((record) => [record.transferId, record.status, record.throughOrdinal]),
    ).toEqual([
      ["t-delivered", "delivered", 1],
      ["t-rolled", "rolled_back", 3],
      ["t-cancelled", "failed", 3],
      ["t-failed", "failed", 3],
      ["t-queued", "queued", 2],
    ]);
    expect(state.records[1]?.parentMessageId).toBe("m-rolled");
    expect(state.includedThroughOrdinal).toBe(1);
    expect(state.requestedThroughOrdinal).toBe(2);
    expect(state.hasNew).toBe(true);
    expect(
      deriveBringBacks(
        { ...(parent as object), runs: [] } as never,
        {
          ...(side as object),
          runs: [{ id: "s1", ordinal: 1, status: "completed" }],
        } as never,
      ).hasNew,
    ).toBe(false);
  });
});

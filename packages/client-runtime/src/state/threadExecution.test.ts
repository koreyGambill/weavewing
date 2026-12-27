import {
  TurnItemId,
  NodeId,
  MessageId,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderSessionId,
  ProviderDriverKind,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  EnvironmentId,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2RunStatus,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  type OrchestrationV2ThreadProjection,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { createModelCapabilities, createModelSelection } from "@weave/shared/model";
import { usageLimitBlockedRun } from "@weave/shared/orchestrationV2ThreadError";
import { describe, expect, it } from "vite-plus/test";

import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import { createEnvironmentThreadDetailAtoms } from "./threadDetail.ts";
import { resolveThreadWorkingStartedAt, resolveTurnWorkingStartedAt } from "./models.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "./threadState.ts";
import {
  canResumeThread,
  deriveReportedModelSelection,
  deriveLatestThreadRun,
  deriveProviderSubagentStatus,
  deriveProviderExtensionStatuses,
  deriveResumableRunId,
  deriveRunlessWorkStartedAt,
  deriveThreadActivityRun,
  deriveThreadRuntime,
  finishedRunTimes,
  formatModelSelectionEffort,
  isBackgroundWorkStopPending,
  presentPendingBackgroundWork,
  presentThreadWait,
  derivePendingDelegatedTaskGroups,
  presentProviderGoal,
  presentRunStop,
  threadRuntimeHasInterruptibleRun,
} from "./threadExecution.ts";

const now = DateTime.makeUnsafe("2026-07-28T10:00:00.000Z");

function request(
  id: string,
  status: OrchestrationV2RuntimeRequest["status"],
): OrchestrationV2RuntimeRequest {
  return {
    id: RuntimeRequestId.make(id),
    nodeId: NodeId.make(`node-${id}`),
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "command",
    status,
    responseCapability: { type: "not_resumable", reason: "Session ended." },
    createdAt: now,
    resolvedAt: status === "pending" ? null : now,
  };
}

function run(id: string, ordinal: number, status: OrchestrationV2RunStatus) {
  return {
    id: RunId.make(id),
    threadId: v2Projection.thread.id,
    ordinal,
    providerInstanceId: v2Projection.thread.providerInstanceId,
    modelSelection: v2Projection.thread.modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`message-${id}`),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: now,
    startedAt: status === "queued" ? null : now,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
}

function turnItemBase(runId: RunId) {
  return {
    threadId: v2Projection.thread.id,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed" as const,
    title: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
  };
}

describe("thread execution presentation", () => {
  it("shows extension statuses only from the selected provider's current live session", () => {
    const instanceId = v2Projection.thread.modelSelection.instanceId;
    const providerThreadId = ProviderThreadId.make("native-status-thread");
    const sessionId = ProviderSessionId.make("native-status-session");
    const statuses = [{ key: "watch", text: "Watching" }];
    const projection = {
      thread: { ...v2Projection.thread, activeProviderThreadId: providerThreadId },
      providerThreads: [
        { id: providerThreadId, providerSessionId: sessionId, providerInstanceId: instanceId },
      ],
      providerSessions: [
        {
          id: sessionId,
          providerInstanceId: instanceId,
          status: "ready" as const,
          extensionStatuses: statuses,
        },
      ],
    };
    expect(deriveProviderExtensionStatuses(projection)).toEqual(statuses);
    expect(
      deriveProviderExtensionStatuses({
        ...projection,
        providerSessions: [
          ...projection.providerSessions,
          {
            ...projection.providerSessions[0]!,
            id: ProviderSessionId.make("unrelated"),
            extensionStatuses: [{ key: "wrong", text: "Wrong session" }],
          },
        ],
      }),
    ).toEqual(statuses);
    expect(
      deriveProviderExtensionStatuses({
        ...projection,
        providerSessions: [{ ...projection.providerSessions[0]!, status: "stopped" }],
      }),
    ).toEqual([]);
    expect(
      deriveProviderExtensionStatuses({
        ...projection,
        providerSessions: [{ ...projection.providerSessions[0]!, status: "error" }],
      }),
    ).toEqual(statuses);
    expect(
      deriveProviderExtensionStatuses({
        ...projection,
        providerSessions: [
          { ...projection.providerSessions[0]!, status: "error", extensionStatuses: [] },
        ],
      }),
    ).toEqual([]);
    expect(
      deriveProviderExtensionStatuses({
        ...projection,
        providerSessions: [{ ...projection.providerSessions[0]!, extensionStatuses: undefined }],
      }),
    ).toEqual([]);
    expect(
      deriveProviderExtensionStatuses({
        ...projection,
        thread: {
          ...projection.thread,
          modelSelection: { instanceId: ProviderInstanceId.make("other"), model: "default" },
        },
      }),
    ).toEqual([]);
    expect(deriveProviderExtensionStatuses(null)).toEqual([]);
  });

  it("derives the current root failure without inheriting errors from children or previous runs", () => {
    const failed = { ...run("limited", 1, "failed"), rootNodeId: NodeId.make("root") };
    const item = {
      id: TurnItemId.make("limit-error"),
      threadId: v2Projection.thread.id,
      runId: failed.id,
      nodeId: failed.rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "error" as const,
      status: "failed" as const,
      title: "Usage limit reached",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      failure: {
        class: "usage_limit" as const,
        message: "Plan limit reached",
        code: "usageLimitExceeded",
        retryable: null,
      },
    };
    const projection = { ...v2Projection, runs: [failed], turnItems: [item] };
    expect(deriveThreadRuntime(projection)).toMatchObject({
      lastError: "Plan limit reached",
      lastErrorClass: "usage_limit",
    });
    expect(deriveResumableRunId(projection, deriveThreadRuntime(projection))).toBe(failed.id);
    expect(
      deriveThreadRuntime({
        ...projection,
        turnItems: [{ ...item, nodeId: NodeId.make("child") }],
      }),
    ).toMatchObject({ lastError: null, lastErrorClass: null });
    expect(
      deriveThreadRuntime({
        ...projection,
        runs: [{ ...failed, rootNodeId: NodeId.make("new-root") }],
      }),
    ).toMatchObject({ lastError: null, lastErrorClass: null });
    expect(
      deriveThreadRuntime({ ...projection, runs: [failed, run("new", 2, "running")] }),
    ).toMatchObject({ status: "running", lastError: null, lastErrorClass: null });
  });

  // regression: #15029 working timers no longer reset on every background wake
  it("counts a wake run's activity from the start of the work it continues", () => {
    const workStartedAt = DateTime.makeUnsafe("2026-07-28T09:20:00.000Z");
    const wake = { ...run("wake", 2, "running"), workStartedAt };
    expect(
      deriveThreadRuntime({ ...v2Projection, runs: [run("prompt", 1, "completed"), wake] })
        ?.activityStartedAt,
    ).toBe("2026-07-28T09:20:00.000Z");
    expect(
      deriveThreadRuntime({ ...v2Projection, runs: [run("prompt", 1, "running")] })
        ?.activityStartedAt,
    ).toBe("2026-07-28T10:00:00.000Z");
  });

  describe("the time under a turn at work", () => {
    const at = (time: string) => DateTime.makeUnsafe(`2026-07-28T${time}.000Z`);
    const written = at("08:00:00");
    const sentOff = at("10:00:00");
    const started = at("10:00:02");
    /** A run whose message was written at eight and sent off at ten, before and after it starts. */
    const times = (
      fields: Partial<ReturnType<typeof run>> & { readonly workStartedAt?: DateTime.Utc },
    ) =>
      [null, started].map((startedAt) => {
        const working = {
          ...run("working", 2, startedAt === null ? "starting" : "running"),
          requestedAt: written,
          ...fields,
          startedAt,
        };
        const projection = {
          ...v2Projection,
          runs: [run("before", 1, "completed"), working],
          turnItems: [
            {
              ...turnItemBase(working.id),
              id: TurnItemId.make("working-message"),
              type: "user_message" as const,
              messageId: working.userMessageId,
              text: "Go on",
              attachments: [],
              createdBy: "user" as const,
              creationSource: "web" as const,
              inputIntent: "queued_turn" as const,
              startedAt: sentOff,
            },
          ],
        };
        const input = {
          latestRun: deriveThreadActivityRun(projection),
          runtime: deriveThreadRuntime(projection),
        };
        return {
          turn: resolveTurnWorkingStartedAt(input)?.slice(11, 19),
          list: resolveThreadWorkingStartedAt(input)?.slice(11, 19),
        };
      });
    const chainStart = at("09:30:00");

    it.each([
      ["an ordinary message", { requestedAt: sentOff }, "10:00:00", "10:00:02"],
      ["a queued or held message", { workStartedAt: sentOff }, "10:00:00", "10:00:00"],
      // A helper's report, an automation or a background task goes on with earlier work.
      ["a turn right after another", { workStartedAt: chainStart }, "09:30:00", "09:30:00"],
    ] as const)(
      "counts %s from its own start, and the list from its work's",
      (_name, fields, listBefore, listAfter) => {
        expect(times(fields)).toEqual([
          { turn: "10:00:00", list: listBefore },
          { turn: "10:00:02", list: listAfter },
        ]);
      },
    );

    it("never counts from when a message was written, on a server that does not stamp it", () => {
      expect(times({}).map(({ turn }) => turn)).toEqual(["10:00:00", "10:00:02"]);
    });

    it("ends with the time it showed", () => {
      const ended = {
        ...run("working", 2, "completed"),
        startedAt: started,
        completedAt: at("10:00:08"),
        workStartedAt: chainStart,
      };
      expect(finishedRunTimes([ended]).get(ended.id)?.startedAt.slice(11, 19)).toBe("10:00:02");
    });
  });

  it("keeps a subscription limit visible while later messages stay queued", () => {
    const failed = {
      ...run("limited", 1, "failed"),
      rootNodeId: NodeId.make("root"),
      completedAt: now,
    };
    const queued = run("queued", 2, "queued");
    const item = {
      id: TurnItemId.make("limit-error"),
      threadId: v2Projection.thread.id,
      runId: failed.id,
      nodeId: failed.rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "error" as const,
      status: "failed" as const,
      title: "Usage limit reached",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      failure: {
        class: "usage_limit" as const,
        message: "Plan limit reached",
        code: "usageLimitExceeded",
        retryable: null,
      },
    };
    const projection = { ...v2Projection, runs: [failed, queued], turnItems: [item] };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(failed.id);
    expect(deriveThreadActivityRun(projection)?.runId).toBe(failed.id);
    expect(deriveThreadRuntime(projection)).toMatchObject({
      status: "failed",
      lastError: "Plan limit reached",
      lastErrorClass: "usage_limit",
    });
    expect(deriveResumableRunId(projection, deriveThreadRuntime(projection))).toBe(failed.id);
    const cancelledQueued = {
      ...run("cancelled-queued", 3, "cancelled"),
      startedAt: null,
      completedAt: now,
    };
    expect(
      usageLimitBlockedRun([failed, queued, cancelledQueued], projection.turnItems, null)?.id,
    ).toBe(failed.id);
    expect(
      deriveThreadRuntime({ ...projection, runs: [failed, queued, cancelledQueued] }),
    ).toMatchObject({ status: "failed", lastErrorClass: "usage_limit" });
    const providerError = {
      ...projection,
      turnItems: [{ ...item, failure: { ...item.failure, class: "provider_error" as const } }],
    };
    expect(deriveThreadRuntime(providerError)).toMatchObject({
      status: "queued",
      lastErrorClass: null,
    });
    expect(deriveResumableRunId(providerError, deriveThreadRuntime(providerError))).toBeNull();
  });

  it("keeps live activity attached to an executing run when a newer run is queued", () => {
    const runningRun = run("run-running", 1, "running");
    const queuedRun = run("run-queued", 2, "queued");
    const projection = { ...v2Projection, runs: [queuedRun, runningRun], updatedAt: now };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(queuedRun.id);
    expect(deriveThreadActivityRun(projection)).toMatchObject({
      runId: runningRun.id,
      status: "running",
    });

    const runtime = deriveThreadRuntime(projection);
    expect(runtime).toMatchObject({
      status: "running",
      activeRunId: runningRun.id,
    });
    expect(threadRuntimeHasInterruptibleRun(runtime)).toBe(true);
  });

  it("marks an open run whose provider turn already ended", () => {
    const attemptId = RunAttemptId.make("attempt-open");
    const openRun = { ...run("run-open", 1, "running"), activeAttemptId: attemptId };
    const providerTurn = (status: "running" | "failed") => ({
      id: ProviderTurnId.make("provider-turn-open"),
      providerThreadId: ProviderThreadId.make("provider-thread-open"),
      nodeId: NodeId.make("node-open"),
      runAttemptId: attemptId,
      nativeTurnRef: null,
      ordinal: 1,
      status,
      startedAt: now,
      completedAt: status === "running" ? null : now,
    });
    const projection = (status: "running" | "failed") => ({
      ...v2Projection,
      runs: [openRun],
      providerTurns: [providerTurn(status)],
      updatedAt: now,
    });

    expect(deriveThreadActivityRun(projection("running"))?.turnEnded).toBeUndefined();
    expect(deriveThreadActivityRun(projection("failed"))).toMatchObject({
      status: "running",
      turnEnded: true,
    });
  });

  // The server marks a run running before the provider opens, which can take minutes.
  it("labels an open run whose provider has not started a turn", () => {
    const attemptId = RunAttemptId.make("attempt-starting");
    const openRun = { ...run("run-starting", 1, "running"), activeAttemptId: attemptId };
    const session = {
      id: ProviderSessionId.make("session-starting"),
      driver: ProviderDriverKind.make("claudeAgent"),
      providerInstanceId: openRun.providerInstanceId,
      status: "starting" as const,
      cwd: "/repo",
      model: null,
      // The label reads only the driver.
      capabilities: {} as never,
      createdAt: now,
      updatedAt: now,
      lastError: null,
    };
    const starting = { ...v2Projection, runs: [openRun], providerSessions: [session] };

    expect(deriveThreadActivityRun(starting)?.providerStartingLabel).toBe("Starting Claude");
    expect(
      deriveThreadActivityRun({ ...starting, providerSessions: [] })?.providerStartingLabel,
    ).toBe("Starting");
    expect(
      deriveThreadActivityRun({
        ...starting,
        providerTurns: [
          {
            id: ProviderTurnId.make("provider-turn-starting"),
            providerThreadId: ProviderThreadId.make("provider-thread-starting"),
            nodeId: NodeId.make("node-starting"),
            runAttemptId: attemptId,
            nativeTurnRef: null,
            ordinal: 1,
            status: "running",
            startedAt: now,
            completedAt: null,
          },
        ],
      })?.providerStartingLabel,
    ).toBeUndefined();
  });

  it("blames the user for a stopped turn only when they pressed Stop", () => {
    const stopped = run("run-stopped", 1, "cancelled");
    const item = {
      ...turnItemBase(stopped.id),
      id: TurnItemId.make(`turn-item:run:${stopped.id}:signal:interrupt-request`),
      type: "run_interrupt_request" as const,
      message: "Stopped by an agent.",
    };
    const restart = {
      ...turnItemBase(stopped.id),
      id: TurnItemId.make(`turn-item:run:${stopped.id}:signal:server-recovery`),
      type: "system_notice" as const,
      message: "Cancelled because the server restarted before the provider work completed.",
    };
    const endedBy = (turnItems: OrchestrationV2TurnItem[], status = stopped.status) =>
      deriveThreadActivityRun({ ...v2Projection, runs: [{ ...stopped, status }], turnItems })
        ?.cutShortBy;

    expect(endedBy([restart, { ...item, byUserAt: now }])).toBe("user");
    expect(endedBy([restart])).toBe("restart");
    expect(endedBy([item])).toBe("other");
    expect(endedBy([{ ...restart, id: TurnItemId.make("another-notice") }])).toBe("other");
    expect(endedBy([restart], "completed")).toBeUndefined();
  });

  it("presents a held queue as the stopped run instead of queued work", () => {
    const interrupted = { ...run("run-interrupted", 1, "interrupted"), completedAt: now };
    const held = { ...run("run-held", 2, "queued"), queueHeld: true };
    const projection = { ...v2Projection, runs: [interrupted, held], updatedAt: now };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(interrupted.id);
    expect(deriveThreadActivityRun(projection)?.runId).toBe(interrupted.id);
    expect(deriveThreadRuntime(projection)).toMatchObject({
      status: "interrupted",
      activeRunId: null,
    });
    expect(deriveResumableRunId(projection, deriveThreadRuntime(projection))).toBe(interrupted.id);

    const resumed = { ...projection, runs: [interrupted, { ...held, queueHeld: false }] };
    expect(deriveThreadRuntime(resumed)).toMatchObject({ status: "queued" });

    const onlyHeld = {
      ...projection,
      runs: [held],
      thread: { ...projection.thread, activeProviderThreadId: null },
    };
    expect(deriveLatestThreadRun(onlyHeld)).toBeNull();
    expect(deriveThreadRuntime(onlyHeld)).toBeNull();
  });

  it.each([
    { name: "no requests", requests: [], runId: "run-stopped", held: false, expected: true },
    {
      name: "a pending request",
      requests: [request("approval", "pending")],
      runId: "run-stopped",
      held: false,
      expected: false,
    },
    {
      name: "only a resolved request",
      requests: [request("approval", "resolved")],
      runId: "run-stopped",
      held: false,
      expected: true,
    },
    {
      name: "a held queue behind a blocked continuation",
      requests: [request("approval", "pending")],
      runId: "run-stopped",
      held: true,
      expected: false,
    },
    {
      name: "a held queue with no run to continue",
      requests: [request("approval", "pending")],
      runId: null,
      held: true,
      expected: true,
    },
    { name: "nothing to resume", requests: [], runId: null, held: false, expected: false },
  ])("decides whether Resume can start with $name", ({ requests, runId, held, expected }) => {
    expect(
      canResumeThread(
        { runtimeRequests: requests },
        runId === null ? null : RunId.make(runId),
        held,
      ),
    ).toBe(expected);
  });

  it("does not expose a queued-only run as interruptible", () => {
    const queuedRun = run("run-queued", 1, "queued");
    const projection = { ...v2Projection, runs: [queuedRun], updatedAt: now };

    expect(deriveThreadActivityRun(projection)).toMatchObject({
      runId: queuedRun.id,
      status: "queued",
    });

    const runtime = deriveThreadRuntime(projection);
    expect(runtime).toMatchObject({
      status: "queued",
      activeRunId: null,
    });
    expect(threadRuntimeHasInterruptibleRun(runtime)).toBe(false);
  });
});

describe("presentRunStop", () => {
  const signal = (type: "run_interrupt_request" | "run_interrupt_result", runId: RunId) => ({
    id: TurnItemId.make(`${type}:${runId}`),
    threadId: v2Projection.thread.id,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: type === "run_interrupt_result" ? ("interrupted" as const) : ("completed" as const),
    title: "Interrupt",
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type,
    message: "Stopped by user",
  });
  const running = run("run-stopping", 1, "running");
  const request = signal("run_interrupt_request", running.id);

  it.each([
    { name: "no Stop", runs: [running], turnItems: [], state: null },
    {
      name: "a Stop the agent is winding down",
      runs: [running],
      turnItems: [request],
      state: "stopping",
    },
    {
      name: "a Stop the provider never confirmed",
      runs: [running],
      turnItems: [{ ...request, unresponsiveAt: now }],
      state: "unresponsive",
    },
    {
      name: "a Stop that ended the run",
      runs: [running],
      turnItems: [request, signal("run_interrupt_result", running.id)],
      state: null,
    },
    {
      name: "a settled run's background work still stopping",
      runs: [{ ...running, status: "completed" as const, completedAt: now }],
      turnItems: [request],
      state: null,
    },
    {
      name: "a settled run whose background work ignored Stop",
      runs: [{ ...running, status: "completed" as const, completedAt: now }],
      turnItems: [{ ...request, unresponsiveAt: now }],
      state: "unresponsive",
    },
    {
      name: "a settled run whose background work ignored Stop, with a queued follow-up",
      runs: [
        { ...running, status: "completed" as const, completedAt: now },
        run("run-queued", 2, "queued"),
      ],
      turnItems: [{ ...request, unresponsiveAt: now }],
      state: "unresponsive",
    },
  ])("presents $name", ({ runs, turnItems, state }) => {
    expect(presentRunStop({ runs, turnItems })?.state ?? null).toBe(state);
  });
});

describe("deriveRunlessWorkStartedAt", () => {
  const later = DateTime.makeUnsafe("2026-07-28T10:05:00.000Z");
  const rootTurn = (
    status: OrchestrationV2ExecutionNode["status"],
    startedAt = now,
  ): OrchestrationV2ExecutionNode => ({
    id: NodeId.make("child-root"),
    threadId: v2Projection.thread.id,
    runId: null,
    parentNodeId: null,
    rootNodeId: NodeId.make("child-root"),
    kind: "root_turn",
    status,
    countsForRun: false,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt,
    completedAt: null,
  });

  const nativeChild = {
    ...v2Projection,
    thread: {
      ...v2Projection.thread,
      creationSource: "provider" as const,
      lineage: {
        parentThreadId: ThreadId.make("parent"),
        relationshipToParent: "subagent" as const,
        rootThreadId: ThreadId.make("parent"),
      },
    },
  };

  it("times a provider-native subagent from its runless root turn while it works", () => {
    const projection = {
      ...nativeChild,
      thread: {
        ...nativeChild.thread,
        activeProviderThreadId: ProviderThreadId.make("native-child"),
      },
      nodes: [rootTurn("running", later)],
    };
    expect(deriveRunlessWorkStartedAt(projection)).toBe("2026-07-28T10:05:00.000Z");
    expect(deriveThreadRuntime(projection)).toBeNull();
  });

  it("ignores root turns that belong to a run, and threads the provider does not run", () => {
    const owned = { ...rootTurn("running"), runId: RunId.make("run-1") };
    expect(deriveRunlessWorkStartedAt({ ...nativeChild, nodes: [owned] })).toBeNull();
    expect(
      deriveRunlessWorkStartedAt({ ...v2Projection, nodes: [rootTurn("running")] }),
    ).toBeNull();
  });
});

describe("deriveProviderSubagentStatus", () => {
  const root = {
    id: NodeId.make("child-root"),
    threadId: v2Projection.thread.id,
    runId: null,
    parentNodeId: null,
    rootNodeId: NodeId.make("child-root"),
    kind: "root_turn" as const,
    status: "completed" as const,
    countsForRun: false,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt: now,
    completedAt: now,
  };
  const child = (creationSource: "provider" | "mcp") => ({
    ...v2Projection,
    thread: {
      ...v2Projection.thread,
      creationSource,
      lineage: {
        parentThreadId: ThreadId.make("parent"),
        relationshipToParent: "subagent" as const,
        rootThreadId: ThreadId.make("parent"),
      },
    },
    nodes: [root],
  });

  it("leaves Weave delegated tasks and ordinary threads alone", () => {
    expect(deriveProviderSubagentStatus(child("mcp"))).toBeNull();
    expect(deriveProviderSubagentStatus({ ...v2Projection, nodes: [root] })).toBeNull();
  });
});

describe("provider-reported model selection", () => {
  const selected = v2Projection.thread.modelSelection;
  const reported = { ...selected, options: [{ id: "reasoningEffort", value: "default" }] };
  const providerThread = {
    id: ProviderThreadId.make("active"),
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: selected.instanceId,
    providerSessionId: ProviderSessionId.make("session"),
    appThreadId: v2Projection.thread.id,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "idle" as const,
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    nativeMetadata: { modelSelection: reported },
  };
  const projection = {
    ...v2Projection,
    thread: { ...v2Projection.thread, activeProviderThreadId: providerThread.id },
    providerThreads: [providerThread],
  };

  it("reads only the active provider thread's reported selection", () => {
    expect(deriveReportedModelSelection(projection)).toBe(reported);
    expect(
      deriveReportedModelSelection({
        ...projection,
        thread: { ...projection.thread, activeProviderThreadId: null },
      }),
    ).toBeNull();
    expect(
      deriveReportedModelSelection({
        ...projection,
        providerThreads: [
          { ...providerThread, providerInstanceId: ProviderInstanceId.make("other") },
        ],
      }),
    ).toBeNull();
  });
});

describe("formatModelSelectionEffort", () => {
  it("labels an old Ultracode effort by the effort it runs at", () => {
    const models = [
      {
        slug: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        isCustom: false,
        capabilities: createModelCapabilities({
          optionDescriptors: [
            {
              id: "effort",
              label: "Reasoning",
              type: "select",
              options: [
                { id: "high", label: "High", isDefault: true },
                { id: "xhigh", label: "Extra High" },
              ],
            },
            { id: "ultracode", label: "Ultracode", type: "boolean" },
          ],
        }),
      },
    ];
    const selection = createModelSelection(
      ProviderInstanceId.make("claudeAgent"),
      "claude-opus-5-5",
      [{ id: "effort", value: "ultracode" }],
    );

    expect(formatModelSelectionEffort(selection, models)).toBe("Extra High");
  });
});

describe("isBackgroundWorkStopPending", () => {
  const tasks = [{ taskId: "dev-server" }];
  const sent = { threadKey: "env:thread", taskIds: ["dev-server"], retryAt: null };
  const accepted = { ...sent, retryAt: 10_000 };

  it("stays pending after acceptance while a stopped task is still listed", () => {
    expect(isBackgroundWorkStopPending(sent, "env:thread", tasks, false)).toBe(true);
    expect(isBackgroundWorkStopPending(accepted, "env:thread", tasks, false)).toBe(true);
  });

  it("ends once the stopped tasks leave, even if new work starts", () => {
    expect(isBackgroundWorkStopPending(accepted, "env:thread", [], false)).toBe(false);
    expect(isBackgroundWorkStopPending(accepted, "env:thread", [{ taskId: "next" }], false)).toBe(
      false,
    );
  });

  it("allows retry at the deadline even if a stopped task remains", () => {
    const request = { ...accepted, retryAt: 10_000 };
    expect(isBackgroundWorkStopPending(request, "env:thread", tasks, false)).toBe(true);
    expect(isBackgroundWorkStopPending(request, "env:thread", tasks, true)).toBe(false);
  });

  it("only applies to the thread that sent the Stop", () => {
    expect(isBackgroundWorkStopPending(null, "env:thread", tasks, false)).toBe(false);
    expect(isBackgroundWorkStopPending(sent, "env:other", tasks, false)).toBe(false);
  });
});

describe("presentProviderGoal", () => {
  it("rolls token counts that round to 1000k over to 1m", () => {
    const usage = (tokensUsed: number) =>
      presentProviderGoal(
        { objective: "Ship the feature", status: "active", tokensUsed, tokenBudget: 2_000_000 },
        true,
      ).usage;
    expect(usage(999_499)).toBe("999k / 2m tokens");
    expect(usage(999_500)).toBe("1m / 2m tokens");
    expect(usage(999_999)).toBe("1m / 2m tokens");
    expect(usage(1_000_000)).toBe("1m / 2m tokens");
    expect(
      presentProviderGoal(
        {
          objective: "Ship the feature",
          status: "paused",
          tokensUsed: 999_500,
          tokenBudget: 999_500,
        },
        false,
      ).usage,
    ).toBe("1m / 1m tokens");
  });
});

describe("presentThreadWait", () => {
  const child = ThreadId.make("child");
  const other = ThreadId.make("other");
  const titles = new Map([[child, "Fix the login bug"]]);
  const blocked = (awaitedThreads?: ReadonlyArray<{ threadId: ThreadId; delegated: boolean }>) => ({
    runtime: { status: "running" as const },
    blockedOnThreadWait: true,
    ...(awaitedThreads === undefined ? {} : { awaitedThreads }),
    pendingBackgroundTasks: [],
  });
  const holding = (
    pendingBackgroundTasks: Parameters<typeof presentThreadWait>[0]["pendingBackgroundTasks"],
  ) => ({ runtime: { status: "idle" as const }, pendingBackgroundTasks });

  it.each([
    {
      name: "a delegated child the run blocks on, by its title",
      thread: blocked([{ threadId: child, delegated: true }]),
      expected: {
        label: "Waiting on subagent",
        detail: "Waiting on subagent \u201CFix the login bug\u201D",
      },
    },
    {
      name: "several awaited threads, naming the ones this client holds",
      thread: blocked([
        { threadId: child, delegated: false },
        { threadId: other, delegated: false },
      ]),
      expected: {
        label: "Waiting on 2 threads",
        detail: "Waiting on 2 threads: \u201CFix the login bug\u201D and 1 more",
      },
    },
    {
      name: "a blocked run from a server that names nothing",
      thread: blocked(),
      expected: { label: "Waiting on a thread", detail: "Waiting for another thread to finish" },
    },
    {
      name: "a delegated task holding completion, by its child's title",
      thread: holding([
        { taskId: "task-1", kind: "subagent", childThreadId: child, description: "prompt" },
      ]),
      expected: {
        label: "Waiting on subagent",
        detail: "Waiting on subagent \u201CFix the login bug\u201D",
      },
    },
    {
      name: "mixed held work, leaving out work that does not hold",
      thread: holding([
        { taskId: "task-1", kind: "subagent", description: "Review the diff" },
        { taskId: "task-2", kind: "background_task" },
        { taskId: "task-3", kind: "command", description: "vp dev" },
      ]),
      expected: {
        label: "Waiting on 2 tasks",
        detail:
          "Waiting on 1 subagent and 1 background task: \u201CReview the diff\u201D and 1 more",
      },
    },
    {
      name: "a pull request watch while its checks run",
      thread: holding([
        {
          taskId: "pull-request-watch:github.com/o/r#12",
          kind: "monitor",
          description: "Watching pull request #12",
          awaited: true,
        },
      ]),
      expected: {
        label: "Waiting on PR checks",
        detail: "Waiting on checks for pull request #12",
      },
    },
    {
      name: "a main thread's detached command",
      thread: holding([{ taskId: "task-1", kind: "command", description: "vp dev" }]),
      expected: null,
    },
  ])("describes $name", ({ thread, expected }) => {
    expect(presentThreadWait(thread, (threadId) => titles.get(threadId))).toEqual(expected);
  });
});

describe("presentPendingBackgroundWork", () => {
  const parentRunId = RunId.make("parent");
  const parent = {
    ...run("parent", 1, "completed"),
    delegatedCompletion: { disposition: "open" as const, nextGeneration: 1, delivery: null },
  };
  const done = {
    id: NodeId.make("node:delegated-task:done"),
    threadId: v2Projection.thread.id,
    runId: parentRunId,
    parentNodeId: NodeId.make("parent-node"),
    origin: "app_owned" as const,
    createdBy: "agent" as const,
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: v2Projection.thread.providerInstanceId,
    providerThreadId: null,
    nativeTaskRef: null,
    prompt: "Review the feature",
    model: "gpt-5.4",
    title: "Review",
    status: "completed" as const,
    childThreadId: ThreadId.make("review"),
    completionGroup: "feature",
    result: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
  };
  const running = {
    ...done,
    id: NodeId.make("node:delegated-task:running"),
    title: "Implementation",
    status: "running" as const,
    childThreadId: ThreadId.make("implementation"),
  };
  const { completionGroup: _group, ...ungrouped } = running;
  const later = {
    ...ungrouped,
    id: NodeId.make("node:delegated-task:later"),
    originalTaskId: done.id,
  };
  const item = {
    id: TurnItemId.make("turn-item:delegated-task:running"),
    threadId: v2Projection.thread.id,
    runId: parentRunId,
    nodeId: running.id,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "running",
    title: running.title,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    type: "subagent",
    subagentId: running.id,
    origin: "app_owned",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: v2Projection.thread.providerInstanceId,
    childThreadId: running.childThreadId,
    prompt: "Implement the feature",
    result: null,
  } satisfies OrchestrationV2TurnItem;
  const projection: OrchestrationV2ThreadProjection = {
    ...v2Projection,
    runs: [parent],
    subagents: [done, running, later],
    turnItems: [item],
  };

  it("counts a named group and presents each task once with its turn-item identity", () => {
    const groups = derivePendingDelegatedTaskGroups(projection);
    expect(groups).toMatchObject([{ runId: parentRunId, done: 1, total: 2 }]);
    expect(groups[0]?.items).toEqual([
      {
        taskId: item.id,
        kind: "subagent",
        label: "Implementation",
        childThreadId: running.childThreadId,
        environmentId: undefined,
      },
    ]);
    const presentation = presentPendingBackgroundWork(
      [
        { taskId: item.id, kind: "subagent", childThreadId: running.childThreadId },
        { taskId: "command", kind: "command", description: "build" },
      ],
      groups,
    );
    expect(presentation?.title).toBe("1 of 2 done · waiting on Implementation · Running · build");
    expect(presentation?.items.map((task) => task.taskId)).toEqual([item.id, "command"]);
  });

  it("combines held groups and bounds the waiting names without dropping their details", () => {
    const secondRunId = RunId.make("second-parent");
    const groups = derivePendingDelegatedTaskGroups({
      ...projection,
      runs: [parent, { ...parent, id: secondRunId }],
      subagents: [
        done,
        running,
        { ...running, id: NodeId.make("second"), runId: secondRunId, title: "Tests" },
        { ...running, id: NodeId.make("third"), runId: secondRunId, title: "Docs" },
      ],
    });
    const presentation = presentPendingBackgroundWork(
      [{ taskId: item.id, kind: "subagent", childThreadId: running.childThreadId }],
      groups,
    );
    expect(presentation?.title).toBe("1 of 4 done · waiting on Implementation, Tests +1");
    expect(presentation?.groups).toMatchObject([
      { runId: parentRunId, done: 1, total: 2 },
      { runId: secondRunId, done: 0, total: 2 },
    ]);
    expect(presentation?.items.map((task) => task.label)).toEqual([
      "Implementation",
      "Tests",
      "Docs",
    ]);
  });

  it.each(["preparing", "queued", "starting", "running", "waiting"] as const)(
    "hides the group while its parent is %s",
    (status) => {
      expect(
        derivePendingDelegatedTaskGroups({ ...projection, runs: [{ ...parent, status }] }),
      ).toEqual([]);
    },
  );

  it.each(["completed", "failed", "cancelled", "interrupted", "rolled_back"] as const)(
    "shows a single pending task after the parent is %s",
    (status) => {
      const groups = derivePendingDelegatedTaskGroups({
        ...projection,
        runs: [{ ...parent, status }],
        subagents: [running],
      });
      expect(presentPendingBackgroundWork([], groups)?.title).toBe(
        "0 of 1 done · waiting on Implementation",
      );
    },
  );

  it.each([
    [
      "all done",
      { ...projection, subagents: [done, { ...running, status: "completed" as const }, later] },
    ],
    ["follow-up only", { ...projection, subagents: [done, later] }],
    ["ungrouped", { ...projection, subagents: [done, ungrouped] }],
    [
      "provider native",
      { ...projection, subagents: [done, { ...running, origin: "provider_native" as const }] },
    ],
    [
      "disposed",
      {
        ...projection,
        runs: [
          {
            ...parent,
            delegatedCompletion: {
              ...parent.delegatedCompletion,
              disposition: "disposed" as const,
            },
          },
        ],
      },
    ],
    ["archived", { ...projection, thread: { ...projection.thread, archivedAt: now } }],
    ["deleted", { ...projection, thread: { ...projection.thread, deletedAt: now } }],
  ])("hides %s groups", (_name, source) => {
    expect(derivePendingDelegatedTaskGroups(source)).toEqual([]);
  });

  it("links remote children in a group", () => {
    const remoteChild = {
      environmentId: EnvironmentId.make("remote"),
      threadId: ThreadId.make("remote-task"),
      label: "Remote",
    };
    const groups = derivePendingDelegatedTaskGroups({
      ...projection,
      subagents: [done, { ...later, completionGroup: "feature", childThreadId: null, remoteChild }],
    });
    expect(groups).toMatchObject([{ done: 1, total: 2 }]);
    expect(groups[0]?.items[0]).toMatchObject({
      childThreadId: remoteChild.threadId,
      environmentId: remoteChild.environmentId,
    });
  });

  it("keeps the mobile group subscription stable through unrelated structural updates", () => {
    const state = Atom.make(
      AsyncResult.success({ ...EMPTY_ENVIRONMENT_THREAD_STATE, data: Option.some(projection) }),
    );
    const ref = { environmentId: EnvironmentId.make("local"), threadId: projection.thread.id };
    const atom = createEnvironmentThreadDetailAtoms(() => state).pendingDelegatedTaskGroupsAtom(
      ref,
    );
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    registry.mount(atom);
    const first = registry.get(atom);
    expect(first).toMatchObject([{ done: 1, total: 2 }]);
    registry.set(
      state,
      AsyncResult.success({
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        data: Option.some({ ...projection, turnItems: [{ ...item, progress: "Still working" }] }),
      }),
    );
    expect(registry.get(atom)).toBe(first);
    registry.set(
      state,
      AsyncResult.success({
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        data: Option.some({
          ...projection,
          subagents: [done, { ...running, status: "waiting" }, later],
        }),
      }),
    );
    expect(registry.get(atom)).toBe(first);
    registry.set(
      state,
      AsyncResult.success({
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        data: Option.some({
          ...projection,
          subagents: [done, { ...running, status: "completed" }, later],
        }),
      }),
    );
    expect(registry.get(atom)).toEqual([]);
  });

  it.each([
    [undefined, false],
    [true, true],
    [false, false],
  ] as const)("presents a command with await %s", (awaited, waiting) => {
    const presentation = presentPendingBackgroundWork([
      {
        taskId: "call_1",
        kind: "command",
        description: `/bin/zsh -lc "mv a.ts b.ts\ncat > b.ts <<'EOF'\nexport {};\nEOF"`,
        awaited,
      },
    ]);
    expect(presentation?.waiting).toBe(waiting);
    expect(presentation?.items[0]?.label).toBe("mv a.ts b.ts\ncat > b.ts <<'EOF'\nexport {};\nEOF");
  });
});

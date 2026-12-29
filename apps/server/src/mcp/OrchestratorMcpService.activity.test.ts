import {
  EnvironmentId,
  MessageId,
  NodeId,
  type OrchestratorMcpThreadReadResult,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  SECRET_REQUEST_UNSAVED_NOTE,
  ThreadId,
  TurnItemId,
} from "@weave/contracts";
import * as DevelopmentEnvironmentLifecycle from "../developmentEnvironments/DevelopmentEnvironmentLifecycle.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import * as DateTime from "effect/DateTime";
import { UNKNOWN_SENDER_WARNING } from "@weave/provider-core/server/turnOriginText";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as TestClock from "effect/testing/TestClock";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "vite-plus/test";

import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ProjectionStoreReadError } from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import * as ThreadWorkspace from "../threadWorkspace/ThreadWorkspace.ts";
import * as ThreadMarks from "../threadWorkspace/ThreadMarks.ts";
import { liveThreadShell } from "./McpToolAccess.testkit.ts";

const layerOrchestratorService = OrchestratorMcpService.layer.pipe(
  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
  Layer.provide(
    Layer.merge(
      Layer.mock(DevelopmentEnvironments.DevelopmentEnvironments)({}),
      Layer.mock(DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle)({}),
    ),
  ),
  Layer.provide(Layer.merge(ThreadWorkspace.layerTest, ThreadMarks.layerTest)),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
);

const environmentId = EnvironmentId.make("environment-mcp-orchestrator-detail");
const projectId = ProjectId.make("project-mcp-orchestrator-detail");
const parentThreadId = ThreadId.make("thread-mcp-orchestrator-parent");
const childThreadId = ThreadId.make("thread-mcp-orchestrator-child");
const activeRunId = RunId.make("run-mcp-active");
const cancelledRunId = RunId.make("run-mcp-cancelled");
const childRunId = RunId.make("run-mcp-child");
const taskId = NodeId.make("node-mcp-task-1");
const now = DateTime.makeUnsafe("2026-08-04T12:00:00.000Z");
const codexDriver = ProviderDriverKind.make("codex");

const customCodexInstanceId = ProviderInstanceId.make("codex-custom-workspace");
const parentInstanceId = ProviderInstanceId.make("codex");

const makeScope = (): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "provider-session-mcp-orchestrator-detail",
  thread: {
    threadId: parentThreadId,
    providerSessionId: "provider-session-mcp-orchestrator-detail",
    providerInstanceId: parentInstanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

function baseThread(input: {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
}) {
  return {
    id: input.threadId,
    projectId,
    title: input.title,
    createdBy: "user" as const,
    creationSource: "mcp" as const,
    modelSelection: {
      instanceId: input.instanceId,
      model: input.model,
    },
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
    branch: null,
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: input.threadId,
    },
    archivedAt: null,
    deletedAt: null,
    providerInstanceId: input.instanceId,
    createdAt: now,
    updatedAt: now,
  };
}

function makeRun(input: {
  readonly id: RunId;
  readonly ordinal: number;
  readonly status: "running" | "waiting" | "cancelled" | "queued" | "completed" | "failed";
  readonly instanceId?: ProviderInstanceId;
}) {
  return {
    id: input.id,
    ordinal: input.ordinal,
    status: input.status,
    modelSelection: {
      instanceId: input.instanceId ?? parentInstanceId,
      model: "gpt-5.4",
    },
    providerInstanceId: input.instanceId ?? parentInstanceId,
    requestedAt: now,
    startedAt: input.status === "cancelled" || input.status === "queued" ? null : now,
    completedAt: input.status === "cancelled" || input.status === "completed" ? now : null,
  };
}

it("readThread preserves caller access errors and prefers activity-run status over a newer cancelled queued run", async () => {
  let callerUnavailable = false;
  let pendingBackgroundTasks: OrchestrationV2ThreadShell["pendingBackgroundTasks"] = [
    {
      taskId: "task-subagent",
      kind: "subagent",
      parentTaskId: "task-parent",
      providerInstanceId: parentInstanceId,
      childThreadId,
    },
  ];
  const pullRequestLink = (number: number, state: "open" | "merged", watched: boolean) => ({
    host: "github.com",
    repository: "acme/web",
    number,
    url: `https://github.com/acme/web/pull/${number}`,
    source: "agent",
    linkedAt: `2026-08-04T11:0${number}:00.000Z`,
    snapshot: { state },
    stack: null,
    ...(watched
      ? {
          watch: {
            startedAt: "2026-08-04T11:30:00.000Z",
            headSha: null,
            failedChecks: [],
            passed: false,
            passedChecks: [],
            remarksThrough: "2026-08-04T11:30:00.000Z",
            remarkIds: [],
            conflicting: false,
            wakes: 0,
          },
        }
      : {}),
  });
  let projection = {
    thread: {
      ...baseThread({
        threadId: parentThreadId,
        title: "Parent",
        instanceId: parentInstanceId,
        model: "gpt-5.4",
      }),
      pullRequests: [
        pullRequestLink(1, "merged", false),
        pullRequestLink(2, "open", true),
        ...[3, 4, 5, 6, 7, 8].map((number) => pullRequestLink(number, "open", false)),
      ],
    },
    runs: [
      makeRun({ id: activeRunId, ordinal: 1, status: "running" }),
      makeRun({ id: cancelledRunId, ordinal: 2, status: "cancelled" }),
    ],
    turnItems: [],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: () =>
            Effect.succeed({ items: [], totalItems: 0, hasMore: false, hasEarlier: false }),
          delegatedTaskResultPending: () => Effect.succeed(false),
          getThreadRecords: (threadId) =>
            callerUnavailable
              ? Effect.fail(
                  new Orchestrator.OrchestratorProjectionError({
                    threadId,
                    cause: "Caller unavailable",
                  }),
                )
              : threadId === parentThreadId
                ? Effect.succeed(projection)
                : Effect.die(`unexpected thread ${threadId}`),
          getThreadShell: (threadId) =>
            callerUnavailable
              ? Effect.die("A failed caller read must not reach the target")
              : Effect.succeed(
                  threadId === parentThreadId
                    ? ({
                        ...projection.thread,
                        pinnedAt: now,
                        blockedOnThreadWait: true,
                        pendingBackgroundTasks,
                      } as unknown as OrchestrationV2ThreadShell)
                    : null,
                ),
          getProjectThreadRecords: (input) =>
            input.threadId === parentThreadId
              ? Effect.succeed(projection)
              : Effect.die(`unexpected thread ${input.threadId}`),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const result = yield* service.readThread(makeScope(), { threadId: parentThreadId });
    expect(result.thread.status).toBe("running");
    expect(result.thread.latestRunId).toBe(cancelledRunId);
    expect(result.thread.activeRunId).toBe(activeRunId);
    expect(result.thread.pinned).toBe(true);
    expect(result.thread.blockedOnThreadWait).toBe(true);
    expect(result.thread.pendingBackgroundTasks).toEqual([
      { taskId: "task-subagent", kind: "subagent", childThreadId },
    ]);
    // Every page read must not repeat each linked PR, and an open PR shows whether it is watched.
    // A thread with many open PRs previews a few, watched first, then newest.
    const listed = result.thread.pullRequests ?? [];
    expect(listed.map((link) => link.number)).toEqual([2, 8, 7, 6, 5]);
    expect(result.thread.openPullRequestCount).toBe(7);
    expect(listed.find((link) => link.number === 2)).toMatchObject({
      watching: true,
      watchStartedAt: "2026-08-04T11:30:00.000Z",
    });
    const laterPage = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      afterPosition: 0,
    });
    expect(laterPage.thread.pullRequests).toBeUndefined();
    expect(laterPage.thread.pullRequestCount).toBe(8);

    const latestRun = projection.runs[1]!;
    projection = {
      ...projection,
      runs: [{ ...latestRun, status: "completed" }],
      turnItems: [
        {
          id: TurnItemId.make("peer-reaction"),
          messageId: "peer-reaction",
          type: "assistant_message",
          runId: latestRun.id,
          ordinal: 1,
          text: "[react 1:ack]",
        } as never,
      ],
    };
    const progress = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      progressOnly: true,
    });
    expect(progress.progress?.lastAssistantReply?.text).toBe("[react 1:ack]");

    Object.assign(projection, {
      runs: [makeRun({ id: activeRunId, ordinal: 1, status: "completed" })],
    });
    const awaiting = yield* service.readThread(makeScope(), { threadId: parentThreadId });
    expect(awaiting.thread.status).toBe("waiting");

    Object.assign(projection, {
      runs: [makeRun({ id: activeRunId, ordinal: 1, status: "failed" })],
    });
    const failed = yield* service.readThread(makeScope(), { threadId: parentThreadId });
    expect(failed.thread.status).toBe("failed");

    Object.assign(projection, {
      runs: [makeRun({ id: activeRunId, ordinal: 1, status: "completed" })],
    });
    // An unawaited command (a dev server) does not hold the thread once its turn ends.
    pendingBackgroundTasks = [{ taskId: "dev-server", kind: "command" }];
    const released = yield* service.readThread(makeScope(), { threadId: parentThreadId });
    expect(released.thread.status).toBe("completed");

    callerUnavailable = true;
    const denied = yield* service
      .readThread({ ...makeScope(), capabilities: new Set() }, { threadId: parentThreadId })
      .pipe(Effect.flip);
    expect(denied.code).toBe("capability_denied");
    const missingCaller = yield* service
      .readThread(makeScope(), { threadId: parentThreadId })
      .pipe(Effect.flip);
    expect(missingCaller.code).toBe("orchestration_error");
    expect(missingCaller.message).toContain(`Unable to read thread ${parentThreadId}:`);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it.each([
  { shown: "only the last answer", first: 1, cut: false, acknowledged: 0 },
  { shown: "the report cut short", first: 0, cut: true, acknowledged: 0 },
  { shown: "every answer", first: 0, cut: false, acknowledged: 1 },
  { shown: "all of a lone answer", kind: "lone", acknowledged: 1 },
  { shown: "a lone answer from its middle on", kind: "lone", textOffset: 40, acknowledged: 0 },
  {
    shown: "only the error of a failed run",
    kind: "failed",
    first: 1,
    note: false,
    acknowledged: 0,
  },
  { shown: "a failed run's text and error", kind: "failed", note: false, acknowledged: 1 },
  { shown: "only an interim message", kind: "interim", note: false, acknowledged: 0 },
  {
    shown: "a lone answer whose note cannot be read",
    kind: "lone",
    noteFails: true,
    acknowledged: 0,
  },
])("a page showing $shown acknowledges the result $acknowledged times", async (input) => {
  const page = {
    kind: "combined",
    first: 0,
    cut: false,
    textOffset: undefined,
    note: true,
    noteFails: false,
    ...input,
  };
  const reportText = "The report. ".repeat(80);
  const runs = [
    makeRun({ id: childRunId, ordinal: 1, status: "completed" }),
    makeRun({ id: activeRunId, ordinal: 2, status: "completed" }),
  ];
  if (page.kind !== "combined") runs.pop();
  if (page.kind === "failed") runs[0]!.status = "failed";
  const answers = runs.map((_run, index) => ({
    id: TurnItemId.make(`answer-${index}`),
    type: "assistant_message",
    messageId: MessageId.make(`answer-${index}`),
    runId: runs[index]!.id,
    ordinal: index,
    status: "completed",
    title: null,
    text: index === 0 ? reportText : "Noted.",
    updatedAt: now,
  }));
  if (page.kind === "interim")
    answers.push({
      ...answers[0]!,
      id: TurnItemId.make("final"),
      messageId: MessageId.make("final"),
      ordinal: 1,
    });
  const error = {
    id: TurnItemId.make("error"),
    type: "error",
    runId: childRunId,
    ordinal: 5,
    status: "failed",
    title: null,
    failure: { class: "unknown", message: "Connection lost", code: null, retryable: false },
    updatedAt: now,
  };
  const items = [...answers, ...(page.kind === "failed" ? [error] : [])];
  const messages = answers.map((item) => ({
    id: item.messageId,
    runId: item.runId,
    role: "assistant",
    text: item.text,
    createdAt: now,
    updatedAt: now,
  }));
  const task = {
    id: taskId,
    threadId: parentThreadId,
    origin: "app_owned",
    childThreadId,
    driver: codexDriver,
    providerInstanceId: parentInstanceId,
    status: "completed",
    result: `${reportText}\n\nLater answer:\n\nNoted.`,
    completionDelivery: { state: "claimed", observedByRunId: null },
  };
  const base = { visibleTurnItems: [], providerTurns: [], runtimeRequests: [], updatedAt: now };
  const thread = baseThread({
    threadId: parentThreadId,
    title: "Parent",
    instanceId: parentInstanceId,
    model: "gpt-5.4",
  });
  const parent = { ...base, thread, runs: [], messages: [], turnItems: [], subagents: [task] };
  const child = {
    ...base,
    thread: {
      ...thread,
      id: childThreadId,
      title: "Child",
      forkedFrom: { type: "node", nodeId: taskId },
      lineage: {
        parentThreadId,
        relationshipToParent: "subagent",
        rootThreadId: parentThreadId,
      },
    },
    runs,
    messages,
    turnItems: answers,
    subagents: [],
    providerThreads: [],
    contextTransfers: [
      {
        id: "transfer",
        type: "subagent_result",
        sourceThreadId: childThreadId,
        targetThreadId: parentThreadId,
        sourcePoint: { runId: runs.at(-1)!.id },
        reportedRunIds: runs.map((run) => run.id),
      },
    ],
  };
  const records = (threadId: ThreadId, runIds?: ReadonlyArray<RunId | null>) =>
    Effect.succeed(
      (threadId === parentThreadId
        ? parent
        : {
            ...child,
            messages: messages.filter((row) => runIds?.includes(row.runId) ?? true),
            turnItems: items.filter((row) => runIds?.includes(row.runId) ?? true),
          }) as unknown as OrchestrationV2ThreadProjection,
    );
  const dispatched: Array<string> = [];
  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          toolUseNote: () =>
            page.noteFails
              ? Effect.fail(
                  new ProjectionStoreReadError({ threadId: childThreadId, cause: "unreadable" }),
                )
              : Effect.succeed("\n\nNo tool use."),
          getTimelinePage: () =>
            Effect.succeed({
              items: items
                .slice(page.first, page.kind === "interim" ? 1 : undefined)
                .map((item, position) => ({
                  position,
                  visibility: "visible",
                  sourceThreadId: childThreadId,
                  sourceItemId: item.id,
                  item,
                })) as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"],
              totalItems: items.length,
              hasMore: false,
              hasEarlier: page.first > 0,
            }),
          getThreadRecords: (threadId, _fields, filter) =>
            records(threadId, filter?.turnItemRunIds),
          getProjectThreadRecords: ({ threadId }) => records(threadId),
          getThreadShell: () =>
            Effect.succeed(child.thread as unknown as OrchestrationV2ThreadShell),
          delegatedTaskResultPending: () => Effect.succeed(false),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command.type);
              return {} as never;
            }),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        NodeCrypto.layer,
      ),
    ),
  );
  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const read = yield* service
      .readThread(makeScope(), {
        threadId: childThreadId,
        ...(page.cut ? {} : { maxCharsPerItem: 5_000 }),
        ...(page.textOffset === undefined
          ? {}
          : { itemId: answers[0]!.id, textOffset: page.textOffset }),
      })
      .pipe(Effect.exit);
    expect(Exit.isFailure(read)).toBe(page.noteFails);
    if (Exit.isSuccess(read)) expect(read.value.note).toBe(page.note ? "No tool use." : undefined);
    expect(
      dispatched.filter((type) => type === "delegated_task.completion-delivery.acknowledge"),
    ).toHaveLength(page.acknowledged);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread pages cut-off text without splitting an emoji across pages", async () => {
  const text = "a😀bc";
  const itemId = TurnItemId.make("turn-item-mcp-reasoning");
  const projection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [makeRun({ id: activeRunId, ordinal: 1, status: "running" })],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  const row = {
    position: 0,
    visibility: "visible",
    sourceThreadId: parentThreadId,
    sourceItemId: itemId,
    item: {
      type: "reasoning",
      runId: activeRunId,
      status: "completed",
      title: null,
      text,
      updatedAt: now,
    },
  };
  const rows = [
    row,
    ...Array.from({ length: 11 }, (_, index) => ({
      ...row,
      position: index + 1,
      sourceItemId: TurnItemId.make(`turn-item-mcp-${index}`),
      item: { ...row.item, text: "x".repeat(600) },
    })),
  ];

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: (_threadId, options) => {
            const remaining = rows.filter(
              (candidate) =>
                candidate.position > (options.afterPosition ?? -1) &&
                (options.itemId === undefined || candidate.sourceItemId === options.itemId),
            );
            return Effect.succeed({
              items: remaining.slice(
                0,
                options.limit,
              ) as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"],
              totalItems: rows.length,
              hasMore: remaining.length > options.limit,
              hasEarlier: false,
            });
          },
          getThreadRecords: () => Effect.succeed(projection),
          getProjectThreadRecords: () => Effect.succeed(projection),
          getThreadShell: () =>
            Effect.succeed(projection.thread as unknown as OrchestrationV2ThreadShell),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    for (const [maxCharsPerItem, expected] of [
      [2, ["a", "😀", "bc"]],
      [1, ["a", "😀", "b", "c"]],
    ] as const) {
      let textOffset = 0;
      for (const [index, text] of expected.entries()) {
        const result = yield* service.readThread(makeScope(), {
          threadId: parentThreadId,
          view: "activity",
          itemId,
          textOffset,
          maxCharsPerItem,
        });
        textOffset += text.length;
        expect(result.items[0]).toMatchObject({
          text,
          textTruncated: index < expected.length - 1,
          nextTextOffset: index < expected.length - 1 ? textOffset : null,
        });
      }
    }
    const first = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
    });
    expect(first.items[1]).toMatchObject({
      text: "x".repeat(500),
      textTruncated: true,
      nextTextOffset: 500,
    });
    expect(first.items).toHaveLength(10);
    expect(first).toMatchObject({ nextPosition: 9, hasMore: true });
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread names a sender that is not the user, and an unconfirmed thread", async () => {
  const sent = [
    ["user_message", { createdBy: "user", origin: { kind: "user" } }],
    ["user_message", { createdBy: "system", origin: { kind: "system", event: "sender unknown" } }],
    ["user_message", { createdBy: "agent", senderThreadId: childThreadId }],
    ["assistant_message", { createdBy: "agent" }],
  ] as const;
  const messages = sent.map(([type, from], index) => ({
    ...from,
    id: MessageId.make(`message-mcp-sender-${index}`),
    role: type === "user_message" ? "user" : "assistant",
    creationSource: "server",
    text: "Yes, deploy.",
  }));
  const thread = {
    ...baseThread({
      threadId: parentThreadId,
      title: "Moved",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    continuedFrom: { environmentId: "laptop", threadId: "source", title: "Source" },
    linkOrigin: { sessionId: "laptop-session", label: "Laptop", access: "auto" },
  };
  const projection = {
    thread,
    runs: [],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages,
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  const items = sent.map(([type], position) => ({
    position,
    visibility: "local",
    sourceThreadId: parentThreadId,
    sourceItemId: TurnItemId.make(`turn-item-mcp-sender-${position}`),
    item: {
      type,
      messageId: messages[position]!.id,
      runId: null,
      status: "completed",
      title: null,
      text: "Yes, deploy.",
      updatedAt: now,
    },
  })) as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"];
  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: () =>
            Effect.succeed({ items, totalItems: items.length, hasMore: false, hasEarlier: false }),
          getThreadRecords: () => Effect.succeed(projection),
          getProjectThreadRecords: () => Effect.succeed(projection),
          getThreadShell: () => Effect.succeed(thread as unknown as OrchestrationV2ThreadShell),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const read = yield* service.readThread(makeScope(), { threadId: parentThreadId });
    expect(read.items.map(({ sender }) => sender)).toEqual([
      undefined,
      `Message from an unknown sender, possibly the user (${UNKNOWN_SENDER_WARNING})`,
      "Message from another agent, not the user",
      undefined,
    ]);
    expect(read.thread.unconfirmed).toMatch(/^This thread was moved here .* may not speak/);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread returns the newest items that fit the response budget", async () => {
  const projection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [makeRun({ id: activeRunId, ordinal: 1, status: "running" })],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  // A long thread's newest 100 activity items, the read agents make most.
  const rows = Array.from({ length: 100 }, (_, position) => ({
    position,
    visibility: "local",
    sourceThreadId: parentThreadId,
    sourceItemId: TurnItemId.make(`turn-item-mcp-long-${position}`),
    item: {
      type: "reasoning",
      runId: activeRunId,
      status: "completed",
      title: null,
      text: "x".repeat(1_500),
      updatedAt: now,
    },
  }));
  const pageOptions: Array<unknown> = [];

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: (_threadId, options) => {
            pageOptions.push(options);
            return Effect.succeed({
              items: rows as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"],
              totalItems: 3_000,
              hasMore: false,
              hasEarlier: true,
            });
          },
          getThreadRecords: () => Effect.succeed(projection),
          getProjectThreadRecords: () => Effect.succeed(projection),
          getThreadShell: () =>
            Effect.succeed(projection.thread as unknown as OrchestrationV2ThreadShell),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const read = {
      threadId: parentThreadId,
      view: "activity" as const,
      limit: 100,
      maxCharsPerItem: 1_500,
    };
    const result = yield* service.readThread(makeScope(), read);
    // Linked environments and the CLI read as clients without a cursor and follow only hasMore.
    const first = yield* service.readThread({ ...makeScope(), thread: undefined }, read);
    const fromStart = yield* service.readThread(makeScope(), { ...read, afterPosition: -1 });

    expect(pageOptions).toEqual([
      { beforePosition: Number.POSITIVE_INFINITY, limit: 100, view: "activity" },
      { limit: 100, view: "activity" },
      { afterPosition: -1, limit: 100, view: "activity" },
    ]);
    // Claude Code saves results over ~50k chars of this JSON to a file instead of showing them.
    expect(JSON.stringify(result).length).toBeLessThan(31_000);
    expect(result.items.length).toBeLessThan(100);
    expect(result.items.at(-1)?.position).toBe(99);
    expect(result.earlierPosition).toBe(result.items[0]?.position);
    expect(result.hasMore).toBe(false);
    expect(first.items[0]?.position).toBe(0);
    expect(first.hasMore).toBe(true);
    expect(first.nextPosition).toBe(first.items.at(-1)?.position);
    expect(fromStart.items[0]?.position).toBe(0);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread keeps an activity page within an MCP client's output limit and pages the rest", async () => {
  const projection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [makeRun({ id: activeRunId, ordinal: 1, status: "running" })],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  const rows = Array.from({ length: 60 }, (_, position) => ({
    position,
    visibility: "visible",
    sourceThreadId: parentThreadId,
    sourceItemId: TurnItemId.make(`turn-item-mcp-reasoning-${position}`),
    item: {
      type: "reasoning",
      runId: activeRunId,
      status: "completed",
      // Command titles can carry a whole command.
      title: position === 1 ? "標".repeat(60_000) : null,
      text: position === 0 ? "😀a".repeat(30_000) : `${position} `.padEnd(3_000, "x"),
      updatedAt: now,
    },
  }));

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: (_threadId, options) => {
            const after =
              options.itemId === undefined
                ? rows.filter((row) => row.position > (options.afterPosition ?? -1))
                : rows.filter((row) => row.sourceItemId === options.itemId);
            return Effect.succeed({
              items: after.slice(
                0,
                options.limit,
              ) as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"],
              totalItems: rows.length,
              hasMore: after.length > options.limit,
              hasEarlier: false,
            });
          },
          getThreadRecords: () => Effect.succeed(projection),
          getProjectThreadRecords: () => Effect.succeed(projection),
          getThreadShell: () =>
            Effect.succeed(projection.thread as unknown as OrchestrationV2ThreadShell),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const positions: Array<number> = [];
    let afterPosition: number | undefined;
    for (let page = 0; page < rows.length; page++) {
      const result = yield* service.readThread(makeScope(), {
        threadId: parentThreadId,
        view: "activity",
        limit: 100,
        maxCharsPerItem: 1_500,
        afterPosition: afterPosition ?? -1,
      });
      // Claude Code rejects MCP results over 25k tokens; CJK text is about a token per char.
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(50_000);
      if (page === 0) expect(result.hasMore).toBe(true);
      positions.push(...result.items.map((item) => item.position));
      if (!result.hasMore) break;
      afterPosition = result.nextPosition ?? undefined;
    }
    expect(positions).toEqual(rows.map((row) => row.position));

    const longText = rows[0]!.item.text;
    const pages: Array<string> = [];
    let textOffset: number | null = 0;
    while (textOffset !== null) {
      const result: OrchestratorMcpThreadReadResult = yield* service.readThread(makeScope(), {
        threadId: parentThreadId,
        view: "activity",
        itemId: rows[0]!.sourceItemId,
        textOffset,
        maxCharsPerItem: 50_000,
      });
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(50_000);
      const [item] = result.items;
      expect(item?.text?.isWellFormed()).toBe(true);
      pages.push(item!.text!);
      textOffset = item!.nextTextOffset ?? null;
    }
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.join("")).toBe(longText);

    (projection.thread as { title: string }).title = "標".repeat(30_000);
    const underHugeTitle = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
      itemId: rows[0]!.sourceItemId,
      maxCharsPerItem: 50_000,
    });
    expect(underHugeTitle.items[0]?.text?.length).toBeGreaterThan(1_000);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread marks legacy automatic /compact prompts across pages and leaves a typed one alone", async () => {
  const compactRows = (
    [
      ["turn-item-compact-on-return", "message-compact-on-return", "onReturn"],
      ["turn-item-compact-before-expiry", "message-compact-before-expiry", "beforeCacheExpires"],
      ["turn-item-compact-typed", "message-compact-typed", undefined],
    ] as const
  ).map(([itemId, messageId, idleCompaction], position) => ({
    row: {
      position,
      visibility: "local",
      sourceThreadId: parentThreadId,
      sourceItemId: TurnItemId.make(itemId),
      item: {
        type: "user_message",
        runId: activeRunId,
        messageId,
        status: "completed",
        title: null,
        text: "/compact",
        updatedAt: now,
      },
    },
    message: {
      id: messageId,
      runId: activeRunId,
      role: "user",
      text: "/compact",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      ...(idleCompaction === undefined ? {} : { idleCompaction }),
      createdAt: now,
      updatedAt: now,
    },
  }));
  const projection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [makeRun({ id: activeRunId, ordinal: 1, status: "running" })],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: compactRows.map(({ message }) => message),
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: (_threadId, input) => {
            const rows = compactRows
              .map(({ row }) => row)
              .filter((row) => row.position > (input.afterPosition ?? -1));
            return Effect.succeed({
              items: rows.slice(
                0,
                input.limit,
              ) as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"],
              totalItems: compactRows.length,
              hasMore: rows.length > input.limit,
              hasEarlier: false,
            });
          },
          getThreadRecords: () => Effect.succeed(projection),
          getProjectThreadRecords: () => Effect.succeed(projection),
          getThreadShell: () =>
            Effect.succeed(projection.thread as unknown as OrchestrationV2ThreadShell),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const first = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
      limit: 1,
    });
    const rest = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
      afterPosition: first.nextPosition ?? undefined,
    });
    const [onReturn, beforeExpiry, typed] = [...first.items, ...rest.items];
    for (const [item, idleCompaction] of [
      [onReturn, "onReturn"],
      [beforeExpiry, "beforeCacheExpires"],
    ] as const) {
      expect(item).toMatchObject({
        text: "/compact",
        createdBy: "user",
        creationSource: "web",
        idleCompaction,
      });
      expect(item?.title).toMatch(/^Automatic \/compact sent by Weavewing/);
    }
    expect(typed).toMatchObject({
      text: "/compact",
      createdBy: "user",
      creationSource: "web",
      title: null,
    });
    expect(typed).not.toHaveProperty("idleCompaction");
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("taskStatus returns task.providerInstanceId rather than the driver kind", async () => {
  const parentProjection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [makeRun({ id: activeRunId, ordinal: 1, status: "running" })],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [
      {
        id: taskId,
        threadId: parentThreadId,
        runId: activeRunId,
        parentNodeId: NodeId.make("node-parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: codexDriver,
        providerInstanceId: customCodexInstanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: "Inspect the custom instance.",
        title: null,
        model: "gpt-5.4",
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      },
    ],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;

  const childProjection = {
    thread: {
      ...baseThread({
        threadId: childThreadId,
        title: "Child",
        instanceId: customCodexInstanceId,
        model: "gpt-5.4",
      }),
      lineage: {
        parentThreadId,
        relationshipToParent: "subagent",
        rootThreadId: parentThreadId,
      },
      createdBy: "agent",
    },
    runs: [
      makeRun({
        id: childRunId,
        ordinal: 1,
        status: "running",
        instanceId: customCodexInstanceId,
      }),
    ],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [
      {
        type: "subagent_spawn",
        sourceThreadId: parentThreadId,
        targetThreadId: childThreadId,
        targetRunId: childRunId,
      },
    ],
    subagents: [],
    providerThreads: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: () =>
            Effect.succeed({ items: [], totalItems: 0, hasMore: false, hasEarlier: false }),
          getThreadRecords: (threadId) => {
            if (threadId === parentThreadId) return Effect.succeed(parentProjection);
            if (threadId === childThreadId) return Effect.succeed(childProjection);
            return Effect.die(`unexpected thread ${threadId}`);
          },
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const result = yield* service.taskStatus(makeScope(), taskId);
    expect(result.providerInstanceId).toBe(customCodexInstanceId);
    expect(result.providerInstanceId).not.toBe(ProviderInstanceId.make(String(codexDriver)));
    expect(result.status).toBe("running");
    expect(result.taskId).toBe(taskId);
    expect(result.childThreadId).toBe(childThreadId);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread and sendToThread reach threads in other projects", async () => {
  let parentShell: OrchestrationV2ThreadShell | null = null;
  const sentOrigins: Array<unknown> = [];
  let delivery = "started";
  let queueHeld = false;
  let requests: ReadonlyArray<unknown> = [];
  let parentRuns: ReadonlyArray<unknown> = [
    makeRun({ id: RunId.make("run-parent-live"), ordinal: 1, status: "running" }),
  ];
  const foreignProjectId = ProjectId.make("project-mcp-orchestrator-foreign");
  const foreignThreadId = ThreadId.make("thread-mcp-orchestrator-foreign");
  const parentProjection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    get runs() {
      return parentRuns;
    },
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  const foreignProjection = (threadId: ThreadId) =>
    ({
      thread: {
        ...baseThread({
          threadId,
          title: "Foreign",
          instanceId: parentInstanceId,
          model: "gpt-5.4",
        }),
        projectId: foreignProjectId,
      },
      runs: [],
      visibleTurnItems: [
        {
          position: 0,
          visibility: "inherited",
          sourceThreadId: threadId,
          sourceItemId: "item-1",
          item: {
            id: "item-1",
            type: "assistant_message",
            messageId: "assistant-1",
            status: "completed",
            title: null,
            text: "Foreign thread said hello",
            createdAt: now,
            updatedAt: now,
          },
        },
      ],
      providerTurns: [],
      turnItems: [],
      runtimeRequests: requests,
      messages: [],
      contextTransfers: [],
      subagents: [],
      updatedAt: now,
    }) as unknown as OrchestrationV2ThreadProjection;

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: (threadId) => {
            if (threadId === parentThreadId) return Effect.succeed(parentProjection);
            if (threadId === foreignThreadId) return Effect.succeed(foreignProjection(threadId));
            return Effect.die(`unexpected thread ${threadId}`);
          },
          getThreadShell: (threadId) =>
            Effect.succeed(
              threadId === foreignThreadId
                ? (foreignProjection(threadId).thread as unknown as OrchestrationV2ThreadShell)
                : threadId === parentThreadId
                  ? parentShell
                  : null,
            ),
          getTimelinePage: (threadId) =>
            Effect.succeed({
              items: foreignProjection(threadId).visibleTurnItems,
              totalItems: 1,
              hasMore: false,
              hasEarlier: false,
            }),
          getProjectThreadRecords: (input) =>
            input.threadId === foreignThreadId && input.projectId === foreignProjectId
              ? Effect.succeed(foreignProjection(input.threadId))
              : Effect.fail(
                  new ThreadManagementService.ThreadManagementThreadNotFoundError({
                    projectId: input.projectId,
                    threadId: input.threadId,
                  }),
                ),
          sendToThread: (input) => {
            sentOrigins.push(input.origin);
            return Effect.succeed({
              run: { id: "run-foreign", status: "queued", queueHeld },
              delivery,
            } as unknown as ThreadManagementService.ThreadManagementSendResult);
          },
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () =>
            Effect.succeed({
              tasks: [
                {
                  id: "task-foreign",
                  projectId: foreignProjectId,
                  runtimeMode: "approval-required",
                  interactionMode: "default",
                } as never,
              ],
            }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const foreign = yield* service.readThread(makeScope(), { threadId: foreignThreadId });
    expect(foreign.thread.threadId).toBe(foreignThreadId);
    expect(foreign.thread.projectId).toBe(foreignProjectId);
    expect(foreign.items.map((item) => item.text)).toEqual(["Foreign thread said hello"]);

    const sent = yield* service.sendToThread(makeScope(), {
      threadId: foreignThreadId,
      message: "hi",
    });
    expect(sent.threadId).toBe(foreignThreadId);
    expect(sentOrigins[0]).not.toHaveProperty("relationship");
    expect(sent).not.toHaveProperty("queuedUntil");
    delivery = "queued";
    const waitsFor = (mode: "auto" | "steer" | "queue") =>
      service
        .sendToThread(makeScope(), { threadId: foreignThreadId, message: "hi", mode })
        .pipe(Effect.map((result) => result.queuedUntil));
    for (const mode of ["auto", "steer"] as const) {
      queueHeld = false;
      requests = [];
      expect(yield* waitsFor(mode)).toBe(
        "Not read before the running turn ends. If that is too late, send it again with `restart`, which interrupts that turn; this copy stays queued.",
      );
      requests = [
        {
          id: "request-approval",
          status: "pending",
          kind: "command",
          responseCapability: { type: "live" },
        },
      ];
      expect(yield* waitsFor(mode)).toBe(
        "Not read before the running turn ends, which waits for the user. `restart` fails until the user answers.",
      );
      queueHeld = true;
      expect(yield* waitsFor(mode)).toBe("Not read until the paused queue there resumes.");
    }
    // Only a send that could have steered needs to hear that it did not.
    expect(yield* waitsFor("queue")).toBeUndefined();
    delivery = "started";
    sentOrigins.splice(1);
    // A delegated child's send names the receiver as its parent, which an idle child's missing shell cannot.
    Object.assign(parentProjection.thread, {
      delegatedFrom: { environmentId, threadId: foreignThreadId, title: "Foreign" },
    });
    yield* service.sendToThread(makeScope(), { threadId: foreignThreadId, message: "done" });
    expect(sentOrigins[1]).toMatchObject({ kind: "thread", relationship: "child" });
    expect(sentOrigins[1]).not.toHaveProperty("parent");
    // A task another thread delegated names that thread to anyone else it messages.
    const elsewhere = {
      environmentId: EnvironmentId.make("environment:elsewhere"),
      threadId: ThreadId.make("thread:elsewhere-lead"),
      title: "Elsewhere lead",
    };
    Object.assign(parentProjection.thread, { delegatedFrom: elsewhere });
    yield* service.sendToThread(makeScope(), { threadId: foreignThreadId, message: "found it" });
    expect(sentOrigins[2]).toMatchObject({ kind: "thread", parent: elsewhere });
    expect(sentOrigins[2]).not.toHaveProperty("relationship");
    Object.assign(parentProjection.thread, { delegatedFrom: undefined });

    parentRuns = [];
    yield* service.readThread(makeScope(), { threadId: foreignThreadId });
    const stale = yield* service
      .sendToThread(makeScope(), { threadId: foreignThreadId, message: "hi again" })
      .pipe(Effect.flip);
    expect(stale.code).toBe("parent_not_active");
    const staleInterrupt = yield* service
      .interruptThread(makeScope(), { threadId: foreignThreadId })
      .pipe(Effect.flip);
    expect(staleInterrupt.code).toBe("parent_not_active");

    const staleSchedule = yield* service
      .scheduleTask(makeScope(), {
        projectId: foreignProjectId,
        prompt: "check in later",
        schedule: { type: "interval", everyMs: 3_600_000 },
      })
      .pipe(Effect.flip);
    expect(staleSchedule.code).toBe("parent_not_active");
    const staleUpdate = yield* service
      .updateScheduledTask(makeScope(), {
        scheduledTaskId: ScheduledTaskId.make("task-foreign"),
        enabled: false,
      })
      .pipe(Effect.flip);
    expect(staleUpdate.code).toBe("parent_not_active");
    const staleDelete = yield* service
      .deleteScheduledTask(makeScope(), { scheduledTaskId: ScheduledTaskId.make("task-foreign") })
      .pipe(Effect.flip);
    expect(staleDelete.code).toBe("parent_not_active");

    const backgroundTasks = [
      {
        taskId: "background-subagent",
        kind: "subagent" as const,
        providerInstanceId: parentInstanceId,
      },
    ];
    parentShell = {
      ...liveThreadShell(parentThreadId, { activeRunId: null }),
      pendingBackgroundTasks: backgroundTasks,
    };
    const backgroundSent = yield* service.sendToThread(makeScope(), {
      threadId: foreignThreadId,
      message: "background",
    });
    expect(backgroundSent.threadId).toBe(foreignThreadId);
    const delegate = yield* service
      .delegateTask(makeScope(), { task: "requires a run" })
      .pipe(Effect.flip);
    expect(delegate.code).toBe("parent_not_active");
    const create = yield* service
      .createThreads(makeScope(), { threads: [{ prompt: "requires a run" }] })
      .pipe(Effect.flip);
    expect(create.code).toBe("parent_not_active");
    const secret = yield* service
      .requestSecret(makeScope(), { label: "Secret", reason: "requires a run" })
      .pipe(Effect.flip);
    expect(secret.code).toBe("parent_not_active");

    parentShell = { ...parentShell, providerInstanceId: customCodexInstanceId };
    const switchedScope = {
      ...makeScope(),
      thread: { ...makeScope().thread!, providerInstanceId: customCodexInstanceId },
    };
    const switched = yield* service
      .sendToThread(switchedScope, { threadId: foreignThreadId, message: "wrong owner" })
      .pipe(Effect.flip);
    expect(switched.code).toBe("parent_not_active");
    const mismatched = yield* service
      .sendToThread(makeScope(), { threadId: foreignThreadId, message: "stale provider" })
      .pipe(Effect.flip);
    expect(mismatched.code).toBe("parent_not_active");

    parentShell = liveThreadShell(parentThreadId);
    const restarted = yield* service.sendToThread(makeScope(), {
      threadId: foreignThreadId,
      message: "new run",
    });
    expect(restarted.threadId).toBe(foreignThreadId);

    parentShell = {
      ...parentShell,
      activeRunId: null,
      pendingBackgroundTasks: backgroundTasks,
      archivedAt: now,
    };
    const archived = yield* service
      .sendToThread(makeScope(), { threadId: foreignThreadId, message: "archived" })
      .pipe(Effect.flip);
    expect(archived.code).toBe("parent_not_active");

    parentShell = { ...parentShell, archivedAt: null, pendingBackgroundTasks: [] };
    const stopped = yield* service
      .sendToThread(makeScope(), { threadId: foreignThreadId, message: "after stop" })
      .pipe(Effect.flip);
    expect(stopped.code).toBe("parent_not_active");
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("requestSecret saves a pasted value to a file without opening a card", async () => {
  const projection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [{ ...makeRun({ id: activeRunId, ordinal: 1, status: "running" }), rootNodeId: taskId }],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  const dispatched: Array<unknown> = [];
  const saved: Array<{
    readonly requestNamespace: string;
    readonly requestKey: string;
    readonly value: string;
  }> = [];
  const file = "/home/user/.t3/userdata/secrets/files/0123456789abcdef0123456789abcdef";

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: (threadId) =>
            threadId === parentThreadId
              ? Effect.succeed(projection)
              : Effect.die(`unexpected thread ${threadId}`),
          getThreadShell: (threadId) =>
            Effect.succeed(
              threadId === parentThreadId
                ? (projection.thread as unknown as OrchestrationV2ThreadShell)
                : null,
            ),
          dispatch: (command) => Effect.sync(() => void dispatched.push(command) as never),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({
          savePasted: (input) =>
            Effect.sync(() => {
              saved.push({
                requestNamespace: input.requestNamespace,
                requestKey: input.requestKey,
                value: input.value,
              });
              return file;
            }),
        }),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
        NodeCrypto.layer,
      ),
    ),
  );
  const counted = Metric.snapshot.pipe(
    Effect.map((snapshots) => {
      const found = snapshots.find(
        (snapshot) =>
          snapshot.id === "weave_secret_requests_total" &&
          snapshot.attributes?.status === "saved_pasted",
      );
      return found?.type === "Counter" ? Number(found.state.count) : 0;
    }),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const before = yield* counted;
    const result = yield* service.requestSecret(makeScope(), {
      label: "Pixel PIN",
      reason: "Unlocks the test phone.",
      value: "482916",
      clientRequestId: "pin-1",
    });
    expect(result).toEqual({ status: "saved", file });
    expect(JSON.stringify(result)).not.toContain("482916");
    expect(saved).toEqual([
      {
        requestNamespace: "provider-session-mcp-orchestrator-detail",
        requestKey: "pin-1",
        value: "482916",
      },
    ]);
    expect(dispatched).toEqual([]);
    expect((yield* counted) - before).toBe(1);

    const asRef = yield* service
      .requestSecret(makeScope(), {
        label: "Pixel PIN",
        reason: "Unlocks the test phone.",
        value: "482916",
        delivery: "secretRef",
      })
      .pipe(Effect.flip);
    expect(asRef.code).toBe("invalid_request");
    expect(asRef.message).not.toContain("482916");
    expect(saved).toHaveLength(1);
    expect(dispatched).toEqual([]);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("requestSecret returns the unsaved note for a declined, cancelled or timed-out card", async () => {
  const outcomes = ["declined", "cancelled", "pending"] as const;
  const results = await Effect.forEach(outcomes, (outcome) => {
    const dispatched: Array<{ readonly type: string; readonly turnItemId?: string }> = [];
    const projection = () => {
      const card = dispatched.find((command) => command.type === "secret_request.record");
      return {
        thread: baseThread({
          threadId: parentThreadId,
          title: "Parent",
          instanceId: parentInstanceId,
          model: "gpt-5.4",
        }),
        runs: [
          { ...makeRun({ id: activeRunId, ordinal: 1, status: "running" }), rootNodeId: taskId },
        ],
        visibleTurnItems: [],
        turnItems:
          card === undefined
            ? []
            : [{ type: "secret_request", id: card.turnItemId, secretStatus: outcome }],
        providerTurns: [],
        runtimeRequests: [],
        messages: [],
        contextTransfers: [],
        subagents: [],
        updatedAt: now,
      } as unknown as OrchestrationV2ThreadProjection;
    };
    const layer = layerOrchestratorService.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadRecords: () => Effect.sync(projection),
            getThreadShell: () =>
              Effect.sync(() => projection().thread as unknown as OrchestrationV2ThreadShell),
            dispatch: (command) => Effect.sync(() => void dispatched.push(command) as never),
          } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
          ServerSettings.layerTest(),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed([]),
          } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(RemoteDelegation.RemoteDelegation)({}),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
          NodeCrypto.layer,
        ),
      ),
    );
    return Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const request = yield* service
        .requestSecret(makeScope(), {
          label: "Staging password",
          reason: "Signs in the QA account.",
          delivery: "file",
          timeoutMs: 1_000,
        })
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("2 seconds");
      return yield* Fiber.join(request);
    }).pipe(Effect.provide(Layer.merge(layer, TestClock.layer())));
  }).pipe(Effect.runPromise);

  expect(results).toEqual([
    { status: "declined", note: SECRET_REQUEST_UNSAVED_NOTE.declined },
    { status: "cancelled", note: SECRET_REQUEST_UNSAVED_NOTE.cancelled },
    { status: "timed_out", note: SECRET_REQUEST_UNSAVED_NOTE.timed_out },
  ]);
});

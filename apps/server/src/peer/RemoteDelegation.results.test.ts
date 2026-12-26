import {
  EnvironmentId,
  MessageId,
  NodeId,
  type OrchestrationV2Subagent,
  type OrchestratorMcpThreadReadResult,
  type OrchestratorMcpThreadRun,
  type OrchestratorMcpThreadTimelineItem,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@weave/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as PeerForwarding from "./PeerForwarding.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as RemoteDelegation from "./RemoteDelegation.ts";

const parentThreadId = ThreadId.make("thread:lead");
const childThreadId = ThreadId.make("thread:helper");
const firstRunId = RunId.make("run:report");
const secondRunId = RunId.make("run:follow-up");
const taskId = NodeId.make("task:linked");
const providerInstanceId = ProviderInstanceId.make("codex");
const at = "2026-01-01T00:00:00.000Z";
const report = "The requested review found two issues.";
const answer = "The issue is noted.";

const run = (runId: RunId, ordinal: number): OrchestratorMcpThreadRun => ({
  runId,
  ordinal,
  status: "completed",
  providerInstanceId,
  model: "gpt-5.4",
  requestedAt: at,
  startedAt: at,
  completedAt: null,
});

const item = (
  position: number,
  runId: RunId,
  text: string,
  fields: Partial<OrchestratorMcpThreadTimelineItem> = {},
): OrchestratorMcpThreadTimelineItem => ({
  position,
  visibility: "local",
  sourceThreadId: childThreadId,
  itemId: TurnItemId.make(`item:${position}`),
  runId,
  messageId: MessageId.make(`message:${position}`),
  createdBy: "agent",
  creationSource: "provider",
  type: "assistant_message",
  status: "completed",
  title: null,
  text,
  textTruncated: false,
  updatedAt: at,
  ...fields,
});

const task: OrchestrationV2Subagent = {
  id: taskId,
  threadId: parentThreadId,
  runId: null,
  parentNodeId: NodeId.make("node:lead"),
  origin: "app_owned",
  createdBy: "agent",
  driver: ProviderDriverKind.make("codex"),
  providerInstanceId,
  providerThreadId: null,
  childThreadId: null,
  remoteChild: {
    environmentId: EnvironmentId.make("acme-box"),
    label: "Acme box",
    threadId: childThreadId,
    runId: firstRunId,
  },
  nativeTaskRef: null,
  prompt: "Review the change.",
  title: null,
  model: null,
  status: "running",
  result: null,
  startedAt: DateTime.makeUnsafe(at),
  completedAt: null,
  updatedAt: DateTime.makeUnsafe(at),
};

it.effect.each([
  {
    name: "a separate message",
    independent: true,
    oldPeer: false,
    expected: `${report}\n\nLater answer:\n\n${answer}`,
  },
  {
    name: "a separate message from an older peer",
    independent: true,
    oldPeer: true,
    expected: `${report}\n\nLater answer:\n\n${answer}`,
  },
  {
    name: "a report outside the recent-run window",
    independent: true,
    oldPeer: false,
    earlierPage: true,
    expected: `${report}\n\nLater answer:\n\n${answer}`,
  },
  {
    name: "a wake for the helper's own work",
    independent: false,
    oldPeer: false,
    expected: answer,
  },
  {
    name: "a wait response that only names the requested run",
    independent: true,
    oldPeer: true,
    runOnly: true,
    expected: report,
  },
])(
  "collects the linked helper's answers after $name",
  ({ independent, oldPeer, expected, runOnly, earlierPage }) =>
    Effect.gen(function* () {
      const current = yield* Ref.make(task);
      const completed = yield* Deferred.make<string>();
      const first = item(
        0,
        firstRunId,
        report,
        earlierPage ? { taskAnswerRun: run(firstRunId, 1) } : {},
      );
      const followUp = item(1, secondRunId, "Continue.", {
        type: "user_message",
        createdBy: independent ? "agent" : "system",
        creationSource: independent ? "mcp" : "server",
        ...(independent ? { senderThreadId: ThreadId.make("thread:other") } : {}),
        ...(oldPeer
          ? {}
          : { taskAnswerOrigin: independent ? "external" : { continuesRunId: firstRunId } }),
      });
      const second = item(2, secondRunId, answer);
      const readResult = (
        items: readonly OrchestratorMcpThreadTimelineItem[],
        nextPosition: number | null,
      ): OrchestratorMcpThreadReadResult => ({
        thread: { itemCount: 3 } as OrchestratorMcpThreadReadResult["thread"],
        recentRuns: earlierPage ? [run(secondRunId, 2)] : [run(firstRunId, 1), run(secondRunId, 2)],
        items,
        hasMore: nextPosition !== null,
        nextPosition,
      });
      const layer = RemoteDelegation.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(PeerLinks.PeerLinks)({}),
            Layer.mock(ProjectService.ProjectService)({}),
            Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getEnvironmentId: Effect.succeed(EnvironmentId.make("lead")),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getOpenRemoteDelegatedTasks: Effect.succeed([{ parentThreadId, taskId }]),
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadEventSequence: () => Effect.succeed(0),
              getThreadRecords: () =>
                Ref.get(current).pipe(
                  Effect.map(
                    (stored) =>
                      ({
                        thread: { providerInstanceId },
                        subagents: [stored],
                      }) as never,
                  ),
                ),
              streamDomainEvents: Stream.never,
              streamStoredEventsFrom: () => Stream.never,
              dispatch: (command) =>
                command.type === "delegated_task.remote.complete"
                  ? Ref.update(current, (stored) => ({
                      ...stored,
                      result: command.result,
                      status: command.status,
                      remoteChild: { ...task.remoteChild!, stoppedThere: true },
                    })).pipe(
                      Effect.andThen(Deferred.succeed(completed, command.result)),
                      Effect.as({ sequence: 1, storedEvents: [] }),
                    )
                  : Effect.die("Unexpected delegated task command"),
            }),
            Layer.mock(PeerForwarding.PeerForwarding)({
              waitForThread: () =>
                Effect.succeed({
                  threadId: childThreadId,
                  runId: firstRunId,
                  status: "completed",
                  timedOut: false,
                  ...(runOnly
                    ? {}
                    : { resultRun: { runId: secondRunId, status: "completed" as const } }),
                }),
              readThread: (_scope, _peer, input) =>
                Effect.succeed(
                  input.afterPosition === undefined
                    ? readResult([first, followUp], 1)
                    : readResult([second], null),
                ),
            }),
            NodeCrypto.layer,
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const remote = yield* RemoteDelegation.RemoteDelegation;
        yield* remote.start();
        expect(yield* Deferred.await(completed)).toBe(expected);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
);

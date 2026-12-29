import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  type AnsweredApproval,
  type ApprovalHistoryInput,
  EnvironmentId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpServer, McpSchema } from "effect/ai";

import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ApprovalHistory from "../../../orchestration-v2/ApprovalHistory.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import { toolHandlerServices } from "../../toolHandlerServices.testkit.ts";

const own = ThreadId.make("own-thread");
const linkedWork = ThreadId.make("linked-work");
const hidden = ThreadId.make("hidden-thread");

const row = (requestId: string, threadId: ThreadId, lead?: ThreadId): AnsweredApproval => ({
  requestId: RuntimeRequestId.make(requestId),
  threadId,
  threadTitle: `Title of ${threadId}`,
  ...(lead === undefined ? {} : { lead: { threadId: lead, title: `Title of ${lead}` } }),
  runId: null,
  itemId: null,
  kind: "command",
  action: "ls",
  outcome: "approved",
  askedAt: "2026-12-01T10:00:00.000Z",
  endedAt: "2026-12-01T10:03:00.000Z",
});

const asked: Array<ApprovalHistoryInput> = [];
const shell = (id: ThreadId) =>
  id === hidden
    ? null
    : {
        ...liveThreadShell(id),
        ...(id === linkedWork
          ? { linkOrigin: { sessionId: "s", label: "Laptop", access: "full-access" as const } }
          : {}),
      };

const layerTest = McpHttpServer.layerThreadToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(
    Layer.mock(ApprovalHistory.ApprovalHistory)({
      list: (input) =>
        Effect.sync(() => {
          asked.push(input);
          return {
            approvals: [row("a", own), row("b", hidden), row("c", own, hidden)],
            nextCursor: null,
          };
        }),
    }),
  ),
  Layer.provide(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (id) => Effect.succeed(shell(id)),
      getProjectThreadRecords: ({ threadId }) =>
        Effect.succeed(idleThreadProjection(liveThreadShell(threadId))),
    }),
  ),
  Layer.provide(Layer.mock(HtmlRender.HtmlRender)({})),
  Layer.provide(toolHandlerServices),
  Layer.provide(NodeCrypto.layer),
);

const scope = (threadId: ThreadId | undefined): Invocation.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "test",
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
  thread:
    threadId === undefined
      ? undefined
      : {
          threadId,
          providerSessionId: "session",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
  client:
    threadId === undefined
      ? { sessionId: "outside", label: "Outside program", access: "full-access" }
      : undefined,
});

const call = Effect.fnUntraced(function* (
  threadId: ThreadId | undefined,
  args: Record<string, unknown> = {},
) {
  const server = yield* McpServer.McpServer;
  return yield* server.callTool({ name: "weave_approval_list", arguments: args }).pipe(
    Effect.provideService(Invocation.McpInvocationContext, scope(threadId)),
    Effect.provideService(
      McpSchema.McpServerClient,
      McpSchema.McpServerClient.of({
        clientId: 1,
        protocolVersion: "2025-06-18",
        clientCapabilities: {},
        clientInfo: { name: "test", version: "1" },
        initializePayload: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
        getClient: Effect.die("unused"),
      }),
    ),
  );
});

it.effect("lists only threads the agent may read, as a row or as a lead", () =>
  Effect.gen(function* () {
    asked.length = 0;
    const result = yield* call(own, { allThreads: true });
    expect(result.structuredContent).toEqual({
      approvals: [row("a", own), row("c", own)],
      nextCursor: null,
    });
    yield* call(own);
    expect(asked).toEqual([{}, { threadId: own }]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("gives nothing about a thread the agent may not read", () =>
  Effect.gen(function* () {
    asked.length = 0;
    expect((yield* call(own, { threadId: hidden })).isError).toBe(true);
    expect((yield* call(own, { threadId: hidden, allThreads: true })).isError).toBe(true);
    expect(asked).toEqual([]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("gives an outside program and another computer's work nothing, at full access too", () =>
  Effect.gen(function* () {
    asked.length = 0;
    // Its list of tools does not hold this one either.
    expect((yield* Effect.exit(call(undefined, { threadId: own })))._tag).toBe("Failure");
    expect((yield* call(linkedWork)).isError).toBe(true);
    expect(asked).toEqual([]);
  }).pipe(Effect.provide(layerTest)),
);

import {
  ChannelId,
  requiredScopesForServerSettingsPatch,
  AuthAccessReadScope,
  AuthAccessWriteScope,
  type AuthEnvironmentScope,
  AuthEnvironmentMaintainScope,
  AuthDiagnosticsReadScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  CommandId,
  GroupId,
  MessageId,
  GroupDocumentLinkId,
  ProviderDriverKind,
  ProjectId,
  ProviderInstanceId,
  SecretProviderId,
  ThreadId,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  AuthTerminalReadScope,
  AuthTerminalOperateScope,
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
  clientRpcRequiredScopes,
  WsRpcGroup,
} from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as RpcTest from "effect/rpc/RpcTest";

import {
  RPC_REQUIRED_SCOPES,
  requiredScopeForRpcMethod,
  requiredScopeForDeviceList,
} from "./RpcAuthorization.ts";
import * as RpcAuthorization from "./RpcAuthorization.ts";

describe("RPC authorization scopes", () => {
  it("declares exactly one scope for every RPC in the server group", () => {
    expect(new Set(Object.keys(RPC_REQUIRED_SCOPES))).toEqual(new Set(WsRpcGroup.requests.keys()));
  });

  it("requires operate scope for draft changes, explicit generation, and sends", () => {
    for (const method of [
      WS_METHODS.threadDefaultContextGet,
      WS_METHODS.threadWorkspaceGet,
      WS_METHODS.threadRecordRead,
      WS_METHODS.threadRecordPreview,
      WS_METHODS.threadRecordActivity,
      WS_METHODS.decisionsList,
      WS_METHODS.decisionsOverview,
      WS_METHODS.decisionsHistory,
      WS_METHODS.threadTimelineGet,
      WS_METHODS.threadListRead,
      WS_METHODS.channelsSubscribe,
      WS_METHODS.channelsPosts,
      WS_METHODS.groupsSubscribe,
      WS_METHODS.groupsHistory,
      WS_METHODS.groupsSearch,
      WS_METHODS.groupsOpenGoals,
      WS_METHODS.groupsTicketStates,
      WS_METHODS.groupsGoalPhases,
      WS_METHODS.groupsGoalDecisionSources,
      WS_METHODS.groupsGoalLanes,
      WS_METHODS.groupsGoalReviews,
      WS_METHODS.threadArtifactRead,
      WS_METHODS.threadArtifactList,
      WS_METHODS.threadFlagSource,
      WS_METHODS.messageFollowUpsList,
      WS_METHODS.linksSearch,
      WS_METHODS.linksOccurrences,
      WS_METHODS.librarySearch,
      WS_METHODS.libraryCounts,
      WS_METHODS.libraryPinsList,
    ])
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    expect(requiredScopeForRpcMethod(WS_METHODS.threadDefaultContextItem)).toBe(
      AuthFilesystemReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.groupsMissingDocuments)).toBe(
      requiredScopeForRpcMethod(WS_METHODS.projectsReadFile),
    );
    for (const method of [
      ORCHESTRATION_V2_WS_METHODS.prepareSummaryHandoff,
      ORCHESTRATION_V2_WS_METHODS.rewindWithSummary,
      WS_METHODS.threadListUpdate,
      WS_METHODS.threadBriefUpdate,
      WS_METHODS.channelsPost,
      WS_METHODS.channelsDispatch,
      WS_METHODS.groupsDispatch,
      WS_METHODS.groupsImport,
      WS_METHODS.threadArtifactWrite,
      WS_METHODS.threadArtifactAnswer,
      WS_METHODS.threadArtifactSubmit,
      WS_METHODS.threadQuestionUpdate,
      WS_METHODS.threadTrackMessage,
      WS_METHODS.threadUpdateAsk,
      WS_METHODS.threadUpdateFlag,
      WS_METHODS.threadQuestionDraft,
      WS_METHODS.messageFollowUpsUpdate,
      ORCHESTRATION_V2_WS_METHODS.setThreadToolOverrides,
      ORCHESTRATION_V2_WS_METHODS.previewProviderSwitch,
      ORCHESTRATION_V2_WS_METHODS.sendApprovedProviderSwitch,
      ORCHESTRATION_V2_WS_METHODS.cancelProviderSwitch,
    ])
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
  });

  it("requires operate scope on both the client and server for thread record and decision edits", () => {
    for (const method of [
      WS_METHODS.threadSetCompactionOverride,
      WS_METHODS.threadRecordAdd,
      WS_METHODS.threadRecordRevise,
      WS_METHODS.threadRecordRetire,
      WS_METHODS.threadRecordRestore,
      WS_METHODS.threadRecordRescope,
      WS_METHODS.decisionsConfirm,
      WS_METHODS.decisionsCorrect,
      WS_METHODS.decisionsDiscard,
      WS_METHODS.decisionsWithdraw,
      WS_METHODS.decisionsRestore,
      WS_METHODS.decisionsAuthor,
      WS_METHODS.decisionsRescope,
    ]) {
      expect(clientRpcRequiredScopes(method, {})).toEqual([AuthOrchestrationOperateScope]);
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
    }
  });

  it("requires file access and permission to operate agents to generate a diff guide", () => {
    expect(clientRpcRequiredScopes(WS_METHODS.reviewGenerateDiffGuide, {})).toEqual([
      AuthFilesystemReadScope,
      AuthOrchestrationOperateScope,
    ]);
  });

  it("never asks less of a thread.create dispatch than of any other dispatch", () => {
    const dispatch = ORCHESTRATION_V2_WS_METHODS.dispatchCommand;
    expect(requiredScopeForRpcMethod(dispatch)).toBe(AuthOrchestrationOperateScope);
    expect(clientRpcRequiredScopes(dispatch, { type: "thread.create" })).toContain(
      requiredScopeForRpcMethod(dispatch),
    );
    expect(clientRpcRequiredScopes(dispatch, { type: "thread.transfer" })).toContain(
      requiredScopeForRpcMethod(dispatch),
    );
    for (const type of [
      "comment.create",
      "comment.reply",
      "comment.resolve",
      "comment.reopen",
      "comment.check.retry",
      "comment.pop-out",
    ])
      expect(clientRpcRequiredScopes(dispatch, { type })).toEqual([AuthOrchestrationOperateScope]);
  });

  it("lets read-only connections discover Xwing environments but not move threads into one", () => {
    for (const method of [
      WS_METHODS.xwingEnvironmentsList,
      WS_METHODS.xwingEnvironmentsInspect,
      WS_METHODS.developmentEnvironmentsListCheckouts,
      WS_METHODS.developmentEnvironmentsListUsage,
    ])
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    expect(requiredScopeForRpcMethod(WS_METHODS.threadsChangeFolder)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.developmentEnvironmentsRestore)).toBe(
      AuthEnvironmentMaintainScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.developmentEnvironmentsSelectCheckout)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("lets readers see and recheck wing tools but keeps the on and off switch behind settings scope", () => {
    for (const method of [WS_METHODS.serverGetWingTools, WS_METHODS.serverRefreshWingTools]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
      expect(clientRpcRequiredScopes(method, {})).toEqual([AuthOrchestrationReadScope]);
    }
    expect(
      requiredScopesForServerSettingsPatch({ wingTools: { bitwing: { enabled: false } } }),
    ).toEqual([AuthSettingsWriteScope]);
  });

  it("keeps installing and removing Weavewing's own wing tools behind provider management", () => {
    for (const method of [
      WS_METHODS.serverInstallWingTool,
      WS_METHODS.serverRemoveWingTool,
      WS_METHODS.serverApproveWingToolLedger,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthProvidersManageScope);
      expect(clientRpcRequiredScopes(method, { tool: "bitwing", key: "k" })).toEqual([
        AuthProvidersManageScope,
      ]);
      expect(requiredScopeForRpcMethod(method)).not.toBe(AuthSettingsWriteScope);
    }
  });

  it("allows imported transcript observation with read scope", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.agentSessionsProgress)).toBe(
      AuthOrchestrationReadScope,
    );
  });

  it("lets readers see the calendar and keeps feed links behind settings scope", () => {
    for (const method of [WS_METHODS.calendarSubscribe, WS_METHODS.calendarAgenda]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    }
    for (const method of [WS_METHODS.calendarUpsert, WS_METHODS.calendarDelete]) {
      expect(clientRpcRequiredScopes(method, {})).toEqual([AuthSettingsWriteScope]);
    }
    expect(clientRpcRequiredScopes(WS_METHODS.calendarRefresh, {})).toEqual([
      AuthOrchestrationOperateScope,
    ]);
  });

  it("keeps webhook delivery logs, which hold request bodies, behind operate scope", () => {
    for (const method of [
      WS_METHODS.scheduledTasksListWebhookDeliveries,
      WS_METHODS.scheduledTasksGetWebhookDelivery,
      WS_METHODS.scheduledTasksRotateWebhookToken,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
    }
  });

  it("keeps triage, which seeds an agent that reads logs and the database, behind operate scope", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverPrepareTriage)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("separates passive terminal observation from operations that can change a shell", () => {
    for (const method of [
      WS_METHODS.terminalObserve,
      WS_METHODS.subscribeTerminalMetadata,
      WS_METHODS.scriptsOutput,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthTerminalReadScope);
    }
    for (const method of [
      WS_METHODS.terminalAttach,
      WS_METHODS.terminalOpen,
      WS_METHODS.terminalWrite,
      WS_METHODS.terminalResize,
      WS_METHODS.terminalClear,
      WS_METHODS.terminalClose,
      WS_METHODS.terminalMove,
      WS_METHODS.previewStopLocalServer,
      WS_METHODS.scriptsUpdate,
      WS_METHODS.scriptsRun,
      WS_METHODS.scriptsStop,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthTerminalOperateScope);
    }
  });

  it("lets thread readers observe and refresh checkout branches", () => {
    for (const method of [WS_METHODS.subscribeVcsBranch, WS_METHODS.vcsRefreshBranch]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    }
  });

  it("rejects unknown RPC method names", () => {
    for (const method of ["server.notRegistered", "toString", "constructor"]) {
      expect(() => requiredScopeForRpcMethod(method)).toThrow(
        `RPC method ${method} has no declared authorization scope.`,
      );
    }
  });
});

it("guards a thread's tool changes and MCP server listing on the client too", () => {
  expect(
    clientRpcRequiredScopes(ORCHESTRATION_V2_WS_METHODS.listThreadMcpServers, {
      threadId: "thread-1",
    }),
  ).toEqual([AuthOrchestrationReadScope]);
  expect(
    clientRpcRequiredScopes(ORCHESTRATION_V2_WS_METHODS.setThreadToolOverrides, {
      threadId: "thread-1",
    }),
  ).toEqual([AuthOrchestrationOperateScope]);
});

it("serves automation summaries to readers and guards them on the client too", () => {
  expect(requiredScopeForRpcMethod(WS_METHODS.scheduledTasksSubscribeSummaries)).toBe(
    requiredScopeForRpcMethod(WS_METHODS.scheduledTasksSubscribe),
  );
  expect(clientRpcRequiredScopes(WS_METHODS.scheduledTasksSubscribeSummaries, {})).toEqual([
    AuthOrchestrationReadScope,
  ]);
});

it("keeps the throughput summary's host and process measurements behind diagnostics read", () => {
  expect(requiredScopeForRpcMethod(WS_METHODS.throughputSummary)).toBe(AuthDiagnosticsReadScope);
  expect(clientRpcRequiredScopes(WS_METHODS.throughputSummary, {})).toEqual([
    AuthDiagnosticsReadScope,
  ]);
});

it.effect.each([
  { scopes: [AuthDiagnosticsReadScope], missing: AuthAccessReadScope },
  { scopes: [AuthAccessReadScope], missing: AuthDiagnosticsReadScope },
])(
  "refuses connection attempts to a caller without $missing before the handler runs",
  ({ scopes, missing }) =>
    Effect.gen(function* () {
      const tested = [WS_METHODS.serverListConnectionAttempts] as const;
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
            !(tested as ReadonlyArray<string>).includes(tag),
        ),
      );
      const handled: Array<string> = [];
      const listed = Effect.sync(() => handled.push("list")).pipe(Effect.as({ attempts: [] }));
      const client = (granted: ReadonlyArray<AuthEnvironmentScope>) =>
        RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.mergeAll(
              group.toLayerHandler(WS_METHODS.serverListConnectionAttempts, () => listed),
              RpcAuthorization.layer(granted),
            ),
          ),
        );

      expect(
        yield* (yield* client(scopes))
          [WS_METHODS.serverListConnectionAttempts]({})
          .pipe(Effect.flip),
      ).toMatchObject({ _tag: "EnvironmentAuthorizationError", requiredPermission: missing });
      expect(handled).toEqual([]);
      const permitted = yield* client([AuthDiagnosticsReadScope, AuthAccessReadScope]);
      expect(yield* permitted[WS_METHODS.serverListConnectionAttempts]({})).toEqual({
        attempts: [],
      });
      expect(clientRpcRequiredScopes(WS_METHODS.serverListConnectionAttempts, {})).toEqual([
        AuthDiagnosticsReadScope,
        AuthAccessReadScope,
      ]);
    }),
);

it("requires source control and thread operation to hand a thread off to a worktree", () => {
  const input = { threadId: "thread-1", branch: "feature/handoff" };
  expect(clientRpcRequiredScopes(WS_METHODS.threadsHandoffToWorktree, input)).toEqual([
    AuthSourceControlWriteScope,
    AuthOrchestrationOperateScope,
  ]);
});

it("requires operate permission for host retry while preserving read-only listing", () => {
  expect(requiredScopeForDeviceList({})).toBe(AuthOrchestrationReadScope);
  expect(requiredScopeForDeviceList({ retryHostId: "remote-host" })).toBe(
    AuthOrchestrationOperateScope,
  );
});

it("requires operate permission for tool updates even alongside a read-only check", () => {
  expect(requiredScopeForDeviceList({ updateTool: "agent", inspectOnly: true })).toBe(
    AuthOrchestrationOperateScope,
  );
  expect(requiredScopeForDeviceList({ updateTool: "hub" })).toBe(AuthOrchestrationOperateScope);
});

describe("RPC scope middleware", () => {
  const tested = [WS_METHODS.serverProbe, WS_METHODS.serverRetryResourceTelemetry] as const;
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
        !(tested as ReadonlyArray<string>).includes(tag),
    ),
  );

  it.effect.each([
    { scopes: [AuthOrchestrationReadScope], missing: AuthEnvironmentMaintainScope },
    {
      scopes: [AuthOrchestrationReadScope, AuthEnvironmentMaintainScope],
      missing: AuthDiagnosticsReadScope,
    },
  ])("rejects telemetry retry without $missing before its handler runs", ({ scopes, missing }) =>
    Effect.gen(function* () {
      const handled: Array<string> = [];
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.serverProbe, () => Effect.succeed({})),
            group.toLayerHandler(WS_METHODS.serverRetryResourceTelemetry, () =>
              Effect.sync(() => handled.push("retry")).pipe(Effect.andThen(Effect.never)),
            ),
            RpcAuthorization.layer(scopes),
          ),
        ),
      );

      expect(yield* client[WS_METHODS.serverProbe]({})).toEqual({});
      expect(
        yield* client[WS_METHODS.serverRetryResourceTelemetry]({}).pipe(Effect.flip),
      ).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: missing,
      });
      expect(handled).toEqual([]);
    }),
  );
});

it.effect("a message to several threads asks exactly what the composer's send asks", () => {
  const { dispatchCommand, askThreads } = ORCHESTRATION_V2_WS_METHODS;
  type Tested = typeof dispatchCommand | typeof askThreads;
  type Untested = Exclude<keyof typeof RPC_REQUIRED_SCOPES, Tested>;
  const isUntested = (tag: string): tag is Untested =>
    tag !== dispatchCommand && tag !== askThreads;
  const untested = [...WsRpcGroup.requests.keys()].filter(isUntested);
  const group = WsRpcGroup.omit(...untested);
  const threadId = ThreadId.make("thread-1");
  const every = [...new Set(Object.values(RPC_REQUIRED_SCOPES))];
  const sessions: ReadonlyArray<ReadonlyArray<AuthEnvironmentScope>> = [
    [],
    every,
    ...every.map((scope) => [scope]),
    ...every.map((scope) => every.filter((other) => other !== scope)),
  ];
  return Effect.gen(function* () {
    const allowed: Array<boolean> = [];
    for (const scopes of sessions) {
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(dispatchCommand, () => Effect.succeed({ sequence: 1 })),
            group.toLayerHandler(askThreads, () =>
              Effect.succeed({ sentThreadIds: [], failedThreadIds: [] }),
            ),
            RpcAuthorization.layer(scopes),
          ),
        ),
      );
      const send = yield* Effect.isSuccess(
        client[dispatchCommand]({
          type: "message.dispatch",
          commandId: CommandId.make("command-1"),
          threadId,
          messageId: MessageId.make("message-1"),
          origin: { kind: "user" },
          text: "Are you done?",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        }),
      );
      const ask = yield* Effect.isSuccess(
        client[askThreads]({
          threadId,
          threadIds: [ThreadId.make("thread-2")],
          text: "Are you done?",
          requestId: "ask-1",
        }),
      );
      expect(ask, scopes.join(", ")).toBe(send);
      allowed.push(ask);
    }
    expect(allowed).toContain(true);
    expect(allowed).toContain(false);
  }).pipe(Effect.scoped);
});

it.effect("lets a read-only token see a thread's decisions but not withdraw or restore one", () =>
  Effect.gen(function* () {
    const tested = [
      WS_METHODS.decisionsOverview,
      WS_METHODS.decisionsHistory,
      WS_METHODS.decisionsWithdraw,
      WS_METHODS.decisionsRestore,
    ] as const;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
          !(tested as ReadonlyArray<string>).includes(tag),
      ),
    );
    const handled: Array<string> = [];
    const mutation = Effect.sync(() => handled.push("mutation")).pipe(Effect.andThen(Effect.never));
    const overview = {
      inForce: [],
      awaiting: [],
      scopes: [],
      sources: [],
      newThread: { text: "", bytes: 0, maxBytes: 2_000, estimatedTokens: 0, shown: [] },
    };
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.decisionsOverview, () => Effect.succeed(overview)),
          group.toLayerHandler(WS_METHODS.decisionsHistory, () =>
            Effect.succeed({ decisions: [], sources: [], next: null }),
          ),
          group.toLayerHandler(WS_METHODS.decisionsWithdraw, () => mutation),
          group.toLayerHandler(WS_METHODS.decisionsRestore, () => mutation),
          RpcAuthorization.layer([AuthOrchestrationReadScope]),
        ),
      ),
    );
    expect(
      yield* client[WS_METHODS.decisionsOverview]({ threadId: ThreadId.make("thread") }),
    ).toEqual(overview);
    expect(
      yield* client[WS_METHODS.decisionsHistory]({ threadId: ThreadId.make("thread") }),
    ).toEqual({ decisions: [], sources: [], next: null });
    const denied = {
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: AuthOrchestrationOperateScope,
    };
    expect(
      yield* client[WS_METHODS.decisionsWithdraw]({ id: "D-1" }).pipe(Effect.flip),
    ).toMatchObject(denied);
    expect(
      yield* client[WS_METHODS.decisionsRestore]({ id: "D-1" }).pipe(Effect.flip),
    ).toMatchObject(denied);
    expect(handled).toEqual([]);
  }),
);

const summaryHandoffMethod = ORCHESTRATION_V2_WS_METHODS.prepareSummaryHandoff;
const summaryHandoffGroup = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof summaryHandoffMethod> =>
      tag !== summaryHandoffMethod,
  ),
);

it.effect.each([
  { scopes: [AuthOrchestrationOperateScope], missing: AuthOrchestrationReadScope },
  { scopes: [AuthOrchestrationReadScope], missing: AuthOrchestrationOperateScope },
  { scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope], missing: null },
])("requires read and operate for summary preparation (missing $missing)", ({ scopes, missing }) =>
  Effect.gen(function* () {
    const client = yield* RpcTest.makeClient(summaryHandoffGroup).pipe(
      Effect.provide(
        Layer.mergeAll(
          summaryHandoffGroup.toLayerHandler(summaryHandoffMethod, () =>
            Effect.succeed({ kind: "excerpt" as const, text: "Conversation", truncated: false }),
          ),
          RpcAuthorization.layer(scopes),
        ),
      ),
    );
    const input = { threadId: ThreadId.make("summary-source"), strategy: "portable" as const };
    if (missing === null) {
      expect(yield* client[summaryHandoffMethod](input)).toMatchObject({ text: "Conversation" });
    } else {
      expect(yield* client[summaryHandoffMethod](input).pipe(Effect.flip)).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: missing,
      });
    }
  }),
);

it.effect("rejects calendar changes and refreshes from a read-only token before they run", () =>
  Effect.gen(function* () {
    const tested = [
      WS_METHODS.calendarSubscribe,
      WS_METHODS.calendarAgenda,
      WS_METHODS.calendarUpsert,
      WS_METHODS.calendarDelete,
      WS_METHODS.calendarRefresh,
    ] as const;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
          !(tested as ReadonlyArray<string>).includes(tag),
      ),
    );
    const handled: Array<string> = [];
    const mutation = Effect.sync(() => handled.push("mutation")).pipe(Effect.andThen(Effect.never));
    const agenda = {
      startDate: "2026-12-07",
      endDate: "2026-12-08",
      timeZone: "UTC",
      events: [],
      truncated: false,
      subscriptions: [],
    };
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.calendarSubscribe, () => Stream.succeed([])),
          group.toLayerHandler(WS_METHODS.calendarAgenda, () => Effect.succeed(agenda)),
          group.toLayerHandler(WS_METHODS.calendarUpsert, () => mutation),
          group.toLayerHandler(WS_METHODS.calendarDelete, () => mutation),
          group.toLayerHandler(WS_METHODS.calendarRefresh, () => mutation),
          RpcAuthorization.layer([AuthOrchestrationReadScope]),
        ),
      ),
    );
    expect(yield* Stream.runHead(client[WS_METHODS.calendarSubscribe]({}))).toMatchObject({
      value: [],
    });
    expect(
      yield* client[WS_METHODS.calendarAgenda]({ startDate: "2026-12-07", endDate: "2026-12-08" }),
    ).toMatchObject({ events: [] });
    const denied = {
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: AuthSettingsWriteScope,
    };
    expect(
      yield* client[WS_METHODS.calendarUpsert]({
        name: "Team",
        color: "#3366ff",
        url: "https://calendar.example.com/private/basic.ics",
      }).pipe(Effect.flip),
    ).toMatchObject(denied);
    expect(
      yield* client[WS_METHODS.calendarDelete]({ id: "team" }).pipe(Effect.flip),
    ).toMatchObject(denied);
    expect(yield* client[WS_METHODS.calendarRefresh]({}).pipe(Effect.flip)).toMatchObject({
      ...denied,
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(handled).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect.each([WS_METHODS.subscribeVcsBranch, WS_METHODS.subscribeVcsStatus] as const)(
  "enforces read permission on stream %s",
  (method) =>
    Effect.gen(function* () {
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (
            tag,
          ): tag is Exclude<
            keyof typeof RPC_REQUIRED_SCOPES,
            typeof WS_METHODS.subscribeVcsBranch | typeof WS_METHODS.subscribeVcsStatus
          > => tag !== WS_METHODS.subscribeVcsBranch && tag !== WS_METHODS.subscribeVcsStatus,
        ),
      );
      let handled = 0;
      const handlers = Layer.mergeAll(
        group.toLayerHandler(WS_METHODS.subscribeVcsBranch, () =>
          Stream.fromEffect(
            Effect.sync(() => {
              handled++;
              return { refName: "main" };
            }),
          ),
        ),
        group.toLayerHandler(WS_METHODS.subscribeVcsStatus, () =>
          Stream.fromEffect(
            Effect.sync(() => {
              handled++;
            }),
          ).pipe(Stream.drain),
        ),
      );
      const denied = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([]))),
      );
      expect(
        yield* Stream.runDrain(
          method === WS_METHODS.subscribeVcsBranch
            ? denied[method]({ cwd: "/repo" }).pipe(Stream.drain)
            : denied[method]({ cwd: "/repo" }).pipe(Stream.drain),
        ).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthOrchestrationReadScope });
      expect(handled).toBe(0);
      const granted = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthOrchestrationReadScope]))),
      );
      yield* Stream.runDrain(
        method === WS_METHODS.subscribeVcsBranch
          ? granted[method]({ cwd: "/repo" }).pipe(Stream.drain)
          : granted[method]({ cwd: "/repo" }).pipe(Stream.drain),
      );
      expect(handled).toBe(1);
    }),
);

it.effect("requires provider management to preview thread override replacement", () =>
  Effect.gen(function* () {
    const method = WS_METHODS.serverPreviewCompactionReplacement;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => tag !== method,
      ),
    );
    let handled = 0;
    const handler = group.toLayerHandler(method, () =>
      Effect.sync(() => {
        handled++;
        return { count: 2, fingerprint: "preview" };
      }),
    );
    const input = {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      value: null,
    };
    const denied = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handler, RpcAuthorization.layer([AuthSettingsWriteScope]))),
    );
    const granted = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handler, RpcAuthorization.layer([AuthProvidersManageScope]))),
    );
    expect(yield* denied[method](input).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthProvidersManageScope,
    });
    expect(handled).toBe(0);
    expect(yield* granted[method](input)).toEqual({ count: 2, fingerprint: "preview" });
    expect(handled).toBe(1);
  }),
);

it.effect("lets an orchestration grant register a project with no model override", () =>
  Effect.gen(function* () {
    const method = WS_METHODS.projectsMutate;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => tag !== method,
      ),
    );
    const input = {
      type: "project.create",
      commandId: CommandId.make("register:project"),
      projectId: ProjectId.make("project:register"),
      title: "Acme",
      workspaceRoot: "/projects/acme",
      defaultModelSelection: null,
    } as const;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.merge(
          group.toLayerHandler(method, () =>
            Effect.succeed({
              id: input.projectId,
              title: input.title,
              workspaceRoot: input.workspaceRoot,
              defaultModelSelection: null,
              scripts: [],
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              deletedAt: null,
            }),
          ),
          RpcAuthorization.layer([AuthOrchestrationOperateScope]),
        ),
      ),
    );
    expect(yield* client[method](input)).toMatchObject({ id: input.projectId });
    expect(
      yield* client[method]({
        ...input,
        defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthSettingsWriteScope });
  }),
);

describe("settings mutation authorization", () => {
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (
        tag,
      ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.serverUpdateSettings> =>
        tag !== WS_METHODS.serverUpdateSettings,
    ),
  );
  const providerInstanceMutation = {
    operation: "setCompaction",
    instanceId: ProviderInstanceId.make("codex_work"),
    driver: ProviderDriverKind.make("codex"),
    value: { driver: "codex", limit: 90_000, scope: "total" },
  } as const;

  it.effect("allows provider-only mutations while denying mixed settings without their grant", () =>
    Effect.gen(function* () {
      let handled = 0;
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.serverUpdateSettings, () =>
              Effect.sync(() => {
                handled++;
                return DEFAULT_SERVER_SETTINGS;
              }),
            ),
            RpcAuthorization.layer([AuthProvidersManageScope]),
          ),
        ),
      );
      yield* client[WS_METHODS.serverUpdateSettings]({ patch: {}, providerInstanceMutation });
      expect(handled).toBe(1);
      yield* client[WS_METHODS.serverUpdateSettings]({
        patch: {},
        providerInstanceMutation: {
          operation: "upsert",
          instanceId: ProviderInstanceId.make("codex_work"),
          instance: {
            driver: ProviderDriverKind.make("codex"),
            environment: [
              {
                name: "OPENAI_API_KEY",
                sensitive: true,
                value: {
                  provider: SecretProviderId.make("personal"),
                  reference: "op://Private/OpenAI/credential",
                },
              },
            ],
          },
        },
      });
      expect(handled).toBe(2);
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: { defaultRuntimeMode: "full-access" },
          providerInstanceMutation,
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthSettingsWriteScope });
      // Removing a secret provider clears settings fields that read from it.
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: { secretProviders: { [SecretProviderId.make("personal")]: null } },
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthSettingsWriteScope });
      expect(handled).toBe(2);
    }),
  );

  it.effect(
    "allows inherited Tools switches and unchanged secrets, but protects executable changes",
    () =>
      Effect.gen(function* () {
        const projectId = ProjectId.make("project-tools");
        const stored = {
          enabled: true,
          transport: {
            type: "http" as const,
            url: "https://example.com/mcp",
            headers: [
              {
                name: "Authorization",
                value: "secret-token",
                sensitive: true,
                valueRedacted: true,
              },
            ],
          },
        };
        const echoed = {
          ...stored,
          transport: {
            ...stored.transport,
            headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
          },
        };
        let handled = 0;
        let observed = 0;
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.mergeAll(
              group.toLayerHandler(WS_METHODS.serverUpdateSettings, () =>
                Effect.sync(() => {
                  handled++;
                  return DEFAULT_SERVER_SETTINGS;
                }),
              ),
              RpcAuthorization.layer(
                [AuthSettingsWriteScope],
                () =>
                  Effect.sync(() => {
                    observed++;
                  }),
                Effect.succeed({
                  projectSettingsOverrides: { [projectId]: { mcpServers: { docs: stored } } },
                }),
              ),
            ),
          ),
        );
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: {
            disabledSkills: ["review"],
            projectSettingsOverrides: {
              [projectId]: {
                mcpServers: { docs: echoed, inherited: { enabled: false } },
                disabledSkills: { review: false },
              },
            },
          },
        });
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: {
            projectSettingsOverrides: { [projectId]: { continueThreadsAfterServerUpdate: false } },
          },
        });
        expect(handled).toBe(2);
        expect(observed).toBe(2);
        const deniedPatches = [
          { mcpServers: { docs: stored } },
          { mcpServers: { docs: null } },
          { projectSettingsOverrides: { [projectId]: null } },
          { projectSettingsOverrides: { [projectId]: { mcpServers: {} } } },
          {
            projectSettingsOverrides: {
              [projectId]: {
                mcpServers: {
                  docs: {
                    ...echoed,
                    transport: { ...echoed.transport, url: "https://changed.example/mcp" },
                  },
                },
              },
            },
          },
          {
            projectSettingsOverrides: {
              [projectId]: {
                mcpServers: {
                  added: {
                    enabled: true,
                    transport: { type: "stdio" as const, command: "node", args: [], env: [] },
                  },
                },
              },
            },
          },
        ];
        for (const patch of deniedPatches) {
          expect(
            yield* client[WS_METHODS.serverUpdateSettings]({ patch }).pipe(Effect.flip),
          ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
        }
        expect(handled).toBe(2);
        expect(observed).toBe(2);
      }).pipe(Effect.scoped),
  );

  it.effect("does not let a settings grant manage providers", () =>
    Effect.gen(function* () {
      let handled = false;
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.serverUpdateSettings, () =>
              Effect.sync(() => {
                handled = true;
                return DEFAULT_SERVER_SETTINGS;
              }),
            ),
            RpcAuthorization.layer([AuthSettingsWriteScope]),
          ),
        ),
      );
      // A setting the grant does cover never carries a provider change along.
      for (const patch of [{}, { continueThreadsAfterServerUpdate: false }])
        expect(
          yield* client[WS_METHODS.serverUpdateSettings]({
            patch,
            providerInstanceMutation,
          }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: { secretProviders: { [SecretProviderId.make("personal")]: null } },
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
      // Tailnet pairing decides who may pair, which only an access grant may change.
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: { tailnetConnect: { enabled: true } },
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthAccessWriteScope });
      // Tailcat makes the server reachable from any network, and its key decides who can reach it.
      for (const patch of [{ tailcatEnabled: true }, { tailcatKeyGeneration: 1 }]) {
        expect(
          yield* client[WS_METHODS.serverUpdateSettings]({ patch }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthAccessWriteScope });
      }
      expect(handled).toBe(false);
    }),
  );
});

it.effect("requires task permission before attaching a prepared worktree to a thread", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.gitPreparePullRequestThread
        > => tag !== WS_METHODS.gitPreparePullRequestThread,
      ),
    );
    let handled = false;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.gitPreparePullRequestThread, () =>
            Effect.sync(() => {
              handled = true;
            }).pipe(Effect.andThen(Effect.never)),
          ),
          RpcAuthorization.layer([AuthSourceControlWriteScope]),
        ),
      ),
    );
    expect(
      yield* client[WS_METHODS.gitPreparePullRequestThread]({
        cwd: "/repo",
        reference: "42",
        mode: "worktree",
        threadId: ThreadId.make("thread"),
      }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthOrchestrationOperateScope });
    expect(handled).toBe(false);
  }),
);

it.effect("refuses a worktree handoff to a connection that cannot move threads", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.threadsHandoffToWorktree
        > => tag !== WS_METHODS.threadsHandoffToWorktree,
      ),
    );
    let handled = false;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.threadsHandoffToWorktree, () =>
            Effect.sync(() => {
              handled = true;
            }).pipe(Effect.andThen(Effect.never)),
          ),
          RpcAuthorization.layer([AuthSourceControlWriteScope]),
        ),
      ),
    );
    expect(
      yield* client[WS_METHODS.threadsHandoffToWorktree]({
        threadId: ThreadId.make("thread"),
        branch: "feature/handoff",
      }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthOrchestrationOperateScope });
    expect(handled).toBe(false);
  }),
);

describe("thread context authorization", () => {
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (
        tag,
      ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.gitRunStackedAction> =>
        tag !== WS_METHODS.gitRunStackedAction,
    ),
  );

  it.effect.each(["commit", "create_pr", "commit_push_pr"] as const)(
    "%s needs thread read permission only when generating a PR from a thread",
    (action) =>
      Effect.gen(function* () {
        const handled: string[] = [];
        const handler = group.toLayerHandler(WS_METHODS.gitRunStackedAction, ({ actionId }) =>
          Stream.fromEffect(Effect.sync(() => handled.push(actionId))).pipe(Stream.drain),
        );
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(handler, RpcAuthorization.layer([AuthSourceControlWriteScope])),
          ),
        );
        const input = { actionId: "without-thread", cwd: "/repo", action };
        const withThread = { ...input, actionId: "with-thread", threadId: ThreadId.make("thread") };
        yield* Stream.runDrain(client[WS_METHODS.gitRunStackedAction](input));
        if (action === "create_pr" || action === "commit_push_pr") {
          expect(
            yield* Stream.runDrain(client[WS_METHODS.gitRunStackedAction](withThread)).pipe(
              Effect.flip,
            ),
          ).toMatchObject({ requiredPermission: AuthOrchestrationReadScope });
          expect(handled).toEqual(["without-thread"]);
        } else {
          yield* Stream.runDrain(client[WS_METHODS.gitRunStackedAction](withThread));
          expect(handled).toEqual(["without-thread", "with-thread"]);
        }
        const reader = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(
              handler,
              RpcAuthorization.layer([AuthSourceControlWriteScope, AuthOrchestrationReadScope]),
            ),
          ),
        );
        yield* Stream.runDrain(
          reader[WS_METHODS.gitRunStackedAction]({ ...withThread, actionId: "allowed" }),
        );
        expect(handled.at(-1)).toBe("allowed");
      }),
  );
});

it.effect("separates host file URLs from readable attachment URLs", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.assetsCreateUrl> =>
          tag !== WS_METHODS.assetsCreateUrl,
      ),
    );
    let handled = 0;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.assetsCreateUrl, () =>
            Effect.sync(() => {
              handled++;
              return { relativeUrl: "/api/assets/file", expiresAt: 1 };
            }),
          ),
          RpcAuthorization.layer([AuthOrchestrationReadScope]),
        ),
      ),
    );
    yield* client[WS_METHODS.assetsCreateUrl]({
      resource: { _tag: "attachment", attachmentId: "image" },
    });
    yield* client[WS_METHODS.assetsCreateUrl]({
      resource: { _tag: "native-app-icon", app: { _tag: "app-id", appId: "com.apple.calculator" } },
    });
    for (const resource of [
      { _tag: "workspace-file", threadId: ThreadId.make("thread"), path: "file.txt" },
      { _tag: "media-file", threadId: ThreadId.make("thread"), path: "/repo/image.png" },
      { _tag: "draft-workspace-file", cwd: "/repo", path: "file.txt" },
      { _tag: "native-app-icon", app: { _tag: "app-path", path: "/private/Secret.app" } },
    ] as const) {
      expect(
        yield* client[WS_METHODS.assetsCreateUrl]({ resource }).pipe(Effect.flip),
      ).toMatchObject({
        requiredScope: AuthOrchestrationReadScope,
        requiredPermission: AuthFilesystemReadScope,
      });
    }
    expect(handled).toBe(2);
  }),
);

it.effect("denies manual cleanup before the handler without settings permission", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.serverRunStorageCleanup
        > => tag !== WS_METHODS.serverRunStorageCleanup,
      ),
    );
    let handled = false;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.serverRunStorageCleanup, () =>
            Effect.sync(() => {
              handled = true;
              return {
                trigger: "manual" as const,
                startedAt: "2026-10-09T12:00:00.000Z",
                finishedAt: "2026-10-09T12:00:00.000Z",
                entries: [],
                counts: { removed: 0, kept: 0, failed: 0 },
                omittedCount: 0,
                bytesFreed: 0,
              };
            }),
          ),
          RpcAuthorization.layer([AuthOrchestrationReadScope]),
        ),
      ),
    );
    expect(yield* client[WS_METHODS.serverRunStorageCleanup]({}).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthSettingsWriteScope,
    });
    expect(handled).toBe(false);
  }),
);

it.effect("lets only connections that can run host commands grant outside edits", () =>
  Effect.gen(function* () {
    type GrantMethod =
      | typeof WS_METHODS.projectsAllowOutsideEdits
      | typeof WS_METHODS.projectsRevokeOutsideEdits;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, GrantMethod> =>
          tag !== WS_METHODS.projectsAllowOutsideEdits &&
          tag !== WS_METHODS.projectsRevokeOutsideEdits,
      ),
    );
    let handled = 0;
    const grant = { kind: "file" as const, path: "/home/user/.claude/skills/x/SKILL.md" };
    const clientWith = (scopes: Parameters<typeof RpcAuthorization.layer>[0]) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.projectsAllowOutsideEdits, () =>
              Effect.sync(() => {
                handled++;
                return grant;
              }),
            ),
            group.toLayerHandler(WS_METHODS.projectsRevokeOutsideEdits, () =>
              Effect.sync(() => {
                handled++;
              }),
            ),
            RpcAuthorization.layer(scopes),
          ),
        ),
      );
    const allow = { cwd: "/repo", relativePath: grant.path, scope: "workspace" as const };
    const reader = yield* clientWith([AuthOrchestrationReadScope, AuthFilesystemReadScope]);
    expect(
      yield* reader[WS_METHODS.projectsAllowOutsideEdits](allow).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthFilesystemWriteScope });
    expect(
      yield* reader[WS_METHODS.projectsRevokeOutsideEdits]({ grant }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthFilesystemWriteScope });
    expect(handled).toBe(0);

    // A grant can make ~/.bashrc or ~/.gitconfig writable, so file access alone is not enough.
    const fileWriter = yield* clientWith([AuthOrchestrationOperateScope, AuthFilesystemWriteScope]);
    expect(
      yield* fileWriter[WS_METHODS.projectsAllowOutsideEdits](allow).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthTerminalOperateScope });
    expect(
      yield* fileWriter[WS_METHODS.projectsRevokeOutsideEdits]({ grant }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthTerminalOperateScope });
    const terminalOnly = yield* clientWith([AuthTerminalOperateScope]);
    expect(
      yield* terminalOnly[WS_METHODS.projectsAllowOutsideEdits](allow).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthFilesystemWriteScope });
    expect(handled).toBe(0);

    const writer = yield* clientWith([AuthFilesystemWriteScope, AuthTerminalOperateScope]);
    expect(yield* writer[WS_METHODS.projectsAllowOutsideEdits](allow)).toEqual(grant);
    yield* writer[WS_METHODS.projectsRevokeOutsideEdits]({ grant });
    expect(handled).toBe(2);
  }),
);

it.effect("lets only host-command connections edit agent context", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.agentContextSave> =>
          tag !== WS_METHODS.agentContextSave,
      ),
    );
    let handled = 0;
    const clientWith = (scopes: Parameters<typeof RpcAuthorization.layer>[0]) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.agentContextSave, () =>
              Effect.sync(() => {
                handled++;
                return { sha256: "new" };
              }),
            ),
            RpcAuthorization.layer(scopes),
          ),
        ),
      );
    const target = {
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      projectId: ProjectId.make("project"),
    };
    const save = {
      ...target,
      realPath: "/home/user/AGENTS.md",
      contents: "x",
      expectedSha256: "old",
    };

    // An instruction file steers agents that run commands, so file access alone is not enough.
    const fileWriter = yield* clientWith([AuthOrchestrationOperateScope, AuthFilesystemWriteScope]);
    expect(yield* fileWriter[WS_METHODS.agentContextSave](save).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthTerminalOperateScope,
    });
    const terminalOnly = yield* clientWith([AuthTerminalOperateScope]);
    expect(yield* terminalOnly[WS_METHODS.agentContextSave](save).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthFilesystemWriteScope,
    });
    expect(handled).toBe(0);

    const editor = yield* clientWith([AuthFilesystemWriteScope, AuthTerminalOperateScope]);
    expect(yield* editor[WS_METHODS.agentContextSave](save)).toEqual({ sha256: "new" });
    expect(handled).toBe(1);
  }),
);

it.effect("channel creation requires operate scope on the existing dispatch RPC", () =>
  Effect.gen(function* () {
    const method = WS_METHODS.channelsDispatch;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => tag !== method,
      ),
    );
    const seen: string[] = [];
    const handler = group.toLayerHandler(method, (input) =>
      Effect.sync(() => {
        seen.push(input.type);
      }),
    );
    const clientWith = (scopes: Parameters<typeof RpcAuthorization.layer>[0]) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handler, RpcAuthorization.layer(scopes))),
      );
    const input = {
      type: "channel.create",
      name: "Reports",
      settings: {
        unreadDot: "list-only",
        notify: "never",
        historyDays: 90,
        raiseBell: false,
        mustAcknowledge: false,
        guidance: "Post finished reports.",
      },
    } as const;
    const reader = yield* clientWith([AuthOrchestrationReadScope]);
    expect(yield* reader[method](input).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(seen).toEqual([]);
    const operator = yield* clientWith([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    yield* operator[method](input);
    expect(seen).toEqual(["channel.create"]);
    // Letting people outside wake a thread is the owner's call, not every operator's.
    const outside = {
      type: "channel.set-listener-outside",
      channelId: ChannelId.make("00000000-0000-4000-8000-0000000000c1"),
      threadId: "thread:desk",
    } as const;
    expect(yield* operator[method](outside).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthAccessWriteScope,
    });
    const owner = yield* clientWith([AuthOrchestrationOperateScope, AuthAccessWriteScope]);
    yield* owner[method](outside);
    expect(seen).toEqual(["channel.create", "channel.set-listener-outside"]);
  }),
);

it("lets readers browse Bitwing and guards each read on the client too", () => {
  for (const method of [
    WS_METHODS.bitwingTickets,
    WS_METHODS.bitwingTicket,
    WS_METHODS.bitwingGroups,
  ]) {
    expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    expect(clientRpcRequiredScopes(method, {})).toEqual([AuthOrchestrationReadScope]);
  }
});

it.effect("requires both destination grants before attaching an external Markdown file", () =>
  Effect.gen(function* () {
    const method = WS_METHODS.groupsAttachExternalDocument;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => tag !== method,
      ),
    );
    let handled = 0;
    const handler = group.toLayerHandler(method, () =>
      Effect.sync(() => {
        handled++;
        return { sequence: 1 };
      }),
    );
    const clientWith = (scopes: Parameters<typeof RpcAuthorization.layer>[0]) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handler, RpcAuthorization.layer(scopes))),
      );
    const input = {
      commandId: CommandId.make("attach"),
      groupId: GroupId.make("44c73848-f3c6-45fa-b906-43ccbc6cba32"),
      linkId: GroupDocumentLinkId.make("0a80d634-86f7-4e2e-8c1b-95458ed886a0"),
      path: "~/synthetic.md",
    };
    const reader = yield* clientWith([AuthFilesystemReadScope]);
    expect(yield* reader[method](input).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    const operator = yield* clientWith([AuthOrchestrationOperateScope]);
    expect(yield* operator[method](input).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthFilesystemReadScope,
    });
    expect(handled).toBe(0);
    const allowed = yield* clientWith([AuthFilesystemReadScope, AuthOrchestrationOperateScope]);
    expect(yield* allowed[method](input)).toEqual({ sequence: 1 });
    expect(handled).toBe(1);
  }),
);

it.effect("requires both outside-workspace write grants to create a design document", () =>
  Effect.gen(function* () {
    const method = WS_METHODS.groupsCreateDesignDocument;
    const input = { filename: "Synthetic.md" };
    expect(clientRpcRequiredScopes(method, input)).toEqual([
      AuthFilesystemWriteScope,
      AuthTerminalOperateScope,
    ]);
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => tag !== method,
      ),
    );
    let handled = 0;
    const handler = group.toLayerHandler(method, () =>
      Effect.sync(() => {
        handled++;
        return { path: "/synthetic/Synthetic.md" };
      }),
    );
    const clientWith = (scopes: Parameters<typeof RpcAuthorization.layer>[0]) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handler, RpcAuthorization.layer(scopes))),
      );
    const fileWriter = yield* clientWith([AuthFilesystemWriteScope]);
    expect(yield* fileWriter[method](input).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthTerminalOperateScope,
    });
    const terminalOperator = yield* clientWith([AuthTerminalOperateScope]);
    expect(yield* terminalOperator[method](input).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthFilesystemWriteScope,
    });
    expect(handled).toBe(0);
    const writer = yield* clientWith([AuthFilesystemWriteScope, AuthTerminalOperateScope]);
    expect(yield* writer[method](input)).toEqual({ path: "/synthetic/Synthetic.md" });
    expect(handled).toBe(1);
  }),
);

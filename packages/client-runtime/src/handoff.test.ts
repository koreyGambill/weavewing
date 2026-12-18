import {
  CheckpointScopeId,
  ContextHandoffId,
  MessageId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import {
  CONTEXT_CARRY_CHOICES,
  contextCarryLabel,
  describeHandoffCarry,
  describeProviderSwitchCoverage,
  describeProviderSwitchHistorySize,
  describeProviderSwitchWindow,
  hasUndeliveredSwitchHandoff,
  providerSwitchNotApprovableMessage,
  providerSwitchOmitsHistory,
  providerSwitchRefusalMessage,
  resolveHandoffEndpoints,
  resolveModelSwitchChange,
  resolvePendingContextCarry,
  resolvePendingHandoff,
  shouldRevealPendingHandoff,
  type HandoffTimelineRun,
} from "./handoff.ts";

const from = ProviderInstanceId.make("codex_personal");
const to = ProviderInstanceId.make("claudeAgent");
const item = {
  runId: RunId.make("target"),
  fromProviderInstanceIds: [from],
  toProviderInstanceId: to,
};
const run = (
  id: string,
  ordinal: number,
  instanceId: ProviderInstanceId,
  model: string,
): HandoffTimelineRun => ({
  id: RunId.make(id),
  ordinal,
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model },
});

describe("handoff endpoints shared by web and mobile", () => {
  it("preserves stamped models including several models from the same provider", () => {
    const fromModelSelections = [
      { instanceId: from, model: "source-a" },
      { instanceId: from, model: "source-b" },
    ];
    expect(
      resolveHandoffEndpoints({ ...item, fromModelSelections, toModel: "destination" }, [
        run("target", 2, to, "later-model"),
      ]),
    ).toEqual({
      from: fromModelSelections,
      to: { instanceId: to, model: "destination" },
    });
  });

  it("recovers legacy models from the handoff run and latest earlier source run", () => {
    const runs = [
      run("later", 4, from, "wrong-later-model"),
      run("old", 1, from, "old-model"),
      run("target", 3, to, "destination"),
      run("source", 2, from, "source-model"),
    ];
    expect(resolveHandoffEndpoints(item, runs)).toEqual({
      from: [{ instanceId: from, model: "source-model" }],
      to: { instanceId: to, model: "destination" },
    });
  });

  it("retains provider identities when historical runs are not loaded", () => {
    expect(resolveHandoffEndpoints(item, [])).toEqual({
      from: [{ instanceId: from, model: undefined }],
      to: { instanceId: to, model: undefined },
    });
  });

  it("does not borrow a target model from another provider", () => {
    expect(
      resolveHandoffEndpoints(item, [run("target", 2, from, "wrong-model")]).to.model,
    ).toBeUndefined();
  });
});

const projection = {
  messages: [],
  runs: [
    {
      ...run("source", 1, from, "source"),
      status: "completed",
      contextHandoffId: null,
      startedAt: "2026-10-11T00:00:00Z",
    },
  ],
  visibleTurnItems: [{ item: { type: "user_message" } }],
} as unknown as OrchestrationV2ThreadProjection;

describe("pending context handoff", () => {
  it("removes the preview while the handoff starts", () => {
    const selection = { instanceId: to, model: "destination" };
    const providers = [{ instanceId: from }] as unknown as ServerProvider[];
    const starting = {
      ...projection,
      runs: [
        ...projection.runs,
        {
          ...projection.runs[0]!,
          ...run("target", 2, to, "destination"),
          status: "starting" as const,
          startedAt: null,
          contextHandoffId: ContextHandoffId.make("handoff"),
        },
      ],
    };

    expect(resolvePendingHandoff(projection, selection, providers)).not.toBeNull();
    expect(resolvePendingHandoff(starting, selection, providers)).toBeNull();
    expect(
      resolvePendingHandoff(starting, { instanceId: from, model: "source" }, providers),
    ).toEqual({
      from: [selection],
      to: { instanceId: from, model: "source" },
    });
  });

  it.each(["preparing", "failed", "cancelled", "rolled_back"] as const)(
    "keeps the preview when an unstarted handoff run is %s",
    (status) => {
      const selection = { instanceId: to, model: "destination" };
      const unstarted = {
        ...projection,
        runs: [
          ...projection.runs,
          {
            ...projection.runs[0]!,
            ...run("target", 2, to, "destination"),
            status,
            startedAt: null,
            contextHandoffId: ContextHandoffId.make("handoff"),
          },
        ],
      };

      expect(resolvePendingHandoff(unstarted, selection, [])).toEqual({
        from: [{ instanceId: from, model: "source" }],
        to: selection,
      });
    },
  );

  it("switches from a queued run, which runs before the next send", () => {
    const queued = {
      ...projection,
      runs: [
        ...projection.runs,
        {
          ...projection.runs[0]!,
          ...run("queued", 2, to, "destination"),
          status: "queued" as const,
          startedAt: null,
        },
      ],
    };
    // Returning to the running provider switches back after the queued run.
    expect(resolvePendingHandoff(queued, { instanceId: from, model: "source" }, [])).toEqual({
      from: [{ instanceId: to, model: "destination" }],
      to: { instanceId: from, model: "source" },
    });
    // Another message for the queued provider joins its run, which already switches.
    expect(resolvePendingHandoff(queued, { instanceId: to, model: "destination" }, [])).toBeNull();
  });

  it("derives the handoff source from queued delivery order after reordering", () => {
    const gemini = ProviderInstanceId.make("gemini");
    const claudeRun = {
      ...projection.runs[0]!,
      ...run("queued-claude", 2, to, "claude-opus"),
      status: "queued" as const,
      startedAt: null,
      queuePosition: 2,
      requestedAt: DateTime.makeUnsafe("2026-10-11T00:01:00Z"),
      userMessageId: MessageId.make("msg-claude"),
    };
    const geminiRun = {
      ...projection.runs[0]!,
      ...run("queued-gemini", 3, gemini, "gemini-pro"),
      status: "queued" as const,
      startedAt: null,
      queuePosition: 1,
      requestedAt: DateTime.makeUnsafe("2026-10-11T00:02:00Z"),
      userMessageId: MessageId.make("msg-gemini"),
    };
    const reordered = {
      ...projection,
      messages: [{ id: MessageId.make("msg-claude") }, { id: MessageId.make("msg-gemini") }],
      runs: [...projection.runs, claudeRun, geminiRun],
    } as unknown as OrchestrationV2ThreadProjection;

    // Gemini moved ahead of Claude, so Claude runs last before the next send.
    expect(
      resolvePendingHandoff(reordered, { instanceId: gemini, model: "gemini-pro" }, []),
    ).toEqual({
      from: [{ instanceId: to, model: "claude-opus" }],
      to: { instanceId: gemini, model: "gemini-pro" },
    });
    expect(
      resolvePendingHandoff(reordered, { instanceId: to, model: "claude-opus" }, []),
    ).toBeNull();

    // A later automatic completion inherits the active provider rather than switching back.
    const withCompletion = {
      ...reordered,
      messages: [
        ...reordered.messages,
        {
          id: MessageId.make("msg-completion"),
          delegatedCompletion: { generation: 1, parentRunId: RunId.make("source"), taskIds: [] },
        },
      ],
      runs: [
        ...reordered.runs,
        {
          ...projection.runs[0]!,
          ...run("queued-completion", 4, from, "source"),
          status: "queued" as const,
          startedAt: null,
          queuePosition: 3,
          requestedAt: DateTime.makeUnsafe("2026-10-11T00:03:00Z"),
          userMessageId: MessageId.make("msg-completion"),
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;
    expect(
      resolvePendingHandoff(withCompletion, { instanceId: gemini, model: "gemini-pro" }, []),
    ).toEqual({
      from: [{ instanceId: to, model: "claude-opus" }],
      to: { instanceId: gemini, model: "gemini-pro" },
    });
  });

  it("ignores queued monitor notifications that inherit the active provider in either queue order", () => {
    const switchToB = {
      ...projection.runs[0]!,
      ...run("queued-switch-b", 2, to, "destination"),
      status: "queued" as const,
      startedAt: null,
      requestedAt: DateTime.makeUnsafe("2026-10-11T00:01:00Z"),
      userMessageId: MessageId.make("msg-switch-b"),
    };
    const monitorWakeOnA = {
      ...projection.runs[0]!,
      ...run("queued-monitor-a", 3, from, "source"),
      status: "queued" as const,
      startedAt: null,
      requestedAt: DateTime.makeUnsafe("2026-10-11T00:02:00Z"),
      userMessageId: MessageId.make("msg-monitor-a"),
    };
    const messages = [
      { id: MessageId.make("msg-switch-b"), createdBy: "user", creationSource: "web" },
      {
        id: MessageId.make("msg-monitor-a"),
        createdBy: "system",
        creationSource: "system",
        notification: {
          source: { kind: "monitor" as const, monitorId: "mon-1" },
          outcome: "updated" as const,
          summary: "Monitor fired",
        },
      },
    ];

    // Order 1: explicit switch A -> B queued first, then a monitor wake saved on A.
    const switchThenMonitor = {
      ...projection,
      messages,
      runs: [
        ...projection.runs,
        { ...switchToB, queuePosition: 1 },
        { ...monitorWakeOnA, queuePosition: 2 },
      ],
    } as unknown as OrchestrationV2ThreadProjection;
    expect(
      resolvePendingHandoff(switchThenMonitor, { instanceId: from, model: "source" }, []),
    ).toEqual({
      from: [{ instanceId: to, model: "destination" }],
      to: { instanceId: from, model: "source" },
    });
    expect(
      resolvePendingHandoff(switchThenMonitor, { instanceId: to, model: "destination" }, []),
    ).toBeNull();

    // Order 2: monitor wake saved on A queued first, then explicit switch A -> B.
    const monitorThenSwitch = {
      ...projection,
      messages,
      runs: [
        ...projection.runs,
        { ...switchToB, queuePosition: 2 },
        { ...monitorWakeOnA, queuePosition: 1 },
      ],
    } as unknown as OrchestrationV2ThreadProjection;
    expect(
      resolvePendingHandoff(monitorThenSwitch, { instanceId: from, model: "source" }, []),
    ).toEqual({
      from: [{ instanceId: to, model: "destination" }],
      to: { instanceId: from, model: "source" },
    });
    expect(
      resolvePendingHandoff(monitorThenSwitch, { instanceId: to, model: "destination" }, []),
    ).toBeNull();
  });

  it("appears on selection, updates the destination, and disappears on returning", () => {
    expect(resolvePendingHandoff(projection, { instanceId: to, model: "first" }, [])).toEqual({
      from: [{ instanceId: from, model: "source" }],
      to: { instanceId: to, model: "first" },
    });
    expect(
      resolvePendingHandoff(projection, { instanceId: to, model: "second" }, [])?.to.model,
    ).toBe("second");
    expect(resolvePendingHandoff(projection, { instanceId: from, model: "source" }, [])).toBeNull();
    expect(resolvePendingHandoff(projection, { instanceId: from, model: "other" }, [])).toBeNull();
  });
  it("stays hidden while the thread's timeline is empty", () => {
    const empty = { ...projection, visibleTurnItems: [] };
    expect(resolvePendingHandoff(empty, { instanceId: to, model: "first" }, [])).toBeNull();
    // Paging can leave a window of only tool rows after the prompt.
    const toolRowsOnly = {
      ...projection,
      visibleTurnItems: [{ item: { type: "command_execution" } }],
    } as unknown as OrchestrationV2ThreadProjection;
    expect(
      resolvePendingHandoff(toolRowsOnly, { instanceId: to, model: "first" }, [])?.to.model,
    ).toBe("first");
  });
  it("resumes compatible account overlays without showing a handoff", () => {
    const providers = [from, to].map((instanceId) => ({
      instanceId,
      driver: "codex",
      continuation: { groupKey: "shared" },
    })) as unknown as ServerProvider[];
    expect(
      resolvePendingHandoff(projection, { instanceId: to, model: "target" }, providers),
    ).toBeNull();
  });

  it("reveals only when a switch newly becomes pending on the same ready thread", () => {
    const readyIdle = { threadKey: "thread-a", ready: true, pending: false };
    const readyPending = { threadKey: "thread-a", ready: true, pending: true };
    expect(shouldRevealPendingHandoff(readyIdle, readyPending)).toBe(true);
    // Staying pending while scrolling away or switching models on the target must not yank again.
    expect(shouldRevealPendingHandoff(readyPending, readyPending)).toBe(false);
    // Returning to the source does not reveal; switching again reveals once more.
    expect(shouldRevealPendingHandoff(readyPending, readyIdle)).toBe(false);
    expect(shouldRevealPendingHandoff(readyIdle, readyPending)).toBe(true);
    // Thread changes and initial hydration keep their own scroll position.
    expect(
      shouldRevealPendingHandoff(readyIdle, { threadKey: "thread-b", ready: true, pending: true }),
    ).toBe(false);
    expect(
      shouldRevealPendingHandoff(
        { threadKey: "thread-a", ready: false, pending: false },
        readyPending,
      ),
    ).toBe(false);
    expect(
      shouldRevealPendingHandoff(readyIdle, { threadKey: "thread-a", ready: false, pending: true }),
    ).toBe(false);
  });

  it("shows a pending handoff for folder moves on the same provider when contextCarryMoves is advertised", () => {
    const providerThreadId = ProviderThreadId.make("pt-1");
    const providerSessionId = ProviderSessionId.make("ps-1");
    const sourceSelection = { instanceId: from, model: "source" };
    const folderProjection = {
      ...projection,
      thread: {
        worktreePath: "/repo/worktree-b",
        activeProviderThreadId: providerThreadId,
      },
      runs: [
        {
          ...projection.runs[0]!,
          providerThreadId,
        },
      ],
      providerThreads: [
        {
          id: providerThreadId,
          driver: "codex",
          providerInstanceId: from,
          providerSessionId,
          nativeThreadRef: { driver: "codex", nativeId: "native-1", strength: "strong" },
        },
      ],
      providerSessions: [{ id: providerSessionId, cwd: "/repo/session-a" }],
      checkpointScopes: [
        {
          id: CheckpointScopeId.make("scope-1"),
          kind: "root_run",
          providerThreadId,
          cwd: "/repo/worktree-a",
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;

    // Older servers without contextCarryMoves keep folder moves silent.
    expect(resolvePendingHandoff(folderProjection, sourceSelection, [])).toBeNull();
    expect(
      resolvePendingHandoff(folderProjection, sourceSelection, [], {
        contextCarryMoves: false,
        projectWorkspaceRoot: "/repo",
      }),
    ).toBeNull();

    // Folder changed on the same provider -> pending handoff.
    expect(
      resolvePendingHandoff(folderProjection, sourceSelection, [], {
        contextCarryMoves: true,
        projectWorkspaceRoot: "/repo",
      }),
    ).toEqual({
      from: [sourceSelection],
      to: sourceSelection,
    });

    // Falls back to provider session cwd when no root_run checkpoint scope exists.
    const withoutScope = {
      ...folderProjection,
      checkpointScopes: [],
    } as unknown as OrchestrationV2ThreadProjection;
    expect(
      resolvePendingHandoff(withoutScope, sourceSelection, [], {
        contextCarryMoves: true,
        projectWorkspaceRoot: "/repo",
      }),
    ).toEqual({
      from: [sourceSelection],
      to: sourceSelection,
    });

    // Switching back to the original folder clears the pending handoff.
    const backInOriginal = {
      ...folderProjection,
      thread: { ...folderProjection.thread, worktreePath: "/repo/worktree-a" },
    } as unknown as OrchestrationV2ThreadProjection;
    expect(
      resolvePendingHandoff(backInOriginal, sourceSelection, [], {
        contextCarryMoves: true,
        projectWorkspaceRoot: "/repo",
      }),
    ).toBeNull();

    // A queued run already targets the new folder before the next send.
    const withQueued = {
      ...folderProjection,
      runs: [
        ...folderProjection.runs,
        {
          ...folderProjection.runs[0]!,
          ...run("queued-folder", 2, from, "source"),
          status: "queued" as const,
          startedAt: null,
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;
    expect(
      resolvePendingHandoff(withQueued, sourceSelection, [], {
        contextCarryMoves: true,
        projectWorkspaceRoot: "/repo",
      }),
    ).toBeNull();
  });

  it("shows a pending handoff for imported threads without a native session when contextCarryMoves is advertised", () => {
    const selection = { instanceId: from, model: "source" };
    const importedBase = {
      thread: {
        worktreePath: null,
        activeProviderThreadId: null,
        historyOrigin: "v1_import" as const,
      },
      messages: [],
      runs: [],
      providerThreads: [],
      providerSessions: [],
      checkpointScopes: [],
      visibleTurnItems: [{ item: { type: "user_message" } }],
    } as unknown as OrchestrationV2ThreadProjection;

    // Older servers without contextCarryMoves stay hidden.
    expect(resolvePendingHandoff(importedBase, selection, [])).toBeNull();
    expect(
      resolvePendingHandoff(importedBase, selection, [], { contextCarryMoves: false }),
    ).toBeNull();

    // Imported thread without native session shows pending handoff with empty source.
    expect(resolvePendingHandoff(importedBase, selection, [], { contextCarryMoves: true })).toEqual(
      {
        from: [],
        to: selection,
      },
    );

    // Imported thread WITH a restored native session resumes natively -> hidden on same provider & folder.
    const nativeThreadId = ProviderThreadId.make("pt-imported");
    const withNativeSession = {
      ...importedBase,
      thread: {
        ...importedBase.thread,
        worktreePath: "/repo/folder-a",
        activeProviderThreadId: nativeThreadId,
      },
      providerThreads: [
        {
          id: nativeThreadId,
          driver: "claudeAgent",
          providerInstanceId: from,
          providerSessionId: null,
          nativeThreadRef: { driver: "claudeAgent", nativeId: "native-1", strength: "strong" },
          nativeMetadata: { importedHistory: true, restoredCwd: "/repo/folder-a" },
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;
    expect(
      resolvePendingHandoff(withNativeSession, selection, [], { contextCarryMoves: true }),
    ).toBeNull();
    // Moving a restored native session to another folder before the first local run needs a fresh
    // conversation and shows the Context carry picker.
    const restoredMovedFolder = {
      ...withNativeSession,
      thread: {
        ...withNativeSession.thread,
        worktreePath: "/repo/folder-b",
      },
    } as unknown as OrchestrationV2ThreadProjection;
    expect(
      resolvePendingHandoff(restoredMovedFolder, selection, [], { contextCarryMoves: true }),
    ).toEqual({
      from: [],
      to: selection,
    });
    // Switching away from the imported native session before the first run falls back to text.
    expect(
      resolvePendingHandoff(withNativeSession, { instanceId: to, model: "dest" }, [], {
        contextCarryMoves: true,
      }),
    ).toEqual({
      from: [],
      to: { instanceId: to, model: "dest" },
    });

    // A failed first run before delivery keeps the import handoff pending so the retry still shows carry.
    const afterFailedFirstRun = {
      ...importedBase,
      thread: {
        ...importedBase.thread,
        pendingContextCarry: { mode: "summary" as const },
      },
      runs: [
        {
          ...projection.runs[0]!,
          status: "failed" as const,
          startedAt: projection.runs[0]!.startedAt,
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;
    expect(
      resolvePendingHandoff(afterFailedFirstRun, selection, [], { contextCarryMoves: true }),
    ).toEqual({
      from: [],
      to: selection,
    });

    // Once the first run has completed and cleared pendingContextCarry, no import handoff is pending.
    const afterFirstRun = {
      ...importedBase,
      runs: [projection.runs[0]!],
    } as unknown as OrchestrationV2ThreadProjection;
    expect(
      resolvePendingHandoff(afterFirstRun, selection, [], { contextCarryMoves: true }),
    ).toBeNull();
  });

  it("resolves pending context carry defaults and clamps summary when unsupported", () => {
    const endpoints = { from: [], to: { instanceId: from, model: "source" } };
    expect(
      resolvePendingContextCarry({
        pendingHandoff: null,
        draftCarry: { mode: "messages" },
        threadPendingCarry: { mode: "summary" },
        summaryAvailable: true,
      }),
    ).toBeUndefined();
    expect(
      resolvePendingContextCarry({
        pendingHandoff: endpoints,
        draftCarry: undefined,
        threadPendingCarry: { mode: "messages" },
        summaryAvailable: true,
      }),
    ).toEqual({ mode: "messages" });
    expect(
      resolvePendingContextCarry({
        pendingHandoff: endpoints,
        draftCarry: { mode: "whole" },
        threadPendingCarry: { mode: "messages" },
        summaryAvailable: true,
      }),
    ).toEqual({ mode: "whole" });
    expect(
      resolvePendingContextCarry({
        pendingHandoff: endpoints,
        draftCarry: undefined,
        threadPendingCarry: { mode: "summary" },
        summaryAvailable: false,
      }),
    ).toEqual({ mode: "whole" });
    expect(
      resolvePendingContextCarry({
        pendingHandoff: endpoints,
        draftCarry: undefined,
        threadPendingCarry: { mode: "summary" },
        summaryAvailable: true,
      }),
    ).toEqual({ mode: "summary" });
  });
});

describe("model switch change", () => {
  const selection = (model: string, options?: Record<string, string>) => ({
    instanceId: from,
    model,
    ...(options === undefined
      ? {}
      : { options: Object.entries(options).map(([id, value]) => ({ id, value })) }),
  });
  const providers = [
    {
      instanceId: from,
      models: ["gpt", "mini"].map((slug) => ({
        slug,
        capabilities: {
          optionDescriptors: [
            { id: "serviceTier", type: "select", options: [{ id: "fast", label: "Fast" }] },
            {
              id: "thought_level",
              type: "select",
              role: "reasoning",
              options: [
                { id: "medium", label: "Medium", isDefault: true },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      })),
    },
  ] as unknown as ServerProvider[];

  it("shows only what changed, reading an unset effort as the default", () => {
    expect(
      resolveModelSwitchChange(
        { from: selection("gpt"), to: selection("gpt", { thought_level: "high" }) },
        providers,
      ),
    ).toEqual({ modelChanged: false, effort: { from: "Medium", to: "High" } });
    expect(
      resolveModelSwitchChange({ from: selection("gpt"), to: selection("mini") }, providers),
    ).toEqual({ modelChanged: true, effort: null });
  });

  it("ignores changes the user cannot see", () => {
    expect(
      resolveModelSwitchChange(
        { from: selection("gpt"), to: selection("gpt", { thought_level: "medium" }) },
        providers,
      ),
    ).toBeNull();
    expect(
      resolveModelSwitchChange(
        { from: selection("gpt"), to: selection("gpt", { serviceTier: "fast" }) },
        providers,
      ),
    ).toBeNull();
    // A cataloged model without an effort control ignores stale effort options.
    expect(
      resolveModelSwitchChange(
        {
          from: selection("plain", { reasoningEffort: "low" }),
          to: selection("plain", { reasoningEffort: "high" }),
        },
        [{ instanceId: from, models: [{ slug: "plain" }] }] as unknown as ServerProvider[],
      ),
    ).toBeNull();
  });

  it("falls back to stated efforts without a catalog", () => {
    expect(
      resolveModelSwitchChange(
        {
          from: selection("gpt", { reasoningEffort: "low" }),
          to: selection("gpt", { reasoningEffort: "high" }),
        },
        [],
      ),
    ).toEqual({ modelChanged: false, effort: { from: "low", to: "high" } });
    expect(
      resolveModelSwitchChange(
        {
          from: selection("pi", { thinking: "low" }),
          to: selection("pi", { thinking: "high" }),
        },
        [],
      ),
    ).toEqual({ modelChanged: false, effort: { from: "low", to: "high" } });
    expect(
      resolveModelSwitchChange(
        { from: selection("gpt"), to: selection("gpt", { reasoningEffort: "high" }) },
        [],
      ),
    ).toBeNull();
  });
});

describe("handoff carry line shared by web and mobile", () => {
  const covered = { coveredItems: 214 };
  it.each([
    ["an item from an older server", "completed", undefined, null],
    [
      "a delivered whole conversation",
      "completed",
      { mode: "whole", ...covered, omittedItems: 0, estimatedTokens: 61_000 },
      "Whole conversation · 214 items · ~61k tokens",
    ],
    [
      "a whole conversation before delivery",
      "completed",
      { mode: "whole", ...covered },
      "Whole conversation · 214 items",
    ],
    [
      "messages first with tool results left out",
      "completed",
      { mode: "messages", ...covered, omittedItems: 34, omittedToolItems: 34 },
      "Messages first · 180 of 214 items · left out 34 tool results",
    ],
    [
      "messages first that also left out messages",
      "completed",
      { mode: "messages", ...covered, omittedItems: 40, omittedToolItems: 39 },
      "Messages first · 174 of 214 items · left out 39 tool results · left out 1 message",
    ],
    [
      "the most recent tokens",
      "completed",
      { mode: "recent", recentTokens: 32_000, ...covered, omittedItems: 156, omittedToolItems: 90 },
      "Last 32k tokens · 58 of 214 items · left out 156 older items",
    ],
    [
      "recent tokens that fit everything",
      "completed",
      { mode: "recent", recentTokens: 512_000, ...covered, omittedItems: 0 },
      "Last 512k tokens · 214 items",
    ],
    [
      "a summary being written",
      "running",
      { mode: "summary", ...covered },
      "Summarizing 214 items…",
    ],
    [
      "a delivered summary",
      "completed",
      { mode: "summary", ...covered, estimatedTokens: 1_200 },
      "Summary · 214 items · ~1.2k tokens",
    ],
    [
      "a summary that fell back to messages first with omissions",
      "completed",
      {
        mode: "summary",
        ...covered,
        omittedItems: 40,
        omittedToolItems: 39,
        estimatedTokens: 120_000,
        fellBack: true,
      },
      "Couldn't summarize · carried messages first · 174 of 214 items · left out 39 tool results · left out 1 message · ~120k tokens",
    ],
    [
      "a summary that fell back to messages first with all items fitting",
      "completed",
      {
        mode: "summary",
        coveredItems: 10,
        omittedItems: 0,
        omittedToolItems: 0,
        estimatedTokens: 2_400,
        fellBack: true,
      },
      "Couldn't summarize · carried messages first · 10 items · ~2.4k tokens",
    ],
    [
      "a whole conversation that fell back to messages first",
      "completed",
      {
        mode: "whole",
        ...covered,
        omittedItems: 40,
        omittedToolItems: 39,
        estimatedTokens: 120_000,
        fellBack: true,
      },
      "Whole didn't fit · carried messages first · 174 of 214 items · left out 39 tool results · left out 1 message · ~120k tokens",
    ],
    [
      "messages first with everything and its estimate",
      "completed",
      { mode: "messages", coveredItems: 6, omittedItems: 0, estimatedTokens: 2_100 },
      "Messages first · 6 items · ~2.1k tokens",
    ],
  ] as const)("describes %s", (_state, status, carry, expected) => {
    expect(describeHandoffCarry({ status, carry })?.join(" · ") ?? null).toBe(expected);
  });
});

describe("context carry choice shared by web and mobile", () => {
  it("offers whole, messages, summary and recent, and names each choice", () => {
    expect(CONTEXT_CARRY_CHOICES.map((choice) => choice.mode)).toEqual([
      "whole",
      "messages",
      "summary",
      "recent",
    ]);
    expect(CONTEXT_CARRY_CHOICES[3].detail).toBe("32k · 64k · 128k · 256k · 512k tokens");
    expect(contextCarryLabel(undefined)).toBe("Whole conversation");
    expect(contextCarryLabel({ mode: "messages" })).toBe("Messages first");
    expect(contextCarryLabel({ mode: "summary" })).toBe("Summary");
    expect(contextCarryLabel({ mode: "recent", tokens: 128_000 })).toBe("Last 128k tokens");
  });
});

describe("provider switch previews", () => {
  const preview = {
    carry: { mode: "whole" as const, coveredItems: 2_982, omittedItems: 2_803 },
    coverage: {
      carriedMessages: 44,
      carriedToolItems: 135,
      omittedMessages: 171,
      omittedToolItems: 2_632,
      unavailableItems: 0,
    },
  };

  it("names what a switch carries and leaves out of each kind", () => {
    expect(describeProviderSwitchCoverage(preview)).toEqual([
      "Carries 44 messages and 135 tool results.",
      "Leaves out 171 messages and 2632 tool results.",
    ]);
    expect(providerSwitchOmitsHistory(preview)).toBe(true);
    expect(
      providerSwitchOmitsHistory({
        coverage: { ...preview.coverage, omittedMessages: 0, omittedToolItems: 0 },
      }),
    ).toBe(false);
    expect(
      describeProviderSwitchCoverage({
        carry: { ...preview.carry, mode: "messages", fellBack: true },
        coverage: { ...preview.coverage, carriedToolItems: 0, omittedToolItems: 0 },
      }),
    ).toEqual([
      "The requested history did not fit. Using Messages first.",
      "Carries 44 messages.",
      "Leaves out 171 messages.",
    ]);
  });

  it("marks a window sized from local model information or a fallback as an estimate", () => {
    const sizing = {
      windowTokens: 128_000,
      windowSource: "default" as const,
      reserveTokens: 32_000,
      nativeTokens: 0,
      turnTokens: 40,
      budgetTokens: 95_960,
    };
    expect(describeProviderSwitchWindow({ sizing, provisional: ["model_window"] })).toMatchObject({
      provisional: true,
      window: "128k window, from a fallback size",
    });
    expect(
      describeProviderSwitchWindow({
        sizing: { ...sizing, windowTokens: 828_400, windowSource: "model" },
        provisional: ["model_window"],
      }).window,
    ).toContain("local model information");
    expect(
      describeProviderSwitchWindow({ sizing: { ...sizing, windowSource: "model" } }),
    ).toMatchObject({ provisional: false, window: "128k window, from the model's window" });
  });

  it("keeps the draft's next step in every refusal", () => {
    expect(
      providerSwitchRefusalMessage({ reason: "stale", staleReason: "draft", message: "" }),
    ).toContain("message changed");
    expect(providerSwitchNotApprovableMessage("summary")).toContain("Choose whole or recent");
  });

  it("states the carried history's estimated size", () => {
    expect(
      describeProviderSwitchHistorySize({
        carry: { ...preview.carry, estimatedTokens: 28_900 },
        historyBudgetTokens: 355_872,
      }),
    ).toBe("Estimated history transfer: 29k tokens · Available for history: 356k tokens");
  });

  it("keeps the history allowance separate from the window breakdown on an approved preview", () => {
    const sizing = {
      windowTokens: 128_000,
      windowSource: "model" as const,
      reserveTokens: 32_000,
      nativeTokens: 0,
      turnTokens: 40,
      budgetTokens: 95_960,
    };
    expect(describeProviderSwitchWindow({ sizing, showHistoryBudget: false }).parts).toEqual([
      "32k kept for work",
      "40 tokens accounted for outside history",
    ]);
  });

  it("finds a switch record that is ready but not yet delivered", () => {
    const record = (delivery: { readonly status: string } | undefined) => ({
      status: "ready",
      history: { carry: { mode: "whole", coveredItems: 3 } },
      ...(delivery === undefined ? {} : { delivery }),
    });
    expect(hasUndeliveredSwitchHandoff([record(undefined)] as never)).toBe(true);
    expect(hasUndeliveredSwitchHandoff([record({ status: "pending" })] as never)).toBe(true);
    expect(hasUndeliveredSwitchHandoff([record({ status: "delivered" })] as never)).toBe(false);
    expect(hasUndeliveredSwitchHandoff([{ status: "ready" }] as never)).toBe(false);
  });
});

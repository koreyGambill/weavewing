import {
  ContextHandoffId,
  MessageId,
  ProviderInstanceId,
  RunId,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import {
  CONTEXT_CARRY_CHOICES,
  contextCarryLabel,
  describeHandoffCarry,
  resolveHandoffEndpoints,
  resolveModelSwitchChange,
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

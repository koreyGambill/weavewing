import {
  ContextHandoffId,
  ProviderInstanceId,
  RunId,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import {
  CONTEXT_CARRY_CHOICES,
  contextCarryForSend,
  contextCarryLabel,
  describeHandoffCarry,
  resolveHandoffEndpoints,
  resolveModelSwitchChange,
  resolvePendingHandoff,
  type HandoffTimelineRun,
} from "./handoff.ts";
import { deriveResumableRunId } from "./state/threadExecution.ts";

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

  it.each(["preparing", "queued", "failed", "cancelled", "rolled_back"] as const)(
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

  it("returns after a whole carry did not fit, with Resume offered for the stopped send", () => {
    // The state ProviderSwitch.integration.test.ts leaves when a whole carry does not fit: the
    // failed run counts as started, and its handoff item is completed with a carry failure.
    const selection = { instanceId: to, model: "destination" };
    const failedRunId = RunId.make("switch-run");
    const at = (second: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 2, 16, 23, second));
    const afterFailure = (failure: "does_not_fit" | undefined) =>
      ({
        runs: [
          {
            ...run("source", 6, from, "source"),
            status: "completed",
            startedAt: at(40),
            completedAt: at(41),
            contextHandoffId: null,
          },
          {
            ...run("switch-run", 7, to, "destination"),
            status: "failed",
            startedAt: at(42),
            completedAt: at(43),
            contextHandoffId: ContextHandoffId.make("handoff"),
            contextCarry: { mode: "whole" },
          },
        ],
        turnItems: [
          { type: "user_message", runId: failedRunId, status: "completed" },
          {
            type: "handoff",
            runId: failedRunId,
            status: "completed",
            fromProviderInstanceIds: [from],
            toProviderInstanceId: to,
            carry: { mode: "whole", coveredItems: 12, ...(failure ? { failure } : {}) },
          },
        ],
      }) as unknown as Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems">;
    const withVisible = (failure: "does_not_fit" | undefined) => {
      const state = afterFailure(failure);
      return {
        ...state,
        visibleTurnItems: state.turnItems.map((item) => ({ item })),
      } as unknown as OrchestrationV2ThreadProjection;
    };

    expect(resolvePendingHandoff(withVisible("does_not_fit"), selection, [])).toEqual({
      from: [{ instanceId: from, model: "source" }],
      to: selection,
    });
    expect(deriveResumableRunId(afterFailure("does_not_fit"), null)).toBe(failedRunId);
    // Once a later send or Resume delivers the record, the server clears the failure.
    expect(resolvePendingHandoff(withVisible(undefined), selection, [])).toBeNull();
    expect(deriveResumableRunId(afterFailure(undefined), null)).toBeNull();
    // Choosing the old provider again needs no handoff.
    expect(
      resolvePendingHandoff(withVisible("does_not_fit"), { instanceId: from, model: "source" }, []),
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
      "Last 512k tokens · 214 of 214 items",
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
      { mode: "summary", ...covered, omittedItems: 0, estimatedTokens: 1_200 },
      "Summary of 214 items · ~1.2k tokens",
    ],
    [
      "a whole conversation that did not fit",
      "failed",
      { mode: "whole", ...covered, failure: "does_not_fit" },
      "Did not fit · choose Messages first or Recent, then Resume",
    ],
    [
      "a summary that failed",
      "failed",
      { mode: "summary", ...covered, failure: "summary_failed" },
      "Summary failed · choose again, then Resume",
    ],
  ] as const)("describes %s", (_state, status, carry, expected) => {
    expect(describeHandoffCarry({ status, carry })?.join(" · ") ?? null).toBe(expected);
  });
});

describe("context carry choice shared by web and mobile", () => {
  const capable = { contextCarry: true };

  it("sends the whole conversation explicitly when nothing was chosen", () => {
    expect(
      contextCarryForSend({ pending: true, chosen: undefined, capabilities: capable }),
    ).toEqual({ mode: "whole" });
    const recent = { mode: "recent", tokens: 64_000 } as const;
    expect(contextCarryForSend({ pending: true, chosen: recent, capabilities: capable })).toBe(
      recent,
    );
  });

  it("sends nothing without a pending switch or a server that honors it", () => {
    const chosen = { mode: "messages" } as const;
    expect(contextCarryForSend({ pending: false, chosen, capabilities: capable })).toBeUndefined();
    expect(contextCarryForSend({ pending: true, chosen, capabilities: {} })).toBeUndefined();
    expect(contextCarryForSend({ pending: true, chosen, capabilities: undefined })).toBeUndefined();
  });

  it("offers whole, messages and recent, and names each choice", () => {
    expect(CONTEXT_CARRY_CHOICES.map((choice) => choice.mode)).toEqual([
      "whole",
      "messages",
      "recent",
    ]);
    expect(CONTEXT_CARRY_CHOICES[2].detail).toBe("32k · 64k · 128k · 256k · 512k tokens");
    expect(contextCarryLabel(undefined)).toBe("Whole conversation");
    expect(contextCarryLabel({ mode: "messages" })).toBe("Messages first");
    expect(contextCarryLabel({ mode: "recent", tokens: 128_000 })).toBe("Last 128k tokens");
  });
});

import type { StartThreadTurnInput } from "@weave/client-runtime/operations";
import {
  EnvironmentId,
  MessageId,
  type OrchestrationV2MessageDispatchCommand,
  OrchestrationV2ProviderSwitchError,
  type OrchestrationV2ProviderSwitchPreview,
  ThreadId,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ComposerDraft } from "../../state/use-composer-drafts";
import {
  type AwaitingProviderSwitch,
  approveProviderSwitch,
  clearProviderSwitch,
  forgetSendPreview,
  markSendPreviewedWithoutSwitch,
  previewProviderSwitchSend,
  providerSwitchConsentAtom,
  queuedSendNeedsSwitchReview,
  resumeAfterPreview,
  switchDraftChanged,
  switchSendStep,
  switchWindowLine,
} from "./provider-switch-consent";
import { appAtomRegistry } from "../../state/atom-registry";

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread");
const command = { type: "message.dispatch", threadId } as OrchestrationV2MessageDispatchCommand;
const turn = { threadId } as StartThreadTurnInput;
const draft: ComposerDraft = { text: "Carry on", attachments: [], contextCarry: { mode: "whole" } };
const preview = (
  omittedMessages: number,
  planId = "plan",
): OrchestrationV2ProviderSwitchPreview => ({
  planId,
  route: "inline",
  carry: { mode: "whole", coveredItems: 4 },
  historyBudgetTokens: 1000,
  inlineLimitApplied: false,
  coverage: {
    carriedMessages: 4,
    carriedToolItems: 0,
    omittedMessages,
    omittedToolItems: 0,
    unavailableItems: 0,
  },
});
const awaiting = (): AwaitingProviderSwitch => ({
  phase: "awaiting",
  environmentId,
  command,
  preview: preview(3),
  revised: false,
  sending: false,
  draft,
  afterSend: "clear_draft",
});

describe("switchSendStep", () => {
  const base = {
    serverPreviewsSwitches: true,
    threadHasRun: true,
    pendingHandoff: false,
    threadProviderInstanceId: "codex",
    selectedProviderInstanceId: "claude",
    threadBusy: false,
  };
  it.each([
    [{}, "preview"],
    [{ freshContext: true }, "send"],
    [{ selectedProviderInstanceId: "codex", pendingHandoff: true }, "preview"],
    [{ threadBusy: true }, "after_active_turn"],
    [{ selectedProviderInstanceId: "codex" }, "send"],
    [{ selectedProviderInstanceId: "codex", threadBusy: true }, "send"],
    [{ serverPreviewsSwitches: false, threadBusy: true }, "send"],
    [{ threadHasRun: false }, "send"],
  ])("%o: %s", (overrides, expected) => {
    expect(switchSendStep({ ...base, ...overrides })).toBe(expected);
  });
});

describe("queuedSendNeedsSwitchReview", () => {
  const idle = { latestRunId: "run", providerInstanceId: "codex", active: false };
  const base = {
    serverPreviewsSwitches: true,
    messageId: MessageId.make("queued"),
    thread: idle,
    selectedProviderInstanceId: "claude",
  };
  it("hands back an unpreviewed switch, including one queued behind a run that has ended", () => {
    expect(queuedSendNeedsSwitchReview(base)).toBe(true);
    expect(queuedSendNeedsSwitchReview({ ...base, freshContext: true })).toBe(false);
    expect(queuedSendNeedsSwitchReview({ ...base, serverPreviewsSwitches: false })).toBe(false);
    expect(queuedSendNeedsSwitchReview({ ...base, selectedProviderInstanceId: "codex" })).toBe(
      false,
    );
  });

  it("delivers a no-switch preview only while the thread is as previewed", () => {
    const messageId = MessageId.make("previewed");
    markSendPreviewedWithoutSwitch(messageId, idle);
    expect(queuedSendNeedsSwitchReview({ ...base, messageId })).toBe(false);
    expect(
      queuedSendNeedsSwitchReview({ ...base, messageId, thread: { ...idle, active: true } }),
    ).toBe(true);
    expect(
      queuedSendNeedsSwitchReview({ ...base, messageId, thread: { ...idle, latestRunId: "next" } }),
    ).toBe(true);
    forgetSendPreview(messageId);
    expect(queuedSendNeedsSwitchReview({ ...base, messageId })).toBe(true);
  });
});

describe("switchDraftChanged", () => {
  it.each([
    [{ text: "Carry on, please" }, { all: true, message: true, settings: false }],
    [{ attachments: [{ id: "file" }] }, { all: true, message: true, settings: false }],
    [{ contextCarry: { mode: "recent" } }, { all: true, message: false, settings: true }],
    [{ freshContext: false }, { all: false, message: false, settings: false }],
    [{ sideChatRefresh: true }, { all: true, message: false, settings: true }],
  ] as const)("%o changes %o", (change, expected) => {
    const after = { ...draft, ...change } as ComposerDraft;
    expect({
      all: switchDraftChanged(draft, after),
      message: switchDraftChanged(draft, after, "message"),
      settings: switchDraftChanged(draft, after, "settings"),
    }).toEqual(expected);
  });
});

describe("clearProviderSwitch", () => {
  it("releases the plan of a switch left waiting when the user moves on", () => {
    const cancel = vi.fn(async () => undefined);
    appAtomRegistry.set(providerSwitchConsentAtom("env:thread"), awaiting());
    clearProviderSwitch("env:thread", cancel);
    expect(cancel).toHaveBeenCalledWith({ environmentId, input: { threadId, planId: "plan" } });
    expect(appAtomRegistry.get(providerSwitchConsentAtom("env:thread"))).toBeNull();
  });
});

describe("resumeAfterPreview", () => {
  it("stops even a no-switch continuation if the history choice changed during preview", () => {
    const current = { ...draft, contextCarry: { mode: "messages" as const } };
    expect(resumeAfterPreview("resume", { type: "send" }, draft, current, vi.fn())).toBe(false);
  });

  it("allows unrelated typing and cancels a held plan after a settings change", () => {
    const cancel = vi.fn();
    const current = { ...draft, text: "Next question" };
    expect(resumeAfterPreview("resume", { type: "send" }, draft, current, cancel)).toBe(true);
    const held = { type: "hold" as const, consent: awaiting() };
    expect(
      resumeAfterPreview("resume", held, draft, { ...draft, freshContext: true }, cancel),
    ).toBe(false);
    expect(cancel).toHaveBeenCalledWith({ environmentId, input: { threadId, planId: "plan" } });
    expect(appAtomRegistry.get(providerSwitchConsentAtom("resume"))).toBeNull();
  });
});

describe("previewProviderSwitchSend", () => {
  const run = (
    result: Parameters<typeof previewProviderSwitchSend>[0]["previewProviderSwitch"] extends (
      ...args: never[]
    ) => Promise<infer R>
      ? R
      : never,
  ) =>
    previewProviderSwitchSend({
      environmentId,
      turn,
      planId: "plan",
      draft,
      afterSend: "clear_draft",
      prepareTurnCommand: async () => AsyncResult.success(command),
      previewProviderSwitch: async () => result,
    });

  it("holds a partial switch with its exact command and draft for the user's choice", async () => {
    const held = await run(AsyncResult.success({ type: "awaiting_consent", preview: preview(3) }));
    expect(held).toMatchObject({
      type: "hold",
      consent: { phase: "awaiting", command, draft },
    });
  });

  it("lets a send that switches nothing go ahead", async () => {
    expect(await run(AsyncResult.success({ type: "no_switch" }))).toEqual({ type: "send" });
  });

  it("blocks without sending when the server cannot preview or approve the switch", async () => {
    const unavailable = await run(
      AsyncResult.failure(
        Cause.fail(new OrchestrationV2ProviderSwitchError({ reason: "unavailable" })),
      ),
    );
    expect(unavailable).toMatchObject({ type: "hold", consent: { phase: "blocked" } });
    const summary = await run(
      AsyncResult.success({
        type: "not_approvable",
        outcome: "summary",
        sizing: {
          windowTokens: 1000,
          windowSource: "default",
          reserveTokens: 100,
          nativeTokens: 0,
          turnTokens: 10,
          budgetTokens: 890,
        },
        provisional: ["model_window"],
      }),
    );
    expect(summary).toMatchObject({
      type: "hold",
      consent: { phase: "blocked", provisional: ["model_window"] },
    });
  });
});

describe("approveProviderSwitch", () => {
  it("sends the previewed command under its plan", async () => {
    const sendApproved = vi.fn(async () =>
      AsyncResult.success({ type: "sent" as const, sequence: 7 }),
    );
    const outcome = await approveProviderSwitch({
      consent: awaiting(),
      currentDraft: draft,
      revisedPlanId: "revised",
      sendApproved,
      cancel: vi.fn(),
    });
    expect(outcome).toEqual({ sent: true, sequence: 7 });
    expect(sendApproved).toHaveBeenCalledWith({
      environmentId,
      input: { command, planId: "plan", revisedPlanId: "revised" },
    });
  });

  it("cancels instead of sending when the draft or its history choice changed after the preview", async () => {
    const sendApproved = vi.fn();
    const cancel = vi.fn(async () => undefined);
    const outcome = await approveProviderSwitch({
      consent: awaiting(),
      currentDraft: { ...draft, contextCarry: { mode: "messages" } },
      revisedPlanId: "revised",
      sendApproved,
      cancel,
    });
    expect(sendApproved).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledWith({ environmentId, input: { threadId, planId: "plan" } });
    expect(outcome).toMatchObject({ sent: false, next: { phase: "blocked" } });
  });

  it.each([
    ["history choice", { contextCarry: { mode: "messages" } }],
    ["model", { modelSelection: { instanceId: "codex", model: "gpt-5.4" } }],
    ["access level", { runtimeMode: "approval-required" }],
    ["fresh session", { freshContext: true }],
    ["newest side-chat context", { sideChatRefresh: true }],
  ] as const)(
    "refuses a continuation whose %s changed after the preview",
    async (_label, change) => {
      const sendApproved = vi.fn();
      const outcome = await approveProviderSwitch({
        consent: { ...awaiting(), afterSend: "continue" },
        currentDraft: { ...draft, ...change } as ComposerDraft,
        revisedPlanId: "revised",
        sendApproved,
        cancel: vi.fn(async () => undefined),
      });
      expect(sendApproved).not.toHaveBeenCalled();
      expect(outcome).toMatchObject({ sent: false, next: { phase: "blocked" } });
    },
  );

  it("continues a stopped run while unrelated text is typed", async () => {
    const sendApproved = vi.fn(async () =>
      AsyncResult.success({ type: "sent" as const, sequence: 3 }),
    );
    const outcome = await approveProviderSwitch({
      consent: { ...awaiting(), afterSend: "continue" },
      currentDraft: { ...draft, text: "A later message" },
      revisedPlanId: "revised",
      sendApproved,
      cancel: vi.fn(),
    });
    expect(outcome).toEqual({ sent: true, sequence: 3 });
  });

  it("asks again when delivery would carry different history than approved", async () => {
    const revision = {
      ...preview(9, "revised"),
      sizing: {
        windowTokens: 32_000,
        windowSource: "reported" as const,
        reserveTokens: 8_000,
        nativeTokens: 0,
        turnTokens: 1_000,
        budgetTokens: 23_000,
      },
      provisional: ["model_window"] as const,
      inlineLimitApplied: true,
      historyBudgetTokens: 9_000,
    };
    const outcome = await approveProviderSwitch({
      consent: awaiting(),
      currentDraft: draft,
      revisedPlanId: "revised",
      sendApproved: async () =>
        AsyncResult.success({ type: "revised" as const, preview: revision }),
      cancel: vi.fn(),
    });
    expect(outcome).toMatchObject({
      sent: false,
      next: { phase: "awaiting", revised: true, preview: revision, command },
    });
    if (outcome.sent || outcome.next.phase !== "awaiting") return;
    const line = switchWindowLine(outcome.next);
    expect(line).toContain("32k window");
    expect(line).not.toContain("available for history");
    expect(line).toContain("estimate until the model starts");
  });

  it("explains a stale refusal and keeps the switch unsent", async () => {
    const outcome = await approveProviderSwitch({
      consent: awaiting(),
      currentDraft: draft,
      revisedPlanId: "revised",
      sendApproved: async () =>
        AsyncResult.failure(
          Cause.fail(
            new OrchestrationV2ProviderSwitchError({ reason: "stale", staleReason: "draft" }),
          ),
        ),
      cancel: vi.fn(),
    });
    expect(outcome).toEqual({
      sent: false,
      next: expect.objectContaining({
        phase: "blocked",
        message: "The message changed after the preview. Send again to preview it.",
      }),
    });
  });
});

import { switchSummaryAvailable, threadHasUndeliveredSwitch } from "@weave/client-runtime/handoff";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProviderInstanceId,
  ProviderThreadId,
  ThreadId,
  type OrchestrationV2MessageDispatchCommand,
} from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { describe, expect, it } from "vite-plus/test";

import type { ComposerThreadDraftState } from "../../composerDraftStore";
import {
  consentFromPreview,
  consentNoLongerMatches,
  offlineSendNeedsSwitchReview,
  type ProviderSwitchCurrent,
  switchDraftChanged,
  switchSendPlan,
  threadRunsKeepBusy,
} from "./providerSwitchConsent";

const switching = {
  serverPreviewsSwitches: true,
  isServerThread: true,
  startsWorktree: false,
  multipleModels: false,
  queuesBehindActiveRun: false,
  threadBusy: false,
  freshSession: false,
  dispatchMode: "auto",
  switchPending: true,
};

const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt" };
const command: OrchestrationV2MessageDispatchCommand = {
  type: "message.dispatch",
  commandId: CommandId.make("switch"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make("message"),
  text: "Continue",
  attachments: [],
  // Dispatch adds options the composer's own pick leaves implicit.
  modelSelection: { ...codex, options: [{ id: "fastMode", value: false }] },
  origin: { kind: "user" },
  createdBy: "user",
  creationSource: "web",
  dispatchMode: { type: "start_immediately" },
};
const baseline: ProviderSwitchCurrent = {
  serverPreviews: true,
  switchPending: true,
  handoffShown: true,
  threadBusy: false,
  modelSelection: codex,
  runtimeMode: "full-access",
  pendingRuntimeMode: null,
  contextCarry: undefined,
  refreshArmed: false,
};
const held = {
  command,
  baseline,
  sent: {},
  draftTarget: scopeThreadRef(EnvironmentId.make("env"), ThreadId.make("thread")),
  draft: null,
  holdNoSwitch: false,
  notApprovableMessage: (outcome: string) => `blocked: ${outcome}`,
};
const preview = {
  planId: "plan-a",
  route: "inline" as const,
  carry: { mode: "whole" as const, coveredItems: 10, omittedItems: 4 },
  historyBudgetTokens: 9_000,
  inlineLimitApplied: false,
  coverage: {
    carriedMessages: 6,
    carriedToolItems: 0,
    omittedMessages: 1,
    omittedToolItems: 3,
    unavailableItems: 0,
  },
};

const awaiting = (kind?: "send" | "resume") => {
  const consent = consentFromPreview(
    { type: "awaiting_consent", preview },
    kind === undefined ? held : { ...held, kind },
  );
  if (consent?.phase !== "awaiting") throw new Error("expected a held preview");
  return consent;
};

describe("provider switch consent", () => {
  it("previews an idle switch and holds one that would start behind a run", () => {
    expect(switchSendPlan(switching)).toBe("preview");
    expect(switchSendPlan({ ...switching, dispatchMode: "start" })).toBe("preview");
    expect(switchSendPlan({ ...switching, queuesBehindActiveRun: true })).toBe("hold");
    expect(switchSendPlan({ ...switching, threadBusy: true })).toBe("hold");
    expect(switchSendPlan({ ...switching, dispatchMode: "queue" })).toBe("hold");
    expect(switchSendPlan({ ...switching, dispatchMode: "restart" })).toBe("hold");
  });

  it("leaves same-provider sends, fresh sessions and older servers as they were", () => {
    const busy = {
      ...switching,
      queuesBehindActiveRun: true,
      threadBusy: true,
      dispatchMode: "queue",
    };
    expect(switchSendPlan({ ...busy, switchPending: false })).toBe("ordinary");
    expect(switchSendPlan({ ...busy, serverPreviewsSwitches: false })).toBe("ordinary");
    expect(switchSendPlan({ ...switching, isServerThread: false })).toBe("ordinary");
    // `/clear` starts a fresh session, which carries no history to review.
    expect(switchSendPlan({ ...switching, freshSession: true })).toBe("ordinary");
  });

  it("sends a no_switch answer on an idle thread and holds it on one that turned busy", () => {
    expect(consentFromPreview({ type: "no_switch" }, held)).toBeNull();
    expect(
      consentFromPreview({ type: "no_switch" }, { ...held, holdNoSwitch: true }),
    ).toMatchObject({ phase: "blocked" });
  });

  it("holds the send for every other preview", () => {
    expect(consentFromPreview({ type: "awaiting_consent", preview }, held)).toMatchObject({
      phase: "awaiting",
      kind: "send",
      command,
      baseline,
      revised: false,
      sending: false,
    });
    expect(
      consentFromPreview(
        {
          type: "not_approvable",
          outcome: "summary",
          provisional: [],
          sizing: {
            windowTokens: 128_000,
            windowSource: "default",
            reserveTokens: 32_000,
            nativeTokens: 0,
            turnTokens: 10,
            budgetTokens: 95_990,
          },
        },
        held,
      ),
    ).toMatchObject({ phase: "blocked", message: "blocked: summary" });
    expect(consentFromPreview({ type: "not_saved" }, held)).toMatchObject({ phase: "blocked" });
  });

  it("treats a changed history choice, answer or prompt as a changed draft", () => {
    const draft = {
      prompt: "Continue",
      images: [],
      files: [],
      artifactAnswers: [],
    } as unknown as ComposerThreadDraftState;
    expect(switchDraftChanged(draft, draft)).toBe(false);
    expect(switchDraftChanged(draft, { ...draft, contextCarry: { mode: "messages" } })).toBe(true);
    expect(switchDraftChanged(draft, { ...draft, prompt: "Continue, edited" })).toBe(true);
    expect(switchDraftChanged(draft, { ...draft, artifactAnswers: [] })).toBe(true);
  });

  it("keeps a preview whose dispatch adds options the composer's pick leaves implicit", () => {
    expect(consentNoLongerMatches(awaiting(), baseline, null)).toBe(false);
  });

  it("treats a preview as stale once its target, access, history, refresh or draft changed", () => {
    const consent = awaiting();
    const changed = (current: Partial<ProviderSwitchCurrent>) =>
      consentNoLongerMatches(consent, { ...baseline, ...current }, null);
    expect(changed({ switchPending: false })).toBe(true);
    expect(
      changed({ modelSelection: { instanceId: ProviderInstanceId.make("gemini"), model: "pro" } }),
    ).toBe(true);
    expect(changed({ modelSelection: { ...codex, model: "gpt-mini" } })).toBe(true);
    expect(
      changed({ modelSelection: { ...codex, options: [{ id: "fastMode", value: true }] } }),
    ).toBe(true);
    expect(changed({ runtimeMode: "approval-required" })).toBe(true);
    expect(changed({ pendingRuntimeMode: "approval-required" })).toBe(true);
    expect(changed({ contextCarry: { mode: "messages" } })).toBe(true);
    expect(changed({ refreshArmed: true })).toBe(true);
    // A thread that starts working after the preview is the server's to refuse, not stale here.
    expect(changed({ threadBusy: true })).toBe(false);
    const draft = { prompt: "Continue" } as unknown as ComposerThreadDraftState;
    expect(consentNoLongerMatches(consent, baseline, draft)).toBe(true);
  });

  it("ignores the composer's draft for a resume, whose message is not the draft", () => {
    const draft = { prompt: "Unrelated" } as unknown as ComposerThreadDraftState;
    expect(consentNoLongerMatches(awaiting("resume"), baseline, draft)).toBe(false);
  });

  it("offers Summary for a switch only when the server can send it unapproved", () => {
    expect(switchSummaryAvailable({ contextCarrySummary: true })).toBe(true);
    expect(switchSummaryAvailable({ contextCarrySummary: true, providerSwitchConsent: true })).toBe(
      false,
    );
    expect(switchSummaryAvailable({})).toBe(false);
  });

  it("counts an undelivered switch record only for the provider thread the next send uses", () => {
    const record = {
      status: "ready",
      toProviderThreadId: ProviderThreadId.make("provider-thread-b"),
      history: { carry: { mode: "whole", coveredItems: 3 } },
    };
    const pendingFor = (activeProviderThreadId: ProviderThreadId | null) =>
      threadHasUndeliveredSwitch({
        contextHandoffs: [record] as never,
        activeProviderThreadId,
      });
    expect(pendingFor(ProviderThreadId.make("provider-thread-b"))).toBe(true);
    expect(pendingFor(ProviderThreadId.make("provider-thread-a"))).toBe(false);
    expect(pendingFor(null)).toBe(false);
  });

  it("returns an offline message for review when the thread moved to another provider", () => {
    const queued = {
      serverPreviewsSwitches: true,
      threadHasRun: true,
      threadProviderInstanceId: "claudeAgent",
      queuedProviderInstanceId: "claudeAgent",
    };
    expect(offlineSendNeedsSwitchReview(queued)).toBe(false);
    expect(offlineSendNeedsSwitchReview({ ...queued, queuedProviderInstanceId: "codex" })).toBe(
      true,
    );
    expect(
      offlineSendNeedsSwitchReview({
        ...queued,
        queuedProviderInstanceId: "codex",
        serverPreviewsSwitches: false,
      }),
    ).toBe(false);
    expect(
      offlineSendNeedsSwitchReview({
        ...queued,
        queuedProviderInstanceId: "codex",
        threadHasRun: false,
      }),
    ).toBe(false);
  });

  it("counts a working run or a queued run that starts next as busy, not a held queue", () => {
    expect(threadRunsKeepBusy([{ status: "running" }])).toBe(true);
    expect(threadRunsKeepBusy([{ status: "queued" }])).toBe(true);
    expect(threadRunsKeepBusy([{ status: "queued", queueHeld: true }])).toBe(false);
    expect(threadRunsKeepBusy([{ status: "completed" }, { status: "interrupted" }])).toBe(false);
  });
});

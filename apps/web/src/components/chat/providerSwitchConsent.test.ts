import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2MessageDispatchCommand,
} from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { describe, expect, it } from "vite-plus/test";

import type { ComposerThreadDraftState } from "../../composerDraftStore";
import {
  consentFromPreview,
  consentNoLongerMatches,
  switchDraftChanged,
  switchSendPlan,
  switchSummaryAvailable,
} from "./providerSwitchConsent";

const switching = {
  serverPreviewsSwitches: true,
  isServerThread: true,
  startsWorktree: false,
  multipleModels: false,
  queuesBehindActiveRun: false,
  dispatchMode: "auto",
  switchPending: true,
};

const command: OrchestrationV2MessageDispatchCommand = {
  type: "message.dispatch",
  commandId: CommandId.make("switch"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make("message"),
  text: "Continue",
  attachments: [],
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt" },
  origin: { kind: "user" },
  createdBy: "user",
  creationSource: "web",
  dispatchMode: { type: "start_immediately" },
};
const held = {
  command,
  runtimeMode: "full-access" as const,
  contextCarry: undefined,
  sent: {},
  draftTarget: scopeThreadRef(EnvironmentId.make("env"), ThreadId.make("thread")),
  draft: null,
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

describe("provider switch consent", () => {
  it("previews an idle switch and holds one that would start behind a run", () => {
    expect(switchSendPlan(switching)).toBe("preview");
    expect(switchSendPlan({ ...switching, dispatchMode: "start" })).toBe("preview");
    expect(switchSendPlan({ ...switching, queuesBehindActiveRun: true })).toBe("hold");
    expect(switchSendPlan({ ...switching, dispatchMode: "queue" })).toBe("hold");
    expect(switchSendPlan({ ...switching, dispatchMode: "restart" })).toBe("hold");
  });

  it("leaves same-provider sends and older servers as they were, queueing included", () => {
    const busy = { ...switching, queuesBehindActiveRun: true, dispatchMode: "queue" };
    expect(switchSendPlan({ ...busy, switchPending: false })).toBe("ordinary");
    expect(switchSendPlan({ ...busy, serverPreviewsSwitches: false })).toBe("ordinary");
    expect(switchSendPlan({ ...switching, isServerThread: false })).toBe("ordinary");
  });

  it("holds a send the server could not preview while a handoff is still shown", () => {
    expect(
      consentFromPreview({ type: "no_switch" }, { ...held, handoffShown: true }),
    ).toMatchObject({ phase: "blocked" });
  });

  it("holds the send for every preview except one that switches nothing", () => {
    expect(consentFromPreview({ type: "no_switch" }, held)).toBeNull();
    expect(consentFromPreview({ type: "awaiting_consent", preview }, held)).toMatchObject({
      phase: "awaiting",
      command,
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

  it("treats a changed history choice as a changed draft", () => {
    const draft = {
      prompt: "Continue",
      images: [],
      files: [],
    } as unknown as ComposerThreadDraftState;
    expect(switchDraftChanged(draft, draft)).toBe(false);
    expect(switchDraftChanged(draft, { ...draft, contextCarry: { mode: "messages" } })).toBe(true);
    expect(switchDraftChanged(draft, { ...draft, prompt: "Continue, edited" })).toBe(true);
  });

  it("treats a previewed send as stale when its target, access, history or draft changed", () => {
    const awaiting = consentFromPreview({ type: "awaiting_consent", preview }, held);
    if (awaiting?.phase !== "awaiting") throw new Error("expected a held preview");
    const current = {
      switchPending: true,
      modelSelection: command.modelSelection!,
      runtimeMode: "full-access" as const,
      contextCarry: undefined,
    };
    expect(consentNoLongerMatches(awaiting, current, null)).toBe(false);
    expect(consentNoLongerMatches(awaiting, { ...current, switchPending: false }, null)).toBe(true);
    expect(
      consentNoLongerMatches(
        awaiting,
        {
          ...current,
          modelSelection: { instanceId: ProviderInstanceId.make("gemini"), model: "pro" },
        },
        null,
      ),
    ).toBe(true);
    expect(
      consentNoLongerMatches(
        awaiting,
        { ...current, modelSelection: { ...command.modelSelection!, model: "gpt-mini" } },
        null,
      ),
    ).toBe(true);
    expect(
      consentNoLongerMatches(awaiting, { ...current, runtimeMode: "approval-required" }, null),
    ).toBe(true);
    expect(
      consentNoLongerMatches(awaiting, { ...current, contextCarry: { mode: "messages" } }, null),
    ).toBe(true);
    const draft = { prompt: "Continue" } as unknown as ComposerThreadDraftState;
    expect(consentNoLongerMatches(awaiting, current, draft)).toBe(true);
  });

  it("treats a changed artifact answer as a changed draft", () => {
    const draft = {
      prompt: "Continue",
      images: [],
      files: [],
      artifactAnswers: [],
    } as unknown as ComposerThreadDraftState;
    expect(switchDraftChanged(draft, { ...draft, artifactAnswers: [] })).toBe(true);
  });

  it("ignores the composer's draft for a resume, whose message is not the draft", () => {
    const awaiting = consentFromPreview(
      { type: "awaiting_consent", preview },
      { ...held, kind: "resume" },
    );
    if (awaiting?.phase !== "awaiting") throw new Error("expected a held preview");
    const draft = { prompt: "Unrelated" } as unknown as ComposerThreadDraftState;
    expect(
      consentNoLongerMatches(
        awaiting,
        {
          switchPending: true,
          modelSelection: command.modelSelection!,
          runtimeMode: "full-access",
          contextCarry: undefined,
        },
        draft,
      ),
    ).toBe(false);
  });

  it("offers Summary for a switch only when the server can send it unapproved", () => {
    expect(switchSummaryAvailable({ contextCarrySummary: true })).toBe(true);
    expect(switchSummaryAvailable({ contextCarrySummary: true, providerSwitchConsent: true })).toBe(
      false,
    );
    expect(switchSummaryAvailable({})).toBe(false);
  });
});

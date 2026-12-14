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
  sendNeedsSwitchPreview,
  switchDraftChanged,
} from "./providerSwitchConsent";

const switching = {
  serverPreviewsSwitches: true,
  isServerThread: true,
  startsWorktree: false,
  multipleModels: false,
  queuesBehindActiveRun: false,
  dispatchMode: "auto",
  lastRunProviderInstanceId: "claudeAgent",
  selectedProviderInstanceId: "codex",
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
  it("previews only a send that would start on another provider now", () => {
    expect(sendNeedsSwitchPreview(switching)).toBe(true);
    expect(sendNeedsSwitchPreview({ ...switching, serverPreviewsSwitches: false })).toBe(false);
    expect(
      sendNeedsSwitchPreview({ ...switching, selectedProviderInstanceId: "claudeAgent" }),
    ).toBe(false);
    expect(sendNeedsSwitchPreview({ ...switching, queuesBehindActiveRun: true })).toBe(false);
    expect(sendNeedsSwitchPreview({ ...switching, dispatchMode: "steer" })).toBe(false);
    expect(sendNeedsSwitchPreview({ ...switching, lastRunProviderInstanceId: undefined })).toBe(
      false,
    );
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
});

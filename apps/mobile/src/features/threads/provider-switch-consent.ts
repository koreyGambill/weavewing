import {
  describeProviderSwitchWindow,
  providerSwitchNotApprovableMessage,
  providerSwitchRefusalMessage,
} from "@weave/client-runtime/handoff";
import type { StartThreadTurnInput } from "@weave/client-runtime/operations";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type MessageId,
  type OrchestrationV2MessageDispatchCommand,
  OrchestrationV2ProviderSwitchError,
  type OrchestrationV2ProviderSwitchPreview,
  type OrchestrationV2ProviderSwitchProvisional,
  type OrchestrationV2ProviderSwitchSizing,
  type OrchestrationV2RpcSchemas,
  type ThreadId,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../state/atom-registry";
import type { ComposerDraft } from "../../state/use-composer-drafts";

type Schemas = typeof OrchestrationV2RpcSchemas;
type PreviewOutput = Schemas["previewProviderSwitch"]["output"]["Type"];
type SendOutput = Schemas["sendApprovedProviderSwitch"]["output"]["Type"];
type Request<Input> = { readonly environmentId: EnvironmentId; readonly input: Input };

/**
 * What follows an approved switch: a composer send clears its draft, and a continuation of a
 * stopped run releases the queue held behind it when one is held.
 */
type ProviderSwitchAfterSend = "clear_draft" | "continue" | "resume_queue";

export type AwaitingProviderSwitch = {
  readonly phase: "awaiting";
  readonly environmentId: EnvironmentId;
  readonly command: OrchestrationV2MessageDispatchCommand;
  readonly preview: OrchestrationV2ProviderSwitchPreview;
  /** Set when sending found the history had changed and saved this revision instead. */
  readonly revised: boolean;
  readonly sending: boolean;
  /** The draft as previewed. A continuation sends none of its content, only its settings. */
  readonly draft: ComposerDraft;
  readonly afterSend: ProviderSwitchAfterSend;
};

/**
 * A provider switch held for the user's choice, keyed by the thread's draft key. It lives only in
 * memory: after a restart the draft stays in the composer and sending previews again, so nothing
 * is sent without a fresh choice.
 */
type ProviderSwitchConsent =
  | AwaitingProviderSwitch
  | {
      readonly phase: "blocked";
      readonly message: string;
      readonly sizing: OrchestrationV2ProviderSwitchSizing | undefined;
      readonly provisional: ReadonlyArray<OrchestrationV2ProviderSwitchProvisional>;
    }
  /** A switch sent while a turn runs; it waits in the composer for review once the turn ends. */
  | { readonly phase: "after_active_turn" };

/** The window and history allowance shown on the current switch card. */
export function switchWindowLine(
  consent: Exclude<ProviderSwitchConsent, { phase: "after_active_turn" }>,
): string | null {
  const { sizing, provisional } = consent.phase === "awaiting" ? consent.preview : consent;
  if (sizing === undefined) return null;
  const window = describeProviderSwitchWindow({
    sizing,
    provisional,
    historyBudgetTokens:
      consent.phase === "awaiting" && consent.preview.inlineLimitApplied
        ? consent.preview.historyBudgetTokens
        : undefined,
  });
  return [
    window.window,
    ...window.parts,
    ...(window.provisional ? ["estimate until the model starts"] : []),
  ].join(" · ");
}

export const providerSwitchConsentAtom = Atom.family((_threadKey: string) =>
  Atom.make<ProviderSwitchConsent | null>(null).pipe(Atom.keepAlive),
);

export function blockedProviderSwitch(message: string): ProviderSwitchConsent {
  return { phase: "blocked", message, sizing: undefined, provisional: [] };
}

type ThreadSwitchState = {
  readonly latestRunId: string | null;
  readonly providerInstanceId: string;
};

// Sends the server previewed as switching nothing, with the thread as it was then. The outbox
// delivers one unasked only while the thread is still idle and unchanged.
const previewedWithoutSwitch = new Map<MessageId, ThreadSwitchState>();

export function markSendPreviewedWithoutSwitch(
  messageId: MessageId,
  thread: ThreadSwitchState,
): void {
  previewedWithoutSwitch.set(messageId, {
    latestRunId: thread.latestRunId,
    providerInstanceId: thread.providerInstanceId,
  });
}

/** Drops a send's preview once it leaves the outbox, delivered or handed back. */
export function forgetSendPreview(messageId: MessageId): void {
  previewedWithoutSwitch.delete(messageId);
}

/**
 * What a composer send does on a server that takes approved switches: a send that would start on
 * a provider other than the thread's is previewed, and while a turn runs it waits in the composer
 * instead of queueing, so no switch runs unreviewed once the turn ends. The server decides for
 * certain; a send that switches nothing previews as `no_switch` and goes ahead unchanged.
 */
export function switchSendStep(input: {
  readonly freshContext?: boolean;
  readonly serverPreviewsSwitches: boolean;
  readonly threadHasRun: boolean;
  readonly pendingHandoff: boolean;
  readonly threadProviderInstanceId: string;
  readonly selectedProviderInstanceId: string;
  readonly threadBusy: boolean;
}): "send" | "preview" | "after_active_turn" {
  if (
    input.freshContext === true ||
    !input.serverPreviewsSwitches ||
    !input.threadHasRun ||
    !(input.pendingHandoff || input.threadProviderInstanceId !== input.selectedProviderInstanceId)
  ) {
    return "send";
  }
  return input.threadBusy ? "after_active_turn" : "preview";
}

/**
 * Whether the outbox must hand a queued send back instead of delivering it: it would switch
 * providers on a server that sends only approved switches, and no preview still covers it. A send
 * queued offline, before a restart or behind a run lands here, and the user previews it by sending
 * again.
 */
export function queuedSendNeedsSwitchReview(input: {
  readonly freshContext?: boolean;
  readonly serverPreviewsSwitches: boolean;
  readonly messageId: MessageId;
  readonly thread: ThreadSwitchState & { readonly active: boolean };
  readonly selectedProviderInstanceId: string;
}): boolean {
  const { thread } = input;
  if (
    input.freshContext === true ||
    !input.serverPreviewsSwitches ||
    thread.latestRunId === null ||
    thread.providerInstanceId === input.selectedProviderInstanceId
  ) {
    return false;
  }
  const previewed = previewedWithoutSwitch.get(input.messageId);
  return (
    previewed === undefined ||
    thread.active ||
    previewed.latestRunId !== thread.latestRunId ||
    previewed.providerInstanceId !== thread.providerInstanceId
  );
}

export const QUEUED_SWITCH_REVIEW_MESSAGE =
  "Switching models needs your review. Send again to see what the new model will receive.";

/**
 * Whether the draft differs from the one previewed. `settings` compares only what a continuation
 * sends from it (the history choice, model, access level and armed session options), `message`
 * only the text, context and attachments, and `all` both.
 */
export function switchDraftChanged(
  before: ComposerDraft,
  after: ComposerDraft,
  scope: "all" | "settings" | "message" = "all",
): boolean {
  const settingsChanged =
    JSON.stringify(before.contextCarry) !== JSON.stringify(after.contextCarry) ||
    JSON.stringify(before.modelSelection) !== JSON.stringify(after.modelSelection) ||
    before.runtimeMode !== after.runtimeMode ||
    (before.freshContext === true) !== (after.freshContext === true) ||
    (before.sideChatRefresh === true) !== (after.sideChatRefresh === true);
  const messageChanged =
    before.text.trim() !== after.text.trim() ||
    JSON.stringify(before.context) !== JSON.stringify(after.context) ||
    before.attachments.length !== after.attachments.length ||
    before.attachments.some((attachment, index) => attachment.id !== after.attachments[index]?.id);
  if (scope === "settings") return settingsChanged;
  if (scope === "message") return messageChanged;
  return settingsChanged || messageChanged;
}

/** Removes a held switch, releasing the server's plan when one awaits approval. */
export function clearProviderSwitch(
  threadKey: string,
  cancel: (request: Request<{ threadId: ThreadId; planId: string }>) => Promise<unknown>,
): void {
  const consentAtom = providerSwitchConsentAtom(threadKey);
  const consent = appAtomRegistry.get(consentAtom);
  if (consent === null) return;
  if (consent.phase === "awaiting") {
    void cancel({
      environmentId: consent.environmentId,
      input: { threadId: consent.command.threadId, planId: consent.preview.planId },
    });
  }
  appAtomRegistry.set(consentAtom, null);
}

/** A continuation can proceed directly only if the preview still matches the settings. */
export function resumeAfterPreview(
  threadKey: string,
  outcome: Awaited<ReturnType<typeof previewProviderSwitchSend>>,
  draft: ComposerDraft,
  current: ComposerDraft,
  cancel: Parameters<typeof clearProviderSwitch>[1],
): boolean {
  clearProviderSwitch(threadKey, cancel);
  if (outcome.type === "hold") {
    appAtomRegistry.set(providerSwitchConsentAtom(threadKey), outcome.consent);
  }
  if (switchDraftChanged(draft, current, "settings")) {
    clearProviderSwitch(threadKey, cancel);
    return false;
  }
  return outcome.type === "send";
}

const isSwitchError = Schema.is(OrchestrationV2ProviderSwitchError);

function failureMessage(
  result: { readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"] },
  fallback: string,
) {
  const failure = squashAtomCommandFailure(result);
  if (isSwitchError(failure)) return providerSwitchRefusalMessage(failure);
  return failure instanceof Error && failure.message.length > 0 ? failure.message : fallback;
}

/**
 * Builds the send exactly as delivery would and asks the server what it would carry. Returns the
 * state to hold for the user's choice, or `send` when the send switches nothing and goes ahead.
 */
export async function previewProviderSwitchSend<E1, E2>(input: {
  readonly environmentId: EnvironmentId;
  readonly turn: StartThreadTurnInput;
  readonly planId: string;
  readonly draft: ComposerDraft;
  readonly afterSend: ProviderSwitchAfterSend;
  readonly prepareTurnCommand: (
    request: Request<StartThreadTurnInput>,
  ) => Promise<AtomCommandResult<OrchestrationV2MessageDispatchCommand, E1>>;
  readonly previewProviderSwitch: (
    request: Request<{ command: OrchestrationV2MessageDispatchCommand; planId: string }>,
  ) => Promise<AtomCommandResult<PreviewOutput, E2>>;
}): Promise<
  { readonly type: "send" } | { readonly type: "hold"; readonly consent: ProviderSwitchConsent }
> {
  const prepared = await input.prepareTurnCommand({
    environmentId: input.environmentId,
    input: input.turn,
  });
  if (prepared._tag === "Failure") {
    return {
      type: "hold",
      consent: blockedProviderSwitch(
        failureMessage(prepared, "Could not prepare the provider switch."),
      ),
    };
  }
  const previewed = await input.previewProviderSwitch({
    environmentId: input.environmentId,
    input: { command: prepared.value, planId: input.planId },
  });
  if (previewed._tag === "Failure") {
    return {
      type: "hold",
      consent: blockedProviderSwitch(
        failureMessage(previewed, "Could not preview the provider switch."),
      ),
    };
  }
  const result = previewed.value;
  switch (result.type) {
    case "no_switch":
      return { type: "send" };
    case "not_saved":
      return {
        type: "hold",
        consent: blockedProviderSwitch(
          "Another switch on this thread is still being sent. Send again once it lands.",
        ),
      };
    case "not_approvable":
      return {
        type: "hold",
        consent: {
          phase: "blocked",
          message: providerSwitchNotApprovableMessage(result.outcome),
          sizing: result.sizing,
          provisional: result.provisional,
        },
      };
    case "awaiting_consent":
      return {
        type: "hold",
        consent: {
          phase: "awaiting",
          environmentId: input.environmentId,
          command: prepared.value,
          preview: result.preview,
          revised: false,
          sending: false,
          draft: input.draft,
          afterSend: input.afterSend,
        },
      };
  }
}

/**
 * Sends the switch exactly as approved. A changed draft or a revised plan comes back for a fresh
 * choice instead of sending, and every refusal leaves the draft in place.
 */
export async function approveProviderSwitch<E>(input: {
  readonly consent: AwaitingProviderSwitch;
  readonly currentDraft: ComposerDraft;
  readonly revisedPlanId: string;
  readonly sendApproved: (
    request: Request<{
      command: OrchestrationV2MessageDispatchCommand;
      planId: string;
      revisedPlanId: string;
    }>,
  ) => Promise<AtomCommandResult<SendOutput, E>>;
  readonly cancel: (request: Request<{ threadId: ThreadId; planId: string }>) => Promise<unknown>;
}): Promise<
  | { readonly sent: true; readonly sequence: number }
  | { readonly sent: false; readonly next: ProviderSwitchConsent }
> {
  const { consent } = input;
  if (
    switchDraftChanged(
      consent.draft,
      input.currentDraft,
      consent.afterSend === "clear_draft" ? "all" : "settings",
    )
  ) {
    void input.cancel({
      environmentId: consent.environmentId,
      input: { threadId: consent.command.threadId, planId: consent.preview.planId },
    });
    return {
      sent: false,
      next: blockedProviderSwitch(
        "The message changed after the preview. Send again to preview it.",
      ),
    };
  }
  const result = await input.sendApproved({
    environmentId: consent.environmentId,
    input: {
      command: consent.command,
      planId: consent.preview.planId,
      revisedPlanId: input.revisedPlanId,
    },
  });
  if (result._tag === "Failure") {
    return {
      sent: false,
      next: blockedProviderSwitch(
        failureMessage(result, "The switch was not sent. Your message is still in the composer."),
      ),
    };
  }
  if (result.value.type === "revised") {
    return {
      sent: false,
      next: { ...consent, preview: result.value.preview, revised: true, sending: false },
    };
  }
  return { sent: true, sequence: result.value.sequence };
}

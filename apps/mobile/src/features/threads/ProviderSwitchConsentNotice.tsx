import { useAtomValue } from "@effect/atom-react";
import {
  describeProviderSwitchCoverage,
  describeProviderSwitchWindow,
  providerSwitchOmitsHistory,
} from "@weave/client-runtime/handoff";
import type {
  EnvironmentId,
  OrchestrationV2ProviderSwitchProvisional,
  OrchestrationV2ProviderSwitchSizing,
} from "@weave/contracts";
import type { ReactNode } from "react";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { beginThreadSubmission } from "../../state/thread-submission";
import { recordCommittedThreadRuntimeMode } from "../../state/thread-runtime-mode";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  clearComposerDraftContent,
  getComposerDraftSnapshot,
  releaseComposerDraftRuntimeMode,
  scheduleUnusedComposerAttachmentCleanup,
  setFreshSessionPending,
  setSideChatRefreshArmed,
  updateComposerDraftSettings,
} from "../../state/use-composer-drafts";
import {
  type AwaitingProviderSwitch,
  approveProviderSwitch,
  clearProviderSwitch,
  providerSwitchConsentAtom,
  switchDraftChanged,
} from "./provider-switch-consent";
import { ProviderSwitchSourceReview } from "./ProviderSwitchSourceReview";

function windowLine(
  sizing: OrchestrationV2ProviderSwitchSizing | undefined,
  provisional: ReadonlyArray<OrchestrationV2ProviderSwitchProvisional>,
): string | null {
  if (sizing === undefined) return null;
  const window = describeProviderSwitchWindow({ sizing, provisional });
  return [
    window.window,
    ...window.parts,
    ...(window.provisional ? ["estimate until the model starts"] : []),
  ].join(" · ");
}

/**
 * Settles the composer after the server accepted the switch. What the user changed while it was
 * sending stays: the sent message leaves only if it is still the one in the composer.
 */
function finishApprovedSend(
  threadKey: string,
  consent: AwaitingProviderSwitch,
  sequence: number,
): void {
  const { command } = consent;
  if (command.runtimeMode !== undefined) {
    recordCommittedThreadRuntimeMode(
      { environmentId: consent.environmentId, threadId: command.threadId },
      command.runtimeMode,
      sequence,
    );
    releaseComposerDraftRuntimeMode(threadKey, command.runtimeMode);
  }
  const current = getComposerDraftSnapshot(threadKey);
  if (!switchDraftChanged(consent.draft, current, "settings")) {
    updateComposerDraftSettings(threadKey, { contextCarry: undefined });
    if (command.freshContext === true) setFreshSessionPending(threadKey, false);
    if (command.refreshSideChatContext === true) setSideChatRefreshArmed(threadKey, false);
  }
  if (
    consent.afterSend !== "clear_draft" ||
    switchDraftChanged(consent.draft, current, "message")
  ) {
    return;
  }
  clearComposerDraftContent(threadKey, { deferAttachmentCleanup: true });
  scheduleUnusedComposerAttachmentCleanup(consent.draft.attachments);
}

function ConsentCard(props: { readonly children: ReactNode }) {
  return (
    <View className="px-4 pb-3">
      <View
        accessibilityRole="summary"
        className="gap-2 rounded-2xl border border-border bg-card p-4"
      >
        {props.children}
      </View>
    </View>
  );
}

/**
 * The choice a provider switch waits on: what the new model will see, what it leaves out, and
 * whether to send or stay on the current model. Declining, a refusal or a changed draft keep the
 * draft and its attachments.
 */
export function ProviderSwitchConsentNotice(props: {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string;
  readonly threadBusy: boolean;
  /** Sends the composer again, which previews the switch once the thread is idle. */
  readonly onReview: () => void;
}) {
  const consentAtom = providerSwitchConsentAtom(props.threadKey);
  const consent = useAtomValue(consentAtom);
  const canSend = useAtomValue(
    threadEnvironment.sendApprovedProviderSwitch.permissionAtom(props.environmentId),
  );
  const sendApproved = useAtomCommand(threadEnvironment.sendApprovedProviderSwitch, {
    reportFailure: false,
  });
  const cancel = useAtomCommand(threadEnvironment.cancelProviderSwitch, { reportFailure: false });
  const resumeQueue = useAtomCommand(threadEnvironment.resumeThreadQueue, "resume thread queue");
  if (consent === null) return null;

  const dismiss = () => clearProviderSwitch(props.threadKey, cancel);
  // Stays on the thread's model: the pick and its history choice go, the message stays.
  const stay = () => {
    clearProviderSwitch(props.threadKey, cancel);
    updateComposerDraftSettings(props.threadKey, {
      modelSelection: undefined,
      contextCarry: undefined,
    });
  };
  const stayButton = (
    <Button
      label="Stay on current model"
      accessibilityHint="Keeps your message and drops the model change"
      size="compact"
      disabled={consent.phase === "awaiting" && consent.sending}
      onPress={stay}
    />
  );

  if (consent.phase === "after_active_turn") {
    return (
      <ConsentCard>
        <AppText textRole="footnote" className="text-foreground">
          This message switches models, so it waits here until the current turn ends. Then review
          what the new model will receive.
        </AppText>
        <View className="flex-row flex-wrap gap-2 pt-1">
          <Button
            label="Review switch"
            tone="primary"
            size="compact"
            disabled={props.threadBusy}
            accessibilityHint="Previews what the new model will receive"
            onPress={props.onReview}
          />
          {stayButton}
        </View>
      </ConsentCard>
    );
  }

  if (consent.phase === "blocked") {
    const sizing = windowLine(consent.sizing, consent.provisional);
    return (
      <ConsentCard>
        <AppText selectable textRole="footnote" className="text-warning-foreground">
          {consent.message}
        </AppText>
        {sizing === null ? null : (
          <AppText selectable textRole="footnote" className="text-foreground-muted">
            {sizing}
          </AppText>
        )}
        <View className="flex-row flex-wrap gap-2 pt-1">
          {stayButton}
          <Button label="Dismiss" size="compact" onPress={dismiss} />
        </View>
      </ConsentCard>
    );
  }

  const approve = async () => {
    const release = beginThreadSubmission(props.threadKey, { kind: "send" });
    if (release === null) return;
    try {
      appAtomRegistry.set(consentAtom, { ...consent, sending: true });
      const outcome = await approveProviderSwitch({
        consent,
        currentDraft: getComposerDraftSnapshot(props.threadKey),
        revisedPlanId: uuidv4(),
        sendApproved,
        cancel,
      });
      if (!outcome.sent) {
        appAtomRegistry.set(consentAtom, outcome.next);
        return;
      }
      appAtomRegistry.set(consentAtom, null);
      finishApprovedSend(props.threadKey, consent, outcome.sequence);
      if (consent.afterSend === "resume_queue") {
        void resumeQueue({
          environmentId: consent.environmentId,
          input: { threadId: consent.command.threadId },
        });
      }
    } finally {
      release();
    }
  };

  const omits = providerSwitchOmitsHistory(consent.preview);
  const sizing = windowLine(consent.sizing, consent.provisional);
  const sendsDraft = consent.afterSend === "clear_draft";
  return (
    <ConsentCard>
      {consent.revised ? (
        <AppText textRole="footnote" className="text-warning-foreground">
          Delivery would carry different history than you approved. Review the revised coverage.
        </AppText>
      ) : null}
      <AppText
        selectable
        textRole="footnote"
        className={omits ? "text-warning-foreground" : "text-foreground"}
      >
        {describeProviderSwitchCoverage(consent.preview).join(" · ")}
        {consent.preview.inlineLimitApplied ? " · limited by the prompt size" : null}
      </AppText>
      {sizing === null ? null : (
        <AppText selectable textRole="footnote" className="text-foreground-muted">
          {sizing}
        </AppText>
      )}
      <ProviderSwitchSourceReview
        key={consent.preview.planId}
        environmentId={consent.environmentId}
        threadId={consent.command.threadId}
        preview={consent.preview}
      />
      {omits ? (
        <AppText textRole="footnote" className="text-foreground-muted">
          To carry messages first or other history, change it under Context handoff pending, then
          try again.
        </AppText>
      ) : null}
      <View className="flex-row flex-wrap gap-2 pt-1">
        <Button
          label={
            omits
              ? sendsDraft
                ? "Send with this history"
                : "Continue with this history"
              : sendsDraft
                ? "Send"
                : "Continue"
          }
          tone="primary"
          size="compact"
          loading={consent.sending}
          disabled={!canSend}
          onPress={() => void approve()}
        />
        {stayButton}
        <Button
          label="Cancel"
          accessibilityHint="Keeps your message and the model pick without sending"
          size="compact"
          disabled={consent.sending}
          onPress={dismiss}
        />
      </View>
    </ConsentCard>
  );
}

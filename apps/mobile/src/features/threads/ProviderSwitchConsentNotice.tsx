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
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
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
  providerSwitchConsentAtom,
} from "./provider-switch-consent";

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

/** The sent message and its history choice leave the composer, as a queued send's would. */
function finishApprovedSend(threadKey: string, consent: AwaitingProviderSwitch): void {
  updateComposerDraftSettings(threadKey, { contextCarry: undefined });
  if (consent.draft === null) return;
  clearComposerDraftContent(threadKey, { deferAttachmentCleanup: true });
  scheduleUnusedComposerAttachmentCleanup(consent.draft.attachments);
  if (consent.command.freshContext === true) setFreshSessionPending(threadKey, false);
  if (consent.command.refreshSideChatContext === true) setSideChatRefreshArmed(threadKey, false);
  if (consent.command.runtimeMode !== undefined) {
    releaseComposerDraftRuntimeMode(threadKey, consent.command.runtimeMode);
  }
}

/**
 * The choice a provider switch waits on: what the new model will see, what it leaves out, and
 * whether to send. Declining, a refusal or a changed draft keep the draft and its attachments.
 */
export function ProviderSwitchConsentNotice(props: {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string;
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

  const dismiss = () => {
    if (consent.phase === "awaiting") {
      void cancel({
        environmentId: consent.environmentId,
        input: { threadId: consent.command.threadId, planId: consent.preview.planId },
      });
    }
    appAtomRegistry.set(consentAtom, null);
  };

  if (consent.phase === "blocked") {
    const sizing = windowLine(consent.sizing, consent.provisional);
    return (
      <View className="gap-2 px-4 pb-3">
        <Notice
          message={consent.message}
          icon="exclamationmark.circle"
          iconTone="danger"
          floating
          onDismiss={dismiss}
          dismissLabel="Dismiss"
        />
        {sizing === null ? null : (
          <AppText textRole="footnote" className="px-1 text-foreground-muted">
            {sizing}
          </AppText>
        )}
      </View>
    );
  }

  const approve = async () => {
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
    finishApprovedSend(props.threadKey, consent);
    if (consent.afterSend === "resume_queue") {
      void resumeQueue({
        environmentId: consent.environmentId,
        input: { threadId: consent.command.threadId },
      });
    }
  };

  const omits = providerSwitchOmitsHistory(consent.preview);
  const sizing = windowLine(consent.sizing, consent.provisional);
  return (
    <View className="px-4 pb-3">
      <View
        accessibilityRole="summary"
        className="gap-2 rounded-2xl border border-border bg-card p-4"
      >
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
        {omits ? (
          <AppText textRole="footnote" className="text-foreground-muted">
            Or pick other history under Context handoff pending, then try again.
          </AppText>
        ) : null}
        <View className="flex-row flex-wrap gap-2 pt-1">
          <Button
            label={
              consent.afterSend === "clear_draft"
                ? omits
                  ? "Send with this history"
                  : "Send"
                : omits
                  ? "Continue with this history"
                  : "Continue"
            }
            tone="primary"
            size="compact"
            loading={consent.sending}
            disabled={!canSend}
            onPress={() => void approve()}
          />
          <Button
            label="Cancel"
            accessibilityHint="Keeps your message and stays on the current model"
            size="compact"
            disabled={consent.sending}
            onPress={dismiss}
          />
        </View>
      </View>
    </View>
  );
}

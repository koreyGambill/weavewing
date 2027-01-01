import { useAtomValue } from "@effect/atom-react";
import {
  describeProviderSwitchCoverage,
  describeProviderSwitchHistorySize,
  providerSwitchOmitsHistory,
} from "@weave/client-runtime/handoff";
import { resolveProviderInstanceDisplayName } from "@weave/client-runtime/state/provider-instance-display";
import type { EnvironmentId, ServerProvider } from "@weave/contracts";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatModelSlugName } from "@weave/shared/model";
import { Sheet } from "../../components/ui/Sheet";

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
  switchWindowLine,
  providerSwitchConsentAtom,
  switchDraftChanged,
} from "./provider-switch-consent";
import { ProviderSwitchSourceReview } from "./ProviderSwitchSourceReview";

function SwitchDetails({ children }: { readonly children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <View className="gap-1">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        className="min-h-[44px] justify-center"
      >
        <AppText textRole="footnote" className="font-weave-medium text-primary-text">
          {expanded ? "▾ Details" : "▸ Details"}
        </AppText>
      </Pressable>
      {expanded ? children : null}
    </View>
  );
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
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly threadKey: string;
  readonly threadBusy: boolean;
  /** Sends the composer again, which previews the switch once the thread is idle. */
  readonly onReview: () => void;
}) {
  const insets = useSafeAreaInsets();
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
    const sizing = switchWindowLine(consent);
    return (
      <ConsentCard>
        <AppText selectable textRole="footnote" className="text-warning-foreground">
          {consent.message}
        </AppText>
        {sizing === null ? null : (
          <SwitchDetails>
            <AppText selectable textRole="footnote" className="text-foreground-muted">
              {sizing}
            </AppText>
          </SwitchDetails>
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
    const send = async () => {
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
    };
    await send().finally(release);
  };

  const omits = providerSwitchOmitsHistory(consent.preview);
  const sizing = switchWindowLine(consent);
  const sendsDraft = consent.afterSend === "clear_draft";
  const selection = consent.command.modelSelection;
  const provider = props.providers.find((entry) => entry.instanceId === selection?.instanceId);
  const target = provider?.models.find((model) => model.slug === selection?.model);
  return (
    <Sheet
      title="Review switch"
      fullHeight
      dismissDisabled={consent.sending}
      onClose={() => {
        if (appAtomRegistry.get(consentAtom) === consent) dismiss();
      }}
    >
      <ScrollView
        key={consent.preview.planId}
        nestedScrollEnabled
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-3 px-5 py-4"
      >
        {selection ? (
          <View className="gap-1">
            <AppText textRole="footnote" className="text-foreground-muted">
              {provider ? resolveProviderInstanceDisplayName(provider) : selection.instanceId}
            </AppText>
            <AppText className="font-weave-bold text-xl">
              Switch to {target?.name ?? formatModelSlugName(selection.model)}
            </AppText>
          </View>
        ) : null}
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
          {describeProviderSwitchCoverage(consent.preview).join(" ")}
        </AppText>
        <SwitchDetails>
          <AppText selectable textRole="footnote" className="text-foreground-muted">
            {describeProviderSwitchHistorySize(consent.preview)}
            {consent.preview.inlineLimitApplied ? " · limited by the prompt size" : null}
          </AppText>
          {sizing === null ? null : (
            <AppText selectable textRole="footnote" className="text-foreground-muted">
              {sizing}
            </AppText>
          )}
          <ProviderSwitchSourceReview
            environmentId={consent.environmentId}
            threadId={consent.command.threadId}
            preview={consent.preview}
            showCoverage={omits}
          />
        </SwitchDetails>
        {omits ? (
          <AppText textRole="footnote" className="text-foreground-muted">
            To change the history, close this and choose what to carry under Context handoff
            pending.
          </AppText>
        ) : null}
      </ScrollView>
      <View
        className="gap-2 border-t border-border px-4 pt-3"
        style={{ paddingBottom: Math.max(12, insets.bottom) }}
      >
        <Button
          label={
            consent.sending
              ? "Sending handoff…"
              : omits
                ? sendsDraft
                  ? "Send with this history"
                  : "Continue with this history"
                : sendsDraft
                  ? "Send"
                  : "Continue"
          }
          tone="primary"
          fullWidth
          loading={consent.sending}
          disabled={!canSend}
          onPress={() => void approve()}
        />
        <View className="flex-row flex-wrap justify-center gap-2">
          {stayButton}
          <Button
            label={sendsDraft ? "Don't send yet" : "Don't continue yet"}
            accessibilityHint="Keeps your message and the model pick without sending"
            size="compact"
            disabled={consent.sending}
            onPress={dismiss}
          />
        </View>
      </View>
    </Sheet>
  );
}

import { useAtomValue } from "@effect/atom-react";
import {
  describeProviderSwitchCoverage,
  describeProviderSwitchHistorySize,
  describeProviderSwitchWindow,
  providerSwitchOmitsHistory,
  providerSwitchRefusalMessage,
} from "@weave/client-runtime/handoff";
import { squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import {
  type EnvironmentId,
  OrchestrationV2ProviderSwitchError,
  type OrchestrationV2ProviderSwitchProvisional,
  type OrchestrationV2ProviderSwitchSizing,
  type ThreadId,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { useEffect } from "react";

import { clearSentTrackedAnswer, useComposerDraftStore } from "../../composerDraftStore";
import { releaseDraftAttachments } from "../../lib/attachmentUploadQueue";
import { randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { releaseRuntimeModeChange } from "./ComposerRuntimeModeChange";
import { draftSendState } from "./chatViewSend";
import { ProviderSwitchSources } from "./ProviderSwitchSources";
import {
  type AwaitingProviderSwitch,
  consentNoLongerMatches,
  type ProviderSwitchCurrent,
  providerSwitchConsentAtom,
  switchDraftChanged,
} from "./providerSwitchConsent";
import { consumeSideChatRefresh } from "./sideChatContextRefresh";

const isSwitchError = Schema.is(OrchestrationV2ProviderSwitchError);

/** Drops a held preview and its server reservation; without the grant the next preview replaces it. */
function releaseHeldSwitch(input: {
  readonly held: AwaitingProviderSwitch;
  readonly canCancel: boolean;
  readonly cancel: (value: {
    readonly environmentId: EnvironmentId;
    readonly input: {
      readonly threadId: AwaitingProviderSwitch["command"]["threadId"];
      readonly planId: string;
    };
  }) => Promise<unknown>;
  readonly environmentId: EnvironmentId;
  readonly consentAtom: ReturnType<typeof providerSwitchConsentAtom>;
}) {
  if (input.canCancel) {
    void input.cancel({
      environmentId: input.environmentId,
      input: { threadId: input.held.command.threadId, planId: input.held.preview.planId },
    });
  }
  appAtomRegistry.set(input.consentAtom, null);
}

function WindowLine(props: {
  readonly sizing: OrchestrationV2ProviderSwitchSizing | undefined;
  readonly provisional: ReadonlyArray<OrchestrationV2ProviderSwitchProvisional>;
  readonly showHistoryBudget?: boolean;
}) {
  if (props.sizing === undefined) return null;
  const window = describeProviderSwitchWindow({
    sizing: props.sizing,
    provisional: props.provisional,
    showHistoryBudget: props.showHistoryBudget ?? true,
  });
  return (
    <p className="text-muted-foreground">
      {window.window} · {window.parts.join(" · ")}
      {window.provisional ? " · estimate until the model starts" : null}
    </p>
  );
}

/**
 * The choice a provider switch waits on: what the new model will see, what it leaves out, and
 * whether to send. Declining, a refusal or a changed draft keep the draft and its attachments,
 * and a preview that no longer matches the composer is cancelled rather than sent.
 */
export function ProviderSwitchConsentPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly routeThreadKey: string;
  readonly current: ProviderSwitchCurrent;
  readonly onQueueError: (threadId: ThreadId, message: string) => void;
  /** Returns the composer to the model the thread is on, so the next send does not switch. */
  readonly onStay?: (() => void) | undefined;
  /** Runs once an approved send is accepted, as an ordinary send clears its error. */
  readonly onSent?:
    | ((sent: AwaitingProviderSwitch, outcome: { readonly draftCleared: boolean }) => void)
    | undefined;
}) {
  const consentAtom = providerSwitchConsentAtom(props.routeThreadKey);
  const consent = useAtomValue(consentAtom);
  const draft = useComposerDraftStore((store) =>
    consent?.phase === "awaiting" ? store.getComposerDraft(consent.draftTarget) : null,
  );
  const canSend = useAtomValue(
    threadEnvironment.sendApprovedProviderSwitch.permissionAtom(props.environmentId),
  );
  const canCancel = useAtomValue(
    threadEnvironment.cancelProviderSwitch.permissionAtom(props.environmentId),
  );
  const resumeQueue = useOrchestrationCommand(threadEnvironment.resumeThreadQueue, {
    reportFailure: false,
  });
  const sendApproved = useAtomCommand(threadEnvironment.sendApprovedProviderSwitch, {
    reportFailure: false,
  });
  const cancel = useAtomCommand(threadEnvironment.cancelProviderSwitch, { reportFailure: false });

  const release = (held: AwaitingProviderSwitch) =>
    releaseHeldSwitch({ held, canCancel, cancel, environmentId: props.environmentId, consentAtom });
  // A notice about a switch is moot once no switch is pending; a preview, once it no longer
  // describes what the composer would send.
  const stale =
    consent?.phase === "blocked"
      ? !props.current.switchPending
      : consent?.phase === "awaiting" &&
        !consent.sending &&
        consentNoLongerMatches(consent, props.current, draft);
  const { environmentId } = props;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- releases the server's reservation for a preview the composer no longer matches
  useEffect(() => {
    if (!stale) return;
    const held = appAtomRegistry.get(consentAtom);
    if (held?.phase === "awaiting") {
      releaseHeldSwitch({ held, canCancel, cancel, environmentId, consentAtom });
    } else if (held?.phase === "blocked") {
      appAtomRegistry.set(consentAtom, null);
    }
  }, [stale, consentAtom, canCancel, cancel, environmentId]);

  if (consent === null || stale) return null;

  const stay = props.onStay;
  const dismiss = () => {
    if (consent.phase === "awaiting") release(consent);
    else appAtomRegistry.set(consentAtom, null);
  };
  const cancelAndStay =
    stay === undefined ? null : (
      <Button
        size="xs"
        variant="outline"
        disabled={consent.phase === "awaiting" && consent.sending}
        onClick={() => {
          dismiss();
          stay();
        }}
      >
        Stay on current model
      </Button>
    );

  if (consent.phase === "blocked") {
    return (
      <div className="flex max-w-xl flex-col gap-1.5 text-left text-xs" role="status">
        <p className="text-foreground">{consent.message}</p>
        {consent.sizing === undefined ? null : (
          <details>
            <summary className="cursor-pointer">Details</summary>
            <WindowLine sizing={consent.sizing} provisional={consent.provisional} />
          </details>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          {cancelAndStay}
          <Button size="xs" variant="outline" onClick={dismiss}>
            Dismiss
          </Button>
        </div>
      </div>
    );
  }

  const approve = async () => {
    const store = useComposerDraftStore.getState();
    const sendLock = draftSendState(props.routeThreadKey).sendInFlight;
    const live = appAtomRegistry.get(consentAtom);
    // One send per thread at a time: the composer, Resume and this approval share the lock.
    if (sendLock.current || live?.phase !== "awaiting" || live.sending) return;
    if (consentNoLongerMatches(live, props.current, store.getComposerDraft(live.draftTarget)))
      return release(live);
    sendLock.current = true;
    appAtomRegistry.set(consentAtom, { ...live, sending: true });
    await sendHeld(live, store).finally(() => {
      sendLock.current = false;
    });
  };

  const sendHeld = async (
    held: AwaitingProviderSwitch,
    store: ReturnType<typeof useComposerDraftStore.getState>,
  ) => {
    const result = await sendApproved({
      environmentId: props.environmentId,
      input: {
        command: held.command,
        planId: held.preview.planId,
        revisedPlanId: randomUUID(),
      },
    });
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      appAtomRegistry.set(consentAtom, {
        phase: "blocked",
        message: isSwitchError(failure)
          ? providerSwitchRefusalMessage(failure)
          : failure instanceof Error
            ? failure.message
            : "The switch was not sent. Your message is still in the composer.",
        sizing: undefined,
        provisional: [],
      });
      return;
    }
    if (result.value.type === "revised") {
      const { preview } = result.value;
      appAtomRegistry.set(consentAtom, {
        ...held,
        preview,
        sizing: preview.sizing,
        provisional: preview.provisional ?? [],
        revised: true,
        sending: false,
      });
      return;
    }
    appAtomRegistry.set(consentAtom, null);
    // Judge the draft before the cleanup below changes it: anything typed meanwhile stays.
    const now = store.getComposerDraft(held.draftTarget);
    const draftUnchanged = held.kind === "send" && !switchDraftChanged(held.draft, now);
    const carryUnchanged =
      JSON.stringify(now?.contextCarry) === JSON.stringify(held.draft?.contextCarry);
    const { sent } = held;
    if (sent.runtimeModeChange !== undefined) {
      releaseRuntimeModeChange(held.draftTarget, sent.runtimeModeChange, result.value.sequence);
    }
    if (sent.answerDraft !== undefined) clearSentTrackedAnswer(held.draftTarget, sent.answerDraft);
    if (sent.refreshArm !== undefined)
      consumeSideChatRefresh(props.routeThreadKey, sent.refreshArm);
    if (draftUnchanged) {
      if (now !== null) releaseDraftAttachments([...now.images, ...now.files]);
      store.clearComposerContent(held.draftTarget, { retainTrackedAnswer: true });
    }
    // The send spent the history choice it carried, unless the user picked another meanwhile.
    if (held.kind !== "send" || carryUnchanged) store.setContextCarry(held.draftTarget, null);
    props.onSent?.(held, { draftCleared: draftUnchanged });
    if (sent.resumeQueue === true) {
      const released = await resumeQueue({
        environmentId: props.environmentId,
        input: { threadId: held.command.threadId },
      });
      if (released._tag === "Failure") {
        props.onQueueError(
          held.command.threadId,
          "The run resumed, but its held messages stayed queued. Resume them again.",
        );
      }
    }
  };

  const omits = providerSwitchOmitsHistory(consent.preview);
  return (
    <div className="flex max-w-xl flex-col gap-1.5 text-left text-xs" role="group">
      {consent.revised ? (
        <p className="text-warning-foreground">
          Delivery would carry different history than you approved. Review the revised coverage.
        </p>
      ) : null}
      <p className={omits ? "text-warning-foreground" : "text-foreground"}>
        {describeProviderSwitchCoverage(consent.preview).join(" ")}
      </p>

      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="xs" disabled={!canSend || consent.sending} onClick={() => void approve()}>
          {consent.sending ? "Sending handoff…" : omits ? "Send with this history" : "Send"}
        </Button>
        {cancelAndStay}
        <Button size="xs" variant="outline" disabled={consent.sending} onClick={dismiss}>
          Don't send yet
        </Button>
        {omits ? (
          <span className="text-muted-foreground">
            {consent.preview.carry.mode === "messages" || consent.preview.carry.fellBack === true
              ? "Or choose other history above and send again."
              : "To keep more of the conversation, choose Messages first above and send again."}
          </span>
        ) : null}
      </div>
      <details key={`switch-details-${consent.preview.planId}`}>
        <summary className="cursor-pointer">Details</summary>
        <p className="text-muted-foreground">
          {describeProviderSwitchHistorySize(consent.preview)}
          {consent.preview.inlineLimitApplied ? " · limited by the prompt size" : null}
        </p>
        <WindowLine
          sizing={consent.sizing}
          provisional={consent.provisional}
          showHistoryBudget={false}
        />
      </details>
      <ProviderSwitchSources
        key={consent.preview.planId}
        environmentId={props.environmentId}
        threadId={consent.command.threadId}
        preview={consent.preview}
      />
    </div>
  );
}

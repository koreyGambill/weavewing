import { useAtomValue } from "@effect/atom-react";
import {
  describeProviderSwitchCoverage,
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
} from "@weave/contracts";
import * as Schema from "effect/Schema";

import { useComposerDraftStore } from "../../composerDraftStore";
import { releaseDraftAttachments } from "../../lib/attachmentUploadQueue";
import { randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { providerSwitchConsentAtom, switchDraftChanged } from "./providerSwitchConsent";

const isSwitchError = Schema.is(OrchestrationV2ProviderSwitchError);

function WindowLine(props: {
  readonly sizing: OrchestrationV2ProviderSwitchSizing | undefined;
  readonly provisional: ReadonlyArray<OrchestrationV2ProviderSwitchProvisional>;
}) {
  if (props.sizing === undefined) return null;
  const window = describeProviderSwitchWindow({
    sizing: props.sizing,
    provisional: props.provisional,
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
 * whether to send. Declining, a refusal or a changed draft keep the draft and its attachments.
 */
export function ProviderSwitchConsentPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly routeThreadKey: string;
}) {
  const consentAtom = providerSwitchConsentAtom(props.routeThreadKey);
  const consent = useAtomValue(consentAtom);
  const canSend = useAtomValue(
    threadEnvironment.sendApprovedProviderSwitch.permissionAtom(props.environmentId),
  );
  const sendApproved = useAtomCommand(threadEnvironment.sendApprovedProviderSwitch, {
    reportFailure: false,
  });
  const cancel = useAtomCommand(threadEnvironment.cancelProviderSwitch, { reportFailure: false });
  if (consent === null) return null;

  const dismiss = () => {
    if (consent.phase === "awaiting") {
      void cancel({
        environmentId: props.environmentId,
        input: { threadId: consent.command.threadId, planId: consent.preview.planId },
      });
    }
    appAtomRegistry.set(consentAtom, null);
  };

  if (consent.phase === "blocked") {
    return (
      <div className="flex max-w-xl flex-col gap-1.5 text-left text-xs" role="status">
        <p className="text-foreground">{consent.message}</p>
        <WindowLine sizing={consent.sizing} provisional={consent.provisional} />
        <div>
          <Button size="xs" variant="outline" onClick={dismiss}>
            Dismiss
          </Button>
        </div>
      </div>
    );
  }

  const approve = async () => {
    const store = useComposerDraftStore.getState();
    const draft = store.getComposerDraft(consent.draftTarget);
    if (switchDraftChanged(consent.draft, draft)) {
      appAtomRegistry.set(consentAtom, {
        phase: "blocked",
        message: "The message changed after the preview. Send again to preview it.",
        sizing: undefined,
        provisional: [],
      });
      return;
    }
    appAtomRegistry.set(consentAtom, { ...consent, sending: true });
    const result = await sendApproved({
      environmentId: props.environmentId,
      input: {
        command: consent.command,
        planId: consent.preview.planId,
        revisedPlanId: randomUUID(),
      },
    });
    if (result._tag === "Success") {
      if (result.value.type === "revised") {
        appAtomRegistry.set(consentAtom, {
          ...consent,
          preview: result.value.preview,
          revised: true,
          sending: false,
        });
        return;
      }
      appAtomRegistry.set(consentAtom, null);
      if (draft !== null) releaseDraftAttachments([...draft.images, ...draft.files]);
      store.clearComposerContent(consent.draftTarget, { retainTrackedAnswer: true });
      store.setContextCarry(consent.draftTarget, null);
      return;
    }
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
        {describeProviderSwitchCoverage(consent.preview).join(" · ")}
        {consent.preview.inlineLimitApplied ? " · limited by the prompt size" : null}
      </p>
      <WindowLine sizing={consent.sizing} provisional={consent.provisional} />
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="xs" disabled={!canSend || consent.sending} onClick={() => void approve()}>
          {omits ? "Send with this history" : "Send"}
        </Button>
        <Button size="xs" variant="outline" disabled={consent.sending} onClick={dismiss}>
          Cancel
        </Button>
        {omits ? (
          <span className="text-muted-foreground">
            Or choose other history above and send again.
          </span>
        ) : null}
      </div>
    </div>
  );
}

import { providerSwitchNotApprovableMessage } from "@weave/client-runtime/handoff";
import type { StartThreadTurnInput } from "@weave/client-runtime/operations";
import type { AtomCommandResult } from "@weave/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OrchestrationV2MessageDispatchCommand,
  OrchestrationV2RpcSchemas,
} from "@weave/contracts";

import type { ComposerThreadTarget } from "../../composerDraftStore";
import { randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  consentFromPreview,
  type ProviderSwitchCurrent,
  type ProviderSwitchSendKind,
  type ProviderSwitchSentState,
  providerSwitchConsentAtom,
  SWITCH_WAITS_FOR_RUN_MESSAGE,
} from "./providerSwitchConsent";

type PreviewOutput = (typeof OrchestrationV2RpcSchemas)["previewProviderSwitch"]["output"]["Type"];

/**
 * Previews a resume or standalone command that would switch providers and, unless the server
 * finds no switch, holds it for the user's choice in the thread's consent panel. `send` means the
 * caller sends as before; `held` means nothing was sent; a failure is returned as it came.
 */
export async function holdSwitchForReview(input: {
  readonly plan: "preview" | "hold";
  readonly environmentId: EnvironmentId;
  readonly routeThreadKey: string;
  readonly kind: Exclude<ProviderSwitchSendKind, "send">;
  readonly turn: StartThreadTurnInput;
  readonly draftTarget: ComposerThreadTarget;
  readonly baseline: ProviderSwitchCurrent;
  readonly sent: ProviderSwitchSentState;
  /** Read after the preview, so a `no_switch` reflects the thread as it now stands. */
  readonly holdNoSwitch: () => boolean;
  readonly prepareTurnCommand: (value: {
    readonly environmentId: EnvironmentId;
    readonly input: StartThreadTurnInput;
  }) => Promise<AtomCommandResult<OrchestrationV2MessageDispatchCommand, unknown>>;
  readonly previewProviderSwitch: (value: {
    readonly environmentId: EnvironmentId;
    readonly input: {
      readonly command: OrchestrationV2MessageDispatchCommand;
      readonly planId: string;
    };
  }) => Promise<AtomCommandResult<PreviewOutput, unknown>>;
}): Promise<"send" | "held" | AtomCommandResult<unknown, unknown>> {
  const consentAtom = providerSwitchConsentAtom(input.routeThreadKey);
  if (input.plan === "hold") {
    appAtomRegistry.set(consentAtom, {
      phase: "blocked",
      message: SWITCH_WAITS_FOR_RUN_MESSAGE,
      sizing: undefined,
      provisional: [],
    });
    return "held";
  }
  const prepared = await input.prepareTurnCommand({
    environmentId: input.environmentId,
    input: input.turn,
  });
  if (prepared._tag === "Failure") return prepared;
  const previewed = await input.previewProviderSwitch({
    environmentId: input.environmentId,
    input: { command: prepared.value, planId: randomUUID() },
  });
  if (previewed._tag === "Failure") return previewed;
  const consent = consentFromPreview(previewed.value, {
    command: prepared.value,
    kind: input.kind,
    draftTarget: input.draftTarget,
    draft: null,
    baseline: input.baseline,
    sent: input.sent,
    holdNoSwitch: previewed.value.type === "no_switch" && input.holdNoSwitch(),
    notApprovableMessage: providerSwitchNotApprovableMessage,
  });
  if (consent === null) return "send";
  appAtomRegistry.set(consentAtom, consent);
  return "held";
}

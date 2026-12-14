import type {
  OrchestrationV2MessageDispatchCommand,
  OrchestrationV2ProviderSwitchPreview,
  OrchestrationV2ProviderSwitchProvisional,
  OrchestrationV2ProviderSwitchSizing,
  OrchestrationV2RpcSchemas,
} from "@weave/contracts";
import { Atom } from "effect/reactivity";

import type { ComposerThreadDraftState, ComposerThreadTarget } from "../../composerDraftStore";
import { composerDraftContentChanged } from "./composerSend.logic";

type PreviewResult = (typeof OrchestrationV2RpcSchemas)["previewProviderSwitch"]["output"]["Type"];

/**
 * A provider switch held for the user's choice. It lives only in memory: after a reload the draft
 * stays in the composer and sending previews again, so nothing is sent without a fresh choice.
 */
export type ProviderSwitchConsent =
  | {
      readonly phase: "awaiting";
      readonly command: OrchestrationV2MessageDispatchCommand;
      readonly preview: OrchestrationV2ProviderSwitchPreview;
      /** Sizing from the first preview, kept when a revision re-plans only coverage. */
      readonly sizing: OrchestrationV2ProviderSwitchSizing | undefined;
      readonly provisional: ReadonlyArray<OrchestrationV2ProviderSwitchProvisional>;
      /** Set when sending found the history had changed and saved this revision instead. */
      readonly revised: boolean;
      readonly sending: boolean;
      readonly draftTarget: ComposerThreadTarget;
      readonly draft: ComposerThreadDraftState | null;
    }
  | {
      readonly phase: "blocked";
      readonly message: string;
      readonly sizing: OrchestrationV2ProviderSwitchSizing | undefined;
      readonly provisional: ReadonlyArray<OrchestrationV2ProviderSwitchProvisional>;
    };

export const providerSwitchConsentAtom = Atom.family((_routeThreadKey: string) =>
  Atom.make<ProviderSwitchConsent | null>(null).pipe(Atom.keepAlive),
);

/** Whether the draft differs from the one previewed, including its history choice. */
export function switchDraftChanged(
  before: ComposerThreadDraftState | null,
  after: ComposerThreadDraftState | null,
): boolean {
  return composerDraftContentChanged(before, after) || before?.contextCarry !== after?.contextCarry;
}

/**
 * Whether a send must be previewed first: the server takes approved switches and the send would
 * start a run on another provider now. The server decides for certain; a preview of a send that
 * switches nothing comes back `no_switch` and the send goes ahead unchanged.
 */
export function sendNeedsSwitchPreview(input: {
  readonly serverPreviewsSwitches: boolean;
  readonly isServerThread: boolean;
  readonly startsWorktree: boolean;
  readonly multipleModels: boolean;
  readonly queuesBehindActiveRun: boolean;
  readonly dispatchMode: string;
  readonly lastRunProviderInstanceId: string | undefined;
  readonly selectedProviderInstanceId: string;
}): boolean {
  return (
    input.serverPreviewsSwitches &&
    input.isServerThread &&
    !input.startsWorktree &&
    !input.multipleModels &&
    !input.queuesBehindActiveRun &&
    (input.dispatchMode === "auto" || input.dispatchMode === "start") &&
    input.lastRunProviderInstanceId !== undefined &&
    input.lastRunProviderInstanceId !== input.selectedProviderInstanceId
  );
}

/** The held state a preview leads to, or null when the send should go ahead now. */
export function consentFromPreview(
  result: PreviewResult,
  held: {
    readonly command: OrchestrationV2MessageDispatchCommand;
    readonly draftTarget: ComposerThreadTarget;
    readonly draft: ComposerThreadDraftState | null;
    readonly notApprovableMessage: (
      outcome: Extract<PreviewResult, { type: "not_approvable" }>["outcome"],
    ) => string;
  },
): ProviderSwitchConsent | null {
  switch (result.type) {
    case "no_switch":
      return null;
    case "not_saved":
      return {
        phase: "blocked",
        message: "Another switch on this thread is still being sent. Send again once it lands.",
        sizing: undefined,
        provisional: [],
      };
    case "not_approvable":
      return {
        phase: "blocked",
        message: held.notApprovableMessage(result.outcome),
        sizing: result.sizing,
        provisional: result.provisional,
      };
    case "awaiting_consent":
      return {
        phase: "awaiting",
        command: held.command,
        preview: result.preview,
        sizing: result.preview.sizing,
        provisional: result.preview.provisional ?? [],
        revised: false,
        sending: false,
        draftTarget: held.draftTarget,
        draft: held.draft,
      };
  }
}

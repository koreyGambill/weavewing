import type {
  ModelSelection,
  OrchestrationV2ContextCarry,
  OrchestrationV2MessageDispatchCommand,
  OrchestrationV2ProviderSwitchPreview,
  OrchestrationV2ProviderSwitchProvisional,
  OrchestrationV2ProviderSwitchSizing,
  OrchestrationV2RpcSchemas,
  ProviderThreadId,
  RuntimeMode,
} from "@weave/contracts";
import { hasUndeliveredSwitchHandoff } from "@weave/client-runtime/handoff";
import { modelSelectionsEqual } from "@weave/shared/model";
import { Atom } from "effect/reactivity";

import type {
  ComposerThreadDraftState,
  ComposerThreadTarget,
  TrackedAnswerDraft,
} from "../../composerDraftStore";
import { composerDraftContentChanged } from "./composerSend.logic";

type PreviewResult = (typeof OrchestrationV2RpcSchemas)["previewProviderSwitch"]["output"]["Type"];

/** What an ordinary send releases once accepted, kept so an approved send releases the same. */
export interface ProviderSwitchSentState {
  readonly runtimeModeChange?: RuntimeMode;
  readonly answerDraft?: TrackedAnswerDraft;
  readonly refreshArm?: symbol;
  /** A resumed run's held queue, released only once the resume is accepted. */
  readonly resumeQueue?: boolean;
}

/**
 * What the held switch sends: the composer's message, a manual resume of an interrupted run, or
 * a standalone command such as `/compact`. Only `send` came from the draft.
 */
export type ProviderSwitchSendKind = "send" | "resume" | "command";

/**
 * A provider switch held for the user's choice. It lives only in memory: after a reload the draft
 * stays in the composer and sending previews again, so nothing is sent without a fresh choice.
 */
export type ProviderSwitchConsent =
  | {
      readonly phase: "awaiting";
      readonly kind: ProviderSwitchSendKind;
      readonly command: OrchestrationV2MessageDispatchCommand;
      readonly preview: OrchestrationV2ProviderSwitchPreview;
      /** Absent on a revision, which re-plans coverage but not the window. */
      readonly sizing: OrchestrationV2ProviderSwitchSizing | undefined;
      readonly provisional: ReadonlyArray<OrchestrationV2ProviderSwitchProvisional>;
      /** Set when sending found the history had changed and saved this revision instead. */
      readonly revised: boolean;
      readonly sending: boolean;
      readonly draftTarget: ComposerThreadTarget;
      readonly draft: ComposerThreadDraftState | null;
      /** The composer as it stood when the user pressed send, which the preview describes. */
      readonly baseline: ProviderSwitchCurrent;
      readonly sent: ProviderSwitchSentState;
    }
  | {
      readonly phase: "blocked";
      readonly message: string;
      readonly sizing: OrchestrationV2ProviderSwitchSizing | undefined;
      readonly provisional: ReadonlyArray<OrchestrationV2ProviderSwitchProvisional>;
    };

export type AwaitingProviderSwitch = Extract<ProviderSwitchConsent, { phase: "awaiting" }>;

/**
 * The composer's switch-relevant state as the user sees it. A held preview compares this against
 * its own snapshot, never against the command it sends, whose model options dispatch normalizes.
 */
export interface ProviderSwitchCurrent {
  /** The server sends only switches the user approved. */
  readonly serverPreviews: boolean;
  /** The next send carries a switch: a shown handoff or an undelivered record. */
  readonly switchPending: boolean;
  readonly handoffShown: boolean;
  /** A run is working or waiting to start, so a send now would queue behind it. */
  readonly threadBusy: boolean;
  /** The composer's own pick, before dispatch fills in implicit options. */
  readonly modelSelection: ModelSelection | undefined;
  readonly runtimeMode: RuntimeMode;
  /** An access level picked for the thread but not applied yet. */
  readonly pendingRuntimeMode: RuntimeMode | null;
  readonly contextCarry: OrchestrationV2ContextCarry | undefined;
  readonly refreshArmed: boolean;
}

const sameSelection = (left: ModelSelection | undefined, right: ModelSelection | undefined) =>
  left === undefined || right === undefined ? left === right : modelSelectionsEqual(left, right);

export const providerSwitchConsentAtom = Atom.family((_routeThreadKey: string) =>
  Atom.make<ProviderSwitchConsent | null>(null).pipe(Atom.keepAlive),
);

export const SWITCH_WAITS_FOR_RUN_MESSAGE =
  "This message switches models, so it stays here until the current run ends. Send it then to review the history it carries.";

const SWITCH_NOT_PREVIEWABLE_MESSAGE =
  "This message switches models, but the switch can't be previewed yet. It stays here; send it again once the thread is idle to review the history it carries.";

/** Whether the draft differs from the one previewed, including its history choice and answers. */
export function switchDraftChanged(
  before: ComposerThreadDraftState | null,
  after: ComposerThreadDraftState | null,
): boolean {
  return (
    composerDraftContentChanged(before, after) ||
    before?.artifactAnswers !== after?.artifactAnswers ||
    JSON.stringify(before?.contextCarry) !== JSON.stringify(after?.contextCarry)
  );
}

/**
 * Whether a held preview no longer describes the send the composer would make: no switch is
 * pending, or its target, access level, history choice or draft changed.
 */
export function consentNoLongerMatches(
  consent: AwaitingProviderSwitch,
  current: ProviderSwitchCurrent,
  draft: ComposerThreadDraftState | null,
): boolean {
  const { baseline } = consent;
  return (
    !current.switchPending ||
    !sameSelection(baseline.modelSelection, current.modelSelection) ||
    current.runtimeMode !== baseline.runtimeMode ||
    current.pendingRuntimeMode !== baseline.pendingRuntimeMode ||
    JSON.stringify(current.contextCarry) !== JSON.stringify(baseline.contextCarry) ||
    (consent.kind === "send" &&
      (current.refreshArmed !== baseline.refreshArmed || switchDraftChanged(consent.draft, draft)))
  );
}

/**
 * How a send proceeds when a provider switch may be pending. `preview` asks the server first;
 * `hold` keeps a switch that would not start now in the draft, because a send queued behind a
 * run can start the switch later without anyone seeing what it carries. Servers that do not
 * take approved switches, and sends with no switch pending, go ahead unchanged.
 */
export function switchSendPlan(input: {
  readonly serverPreviewsSwitches: boolean;
  readonly isServerThread: boolean;
  readonly startsWorktree: boolean;
  readonly multipleModels: boolean;
  readonly queuesBehindActiveRun: boolean;
  readonly threadBusy: boolean;
  /** `/clear` starts a fresh session, which carries no history to review. */
  readonly freshSession: boolean;
  readonly dispatchMode: string;
  readonly switchPending: boolean;
}): "ordinary" | "preview" | "hold" {
  if (
    !input.serverPreviewsSwitches ||
    !input.isServerThread ||
    input.startsWorktree ||
    input.multipleModels ||
    input.freshSession ||
    !input.switchPending
  )
    return "ordinary";
  return !input.queuesBehindActiveRun &&
    !input.threadBusy &&
    (input.dispatchMode === "auto" || input.dispatchMode === "start")
    ? "preview"
    : "hold";
}

/** The held state a preview leads to, or null when the send should go ahead now. */
export function consentFromPreview(
  result: PreviewResult,
  held: {
    readonly command: OrchestrationV2MessageDispatchCommand;
    readonly kind?: ProviderSwitchSendKind;
    readonly draftTarget: ComposerThreadTarget;
    readonly draft: ComposerThreadDraftState | null;
    readonly baseline: ProviderSwitchCurrent;
    readonly sent: ProviderSwitchSentState;
    /**
     * Holds a `no_switch` answer instead of sending: the server could not plan the switch now
     * (a run started meanwhile, or it cannot plan this kind of send), not that none is needed.
     */
    readonly holdNoSwitch: boolean;
    readonly notApprovableMessage: (
      outcome: Extract<PreviewResult, { type: "not_approvable" }>["outcome"],
    ) => string;
  },
): ProviderSwitchConsent | null {
  switch (result.type) {
    case "no_switch":
      return held.holdNoSwitch
        ? {
            phase: "blocked",
            message: SWITCH_NOT_PREVIEWABLE_MESSAGE,
            sizing: undefined,
            provisional: [],
          }
        : null;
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
        kind: held.kind ?? "send",
        command: held.command,
        preview: result.preview,
        sizing: result.preview.sizing,
        provisional: result.preview.provisional ?? [],
        revised: false,
        sending: false,
        draftTarget: held.draftTarget,
        draft: held.draft,
        baseline: held.baseline,
        sent: held.sent,
      };
  }
}

/**
 * Whether a pending switch may offer the Summary carry. A summary is generated after the send, so
 * a server that sends only the switch the user approved cannot send one.
 */
export function switchSummaryAvailable(capabilities: {
  readonly contextCarrySummary?: boolean;
  readonly providerSwitchConsent?: boolean;
}): boolean {
  return capabilities.contextCarrySummary === true && capabilities.providerSwitchConsent !== true;
}

/**
 * Whether a ready switch record waits for the provider thread the next send uses. A record left
 * for another provider thread is not carried by this send, as the server decides.
 */
export function threadHasUndeliveredSwitch(input: {
  readonly contextHandoffs: ReadonlyArray<
    Parameters<typeof hasUndeliveredSwitchHandoff>[0][number] & {
      readonly toProviderThreadId: ProviderThreadId;
    }
  >;
  readonly activeProviderThreadId: ProviderThreadId | null;
}): boolean {
  return (
    input.activeProviderThreadId !== null &&
    hasUndeliveredSwitchHandoff(
      input.contextHandoffs.filter(
        (handoff) => handoff.toProviderThreadId === input.activeProviderThreadId,
      ),
    )
  );
}

/**
 * Whether a message queued offline would now switch providers: the thread moved to another
 * provider while it waited, so sending it would carry history nobody reviewed.
 */
export function offlineSendNeedsSwitchReview(input: {
  readonly serverPreviewsSwitches: boolean;
  readonly threadHasRun: boolean;
  readonly threadProviderInstanceId: string | undefined;
  readonly queuedProviderInstanceId: string | undefined;
}): boolean {
  return (
    input.serverPreviewsSwitches &&
    input.threadHasRun &&
    input.queuedProviderInstanceId !== undefined &&
    input.queuedProviderInstanceId !== input.threadProviderInstanceId
  );
}

export const OFFLINE_SWITCH_REVIEW_MESSAGE =
  "The thread moved to another model while you were offline. Your draft is kept; send it again to review the switch.";

const BUSY_RUN_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

/** Whether a run is working or a queued run will start first, so a send now would queue. */
export function threadRunsKeepBusy(
  runs: ReadonlyArray<{ readonly status: string; readonly queueHeld?: boolean | undefined }>,
): boolean {
  return runs.some(
    (run) =>
      BUSY_RUN_STATUSES.has(run.status) || (run.status === "queued" && run.queueHeld !== true),
  );
}

import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  type EnvironmentId,
  type OrchestrationV2ContextCarry,
  type ProviderInteractionMode,
  type RunId,
  type RuntimeMode,
} from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import { modelSelectionsEqual } from "@weave/shared/model";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { newMessageId } from "~/lib/utils";
import type { ComposerHandleRef } from "../../composerHandleContext";
import { type ComposerThreadTarget, useComposerDraftStore } from "../../composerDraftStore";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import type { makeThreadErrorSetter } from "../ChatView.logic";
import {
  awaitPendingRuntimeModeApply,
  readRuntimeModeChange,
  releaseRuntimeModeChange,
} from "./ComposerRuntimeModeChange";
import { draftSendState } from "./chatViewSend";
import { holdBusySwitch, holdSwitchForReview } from "./holdSwitchForReview";
import {
  type ProviderSwitchCurrent,
  switchSendPlan,
  threadRunsKeepBusy,
} from "./providerSwitchConsent";
import { useAtomCommand } from "../../state/use-atom-command";
import type { useTimelineFollow } from "./useTimelineFollow";
import type { useUsageLimitsPanel } from "./useUsageLimitsPanel";

interface ComposerResumeInput {
  readonly environmentId: EnvironmentId;
  readonly routeThreadKey: string;
  readonly currentRouteThreadKeyRef: { readonly current: string | null };
  readonly activeThread: EnvironmentThreadShell | undefined;
  readonly resumableRunId: RunId | null;
  readonly hasHeldQueuedRuns: boolean;
  readonly canResume: boolean;
  readonly isSendBusy: boolean;
  readonly isRevertingCheckpoint: boolean;
  readonly threadDetailLoading: boolean;
  readonly activeEnvironmentUnavailable: boolean;
  readonly runtimeMode: RuntimeMode;
  readonly localCheckoutBranchMismatch: { readonly currentBranch: string } | null;
  readonly composerRef: ComposerHandleRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  /** The pending switch's carry; undefined without a switch or a server that honors one. */
  readonly contextCarry: OrchestrationV2ContextCarry | undefined;
  readonly persistThreadSettingsForNextTurn: (input: {
    threadId: EnvironmentThreadShell["id"];
    createdAt: string;
    branch?: string;
    interactionMode: ProviderInteractionMode;
  }) => Promise<AtomCommandResult<void, unknown>>;
  readonly clearUsageLimitsFor: ReturnType<typeof useUsageLimitsPanel>["clearFor"];
  readonly scrollToEnd: ReturnType<typeof useTimelineFollow>["scrollToEnd"];
  readonly setThreadError: ReturnType<typeof makeThreadErrorSetter>;
  /** The composer's provider-switch state, which a held resume is checked against. */
  readonly providerSwitch: ProviderSwitchCurrent;
}

/**
 * Resumes an interrupted run and/or releases the turns held
 * in its queue. Shares the per-route send lock with the composer's send paths.
 */
export function useComposerResume(input: ComposerResumeInput) {
  const {
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    activeThread,
    resumableRunId,
    hasHeldQueuedRuns,
    canResume,
    isSendBusy,
    isRevertingCheckpoint,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    runtimeMode,
    localCheckoutBranchMismatch,
    composerRef,
    composerDraftTarget,
    contextCarry,
    persistThreadSettingsForNextTurn,
    clearUsageLimitsFor,
    scrollToEnd,
    setThreadError,
    providerSwitch,
  } = input;
  const prepareTurnCommand = useAtomCommand(threadEnvironment.prepareTurnCommand, {
    reportFailure: false,
  });
  const previewProviderSwitch = useAtomCommand(threadEnvironment.previewProviderSwitch, {
    reportFailure: false,
  });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const resumeThreadQueue = useOrchestrationCommand(threadEnvironment.resumeThreadQueue, {
    reportFailure: false,
  });
  const setComposerContextCarry = useComposerDraftStore((store) => store.setContextCarry);
  const [resumingThreadKeys, setResumingThreadKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const isResuming = resumingThreadKeys.has(routeThreadKey);
  const { sendInFlight: sendInFlightRef } = draftSendState(routeThreadKey);

  const onResume = async () => {
    if (
      !activeThread ||
      !canResume ||
      isSendBusy ||
      isResuming ||
      isRevertingCheckpoint ||
      threadDetailLoading ||
      activeEnvironmentUnavailable ||
      sendInFlightRef.current
    ) {
      return;
    }
    const threadId = activeThread.id;
    sendInFlightRef.current = true;
    setResumingThreadKeys((current) => new Set(current).add(routeThreadKey));
    setThreadError(threadId, null);
    // Commands settle into a result, so this always runs.
    const resume = async () => {
      if (resumableRunId === null) {
        return resumeThreadQueue({ environmentId, input: { threadId } });
      }
      const switchPlan = switchSendPlan({
        serverPreviewsSwitches: providerSwitch.serverPreviews,
        isServerThread: true,
        startsWorktree: false,
        multipleModels: false,
        queuesBehindActiveRun: false,
        threadBusy: providerSwitch.threadBusy,
        freshSession: false,
        dispatchMode: "start",
        switchPending: providerSwitch.switchPending,
      });
      if (switchPlan === "hold") {
        holdBusySwitch(routeThreadKey);
        return HELD;
      }
      // Read before the first await: the composer follows the route, so after the user switches
      // threads it holds the other thread's model.
      const modelSelection = composerRef.current?.getSendContext().selectedModelSelection;
      const createdAt = new Date().toISOString();
      const settingsResult = await persistThreadSettingsForNextTurn({
        threadId,
        createdAt,
        ...(localCheckoutBranchMismatch
          ? { branch: localCheckoutBranchMismatch.currentBranch }
          : {}),
        interactionMode: DEFAULT_INTERACTION_MODE,
      });
      if (settingsResult._tag === "Failure") return settingsResult;
      const threadRef = scopeThreadRef(environmentId, threadId);
      await awaitPendingRuntimeModeApply(threadRef);
      const runtimeModeChange = readRuntimeModeChange(threadRef, activeThread.runtimeMode);
      const turn = {
        threadId,
        manualContinuationOfRunId: resumableRunId,
        ...(modelSelection ? { modelSelection } : {}),
        ...(contextCarry === undefined ? {} : { contextCarry }),
        message: {
          messageId: newMessageId(),
          origin: { kind: "system" as const, event: "manual continuation" },
          role: "user" as const,
          text: "",
          attachments: [],
        },
        runtimeMode,
        ...runtimeModeChange,
        interactionMode: DEFAULT_INTERACTION_MODE,
        dispatchMode: "start" as const,
      };
      if (switchPlan !== "ordinary") {
        // Still on this thread, a model picked while the resume prepared is a different switch.
        const shownNow = composerRef.current?.getSendContext().selectedModelSelection;
        if (
          currentRouteThreadKeyRef.current === routeThreadKey &&
          modelSelection !== undefined &&
          (shownNow === undefined || !modelSelectionsEqual(modelSelection, shownNow))
        ) {
          return switchRefused("The model changed while resuming. Resume again to review it.");
        }
        const held = await holdSwitchForReview({
          environmentId,
          routeThreadKey,
          kind: "resume",
          turn,
          draftTarget: composerDraftTarget,
          baseline: providerSwitch,
          sent: {
            ...(runtimeModeChange === undefined
              ? {}
              : { runtimeModeChange: runtimeModeChange.runtimeModeChange }),
            ...(hasHeldQueuedRuns ? { resumeQueue: true } : {}),
          },
          holdNoSwitch: () =>
            threadRunsKeepBusy(
              appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(threadRef))?.projection
                ?.runs ?? [],
            ),
          prepareTurnCommand,
          previewProviderSwitch,
        });
        if (held === "held") return HELD;
        if (held !== "send") return held;
      }
      const turnResult = await startThreadTurn({ environmentId, input: turn });
      if (turnResult._tag === "Success" && contextCarry !== undefined) {
        setComposerContextCarry(composerDraftTarget, null);
      }
      if (turnResult._tag === "Success" && runtimeModeChange !== undefined) {
        releaseRuntimeModeChange(
          threadRef,
          runtimeModeChange.runtimeModeChange,
          turnResult.value.sequence,
        );
      }
      if (turnResult._tag === "Failure" || !hasHeldQueuedRuns) return turnResult;
      clearUsageLimitsFor(routeThreadKey);
      return resumeThreadQueue({ environmentId, input: { threadId } });
    };
    const result = await resume();
    if (result === HELD) {
      // The consent panel finishes the resume; nothing was sent yet.
    } else if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setThreadError(
          threadId,
          error instanceof Error ? error.message : "Could not resume thread.",
        );
      }
    } else {
      clearUsageLimitsFor(routeThreadKey);
      if (currentRouteThreadKeyRef.current === routeThreadKey) scrollToEnd();
    }
    sendInFlightRef.current = false;
    setResumingThreadKeys((current) => {
      const next = new Set(current);
      next.delete(routeThreadKey);
      return next;
    });
  };

  return { onResume, isResuming };
}

const HELD = Symbol("held for review");

const switchRefused = (message: string) => AsyncResult.failure(Cause.fail(new Error(message)));

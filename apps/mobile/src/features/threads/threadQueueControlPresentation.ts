import type { CancelQueuedRunInput } from "@weave/client-runtime/operations";
import {
  type QueuedThreadRun,
  restartHoldText,
  type ThreadQueueWorkflowState,
} from "@weave/client-runtime/state/thread-workflows";
import type { EnvironmentId, RunId, ThreadId, TurnOrigin } from "@weave/contracts";
import {
  isAttachmentOnlyBootstrapPrompt,
  readableMessageText,
} from "@weave/shared/composerContextReferences";

/** A queued wake's sender line, with what it waits on; null for any other sender. */
export function queuedWakeSenderLabel(origin: TurnOrigin | undefined): string | null {
  if (origin?.kind !== "wake") return null;
  const detail = origin.detail.trim();
  return detail === "" ? "Wake" : `Wake · ${detail}`;
}

/** The user's messages that a restart holds, which wait for the user. */
export const messagesHeldForUser = (workflow: ThreadQueueWorkflowState | null) =>
  (workflow?.queuedRuns ?? []).filter(
    ({ run, message }) =>
      message !== undefined &&
      message.scheduledTaskId === undefined &&
      restartHoldText(run) !== null &&
      (message.createdBy === "user" ||
        run.heldByRestart === "maybe-received" ||
        workflow?.activeRun === null),
  );

export const REMOVE_QUEUED_MESSAGE_ACCESSIBILITY_LABEL = "Remove queued message";

export interface ThreadQueueRowControls {
  readonly canDismiss: boolean;
  readonly canEdit: boolean;
  readonly canSend: boolean;
  readonly dismissAccessibilityLabel: string;
  readonly displayText: string;
  readonly isEditing: boolean;
  /** Why Send now is unavailable for a message that starts on another provider. */
  readonly sendHint?: string;
}

export function resolveThreadQueueRowControls(input: {
  readonly busy: boolean;
  readonly canPromoteToSteer: boolean;
  readonly canSendNow: boolean;
  readonly hasSideChatRefresh?: boolean;
  /** Picks another provider than the active run, so it cannot steer into the running turn. */
  readonly switchesProvider?: boolean;
  /** Something else holds the composer, such as an open question. */
  readonly editBlocked?: boolean;
  readonly isEditing?: boolean;
  /** Several messages wait together: they go out as their own turn and can't be edited. */
  readonly joined?: boolean;
  readonly text: string;
}): ThreadQueueRowControls {
  const mutationEnabled = !input.busy;
  const isEditing = input.isEditing === true;

  return {
    canDismiss: !input.busy,
    // Re-opening the row already in the composer would reload it and throw
    // away whatever has been typed since.
    canEdit: mutationEnabled && !isEditing && !input.joined && input.editBlocked !== true,
    canSend:
      mutationEnabled &&
      (input.canSendNow ||
        (input.canPromoteToSteer &&
          !input.joined &&
          !input.hasSideChatRefresh &&
          !input.switchesProvider)) &&
      !isEditing,
    dismissAccessibilityLabel: REMOVE_QUEUED_MESSAGE_ACCESSIBILITY_LABEL,
    // Editing and sending keep the original text so quoted citations stay linked.
    displayText: isAttachmentOnlyBootstrapPrompt(input.text)
      ? ""
      : readableMessageText(input.text).trim(),
    isEditing,
    ...(input.switchesProvider && !input.canSendNow
      ? { sendHint: "Starts on its new provider when the current run ends" }
      : {}),
  };
}

export function buildCancelQueuedRunCommand(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: RunId;
  readonly threadId: ThreadId;
  readonly message: QueuedThreadRun["message"];
}): {
  readonly environmentId: EnvironmentId;
  readonly input: CancelQueuedRunInput;
} {
  return {
    environmentId: input.environmentId,
    input: {
      runId: input.runId,
      threadId: input.threadId,
      expectedMessageUpdatedAt: input.message?.updatedAt,
    },
  };
}

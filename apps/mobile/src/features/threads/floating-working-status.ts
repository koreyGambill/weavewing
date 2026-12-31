import type { EnvironmentConnectionPhase } from "@weave/client-runtime/connection";
import type {
  PendingBackgroundWorkPresentation,
  PendingDelegatedTaskGroup,
} from "@weave/client-runtime/state/thread-execution";
import type { EnvironmentId, OrchestrationV2PendingBackgroundTask } from "@weave/contracts";

export interface FloatingStatusAction {
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}

export type FloatingWorkingStatus =
  | { readonly kind: "working"; readonly environmentId: EnvironmentId; readonly startedAt: string }
  | { readonly kind: "compacting" }
  | {
      readonly kind: "child-input";
      readonly label: string;
      readonly accessibilityLabel: string;
      readonly onPress: () => void;
    }
  | {
      readonly kind: "background";
      readonly label: string;
      readonly accessibilityLabel: string;
      readonly waiting: boolean;
      readonly onPress: () => void;
      readonly action: FloatingStatusAction | null;
    }
  | {
      readonly kind: "lifecycle";
      readonly state: "snoozed" | "settled" | "woke";
      readonly label: string;
      readonly action: FloatingStatusAction;
    }
  | {
      readonly kind: "stop";
      readonly label: string;
      readonly unresponsive: boolean;
      readonly action: FloatingStatusAction | null;
    }
  | { readonly kind: "goal"; readonly label: string; readonly accessibilityLabel: string }
  | { readonly kind: "extension"; readonly label: string; readonly onPress: () => void }
  | { readonly kind: "preparing"; readonly label: string }
  /** The way to a message that is still loading. */
  | { readonly kind: "jump"; readonly label: string; readonly action: FloatingStatusAction }
  | {
      readonly kind: "connection";
      readonly tone: "reconnecting" | "unavailable";
      readonly label: string;
      readonly onPress: () => void;
    };

export function backgroundWorkStopTargets(
  tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
  groups: ReadonlyArray<PendingDelegatedTaskGroup>,
  supportsThreadStop: boolean,
): ReadonlyArray<{ readonly taskId: string }> {
  const groupedItems = groups.flatMap((group) => group.items);
  const groupedIds = new Set(groupedItems.map((item) => item.taskId));
  // Remote delegated rows keep their generated turn-item ID and have no local child thread.
  const providerTasks = tasks.filter(
    (task) =>
      !groupedIds.has(task.taskId) &&
      !(
        task.kind === "subagent" &&
        task.childThreadId === undefined &&
        task.taskId.startsWith("turn-item:delegated-task:")
      ),
  );
  // Only thread.stop reaches local children after the parent turn ends.
  return supportsThreadStop
    ? [
        ...providerTasks,
        ...groupedItems.filter(
          (item) => item.childThreadId !== undefined && item.environmentId === undefined,
        ),
      ]
    : providerTasks;
}

export function backgroundWorkFloatingStatus(input: {
  readonly presentation: PendingBackgroundWorkPresentation | null;
  readonly onPress: () => void;
  readonly stop: FloatingStatusAction | null;
}): FloatingWorkingStatus | null {
  const { presentation } = input;
  if (presentation === null) return null;
  return {
    kind: "background",
    label: presentation.title,
    accessibilityLabel:
      presentation.groups.length > 0
        ? presentation.title
        : `${presentation.title}: ${presentation.items.map((item) => item.label).join(", ")}`,
    waiting: presentation.waiting,
    onPress: input.onPress,
    action: input.stop,
  };
}

export function connectionFloatingStatus(input: {
  readonly connectionError: string | null;
  readonly connectionState: EnvironmentConnectionPhase;
  readonly environmentLabel: string | null;
  readonly onReconnect: () => void;
  /** Opens pairing for this environment, the only way back once it refused the session. */
  readonly onPairAgain: () => void;
}): FloatingWorkingStatus | null {
  const environmentLabel = input.environmentLabel ?? "Environment";
  const unavailable = (
    label: string,
    onPress: () => void = input.onReconnect,
  ): FloatingWorkingStatus => ({ kind: "connection", tone: "unavailable", label, onPress });

  switch (input.connectionState) {
    case "connecting":
    case "reconnecting":
      return {
        kind: "connection",
        tone: "reconnecting",
        label:
          input.connectionError === null
            ? `Reconnecting to ${environmentLabel}...`
            : `Can't reach ${environmentLabel}. Retrying...`,
        onPress: input.onReconnect,
      };
    case "offline":
      return unavailable("You are offline");
    case "unsupported":
      return unavailable("Client not supported");
    case "session-expired":
      return unavailable("Session expired. Pair again", input.onPairAgain);
    case "access-removed":
      return unavailable("Access removed. Pair again", input.onPairAgain);
    case "error":
      return unavailable(
        input.connectionError
          ? `Failed to connect to ${environmentLabel}: ${input.connectionError}`
          : `Failed to connect to ${environmentLabel}`,
      );
    case "available":
      return unavailable(`${environmentLabel} is not connected`);
    case "connected":
      return null;
  }
}

/** What a screen reader says for the button that opens the queue. */
export function openQueueLabel(queuedCount: number): string {
  return `Open queue, ${queuedCount} message${queuedCount === 1 ? "" : "s"}`;
}

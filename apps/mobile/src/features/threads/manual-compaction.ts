import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { resolveProviderSlashCommandsForCwd } from "@t3tools/client-runtime/providerSkills";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadStatus } from "@t3tools/client-runtime/state/threads";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  type EnvironmentId,
  type MessageId,
  type ModelSelection,
  type RuntimeMode,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  clearThreadComposerError,
  setThreadComposerError,
  threadComposerErrorsAtom,
} from "../../state/thread-composer-error";

/** Whether the Compact action can run now; the selected provider must itself offer `/compact`. */
export function canCompactThreadContext(input: {
  readonly connected: boolean;
  readonly threadStatus: EnvironmentThreadStatus;
  readonly hasCompactableConversation: boolean;
  readonly provider: ServerProvider | undefined;
  readonly projectCwd: string | null;
  readonly modelUnavailable: boolean;
  readonly working: boolean;
  readonly awaitingUser: boolean;
  readonly queuedMessageCount: number;
  readonly serverQueue: {
    readonly isHeld: boolean;
    readonly queuedRuns: ReadonlyArray<unknown>;
  } | null;
  readonly editingQueuedMessage: boolean;
  readonly pendingHandoff: boolean;
  readonly startingThread: boolean;
}): boolean {
  const { provider } = input;
  return (
    input.connected &&
    input.threadStatus === "live" &&
    input.hasCompactableConversation &&
    provider !== undefined &&
    provider.enabled &&
    provider.availability !== "unavailable" &&
    resolveProviderSlashCommandsForCwd(provider, input.projectCwd).some(
      (command) => command.name === "compact",
    ) &&
    !input.modelUnavailable &&
    !input.working &&
    !input.awaitingUser &&
    input.queuedMessageCount === 0 &&
    input.serverQueue !== null &&
    !input.serverQueue.isHeld &&
    input.serverQueue.queuedRuns.length === 0 &&
    !input.editingQueuedMessage &&
    !input.pendingHandoff &&
    !input.startingThread
  );
}

// Null means awaiting the command receipt. A receipt can arrive before its run appears locally.
const pendingCompactions = new Map<string, number | null>();

/**
 * Sends `/compact` as its own turn, outside the outbox, so the composer draft is never sent,
 * cleared, or restored into. Keep a different command's composer error visible.
 */
export async function compactThreadContext<E>(input: {
  readonly thread: {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly runtimeMode: RuntimeMode;
  };
  readonly modelSelection: ModelSelection;
  readonly messageId: MessageId;
  readonly createdAt: string;
  readonly canStart: () => boolean;
  readonly readAppliedSequence: () => number;
  readonly onFailureWithComposerError: (message: string) => void;
  readonly startTurn: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: StartThreadTurnInput;
  }) => Promise<AtomCommandResult<{ readonly sequence?: number }, E>>;
}): Promise<void> {
  const threadKey = scopedThreadKey(input.thread.environmentId, input.thread.id);
  const pending = pendingCompactions.get(threadKey);
  if (pending === null || (pending !== undefined && input.readAppliedSequence() < pending)) return;
  pendingCompactions.delete(threadKey);
  if (!input.canStart()) return;
  pendingCompactions.set(threadKey, null);
  if (appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]?.source === "compaction") {
    clearThreadComposerError(threadKey);
  }
  try {
    const result = await input.startTurn({
      environmentId: input.thread.environmentId,
      input: {
        creationSource: "mobile",
        threadId: input.thread.id,
        message: {
          messageId: input.messageId,
          origin: { kind: "system", event: "command" },
          role: "user",
          text: "/compact",
          attachments: [],
        },
        modelSelection: input.modelSelection,
        runtimeMode: input.thread.runtimeMode,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        dispatchMode: "start",
        resendAfterSocketLoss: false,
        createdAt: input.createdAt,
      },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message = error instanceof Error ? error.message : "Failed to compact context.";
      const visibleError = appAtomRegistry.get(threadComposerErrorsAtom)[threadKey];
      if (visibleError && visibleError.source !== "compaction") {
        input.onFailureWithComposerError(message);
      } else {
        setThreadComposerError(threadKey, message, input.messageId, "compaction");
      }
    }
    if (
      result._tag === "Success" &&
      result.value.sequence !== undefined &&
      input.readAppliedSequence() < result.value.sequence
    ) {
      pendingCompactions.set(threadKey, result.value.sequence);
    }
  } finally {
    if (pendingCompactions.get(threadKey) === null) pendingCompactions.delete(threadKey);
  }
}

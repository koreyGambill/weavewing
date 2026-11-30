import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { resolveProviderSlashCommandsForCwd } from "@t3tools/client-runtime/providerSkills";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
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
import { setThreadComposerError } from "../../state/thread-composer-error";

/** Whether the Compact action can run now; the selected provider must itself offer `/compact`. */
export function canCompactThreadContext(input: {
  readonly connected: boolean;
  readonly hasCompactableConversation: boolean;
  readonly provider: ServerProvider | undefined;
  readonly projectCwd: string | null;
  readonly modelUnavailable: boolean;
  readonly working: boolean;
  readonly awaitingUser: boolean;
  readonly queuedMessageCount: number;
  readonly editingQueuedMessage: boolean;
  readonly pendingHandoff: boolean;
  readonly startingThread: boolean;
}): boolean {
  const { provider } = input;
  return (
    input.connected &&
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
    !input.editingQueuedMessage &&
    !input.pendingHandoff &&
    !input.startingThread
  );
}

const compactingThreadKeys = new Set<string>();

/**
 * Sends `/compact` as its own turn, outside the outbox, so the composer draft is never sent,
 * cleared, or restored into. A failure lands in the thread's composer error.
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
  readonly startTurn: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: StartThreadTurnInput;
  }) => Promise<AtomCommandResult<unknown, E>>;
}): Promise<void> {
  const threadKey = scopedThreadKey(input.thread.environmentId, input.thread.id);
  if (compactingThreadKeys.has(threadKey)) return;
  compactingThreadKeys.add(threadKey);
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
        createdAt: input.createdAt,
      },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setThreadComposerError(
        threadKey,
        error instanceof Error ? error.message : "Failed to compact context.",
      );
    }
  } finally {
    compactingThreadKeys.delete(threadKey);
  }
}

import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  WS_METHODS,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadQuestionSentNote,
  type ThreadWorkspace,
} from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSummaries } from "./presentation";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "./query";
import { useAtomCommand } from "./use-atom-command";
import { serverEnvironment } from "./server";
import { useEnvironmentScope } from "./session";
import { refreshTodos, threadWorkspaceGet } from "./threadWorkspace";

/** Environments that show waiting-on-you cards; one atom for every sidebar row to share. */
export const waitingCardsEnvironmentIdsAtom = Atom.make((get) => {
  const next = get(environmentSummaries.environmentIdsAtom).filter(
    (environmentId) => get(serverEnvironment.settingsValueAtom(environmentId))?.waitingCardsEnabled,
  );
  const previous = get.self<ReadonlyArray<EnvironmentId>>();
  return previous._tag === "Some" &&
    previous.value.length === next.length &&
    previous.value.every((id, index) => id === next[index])
    ? previous.value
    : next;
});

// The latest workspace a question command returned, so a choice shows before the query refetches.
const returnedWorkspaceAtom = Atom.family((_threadKey: string) =>
  Atom.make<ThreadWorkspace | null>(null),
);
const threadKey = (environmentId: EnvironmentId, threadId: string) =>
  `${environmentId}:${threadId}`;

const remember = (
  target: { readonly environmentId: EnvironmentId; readonly input: { readonly threadId: string } },
  registry: AtomRegistry.AtomRegistry,
  workspace: ThreadWorkspace,
) =>
  Effect.sync(() =>
    registry.set(
      returnedWorkspaceAtom(threadKey(target.environmentId, target.input.threadId)),
      workspace,
    ),
  );

export const threadQuestionUpdate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "question:update",
  tag: WS_METHODS.threadQuestionUpdate,
  onSuccess: remember,
});
/** A list write from a task card or the strip, shown on every card before the query refetches. */
export const threadTaskUpdate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "task:update",
  tag: WS_METHODS.threadListUpdate,
  onSuccess: (target, registry, workspace) => remember(target, registry, workspace),
  // A refused write, such as one on a stale revision, refetches too, so the next press can land.
  onSettled: (target, registry) => Effect.sync(() => refreshTodos(registry, target)),
});
export const threadQuestionDraft = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "question:draft",
  tag: WS_METHODS.threadQuestionDraft,
  onSuccess: remember,
});

/**
 * Refetches the thread's questions for every reader without subscribing, so a caller that shows
 * none of them still keeps the cards that do current.
 */
export function useThreadQuestionsRefresh(threadRef: ScopedThreadRef | null) {
  return useEnvironmentQueryRefresh(
    threadRef === null
      ? null
      : threadWorkspaceGet({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        }),
  ).refresh;
}

/**
 * Saves one question's draft through the thread's draft writer; null when the save failed or
 * there is no thread. A refused save refetches the questions, since the card that sent it may
 * show a state the server has left, and passes the reason to `onRefused`.
 */
export function useSaveQuestionDraft(
  threadRef: ScopedThreadRef | null,
  onRefused?: (questionId: string, reason: string) => void,
) {
  const saveDraft = useAtomCommand(threadQuestionDraft);
  const refresh = useThreadQuestionsRefresh(threadRef);
  return async (
    id: string,
    draft: { readonly chosenOptionIds: ReadonlyArray<string>; readonly notes: string },
  ) => {
    if (threadRef === null) return null;
    const result = await saveDraft({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        answers: { [id]: { chosenOptionIds: [...draft.chosenOptionIds], notes: draft.notes } },
      },
    });
    if (result._tag === "Success") return result.value;
    refresh();
    const error = squashAtomCommandFailure(result);
    onRefused?.(id, error instanceof Error ? error.message : "The server refused it.");
    return null;
  };
}

/**
 * The thread's questions from its workspace. Every reader shares one query; a null thread or
 * `enabled` false reads nothing, as for a thread that has never had a question.
 */
export function useThreadQuestionsWorkspace(threadRef: ScopedThreadRef | null, enabled: boolean) {
  const canRead = useEnvironmentScope(threadRef?.environmentId ?? null, AuthOrchestrationReadScope);
  const active = enabled && canRead && threadRef !== null;
  const query = useEnvironmentQuery(
    active
      ? threadWorkspaceGet({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const returned = useAtomValue(
    returnedWorkspaceAtom(
      threadRef === null ? "" : threadKey(threadRef.environmentId, threadRef.threadId),
    ),
  );
  const workspace =
    returned !== null && returned.revision > (query.data?.revision ?? -1) ? returned : query.data;
  return {
    workspace: active ? workspace : null,
    // Only the fetch reads them from the thread's messages; a command's reply carries none.
    sentNotes: (active ? query.data?.sentNotes : undefined) ?? NO_SENT_NOTES,
    refresh: query.refresh,
    error: query.error,
  };
}

const NO_SENT_NOTES: ReadonlyArray<ThreadQuestionSentNote> = [];

/** The thread's questions as the cards last read them, outside React; null before any read. */
export function readThreadQuestionsWorkspace(threadRef: ScopedThreadRef): ThreadWorkspace | null {
  const returned = appAtomRegistry.get(
    returnedWorkspaceAtom(threadKey(threadRef.environmentId, threadRef.threadId)),
  );
  const fetched = AsyncResult.getOrElse(
    appAtomRegistry.get(
      threadWorkspaceGet({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId },
      }),
    ),
    () => null,
  );
  return returned !== null && returned.revision > (fetched?.revision ?? -1) ? returned : fetched;
}

/** Saves one question's draft outside React, as after a send; null when the save failed. */
export function saveQuestionDraftNow(threadRef: ScopedThreadRef) {
  return async (
    id: string,
    draft: { readonly chosenOptionIds: ReadonlyArray<string>; readonly notes: string },
  ) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      threadQuestionDraft,
      {
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          answers: { [id]: { chosenOptionIds: [...draft.chosenOptionIds], notes: draft.notes } },
        },
      },
      { label: threadQuestionDraft.label, reportFailure: false },
    );
    return AsyncResult.isSuccess(result) ? result.value : null;
  };
}

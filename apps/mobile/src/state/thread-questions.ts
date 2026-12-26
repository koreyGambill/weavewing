import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  executeAtomQuery,
} from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  WS_METHODS,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
  type ThreadQuestionSentNote,
  type ThreadWorkspace,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { useEffect } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { removeStaleArtifactAnswers } from "../features/threads/waiting/artifactAnswerComposer";
import { appAtomRegistry } from "./atom-registry";
import { pollSettledQuery } from "./poll-settled-query";
import { useEnvironmentQuery } from "./query";
import { serverEnvironment } from "./server";
import { useEnvironmentScope } from "./session";
import { environmentThreadDetails } from "./threads";

export interface QuestionThreadRef {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

const threadWorkspaceGet = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-questions:workspace",
  tag: WS_METHODS.threadWorkspaceGet,
  staleTimeMs: 2_000,
  idleTtlMs: 0,
});
const workspaceQuery = (ref: QuestionThreadRef) =>
  threadWorkspaceGet({ environmentId: ref.environmentId, input: { threadId: ref.threadId } });

// The latest workspace a question command returned, so a choice shows before the query refetches.
const returnedWorkspaceAtom = Atom.family((_threadKey: string) =>
  Atom.make<ThreadWorkspace | null>(null),
);
const threadKey = (environmentId: EnvironmentId, threadId: string) =>
  `${environmentId}:${threadId}`;

/** Shows a workspace a command returned at once, unless a newer one already shows. */
export const rememberThreadWorkspace = (
  target: { readonly environmentId: EnvironmentId; readonly input: { readonly threadId: string } },
  registry: AtomRegistry.AtomRegistry,
  workspace: ThreadWorkspace,
) =>
  Effect.sync(() => {
    const atom = returnedWorkspaceAtom(threadKey(target.environmentId, target.input.threadId));
    if (workspace.revision >= (registry.get(atom)?.revision ?? -1)) registry.set(atom, workspace);
  });

const latestWorkspace = (
  registry: AtomRegistry.AtomRegistry,
  ref: QuestionThreadRef,
  read: ThreadWorkspace | null,
) => {
  const returned = registry.get(returnedWorkspaceAtom(threadKey(ref.environmentId, ref.threadId)));
  return returned !== null && returned.revision > (read?.revision ?? -1) ? returned : read;
};

export const threadQuestionUpdate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:question:update",
  tag: WS_METHODS.threadQuestionUpdate,
  onSuccess: rememberThreadWorkspace,
});
export const threadQuestionDraft = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:question:draft",
  tag: WS_METHODS.threadQuestionDraft,
  onSuccess: rememberThreadWorkspace,
});

export const threadArtifactAnswer = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:artifact:answer",
  tag: WS_METHODS.threadArtifactAnswer,
  onSuccess: (target, registry, workspace) =>
    rememberThreadWorkspace(target, registry, workspace).pipe(
      Effect.andThen(
        Effect.sync(() => {
          const ref = { environmentId: target.environmentId, threadId: target.input.threadId };
          const atom = workspaceQuery(ref);
          const read = registry.getNodes().has(atom)
            ? AsyncResult.getOrElse(registry.get(atom), () => workspace)
            : workspace;
          const latest = latestWorkspace(
            registry,
            ref,
            read.revision >= workspace.revision ? read : workspace,
          );
          if (latest !== null) removeStaleArtifactAnswers(ref, latest);
        }),
      ),
    ),
});

const NO_ENVIRONMENT_SETTINGS = Atom.make(null);

/** Refetches the thread's questions for every reader, as after a refused write. */
export function refreshThreadQuestions(
  registry: AtomRegistry.AtomRegistry,
  threadRef: QuestionThreadRef,
) {
  registry.refresh(workspaceQuery(threadRef));
}

/** Null while the environment's settings load, so only a setting known to be off reads false. */
export function useWaitingCardsEnabled(environmentId: EnvironmentId | null): boolean | null {
  const settings = useAtomValue(
    environmentId === null
      ? NO_ENVIRONMENT_SETTINGS
      : serverEnvironment.settingsValueAtom(environmentId),
  );
  return settings === null || settings === undefined ? null : settings.waitingCardsEnabled;
}

/**
 * The thread's questions from its workspace, newest of the query and the last command reply.
 * Reads nothing for a null thread, while waiting cards are off, or when the connection cannot
 * read the thread.
 */
export function useThreadQuestionsWorkspace(threadRef: QuestionThreadRef | null) {
  const enabled = useWaitingCardsEnabled(threadRef?.environmentId ?? null) === true;
  return useWorkspace(threadRef, enabled);
}

/**
 * The thread's workspace for a sent reference the user opened or an artifact whose questions they
 * are answering, read whether or not waiting cards are on, since the user asked for it either way.
 * Reads nothing without permission.
 */
export function useSentQuestionsWorkspace(threadRef: QuestionThreadRef) {
  return useWorkspace(threadRef, true);
}

/** Refreshes open artifact answers even when Waiting cards are off. */
export function useArtifactAnswerWorkspace(threadRef: ScopedThreadRef) {
  const read = useWorkspace(threadRef, true, true);
  const mutationId = useAtomValue(environmentThreadDetails.workspaceMutationIdAtom(threadRef));
  const { active, error, refresh, workspace } = read;
  const { environmentId, threadId } = threadRef;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a completed tool can publish an artifact before the next workspace poll
  useEffect(() => {
    if (active && mutationId !== null) refresh();
  }, [active, mutationId, refresh]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- shed draft references whose saved answers changed
  useEffect(() => {
    if (workspace && error === null)
      removeStaleArtifactAnswers({ environmentId, threadId }, workspace);
  }, [environmentId, threadId, workspace, error]);

  return {
    ...read,
    refreshForStage: async () => {
      const query = workspaceQuery(threadRef);
      // A background poll may already have sampled the workspace before the tap.
      appAtomRegistry.refresh(query);
      const result = await executeAtomQuery(appAtomRegistry, query, { reportFailure: false });
      return AsyncResult.isSuccess(result)
        ? latestWorkspace(appAtomRegistry, threadRef, result.value)
        : null;
    },
  };
}

function useWorkspace(threadRef: QuestionThreadRef | null, enabled: boolean, poll = false) {
  const canRead = useEnvironmentScope(threadRef?.environmentId ?? null, AuthOrchestrationReadScope);
  const active = enabled && canRead && threadRef !== null;
  const atom = active ? workspaceQuery(threadRef) : null;
  const query = useEnvironmentQuery(atom !== null && poll ? pollSettledQuery(atom) : atom);
  const returned = useAtomValue(
    returnedWorkspaceAtom(
      threadRef === null ? "" : threadKey(threadRef.environmentId, threadRef.threadId),
    ),
  );
  const workspace =
    returned !== null && returned.revision > (query.data?.revision ?? -1) ? returned : query.data;
  return {
    active,
    workspace: active ? workspace : null,
    // Only the fetch reads them from the thread's messages; a command's reply carries none.
    sentNotes: (active ? query.data?.sentNotes : undefined) ?? NO_SENT_NOTES,
    refresh: query.refresh,
    error: query.error,
  };
}

const NO_SENT_NOTES: ReadonlyArray<ThreadQuestionSentNote> = [];

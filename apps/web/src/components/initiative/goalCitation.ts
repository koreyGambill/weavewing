import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type GoalContextRecord,
  isProviderNativeSubagentThread,
  type ScopedThreadRef,
} from "@weave/contracts";

import { type ComposerThreadTarget, useComposerDraftStore } from "../../composerDraftStore";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { useQueuedRunEditTarget } from "../chat/useQueuedRunEdit";
import { useSelectedThreadRef } from "../threadToolsHost";
import { focusThreadComposer } from "../waiting/waitingItemComposer";

/**
 * Adds a goal's chip to the end of the draft `threadRef`'s composer shows, which is a queued
 * message's draft while one is being edited, keeping the words, files and other chips already
 * there, and focuses that composer. Nothing is sent; a goal already cited is not added twice.
 */
export function citeGoalInComposer(
  threadRef: ScopedThreadRef,
  draft: ComposerThreadTarget,
  record: GoalContextRecord,
) {
  const store = useComposerDraftStore.getState();
  const goals = store.getComposerDraft(draft)?.goals ?? [];
  if (!goals.some((goal) => goal.contextId === record.contextId))
    store.setGoals(draft, [...goals, record]);
  focusThreadComposer(threadRef);
}

/**
 * Where a goal on `environmentId` can be cited now: the selected thread's composer, or why not.
 * Only that machine's agent can look the goal up, and the thread needs a composer the user may
 * send from.
 */
export function useGoalCiteTarget(
  environmentId: EnvironmentId,
):
  | { readonly threadRef: ScopedThreadRef; readonly draft: ComposerThreadTarget }
  | { readonly unavailable: string } {
  const selected = useSelectedThreadRef();
  const machine = useEnvironment(environmentId)?.label.trim() || "this goal's machine";
  const canSend = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const shell = useQuietThreadShell(selected);
  const queuedEdit = useQueuedRunEditTarget(selected);
  if (selected === null) return { unavailable: "Open a thread to cite this goal" };
  if (selected.environmentId !== environmentId)
    return { unavailable: `Open a thread on ${machine} to cite this goal` };
  if (!canSend) return { unavailable: "This connection can't send to this thread" };
  if (shell !== null && isProviderNativeSubagentThread(shell.source))
    return { unavailable: "This thread is a provider subagent and has no composer" };
  return { threadRef: selected, draft: queuedEdit ?? selected };
}

import {
  type AtomCommandResult,
  settlePromise,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  combineDeletionPreviews,
  needsAnotherQuestion,
  threadDeletionQuestion,
} from "@weave/client-runtime/state/thread-deletion-text";
import type { EnvironmentId, ProjectId, ScopedThreadRef, ThreadId } from "@weave/contracts";

import { toastManager } from "../components/ui/toast";
import { readLocalApi } from "../localApi";
import { orchestrationEnvironment } from "../state/orchestration";
import { erasesThreads } from "../state/threadErasure";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";

/** Without an answer nobody could confirm what goes. */
export const NO_PREVIEW = {
  type: "error" as const,
  title: "Could not read what would be erased",
  description: "Nothing was deleted. Try again in a moment.",
};

/**
 * Asks each computer what a deletion would erase, as only it knows archived threads and every fork.
 * Null when one doesn't answer; computers with an older version aren't asked.
 */
export function useDeletionPreview() {
  const ask = useAtomQueryRunner(orchestrationEnvironment.deletionPreview, {
    reportFailure: false,
  });
  return async (
    targets: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly input:
        | { readonly projectId: ProjectId }
        | { readonly threadIds: ReadonlyArray<ThreadId> };
    }>,
  ) => {
    const answers = await Promise.all(targets.map((target) => ask(target)));
    return combineDeletionPreviews(
      answers.map((answer, index) => ({
        environmentId: targets[index]!.environmentId,
        preview: answer._tag === "Success" ? answer.value : null,
      })),
    );
  };
}

/** Whether the server deleted nothing because the person has to be asked again. */
export const wasAskedTooEarly = (result: AtomCommandResult<unknown, unknown>) =>
  result._tag === "Failure" && needsAnotherQuestion(squashAtomCommandFailure(result));

interface DeletedThread extends ScopedThreadRef {
  /** Shown when it is the only one. */
  readonly title?: string;
}

/**
 * Asks before deleting threads and lets `run` delete them with what the person confirmed. `run`
 * returns the threads that the server refused because their side chats had changed, and those are
 * asked about again. False if the person didn't want to, or a computer couldn't say what goes.
 */
export function useConfirmedDeletion() {
  const preview = useDeletionPreview();
  return async <Thread extends DeletedThread>(deletion: {
    readonly what: "thread" | "side chat";
    readonly threads: ReadonlyArray<Thread>;
    /** Where nothing is erased, the setting decides whether to ask. */
    readonly asksAlways: boolean;
    readonly run: (
      threads: ReadonlyArray<Thread>,
      eraseOf: (thread: Thread) => { readonly confirmed: string } | undefined,
    ) => Promise<ReadonlyArray<Thread>>;
  }): Promise<boolean> => {
    let threads = deletion.threads;
    for (let asksAgain = false; threads.length > 0; asksAgain = true) {
      // Once, before anything is awaited: the question, and what is done after it, say the same.
      const erasing = new Set(threads.filter(({ environmentId }) => erasesThreads(environmentId)));
      const answer = await preview(
        [...new Set([...erasing].map(({ environmentId }) => environmentId))].map(
          (environmentId) => ({
            environmentId,
            input: {
              threadIds: [...erasing].flatMap((thread) =>
                thread.environmentId === environmentId ? [thread.threadId] : [],
              ),
            },
          }),
        ),
      );
      if (answer === null) {
        toastManager.add(NO_PREVIEW);
        return false;
      }
      if (deletion.asksAlways || erasing.size > 0) {
        const title = threads.length === 1 ? threads[0]!.title : undefined;
        const question = threadDeletionQuestion({
          what: deletion.what,
          erases: threads.map((thread) => erasing.has(thread)),
          ...(title === undefined ? {} : { title }),
          hasForks: answer.hasForks,
          hasSideChats: answer.hasSideChats,
          asksAgain,
        });
        const api = readLocalApi();
        if (!api) return false;
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(`${question.title}\n${question.text}`, {
            variant: "destructive",
            confirmLabel: question.confirmLabel,
            ...(question.note === undefined ? {} : { note: question.note }),
          }),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return false;
      }
      threads = await deletion.run(threads, (thread) =>
        erasing.has(thread) ? answer.eraseOf(thread.environmentId, thread.threadId) : undefined,
      );
    }
    return true;
  };
}

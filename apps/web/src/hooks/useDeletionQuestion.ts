import { threadDeletionQuestion } from "@weave/client-runtime/state/thread-deletion-text";
import type { ConfirmDialogOptions, EnvironmentId, ProjectId, ThreadId } from "@weave/contracts";

import { orchestrationEnvironment } from "../state/orchestration";
import { erasesThreads } from "../state/threadErasure";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";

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
    const known = answers.flatMap((answer) => (answer._tag === "Success" ? [answer.value] : []));
    if (known.length < answers.length) return null;
    return {
      threadCount: known.reduce((sum, { threadCount }) => sum + threadCount, 0),
      hasForks: known.some(({ hasForks }) => hasForks),
      hasSideChats: known.some(({ hasSideChats }) => hasSideChats),
      /** What each computer calls the threads it answered for, in the order of the targets. */
      confirmed: known.map(({ confirmed }) => confirmed),
    };
  };
}

/** The question before deleting threads, in the words the dialog takes. */
export function useDeletionQuestion() {
  const preview = useDeletionPreview();
  return async (deletion: {
    readonly what: "thread" | "side chat";
    readonly title?: string;
    readonly threads: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }>;
  }): Promise<{ readonly message: string; readonly options: ConfirmDialogOptions }> => {
    const { what, title, threads } = deletion;
    const erasing = threads.filter(({ environmentId }) => erasesThreads(environmentId));
    const computers = new Set(erasing.map(({ environmentId }) => environmentId));
    const answer = await preview(
      [...computers].map((environmentId) => ({
        environmentId,
        input: {
          threadIds: erasing.flatMap((thread) =>
            thread.environmentId === environmentId ? [thread.threadId] : [],
          ),
        },
      })),
    );
    const question = threadDeletionQuestion({
      what,
      erases: threads.map(({ environmentId }) => erasesThreads(environmentId)),
      ...(title === undefined ? {} : { title }),
      ...(answer === null ? {} : { hasForks: answer.hasForks, hasSideChats: answer.hasSideChats }),
    });
    return {
      message: `${question.title}\n${question.text}`,
      options: {
        variant: "destructive",
        confirmLabel: question.confirmLabel,
        ...(question.note === undefined ? {} : { note: question.note }),
      },
    };
  };
}

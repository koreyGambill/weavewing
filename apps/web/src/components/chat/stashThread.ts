import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@weave/contracts";
import { readableMessageText } from "@weave/shared/composerContextReferences";

import type { PromptStashEntry } from "../../promptStashStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShell } from "../../state/entities";
import { orchestrationEnvironment, threadTitlesRead } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";

/** Archived threads keep their title, so only a deleted one is missing from a finished lookup. */
export async function isStashThreadGone(thread: ScopedThreadRef): Promise<boolean> {
  const shell = readThreadShell(thread);
  if (shell !== null) return shell.deletedAt !== null;
  const titles = await runAtomCommand(appAtomRegistry, threadTitlesRead, {
    environmentId: thread.environmentId,
    input: { threadIds: [thread.threadId] },
  });
  return titles._tag === "Success" && !Object.hasOwn(titles.value, thread.threadId);
}

/** The same answer for a row that is on screen, kept current while it is. */
export function useStashThreadGone(thread: PromptStashEntry["thread"]): boolean {
  const titles = useEnvironmentQuery(
    thread
      ? orchestrationEnvironment.threadTitles({
          environmentId: thread.environmentId,
          input: { threadIds: [thread.threadId] },
        })
      : null,
  );
  return (
    thread !== undefined &&
    titles.isSuccess &&
    !titles.isPending &&
    !Object.hasOwn(titles.data ?? {}, thread.threadId)
  );
}

/** The prompt as words, followed by its answers, for use outside the thread they belong to. */
export function stashEntryText(entry: PromptStashEntry): string {
  const answers = (entry.records ?? []).flatMap((record) => {
    if (record.kind === "artifact-answer" && "question" in record)
      return [
        [
          `Question: ${record.question}`,
          ...(record.choice.trim() ? [`Answer: ${record.choice}`] : []),
          ...(record.note.trim() ? [`Note: ${record.note}`] : []),
        ].join("\n"),
      ];
    if (record.kind === "page-answer" && "text" in record)
      return [`Page: ${record.title}\nAnswer: ${record.text}`];
    return [];
  });
  const discussed = (entry.trackedAnswer?.discuss ?? []).map(
    ({ question }) => `To discuss: ${question}`,
  );
  return [readableMessageText(entry.prompt).trim(), ...answers, ...discussed]
    .filter((part) => part.length > 0)
    .join("\n\n");
}

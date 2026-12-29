import { executeAtomQuery, runAtomCommand } from "@weave/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@weave/contracts";
import { readableMessageText } from "@weave/shared/composerContextReferences";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import type { PromptStashEntry } from "../../promptStashStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShell } from "../../state/entities";
import { orchestrationEnvironment, threadTitlesRead } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { stackedThreadToast, toastManager } from "../ui/toast";

const familyOf = (thread: ScopedThreadRef) =>
  orchestrationEnvironment.threadFamily({
    environmentId: thread.environmentId,
    input: { threadId: thread.threadId },
  });

/** A thread's family lists it, also when the shell leaves it out, until it is archived or deleted. */
export async function readStashThread(
  thread: ScopedThreadRef,
): Promise<"open" | "archived" | "deleted"> {
  if (readThreadShell(thread)?.deletedAt === null) return "open";
  const family = await executeAtomQuery(appAtomRegistry, familyOf(thread), {
    reportFailure: false,
    refresh: true,
  });
  // A failed lookup proves nothing, so the thread opens and shows what its route finds.
  if (family._tag !== "Success" || family.value.threads.some(({ id }) => id === thread.threadId))
    return "open";
  const titles = await runAtomCommand(appAtomRegistry, threadTitlesRead, {
    environmentId: thread.environmentId,
    input: { threadIds: [thread.threadId] },
  });
  if (titles._tag !== "Success") return "open";
  // Archived threads keep their title.
  return Object.hasOwn(titles.value, thread.threadId) ? "archived" : "deleted";
}

/** Whether an entry on screen belongs to a thread that is archived or deleted. */
export function useStashThreadClosed(thread: PromptStashEntry["thread"]): boolean {
  const family = useEnvironmentQuery(thread ? familyOf(thread) : null);
  return (
    thread !== undefined &&
    family.isSuccess &&
    !family.isPending &&
    family.data?.threads.some(({ id }) => id === thread.threadId) === false
  );
}

/** Says why an entry cannot go back into its thread, and offers its text instead. */
export function announceClosedStashThread(entry: PromptStashEntry, state: "archived" | "deleted") {
  const copy = async () => {
    try {
      await writeTextToClipboard(stashEntryText(entry));
      toastManager.close(id);
    } catch {
      toastManager.add({ type: "error", title: "Could not copy the text" });
    }
  };
  const id = toastManager.add(
    stackedThreadToast({
      type: "info",
      title: `The thread of these answers ${state === "archived" ? "is archived" : "was deleted"}`,
      description:
        state === "archived"
          ? "Unarchive it to restore this prompt, or copy its text."
          : "You can still copy the text of this prompt.",
      actionProps: { children: "Copy text", onClick: () => void copy() },
      data: { hideCopyButton: true },
    }),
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

import type { NodeId, OrchestrationV2Subagent } from "@weave/contracts";
import { isOrchestrationV2WorkActive } from "@weave/contracts";

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/;
const LISTED_TASKS = 5;
const LISTED_TITLE_CHARS = 80;

/** The part of a task id that survives a dropped prefix or undone percent-encoding. */
function taskIdKey(id: string): string {
  let key = id.trim();
  // Encoded ids nest, and an agent may have undone any number of levels.
  for (;;) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(key);
    } catch {
      break;
    }
    if (decoded === key) break;
    key = decoded;
  }
  return key.replace(/^node:/, "").replace(/^delegated-task:/, "");
}

/**
 * The one task that an inexactly copied id can only mean, or undefined when none or several match.
 * A shortened id must still end in the task's own uuid.
 */
export function matchTaskId<Task extends { readonly id: NodeId }>(
  tasks: ReadonlyArray<Task>,
  id: string,
): Task | undefined {
  const key = taskIdKey(id);
  if (key === "") return undefined;
  const shortened = UUID.test(key);
  const matches = tasks.filter((task) => {
    const own = taskIdKey(task.id);
    return own === key || (shortened && own.endsWith(`:${key}`));
  });
  return matches.length === 1 ? matches[0] : undefined;
}

/** `tasks` holds the caller's own tasks, oldest first. */
export function unknownTaskMessage(
  tasks: ReadonlyArray<Pick<OrchestrationV2Subagent, "id" | "status" | "title">>,
): string {
  const open = tasks.filter((task) => isOrchestrationV2WorkActive(task.status)).toReversed();
  if (open.length === 0) return "No task of yours has this ID. You have no open tasks.";
  const listed = open
    .slice(0, LISTED_TASKS)
    .map((task) =>
      task.title === null
        ? task.id
        : `${task.id} "${Array.from(task.title).slice(0, LISTED_TITLE_CHARS).join("")}"`,
    );
  const more = open.length - listed.length;
  return `No task of yours has this ID. Your open tasks: ${listed.join("; ")}${more > 0 ? `; and ${more} more` : ""}.`;
}

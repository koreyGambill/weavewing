import { PRODUCT_NAME } from "../productName.ts";

/** What stays elsewhere after messages are erased, for threads and projects alike. */
export const ERASING_LEAVES =
  "Forks keep the part they show. Backups of the database and the agent's own files, such as Claude's or Codex's, keep their copies until you delete those.";

/**
 * What deleting does, for the question before it. `erases` says for each thread whether its computer
 * erases messages; one with an older version only hides them.
 */
export const threadDeletionText = (
  what: "thread" | "threads" | "side chat",
  erases: ReadonlyArray<boolean>,
) => {
  const older = erases.filter((erased) => !erased).length;
  if (older === 0)
    return what === "threads"
      ? `This erases the threads and their messages for good. You can't bring them back. ${ERASING_LEAVES}`
      : `This erases the ${what} and its messages for good. You can't bring it back. ${ERASING_LEAVES}`;
  if (older < erases.length)
    return `This erases the threads and their messages for good, except for ${older} on a computer with an older ${PRODUCT_NAME}: there the messages stay in the database. You can't bring any of them back. ${ERASING_LEAVES}`;
  return what === "threads"
    ? `This removes the threads from ${PRODUCT_NAME}, and you can't bring them back. Their messages stay in the database on the computer they ran on.`
    : `This removes the ${what} from ${PRODUCT_NAME}, and you can't bring it back. Its messages stay in the database on the computer it ran on.`;
};

import { PRODUCT_NAME } from "../productName.ts";

/** What deleting does, for the question before it. The server hides messages but never erases them. */
export const threadDeletionText = (what: "thread" | "threads" | "side chat") =>
  what === "threads"
    ? `This removes the threads from ${PRODUCT_NAME}, and you can't bring them back. Their messages stay in the database on the computer they ran on.`
    : `This removes the ${what} from ${PRODUCT_NAME}, and you can't bring it back. Its messages stay in the database on the computer it ran on.`;

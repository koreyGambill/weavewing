import type { OrchestrationV2NotificationSource, ThreadId } from "@weave/contracts";

export type CollectedReplies = Extract<
  OrchestrationV2NotificationSource,
  { readonly kind: "thread_replies" }
>;

const OPEN_REPLIES = 3;
const SHORT_CHARS = 400;
const SHORT_LINES = 6;

export const isShortText = (text: string) =>
  text.length <= SHORT_CHARS && text.split("\n").length <= SHORT_LINES;

/** Few and short replies are readable at a glance, so their row starts open. */
export const startsOpen = ({ replies }: Pick<CollectedReplies, "replies">) =>
  replies.length <= OPEN_REPLIES && replies.every(({ text }) => isShortText(text));

/** The first line that says something: a heading such as "Answer" only when nothing follows it. */
export function firstLine(text: string): string {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("```"));
  const line = lines.find((candidate) => !/^#{1,6}\s/.test(candidate)) ?? lines[0] ?? "";
  return line.replace(/^#{1,6}\s+/, "");
}

/** The threads whose answers arrived in some message for the same question. */
export const answeredThreadIds = (
  ask: string,
  sources: ReadonlyArray<OrchestrationV2NotificationSource | undefined>,
): ReadonlySet<ThreadId> =>
  new Set(
    sources.flatMap((source) =>
      source?.kind === "thread_replies" && source.ask === ask
        ? source.replies.map(({ threadId }) => threadId)
        : [],
    ),
  );

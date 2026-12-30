import type { ChannelPost, ChannelReply } from "@weave/contracts";

import { isPostRead, newAnswers, type ChannelReadState } from "./feedPostState.ts";

/** Further apart than this, messages of one sender each show their own time. */
const TOGETHER_MS = 60 * 60_000;
const MAX_TITLE = 120;

/** A post, or an answer to one, as a line of the conversation. */
export type FlowMessage = {
  key: string;
  sourceKey: string;
  post: ChannelPost;
  /** Null for the post itself. */
  reply: ChannelReply | null;
  at: string;
};

/** Posts and the answers to them as one conversation, oldest first. */
export function channelFlow(
  posts: readonly { sourceKey: string; key: string; post: ChannelPost }[],
): FlowMessage[] {
  const messages = posts.flatMap(({ sourceKey, key, post }): FlowMessage[] => [
    { key, sourceKey, post, reply: null, at: post.createdAt },
    ...(post.replies ?? []).map((reply) => ({
      key: `${key}:${reply.id}`,
      sourceKey,
      post,
      reply,
      at: reply.createdAt,
    })),
  ]);
  return messages.sort(
    (a, b) =>
      Date.parse(a.at) - Date.parse(b.at) ||
      a.sourceKey.localeCompare(b.sourceKey) ||
      a.post.id - b.post.id ||
      (a.reply?.id ?? 0) - (b.reply?.id ?? 0),
  );
}

const senderOf = ({ post, reply }: FlowMessage) => {
  const { author, origin, postedThrough } = reply ?? post;
  return [author.kind, author.id, origin, postedThrough?.name].join("\n");
};

/** Whether a message goes on under the heading of the one before it. */
export function continuesFlow(previous: FlowMessage | undefined, message: FlowMessage): boolean {
  return (
    previous !== undefined &&
    message.reply === null &&
    message.post.event === undefined &&
    message.post.goalCheck === undefined &&
    message.post.alert === undefined &&
    message.post.kept === undefined &&
    previous.post.event === undefined &&
    previous.post.goalCheck === undefined &&
    previous.sourceKey === message.sourceKey &&
    senderOf(previous) === senderOf(message) &&
    Date.parse(message.at) - Date.parse(previous.at) <= TOGETHER_MS
  );
}

/** Nobody needs to read what they wrote. */
export const isOwnMessage = ({ author, origin }: Pick<ChannelReply, "author" | "origin">) =>
  author.kind === "user" && origin !== "outside";

/** Whether the user has yet to read a message of a channel. */
export function isUnreadMessage(
  { post, reply }: Pick<FlowMessage, "post" | "reply">,
  state: ChannelReadState,
): boolean {
  if (isOwnMessage(reply ?? post)) return false;
  return reply ? newAnswers([reply], post.newAnswersFrom).length > 0 : !isPostRead(post.id, state);
}

/** Words a search shows only, or hides. */
export type SearchWord = { text: string; hide: boolean };

/** Reads a typed search: a leading `-` hides what follows. Null when nothing is left. */
export function searchWord(typed: string): SearchWord | null {
  const hide = typed.trim().startsWith("-");
  const text = typed.trim().replace(/^-/, "").trim();
  return text === "" ? null : { text, hide };
}

export function matchesSearch(text: string, words: readonly SearchWord[]): boolean {
  const searched = text.toLowerCase();
  return words.every((word) => searched.includes(word.text.toLowerCase()) !== word.hide);
}

/** A typed message as a post, whose title is required: its first line, or how that begins. */
export function postFromText(text: string): { title: string; body: string } {
  const typed = text.trim();
  const [first = ""] = typed.split("\n", 1);
  const line = first.trim();
  if (line.length <= MAX_TITLE) return { title: line, body: typed.slice(first.length).trim() };
  const start = line.slice(0, MAX_TITLE - 1);
  const title = start.slice(0, start.lastIndexOf(" ") > 0 ? start.lastIndexOf(" ") : undefined);
  return { title: `${title.trimEnd()}…`, body: typed };
}

/** Whether the body already begins with the title, so showing both would say it twice. */
export function bodySaysTitle({ title, body }: Pick<ChannelPost, "title" | "body">): boolean {
  const start = title.replace(/…$/, "").trim();
  return start !== "" && body.trimStart().startsWith(start);
}

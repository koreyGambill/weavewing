import { resolveUserMessagePresentation } from "@weave/client-runtime/user-message";
import type { MessageId } from "@weave/contracts";

import type { ThreadFeedEntry } from "../../lib/threadActivity";
import { incomingMessageCard } from "./messageCards";
import { isCompactionCommandFeedEntry } from "./pending-thread-feed";

export interface HumanPrompt {
  readonly id: MessageId;
  readonly text: string;
  readonly createdAt: string;
}

/** Jumps land a prompt this far down the viewport; the reading line sits there too. */
export const PROMPT_READING_LINE = 0.2;
/** A prompt this close to the reading line counts as on it, whichever way positions round. */
const READING_LINE_TOLERANCE = 6;

/**
 * Whether a feed entry is a prompt the person typed. Steers count; messages from
 * automations, agents, other threads or Weave, and compaction commands do not.
 */
export function isHumanPrompt(entry: ThreadFeedEntry): boolean {
  if (entry.type !== "message" || entry.message.role !== "user") return false;
  if (isCompactionCommandFeedEntry(entry)) return false;
  if (incomingMessageCard(entry.message) !== null) return false;
  return resolveUserMessagePresentation(entry.message).attribution === null;
}

/** The person's prompts in feed order, oldest first. */
export function humanPrompts(feed: ReadonlyArray<ThreadFeedEntry>): ReadonlyArray<HumanPrompt> {
  const prompts: HumanPrompt[] = [];
  for (const entry of feed) {
    if (entry.type !== "message" || !isHumanPrompt(entry)) continue;
    prompts.push({
      id: entry.message.id,
      text: resolveUserMessagePresentation(entry.message).text,
      createdAt: entry.createdAt,
    });
  }
  return prompts;
}

/** The nearest prompt before an entry, or before the end of the feed when `beforeId` is null. */
export function promptBefore(
  feed: ReadonlyArray<ThreadFeedEntry>,
  beforeId: string | null,
): HumanPrompt | null {
  const end = beforeId === null ? feed.length : feed.findIndex((entry) => entry.id === beforeId);
  for (let index = (end < 0 ? feed.length : end) - 1; index >= 0; index -= 1) {
    const entry = feed[index]!;
    if (entry.type === "message" && isHumanPrompt(entry)) {
      return humanPrompts([entry])[0] ?? null;
    }
  }
  return null;
}

/**
 * The nearest prompt whose top is above the reading line. `positionOf` gives a
 * prompt's top in the same coordinates as `readingLine`, or undefined when the
 * list does not show it. A prompt sitting on the line is the one being read.
 */
export function promptAboveReadingLine(
  prompts: ReadonlyArray<HumanPrompt>,
  positionOf: (id: MessageId) => number | undefined,
  readingLine: number,
): HumanPrompt | null {
  for (let index = prompts.length - 1; index >= 0; index -= 1) {
    const prompt = prompts[index]!;
    const position = positionOf(prompt.id);
    if (position !== undefined && position < readingLine - READING_LINE_TOLERANCE) return prompt;
  }
  return null;
}

/** One line of a prompt for the list, without markup-heavy whitespace. */
export function promptSnippet(text: string, maxLength = 140): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length === 0) return "Attachment";
  return line.length > maxLength ? `${line.slice(0, maxLength - 1)}…` : line;
}

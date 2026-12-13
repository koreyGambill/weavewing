import type { ListItem } from "@weave/contracts";
import * as DateTime from "effect/DateTime";

import type { LinkableMessage } from "./conversationFileLinks";

export interface ThreadTicket {
  readonly key: string;
  /** When loaded messages first mention it, if they do. */
  readonly mentionedAt?: string;
}

/**
 * The tickets a thread points to: its checklist's ticket links, then the Bitwing keys its loaded
 * messages mention, each once.
 */
export function threadTickets(
  items: ReadonlyArray<Pick<ListItem, "links">>,
  messages: ReadonlyArray<LinkableMessage>,
): ReadonlyArray<ThreadTicket> {
  const mentioned = new Map<string, string | undefined>();
  for (const message of messages) {
    for (const [key] of message.text.matchAll(/\bBW-\d+\b/g)) {
      if (!mentioned.get(key)) {
        mentioned.set(key, message.startedAt ? DateTime.formatIso(message.startedAt) : undefined);
      }
    }
  }
  const keys = new Set([
    ...items.flatMap((item) =>
      item.links.filter((link) => link.type === "ticket").map((link) => link.target),
    ),
    ...mentioned.keys(),
  ]);
  return [...keys].map((key) => {
    const mentionedAt = mentioned.get(key);
    return mentionedAt ? { key, mentionedAt } : { key };
  });
}

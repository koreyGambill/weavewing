import { isUnreadMessage, type FlowMessage } from "@weave/shared/channelFlow";
import { channelReadState, isChannelPostSnoozed } from "@weave/shared/feedPostState";
import { useEffect, useLayoutEffect, useRef } from "react";

import type { ChannelEntry } from "../../state/channels";
import type { MutateChannel } from "./ChannelMessage";
import type { ChannelAccess } from "./ChannelMessageList";
import { visitMemory } from "./visitMemory";

/** The most posts a server takes at once. */
const SENDS_AT_ONCE = 100;

const { useMarks, leave, arrive } = visitMemory(() => sessionStorage);

/** Tells visits apart: one ends when the page closes or its window goes out of sight for a while. */
export function useChannelVisit(entries: readonly ChannelEntry[]) {
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- follows whether the page is open and its window in sight, before the marks are noted
  useLayoutEffect(() => {
    const follow = () => (document.visibilityState === "visible" ? arrive() : leave());
    follow();
    document.addEventListener("visibilitychange", follow);
    // A reload ends the page without unmounting it.
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", follow);
      leave();
    };
  }, []);
  const { marks } = useMarks();
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- keeps what each channel had as the visit began, which later lists no longer say
  useEffect(() => {
    const added = entries.filter(({ key }) => !marks.has(key));
    if (added.length > 0)
      useMarks.setState({
        marks: new Map([
          ...marks,
          ...added.map(
            ({ key, channel }) =>
              [key, new Set(channel.unreadPosts?.map(({ mark }) => mark))] as const,
          ),
        ]),
      });
  }, [entries, marks]);
}

/**
 * Reads single posts as they are seen, on servers that keep that. `awaited` are the messages whose
 * being seen would say something, and `tell` sends those of them that `seen` has.
 */
export function useSeenPosts(
  messages: readonly FlowMessage[],
  entries: ReadonlyMap<string, ChannelEntry>,
  access: ChannelAccess,
  mutate: MutateChannel,
  now: number,
) {
  const { marks } = useMarks();
  const states = new Map(
    [...entries].map(([key, { channel }]) => [key, channelReadState(channel)] as const),
  );
  const isHeldBack = (sourceKey: string, postId: number) => {
    const mark = states.get(sourceKey)?.unread.get(postId);
    return mark !== undefined && marks.get(sourceKey)?.has(mark) !== true;
  };
  const awaited = messages.filter((message) => {
    const { sourceKey, post, reply } = message;
    const state = states.get(sourceKey);
    if (!state || !isUnreadMessage(message, state)) return false;
    // One that wakes later is new again, so having seen it asleep does not count.
    return reply !== null || !(isHeldBack(sourceKey, post.id) || isChannelPostSnoozed(post, now));
  });

  const sending = useRef(new Set<string>());
  const tell = (seen: Set<string>) => {
    for (const [sourceKey, entry] of entries) {
      const { environmentId, channel } = entry;
      const state = states.get(sourceKey)!;
      if (!state.single || !access.get(environmentId)?.write) continue;
      const due = awaited.filter(
        ({ key, sourceKey: from, reply }) =>
          from === sourceKey && reply === null && seen.has(key) && !sending.current.has(key),
      );
      for (let from = 0; from < due.length; from += SENDS_AT_ONCE) {
        const batch = due.slice(from, from + SENDS_AT_ONCE);
        for (const { key } of batch) sending.current.add(key);
        void mutate(environmentId, {
          type: "channel.mark-seen",
          channelId: channel.id,
          // With the mark that was seen, so that one made meanwhile on another device stays.
          posts: batch.map(({ post }) => {
            const mark = state.unread.get(post.id);
            return { postId: post.id, ...(mark === undefined ? {} : { mark }) };
          }),
        }).then((saved) => {
          for (const { key } of batch) {
            sending.current.delete(key);
            if (saved) seen.delete(key);
          }
        });
      }
    }
  };
  return { awaited, tell };
}

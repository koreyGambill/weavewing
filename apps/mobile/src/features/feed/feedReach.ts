import type { Channel, ChannelPost, ScheduledTaskSummary, ThreadId } from "@weave/contracts";
import { addressesFeedName } from "@weave/shared/feedAddress";
import { isForFeedListener } from "@weave/shared/feedListening";

/** What a message the user is about to send in a channel sets off, by the server's own rules. */
export type FeedReach =
  | { readonly kind: "nobody" }
  | { readonly kind: "wakes"; readonly threadId: ThreadId }
  /** It would wake the thread if it had the user's name in it. */
  | { readonly kind: "needs-name"; readonly threadId: ThreadId; readonly name: string }
  /** The thread hears new posts, not answers under someone else's. */
  | { readonly kind: "posts-only"; readonly threadId: ThreadId }
  /** The owner does not let what comes from outside wake the thread, and the post did. */
  | { readonly kind: "outside"; readonly threadId: ThreadId }
  | { readonly kind: "automation"; readonly title: string };

const cameFromOutside = (post: ChannelPost) =>
  post.origin === undefined
    ? post.postedThrough !== undefined ||
      (post.author.kind === "system" && post.event === undefined && post.goalCheck === undefined)
    : post.origin === "outside";

export function feedReach(input: {
  readonly channel: Pick<Channel, "id" | "listenerOutsideThreadId">;
  readonly tasks: ReadonlyArray<ScheduledTaskSummary>;
  /** The owner's name in feeds, or empty. */
  readonly feedName: string;
  readonly text: string;
  /** Whether the server wakes a thread for the user's answer under a post that thread wrote. */
  readonly answersWakeListener: boolean;
  /** The post it answers; absent for a new post. */
  readonly answerTo?: ChannelPost | undefined;
}): FeedReach {
  const { channel, feedName, answerTo } = input;
  const inChannel = input.tasks.flatMap((task) =>
    task.enabled &&
    task.schedule?.type === "event" &&
    task.schedule.event === "channel_post" &&
    task.schedule.channelId === channel.id
      ? [{ task, listen: task.schedule.listen }]
      : [],
  );
  const automation = inChannel.find(({ listen }) => listen === undefined);
  const otherwise: FeedReach =
    answerTo === undefined && automation !== undefined
      ? { kind: "automation", title: automation.task.title }
      : { kind: "nobody" };
  for (const { task, listen } of inChannel) {
    const { threadId } = task;
    if (listen === undefined || threadId === null) continue;
    if (
      answerTo !== undefined &&
      cameFromOutside(answerTo) &&
      channel.listenerOutsideThreadId !== threadId
    )
      return { kind: "outside", threadId };
    const own = answerTo?.author.kind === "user" && answerTo.postedThrough === undefined;
    const answersAddressed =
      answerTo !== undefined &&
      addressesFeedName(`${answerTo.title}\n\n${answerTo.body}`, feedName);
    const hears = isForFeedListener(listen, {
      answer: answerTo !== undefined,
      addressed: addressesFeedName(input.text, feedName),
      followsUp: !own ? null : answersAddressed ? "addressed" : "any",
      answersListener:
        input.answersWakeListener &&
        answerTo?.author.kind === "agent" &&
        answerTo.author.id === threadId,
    });
    if (hears) return { kind: "wakes", threadId };
    if (otherwise.kind === "automation") return otherwise;
    if (feedName !== "") return { kind: "needs-name", threadId, name: feedName };
    return listen === "every" ? { kind: "posts-only", threadId } : otherwise;
  }
  return otherwise;
}

/** Says it in one line. `thread` is the title of the thread in question, when it is known. */
export function feedReachText(reach: FeedReach, thread: string | undefined): string {
  const name = thread ?? "the listening thread";
  switch (reach.kind) {
    case "nobody":
      return "No thread listens here, so this wakes nobody.";
    case "wakes":
      return `This wakes ${name}.`;
    case "needs-name":
      return `This wakes nobody yet. Write @${reach.name} in it to wake ${name}.`;
    case "posts-only":
      return `An answer here wakes nobody. A new post wakes ${name}.`;
    case "outside":
      return `This wakes nobody, because the post came from outside and ${name} may not be woken from there.`;
    case "automation":
      return `This starts the automation ${reach.title}.`;
  }
}

/**
 * Added when the listening thread is paused: any message of the user's ends that, so it then gets
 * what others left for it, also from a message that does not reach it itself.
 */
export const feedReleaseText = (thread: string | undefined) =>
  `It also ends the pause of ${thread ?? "the listening thread"}, which then gets the messages that waited for it.`;

/** The thread that listens in the channel, or null. */
export const feedListenerThread = (
  channelId: Channel["id"],
  tasks: ReadonlyArray<ScheduledTaskSummary>,
): ThreadId | null =>
  tasks.find(
    ({ schedule, threadId }) =>
      threadId !== null &&
      schedule?.type === "event" &&
      schedule.channelId === channelId &&
      schedule.listen !== undefined,
  )?.threadId ?? null;

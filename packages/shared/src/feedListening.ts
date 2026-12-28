import type { ScheduledTaskEventSchedule } from "@weave/contracts";

/** What a message in a feed says about who should hear it. */
export interface FeedMessageAddress {
  readonly answer: boolean;
  /** Its own words address the owner's feed name. */
  readonly addressed: boolean;
  /** An answer by the sender of a post that addressed the owner, or of any post. */
  readonly followsUp: "addressed" | "any" | null;
  /** The user's own answer under a post the listening thread wrote. */
  readonly answersListener: boolean;
}

/** Whether a message is one the listening thread was asked to hear, whoever wrote it. */
export function isForFeedListener(
  listen: NonNullable<ScheduledTaskEventSchedule["listen"]>,
  message: FeedMessageAddress,
): boolean {
  if (message.addressed || message.answersListener) return true;
  return listen === "every"
    ? !message.answer || message.followsUp !== null
    : message.followsUp === "addressed";
}

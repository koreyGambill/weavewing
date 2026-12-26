import type { ChannelPost } from "@weave/contracts";

/** Names this machine's own posts go by, which a program could also have signed in under. */
const OWN_NAMES = /^(?:weave$|(?:task|review|agent|bookmark):)/;

/**
 * The name to show for a program's message. One stored before its origin was kept could borrow a
 * name of this machine's own, so such a name is left out instead of repeated as if it were true.
 */
export const recordedSenderName = (post: Pick<ChannelPost, "author" | "origin">) =>
  post.origin === undefined && post.author.kind === "system" && OWN_NAMES.test(post.author.id)
    ? "Unknown sender"
    : post.author.id;

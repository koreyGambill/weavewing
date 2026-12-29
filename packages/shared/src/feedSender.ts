import type { ChannelPost } from "@weave/contracts";

const MAX_NAME_LENGTH = 48;

/** What the `weavewing` command line signs in as. */
export const LOCAL_CLI_LABEL = "weave thread cli";

/** One line of plain words, without characters that show nothing or turn the text around. */
export const plainLine = (text: string) =>
  text.replace(/[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim();

/** A name a program gave itself, on one short line and without characters that show nothing. */
export const cleanSenderName = (name: string) =>
  Array.from(plainLine(name)).slice(0, MAX_NAME_LENGTH).join("");

/** Names this machine's own posts go by, which a program could also have signed in under. */
const OWN_NAMES = /^(?:weave(?:wing)?$|(?:task|review|agent|bookmark):)/;

/** Only the letters, digits and colons a reader sees, so no other sign hides a borrowed name. */
const visibleName = (name: string) =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}:]|[\u115f\u1160\u3164]/gu, "");

/**
 * The name to show for a program's message. One stored before its origin was kept could borrow a
 * name of this machine's own, so such a name is left out instead of repeated as if it were true.
 */
export const recordedSenderName = (post: Pick<ChannelPost, "author" | "origin">) => {
  if (post.author.kind !== "system") return post.author.id;
  // Trusted only on a post from here: a program could sign in as a reminder's id.
  if (post.origin === "here") {
    if (post.author.id === LOCAL_CLI_LABEL) return "A script on this computer";
    return post.author.id.startsWith("bookmark:") ? "Your reminder" : post.author.id;
  }
  const name = cleanSenderName(post.author.id);
  return name === "" || (post.origin === undefined && OWN_NAMES.test(visibleName(post.author.id)))
    ? "Unknown sender"
    : name;
};
